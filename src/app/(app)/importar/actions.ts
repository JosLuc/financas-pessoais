"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/paginate";
import { dateWindow } from "@/lib/dedupe";
import { toLocalDate } from "@/lib/open-finance";
import { linkLoanPaymentsSafe } from "@/lib/loan-sync";
import { matchRecurringForMonth, readIncomeSources, readSyncSettings, replaceRecurringPlaceholders } from "@/lib/sync";
import {
  hasAllowedExtension,
  maskAccount,
  MAX_STATEMENT_BYTES,
  parseStatementFile,
  statementPeriod,
  StatementError,
  type CsvMapping,
  type ParsedStatement,
} from "@/lib/statement";
import { planStatementImport, type ExistingTx, type StatementImportPlan } from "@/lib/statement/plan";

/**
 * Importação de extrato (OFX/CSV) — "plano B" do Open Finance.
 * O arquivo é lido em memória (máx. 2 MB), nunca gravado. Escritas com o client do usuário (RLS).
 * Idempotência: external_id estável + unique (user_id, source, external_id) com ON CONFLICT DO NOTHING.
 * MANUAL-FIRST: linha do extrato que casa com lançamento existente de outra fonte é pulada; a que paga um
 * lançamento gerado por conta recorrente entra no lugar dele (valor real vence a estimativa).
 */

type Supabase = Awaited<ReturnType<typeof requireUser>>["supabase"];

const MAX_CENTS = 10_000_000_000;
const INSERT_CHUNK = 500;

/* ------------------------------- Estados ------------------------------- */

export type RowStatus = "new" | "exists" | "match";

export interface PreviewRow {
  date: string;
  description: string;
  amountCents: number;
  direction: "credit" | "debit";
  status: RowStatus;
}

export interface PreviewAccount {
  masked: string;
  type: "BANK" | "CREDIT";
  balanceCents: number | null;
  balanceDate: string | null;
}

export interface CsvMappingInfo {
  headers: string[];
  sample: string[][];
  mapping: CsvMapping;
  delimiter: string;
  dateFormat: string | null;
  decimal: string;
}

export type PreviewState =
  | { status: "idle"; token?: string }
  | { status: "error"; token?: string; error: string; csv?: CsvMappingInfo }
  | {
      status: "preview";
      token?: string;
      fileName: string;
      format: "ofx" | "csv";
      encoding: string;
      total: number;
      period: { from: string; to: string } | null;
      accounts: PreviewAccount[];
      sample: PreviewRow[];
      newCount: number;
      alreadyExisted: number;
      matchedOtherSource: number;
      skipped: number;
      warnings: string[];
      csv?: CsvMappingInfo;
    };

export type ImportState =
  | { status: "idle"; token?: string }
  | { status: "error"; token?: string; error: string }
  | {
      status: "done";
      token?: string;
      imported: number;
      alreadyExisted: number;
      matchedOtherSource: number;
      /** Lançamentos de contas recorrentes trocados pela linha real do extrato. */
      replacedRecurring: number;
      skipped: number;
      balanceMessage: string | null;
    };

/* ------------------------------- Entrada ------------------------------- */

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

const token = (fd: FormData) => field(fd, "token").slice(0, 100) || undefined;

const colIndex = z
  .string()
  .regex(/^(\d{1,3})?$/, "Coluna inválida")
  .transform((s) => (s === "" ? null : Number(s)));

const mappingSchema = z.object({
  date: colIndex,
  desc1: colIndex,
  desc2: colIndex,
  amount: colIndex,
  credit: colIndex,
  debit: colIndex,
  balance: colIndex,
  id: colIndex,
  invert: z.enum(["", "1"]),
});

/** Mapeamento escolhido pelo usuário (só quando map_custom=1). */
function readOverride(fd: FormData): Partial<CsvMapping> | undefined | { error: string } {
  if (field(fd, "map_custom") !== "1") return undefined;
  const parsed = mappingSchema.safeParse({
    date: field(fd, "map_date"),
    desc1: field(fd, "map_desc1"),
    desc2: field(fd, "map_desc2"),
    amount: field(fd, "map_amount"),
    credit: field(fd, "map_credit"),
    debit: field(fd, "map_debit"),
    balance: field(fd, "map_balance"),
    id: field(fd, "map_id"),
    invert: field(fd, "map_invert"),
  });
  if (!parsed.success) return { error: "Mapeamento de colunas inválido." };
  const m = parsed.data;
  return {
    date: m.date,
    description: [m.desc1, m.desc2].filter((v): v is number => v !== null),
    amount: m.amount,
    credit: m.credit,
    debit: m.debit,
    balance: m.balance,
    id: m.id,
    invertSign: m.invert === "1",
  };
}

async function readStatement(fd: FormData): Promise<{ parsed: ParsedStatement; fileName: string } | { error: string }> {
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Escolha o arquivo do extrato." };
  if (file.size > MAX_STATEMENT_BYTES) return { error: "Arquivo maior que 2 MB. Exporte um período menor." };
  const fileName = file.name.slice(0, 120);
  if (!hasAllowedExtension(fileName)) return { error: "Envie um arquivo .ofx, .csv ou .txt." };
  const override = readOverride(fd);
  if (override && "error" in override) return { error: override.error as string };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { parsed: parseStatementFile(bytes, override), fileName };
  } catch (e) {
    if (e instanceof StatementError) return { error: e.message };
    console.error("[importar] falha ao ler extrato");
    return { error: "Não consegui ler esse arquivo." };
  }
}

const accountIdSchema = z.union([z.literal(""), z.uuid()]);

interface TargetAccount {
  id: string;
  external_id: string;
  type: "BANK" | "CREDIT" | "OTHER";
  source: "open_finance" | "manual";
  name: string;
  updated_at: string;
  override_at: string | null;
}

async function readAccount(supabase: Supabase, fd: FormData): Promise<TargetAccount | null | { error: string }> {
  const id = accountIdSchema.safeParse(field(fd, "account_id"));
  if (!id.success) return { error: "Conta inválida." };
  if (!id.data) return null;
  // RLS: só enxerga contas do próprio usuário (BOLA).
  const { data, error } = await supabase
    .from("bank_accounts")
    .select("id, external_id, type, source, name, updated_at, override_at")
    .eq("id", id.data)
    .maybeSingle();
  if (error) return { error: "Não foi possível ler a conta." };
  if (!data) return { error: "Conta não encontrada." };
  return data as TargetAccount;
}

/* ------------------------------- Planejamento ------------------------------- */

interface PlanContext {
  plan: StatementImportPlan;
  knownIds: Set<string>;
}

async function buildPlan(supabase: Supabase, parsed: ParsedStatement, account: TargetAccount | null): Promise<PlanContext> {
  const period = statementPeriod(parsed.rows);
  const fileIds = new Set(parsed.rows.map((r) => r.externalId));
  if (!period) return { plan: planStatementImport([], [], new Set()), knownIds: new Set() };

  // Janela com folga: o casamento aceita ±2 dias.
  const from = dateWindow(period.from, 5).from;
  const to = dateWindow(period.to, 5).to;
  const [txs, settings, incomeSources] = await Promise.all([
    fetchAllRows<ExistingTx & { external_id: string | null }>((a, b) =>
      supabase
        .from("transactions")
        .select("id, occurred_on, amount_cents, kind, source, direction, description, external_id")
        .gte("occurred_on", from)
        .lte("occurred_on", to)
        .order("id")
        .range(a, b),
    ),
    readSyncSettings(supabase),
    readIncomeSources(supabase),
  ]);

  const knownIds = new Set<string>();
  const existing: ExistingTx[] = [];
  for (const t of txs) {
    if (t.source === "import" && t.external_id && fileIds.has(t.external_id)) {
      knownIds.add(t.external_id);
      continue;
    }
    // Gerados por conta recorrente não bloqueiam a linha do extrato: ela entra e os substitui depois.
    if (t.source === "recurring") continue;
    existing.push({ ...t, amount_cents: Number(t.amount_cents) });
  }

  // Ids do arquivo importados com data fora da janela (ex.: data editada à mão) — consulta pontual.
  const missing = [...fileIds].filter((id) => !knownIds.has(id));
  for (let i = 0; i < missing.length; i += 100) {
    const { data, error } = await supabase
      .from("transactions")
      .select("external_id")
      .eq("source", "import")
      .in("external_id", missing.slice(i, i + 100));
    if (error) throw new Error("Falha ao consultar importações anteriores");
    for (const r of data ?? []) if (r.external_id) knownIds.add(r.external_id as string);
  }

  const fileType = parsed.accounts.length === 1 ? parsed.accounts[0].type : null;
  const plan = planStatementImport(parsed.rows, existing, knownIds, {
    ownNames: settings.ownNames,
    accountType: account?.type ?? fileType,
    accountExternalId: account?.external_id ?? null,
    incomeSources,
  });
  return { plan, knownIds };
}

function csvInfo(parsed: ParsedStatement): CsvMappingInfo | undefined {
  if (!parsed.csv) return undefined;
  const { headers, sample, mapping, delimiter, dateFormat, decimal } = parsed.csv;
  const cut = (s: string) => s.slice(0, 60);
  return {
    headers: headers.slice(0, 30).map(cut),
    sample: sample.map((r) => r.slice(0, 30).map(cut)),
    mapping,
    delimiter,
    dateFormat,
    decimal,
  };
}

/* ------------------------------- Ações ------------------------------- */

/** FormData: file, token?, account_id?, map_custom? + map_* (CSV). Lê o extrato e mostra o que vai acontecer. */
export async function previewStatement(_prev: PreviewState, fd: FormData): Promise<PreviewState> {
  const { supabase } = await requireUser();
  const t = token(fd);
  const read = await readStatement(fd);
  if ("error" in read) return { status: "error", token: t, error: read.error };
  const { parsed, fileName } = read;
  const account = await readAccount(supabase, fd);
  if (account && "error" in account) return { status: "error", token: t, error: account.error };

  let ctx: PlanContext;
  try {
    ctx = await buildPlan(supabase, parsed, account);
  } catch {
    return { status: "error", token: t, error: "Não foi possível comparar com seus lançamentos. Tente de novo.", csv: csvInfo(parsed) };
  }
  const newIds = new Set(ctx.plan.rows.map((r) => r.external_id));
  const sorted = [...parsed.rows].sort((a, b) => b.date.localeCompare(a.date));
  return {
    status: "preview",
    token: t,
    fileName,
    format: parsed.format,
    encoding: parsed.encoding,
    total: parsed.rows.length,
    period: statementPeriod(parsed.rows),
    accounts: parsed.accounts.map((a) => ({
      masked: maskAccount(a.acctId),
      type: a.type,
      balanceCents: a.ledgerBalanceCents,
      balanceDate: a.balanceDate,
    })),
    sample: sorted.slice(0, 12).map((r) => ({
      date: r.date,
      description: r.description,
      amountCents: r.amountCents,
      direction: r.direction,
      status: newIds.has(r.externalId) ? "new" : ctx.knownIds.has(r.externalId) ? "exists" : "match",
    })),
    newCount: ctx.plan.rows.length,
    alreadyExisted: ctx.plan.alreadyExisted,
    matchedOtherSource: ctx.plan.matchedOtherSource,
    skipped: parsed.skipped,
    warnings: parsed.warnings.slice(0, 5),
    csv: csvInfo(parsed),
  };
}

/**
 * FormData: file, token?, account_id ("" = sem conta), update_balance? ("1"), map_custom? + map_* (CSV).
 * Insere os lançamentos novos (source 'import'); reimportar o mesmo arquivo não adiciona nada.
 */
export async function importStatement(_prev: ImportState, fd: FormData): Promise<ImportState> {
  const { supabase, user } = await requireUser();
  const t = token(fd);
  const read = await readStatement(fd);
  if ("error" in read) return { status: "error", token: t, error: read.error };
  const { parsed } = read;
  if (!parsed.rows.length) return { status: "error", token: t, error: "Nenhum lançamento encontrado no arquivo." };
  const account = await readAccount(supabase, fd);
  if (account && "error" in account) return { status: "error", token: t, error: account.error };

  let ctx: PlanContext;
  try {
    ctx = await buildPlan(supabase, parsed, account);
  } catch {
    return { status: "error", token: t, error: "Não foi possível comparar com seus lançamentos. Nada foi importado." };
  }
  const { plan } = ctx;

  let inserted = 0;
  for (let i = 0; i < plan.rows.length; i += INSERT_CHUNK) {
    const chunk = plan.rows.slice(i, i + INSERT_CHUNK).map((r) => ({ ...r, user_id: user.id }));
    // ON CONFLICT DO NOTHING: .select('id') devolve só as linhas realmente inseridas.
    const { data, error } = await supabase
      .from("transactions")
      .upsert(chunk, { onConflict: "user_id,source,external_id", ignoreDuplicates: true })
      .select("id");
    if (error) {
      console.error("[importar] falha ao inserir", { code: error.code });
      if (inserted) revalidatePath("/", "layout");
      return {
        status: "error",
        token: t,
        error: inserted
          ? `Importação parcial: ${inserted} lançamentos salvos, o resto falhou. Importe o arquivo de novo para completar (não duplica).`
          : "Erro ao salvar os lançamentos. Nada foi importado.",
      };
    }
    inserted += data?.length ?? 0;
  }
  // Corrida com outra importação do mesmo arquivo: o conflito conta como "já existia".
  const alreadyExisted = plan.alreadyExisted + (plan.rows.length - inserted);

  let balanceMessage: string | null = null;
  if (field(fd, "update_balance") === "1") {
    balanceMessage = await updateBalance(supabase, parsed, account);
  }

  // Contas fixas: a linha real substitui o lançamento recorrente que ela paga; depois marca como pagas
  // as que casarem com o que entrou (como na sincronização).
  let replacedRecurring = 0;
  if (inserted) {
    const dates = plan.rows.map((r) => r.occurred_on).sort();
    try {
      replacedRecurring = await replaceRecurringPlaceholders(supabase, { from: dates[0], to: dates[dates.length - 1] });
    } catch {
      console.error("[importar] falha ao trocar lançamentos recorrentes");
    }
    const months = [...new Set(plan.rows.map((r) => r.occurred_on.slice(0, 7)))].sort().slice(-3);
    for (const m of months) {
      try {
        await matchRecurringForMonth(supabase, m);
      } catch {
        console.error("[importar] falha ao casar contas fixas");
      }
    }
    // Parcelas de empréstimo/carnê pagas no extrato importado.
    await linkLoanPaymentsSafe(supabase);
    revalidatePath("/", "layout");
  } else if (balanceMessage) {
    revalidatePath("/", "layout");
  }

  return {
    status: "done",
    token: t,
    imported: inserted,
    alreadyExisted,
    matchedOtherSource: plan.matchedOtherSource,
    replacedRecurring,
    skipped: parsed.skipped,
    balanceMessage,
  };
}

/**
 * Atualiza o saldo da conta escolhida com o LEDGERBAL (ou coluna de saldo do CSV), só se o saldo do
 * arquivo não for mais antigo que o atual. Conta manual: saldo; conta Open Finance: saldo editado
 * (override, vale até o banco trazer dado mais novo). Cartão: fatura = −saldo do arquivo.
 */
async function updateBalance(supabase: Supabase, parsed: ParsedStatement, account: TargetAccount | null): Promise<string> {
  if (!account) return "Saldo não atualizado: escolha uma conta.";
  if (parsed.accounts.length !== 1) return "Saldo não atualizado: o arquivo tem mais de uma conta ou nenhum saldo.";
  const a = parsed.accounts[0];
  if (a.ledgerBalanceCents == null || !a.balanceDate) return "Saldo não atualizado: o arquivo não informa saldo.";
  const cents = account.type === "CREDIT" ? -a.ledgerBalanceCents : a.ledgerBalanceCents;
  if (Math.abs(cents) > MAX_CENTS) return "Saldo não atualizado: valor fora do esperado.";
  const current = toLocalDate(account.source === "manual" ? account.updated_at : (account.override_at ?? account.updated_at));
  if (current && a.balanceDate < current) {
    return "Saldo não atualizado: o saldo do arquivo é mais antigo que o atual da conta.";
  }
  const nowIso = new Date().toISOString();
  const patch =
    account.source === "manual"
      ? { balance_cents: cents, updated_at: nowIso }
      : { balance_override_cents: cents, override_at: nowIso };
  const { data, error } = await supabase.from("bank_accounts").update(patch).eq("id", account.id).select("id");
  if (error || !data?.length) {
    console.error("[importar] falha ao atualizar saldo", { code: error?.code });
    return "Não foi possível atualizar o saldo.";
  }
  return `Saldo de "${account.name}" atualizado.`;
}
