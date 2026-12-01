"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/supabase/server";
import { categorize, CATEGORIES } from "@/lib/categorize";
import { dateWindow, findLikelyDuplicate, type TxLike } from "@/lib/dedupe";
import { formatBRL, parseBRLToCents } from "@/lib/money";
import { decodeAccessKey, extractAccessKey, fetchSefazPage, isAllowedSefazUrl, parseNfceHtml, type ParsedReceipt } from "@/lib/nfce";
import { isPluggyConfigured } from "@/lib/pluggy";
import { claimManualSync, matchRecurringForMonth, readSyncSettings, recategorizeImported, runOpenFinanceSync } from "@/lib/sync";
import { RULES_VERSION } from "@/lib/classify";
import { INCOME_KINDS } from "@/lib/income";
import { recurringDescription, recurringExternalId } from "@/lib/recurring-plan";
import { deriveMatchHint } from "@/lib/recurring-match";
import { linkLoanPaymentsSafe } from "@/lib/loan-sync";

// z.iso.date() valida o calendário (rejeita 2026-02-30, 2026-13-01...), não só o formato.
const isoDate = z.iso.date("Data inválida");

type Supabase = Awaited<ReturnType<typeof requireUser>>["supabase"];

function refresh() {
  revalidatePath("/", "layout");
}

async function findCandidates(
  supabase: Supabase,
  occurredOn: string,
  amountCents: number,
  opts: { excludeWithReceipt?: boolean } = {},
) {
  const { from, to } = dateWindow(occurredOn, 3);
  const { data } = await supabase
    .from("transactions")
    .select("id, occurred_on, amount_cents, kind, source, description")
    .eq("kind", "expense")
    .gte("occurred_on", from)
    .lte("occurred_on", to)
    .gte("amount_cents", amountCents - 1)
    .lte("amount_cents", amountCents + 1)
    .limit(200);
  let candidates = (data ?? []) as TxLike[];
  if (opts.excludeWithReceipt && candidates.length) {
    // Uma transação só pode ter uma nota vinculada: candidatas já vinculadas saem do casamento.
    const { data: linked, error } = await supabase
      .from("receipts")
      .select("transaction_id")
      .in("transaction_id", candidates.map((c) => c.id));
    if (error) throw new Error("Falha ao consultar notas vinculadas");
    const linkedIds = new Set((linked ?? []).map((r) => r.transaction_id as string));
    candidates = candidates.filter((c) => !linkedIds.has(c.id));
  }
  return candidates;
}

/* ------------------------------ Lançamento manual ------------------------------ */

export type TxState = { ok?: string; error?: string; warning?: string };

/** "on"/"1"/"true" (checkbox ou hidden) → true. */
const flag = (v: FormDataEntryValue | null) => v === "on" || v === "1" || v === "true";

const txSchema = z.object({
  description: z.string().trim().min(1, "Descreva o lançamento").max(200),
  amount: z.string(),
  occurred_on: isoDate,
  kind: z.enum(["expense", "income", "transfer"]),
  category: z.string().optional(),
  force: z.string().optional(),
  // Repetição (só despesas): "none" (padrão), "monthly" (todo mês até encerrar) ou "installments" (N parcelas).
  repeat: z.enum(["none", "monthly", "installments"]).optional().default("none"),
  installments: z.string().optional(),
  on_card: z.string().optional(),
  // Texto do extrato para casar a conta recorrente; vazio = derivado da descrição.
  match_hint: z.string().trim().max(60, "Texto do extrato muito longo (máx. 60)").optional(),
});

/**
 * FormData: description, amount, occurred_on, kind, category?, force? ("1"),
 * repeat? ("none" | "monthly" | "installments"), installments? (2–360, com repeat=installments),
 * on_card? ("1"/"on": cobrado no cartão — a próxima parcela vem pela fatura, não é criada sozinha),
 * match_hint? (texto do extrato da conta recorrente; padrão = 1ª palavra significativa da descrição).
 * Com repeat ≠ none cria a conta recorrente (vencimento = dia de occurred_on, a partir do mês dele)
 * e o lançamento deste mês já vinculado a ela.
 */
export async function addTransaction(_prev: TxState, formData: FormData): Promise<TxState> {
  const { supabase } = await requireUser();
  const parsed = txSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const amount = parseBRLToCents(parsed.data.amount);
  if (!amount || amount <= 0) return { error: "Valor inválido" };

  const { description, occurred_on, kind, force, repeat } = parsed.data;
  let installmentsTotal: number | null = null;
  if (repeat !== "none") {
    if (kind !== "expense") return { error: "Só despesas podem se repetir." };
    if (repeat === "installments") {
      const n = Number(parsed.data.installments);
      if (!Number.isInteger(n) || n < 2 || n > 360) return { error: "Número de parcelas inválido (2 a 360)." };
      installmentsTotal = n;
    }
  }

  const category =
    parsed.data.category && (CATEGORIES as readonly string[]).includes(parsed.data.category)
      ? parsed.data.category
      : categorize(description);
  // Categoria escolhida pelo usuário: a recategorização automática não mexe.
  const categoryLocked = !!parsed.data.category && category === parsed.data.category;

  if (kind === "expense" && force !== "1") {
    const dup = findLikelyDuplicate(await findCandidates(supabase, occurred_on, amount), {
      occurred_on,
      amount_cents: amount,
      source: "__manual_check__",
    });
    if (dup) {
      return {
        warning: `Já existe "${dup.description}" de ${formatBRL(dup.amount_cents)} em ${dup.occurred_on.split("-").reverse().join("/")}. Salvar mesmo assim?`,
      };
    }
  }

  if (repeat !== "none") return addRepeatingExpense(supabase, {
    description,
    amount,
    occurred_on,
    category,
    installmentsTotal,
    onCard: flag(formData.get("on_card")),
    matchHint: parsed.data.match_hint || null,
  });

  const { error } = await supabase
    .from("transactions")
    .insert({ description, amount_cents: amount, occurred_on, kind, category, source: "manual", category_locked: categoryLocked });
  if (error) return { error: "Não foi possível salvar." };
  if (kind === "expense") {
    // Pode ser o pagamento de uma conta fixa: tenta casar (falha aqui não desfaz o lançamento).
    try {
      await matchRecurringForMonth(supabase, occurred_on.slice(0, 7));
    } catch {
      console.error("[recurring] falha ao casar após lançamento manual");
    }
    // Pode ser a parcela de um empréstimo/carnê: vincula para não contar duas vezes.
    await linkLoanPaymentsSafe(supabase);
  }
  refresh();
  return { ok: "Lançamento salvo." };
}

async function addRepeatingExpense(
  supabase: Supabase,
  p: {
    description: string;
    amount: number;
    occurred_on: string;
    category: string;
    installmentsTotal: number | null;
    onCard: boolean;
    matchHint: string | null;
  },
): Promise<TxState> {
  const month = p.occurred_on.slice(0, 7);
  const def = {
    name: p.description.slice(0, 80),
    amount_cents: p.amount,
    category: p.category,
    due_day: Number(p.occurred_on.slice(8, 10)),
    start_month: `${month}-01`,
    installments_total: p.installmentsTotal,
    auto_create: true,
    on_card: p.onCard,
    // Ajuda a reconhecer o pagamento no banco/extrato (o valor pode variar).
    match_hint: p.matchHint ?? deriveMatchHint(p.description),
  };
  const { data: rec, error: recErr } = await supabase.from("recurring_expenses").insert(def).select("id").single();
  if (recErr || !rec) return { error: "Não foi possível salvar a repetição." };

  const recDef = { id: rec.id as string, ...def };
  const { data: tx, error: txErr } = await supabase
    .from("transactions")
    .insert({
      description: recurringDescription(recDef, month),
      amount_cents: p.amount,
      occurred_on: p.occurred_on,
      kind: "expense",
      category: p.category,
      source: "recurring",
      external_id: recurringExternalId(recDef.id, month),
      direction: "debit",
    })
    .select("id")
    .single();
  if (txErr || !tx) {
    // Compensa: sem o lançamento, a conta recorrente recém-criada é removida.
    await supabase.from("recurring_expenses").delete().eq("id", recDef.id);
    return { error: "Não foi possível salvar." };
  }
  const { error: payErr } = await supabase
    .from("recurring_payments")
    .insert({ recurring_id: recDef.id, month: `${month}-01`, transaction_id: tx.id });
  if (payErr && payErr.code !== "23505") console.error("[recurring] falha ao vincular 1º lançamento", { code: payErr.code });
  refresh();
  return {
    ok: p.installmentsTotal
      ? `Lançamento salvo em ${p.installmentsTotal} parcelas${p.onCard ? " (no cartão)" : ""}.`
      : `Lançamento salvo; repete todo mês até você encerrar${p.onCard ? " (no cartão)" : ""}.`,
  };
}

export async function deleteTransaction(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().parse(formData.get("id"));
  await supabase.from("transactions").delete().eq("id", id);
  refresh();
}

/** FormData: id, category. Trava a categoria (recategorização automática não sobrescreve). */
export async function updateCategory(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().parse(formData.get("id"));
  const category = z.enum(CATEGORIES).parse(formData.get("category"));
  await supabase.from("transactions").update({ category, category_locked: true }).eq("id", id);
  refresh();
}

/**
 * Reaplica as regras de categoria/transferência própria aos lançamentos importados do banco
 * (open_finance/import) cuja categoria não foi editada à mão.
 */
export async function recategorizeAll(): Promise<TxState> {
  const { supabase, user } = await requireUser();
  try {
    const { ownNames } = await readSyncSettings(supabase);
    const changed = await recategorizeImported(supabase, ownNames);
    await supabase.from("user_settings").upsert(
      { user_id: user.id, rules_version: RULES_VERSION, updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    );
    refresh();
    return { ok: changed ? `${changed} lançamento${changed > 1 ? "s" : ""} reclassificado${changed > 1 ? "s" : ""}.` : "Nada para reclassificar." };
  } catch {
    return { error: "Não foi possível reclassificar agora." };
  }
}

/* ------------------------------ Renda ------------------------------ */

/** "YYYY-MM" (input type=month) → "YYYY-MM-01"; vazio → null. */
const optionalMonth = z
  .string()
  .trim()
  .refine((s) => s === "" || /^\d{4}-(0[1-9]|1[0-2])$/.test(s), "Mês inválido")
  .transform((s) => (s ? `${s}-01` : null));

const incomeSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome (ex.: Salário)").max(80, "Nome muito longo"),
    pay_day: z
      .string()
      .trim()
      .refine((s) => s === "" || (/^\d{1,2}$/.test(s) && Number(s) >= 1 && Number(s) <= 31), "Dia de pagamento inválido (1 a 31)")
      .transform((s) => (s ? Number(s) : null)),
    kind: z
      .string()
      .trim()
      .transform((s) => s || "salario")
      .pipe(z.enum(INCOME_KINDS, { error: "Tipo de renda inválido" })),
    start_month: optionalMonth,
    end_month: optionalMonth,
  })
  .refine((d) => !d.start_month || !d.end_month || d.start_month <= d.end_month, {
    message: "O mês final precisa ser igual ou depois do inicial.",
  });

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : "";
};

/**
 * FormData: name, amount, pay_day? (1–31), kind? (salario|extra|beneficio|outro; padrão salario),
 * start_month? / end_month? ("YYYY-MM"), once? ("YYYY-MM": renda só naquele mês — ex.: 13º em dezembro).
 */
function parseIncome(formData: FormData) {
  const once = str(formData, "once").trim();
  const parsed = incomeSchema.safeParse({
    name: str(formData, "name"),
    pay_day: str(formData, "pay_day"),
    kind: str(formData, "kind"),
    start_month: once || str(formData, "start_month"),
    end_month: once || str(formData, "end_month"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message } as const;
  const amount = parseBRLToCents(str(formData, "amount"));
  if (!amount || amount <= 0 || amount > 10_000_000_000) return { error: "Valor inválido" } as const;
  return { data: { ...parsed.data, amount_cents: amount } } as const;
}

export async function addIncomeSource(_prev: TxState, formData: FormData): Promise<TxState> {
  const { supabase } = await requireUser();
  const r = parseIncome(formData);
  if ("error" in r) return { error: r.error };
  const { error } = await supabase.from("income_sources").insert(r.data);
  if (error) return { error: "Não foi possível salvar." };
  refresh();
  return { ok: "Renda salva." };
}

/** FormData: id + os campos de addIncomeSource; active? ("true"/"false"). */
export async function updateIncomeSource(_prev: TxState, formData: FormData): Promise<TxState> {
  const { supabase } = await requireUser();
  const id = z.uuid().safeParse(formData.get("id"));
  if (!id.success) return { error: "Renda inválida" };
  const r = parseIncome(formData);
  if ("error" in r) return { error: r.error };
  const patch: Record<string, unknown> = { ...r.data };
  const active = str(formData, "active");
  if (active === "true" || active === "false") patch.active = active === "true";
  const { data, error } = await supabase.from("income_sources").update(patch).eq("id", id.data).select("id");
  if (error) return { error: "Não foi possível atualizar." };
  if (!data?.length) return { error: "Renda não encontrada." };
  refresh();
  return { ok: "Renda atualizada." };
}

export async function deleteIncomeSource(formData: FormData) {
  const { supabase } = await requireUser();
  const id = z.uuid().parse(formData.get("id"));
  await supabase.from("income_sources").delete().eq("id", id);
  refresh();
}

/* ------------------------------ NFC-e por QR Code ------------------------------ */

export type NfceState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "duplicate"; message: string }
  | { status: "linked"; message: string }
  | { status: "created"; message: string }
  | {
      status: "needs_info";
      message: string;
      raw: string;
      issuerName: string | null;
      suggestedDate: string | null;
      totalCents: number | null;
    };

export async function importNfce(_prev: NfceState, formData: FormData): Promise<NfceState> {
  const { supabase } = await requireUser();
  const raw = String(formData.get("raw") ?? "").trim().slice(0, 2000);
  const key = extractAccessKey(raw);
  if (!key) return { status: "error", message: "Não encontrei uma chave de acesso válida (44 dígitos) nesse QR Code." };
  const info = decodeAccessKey(key);
  if (!info) return { status: "error", message: "Não reconheci o estado (UF) dessa nota. Confira o QR Code." };
  if (info.model !== "65" && info.model !== "55") return { status: "error", message: "Esse código não é de uma NFC-e/NF-e." };

  // 1) Mesma nota já importada? (chave única no banco)
  const { data: existing } = await supabase
    .from("receipts")
    .select("id, issuer_name, total_cents, issued_on")
    .eq("access_key", key)
    .maybeSingle();
  if (existing) {
    return {
      status: "duplicate",
      message: `Essa nota já foi adicionada${existing.issuer_name ? ` (${existing.issuer_name}` : " ("}${existing.total_cents ? `, ${formatBRL(existing.total_cents)}` : ""}). Nada foi duplicado.`,
    };
  }

  // 2) Lê a página da SEFAZ (se for URL oficial) para pegar itens, total e data.
  let parsed: ParsedReceipt | null = null;
  if (isAllowedSefazUrl(raw)) {
    try {
      parsed = parseNfceHtml(await fetchSefazPage(raw));
    } catch {
      parsed = null; // SEFAZ fora do ar ou layout diferente: pedimos os dados ao usuário
    }
  }

  const manualDate = formData.get("date") ? isoDate.safeParse(formData.get("date")) : null;
  const manualTotal = formData.get("total") ? parseBRLToCents(String(formData.get("total"))) : null;
  const occurredOn = parsed?.issuedOn ?? (manualDate?.success ? manualDate.data : null);
  const totalCents = parsed?.totalCents ?? manualTotal;
  const issuerName = parsed?.issuerName ?? (formData.get("issuer") ? String(formData.get("issuer")).slice(0, 120) : null);

  if (!occurredOn || !totalCents) {
    const suggested = `${info.year}-${String(info.month).padStart(2, "0")}-01`;
    return {
      status: "needs_info",
      message: "Não consegui ler a página da SEFAZ. Confirme a data e o valor total da nota.",
      raw,
      issuerName,
      suggestedDate: suggested,
      totalCents: totalCents ?? null,
    };
  }

  // 3) Já existe essa compra vinda do Open Finance/manual? Vincula em vez de duplicar.
  //    Só casa com transações que ainda não têm nota vinculada (1 nota ↔ 1 transação).
  let candidates: TxLike[];
  try {
    candidates = await findCandidates(supabase, occurredOn, totalCents, { excludeWithReceipt: true });
  } catch {
    return { status: "error", message: "Não foi possível verificar duplicidade. Tente de novo." };
  }
  const dup = findLikelyDuplicate(candidates, {
    occurred_on: occurredOn,
    amount_cents: totalCents,
    source: "nfce",
  });

  let transactionId: string;
  if (dup) {
    transactionId = dup.id;
  } else {
    const description = issuerName ?? `NFC-e ${info.number} (${info.uf})`;
    const { data: tx, error } = await supabase
      .from("transactions")
      .insert({
        description,
        amount_cents: totalCents,
        occurred_on: occurredOn,
        kind: "expense",
        category: categorize(description),
        source: "nfce",
        external_id: key,
        merchant_cnpj: parsed?.issuerCnpj ?? info.cnpj,
      })
      .select("id")
      .single();
    if (error || !tx) {
      if (error?.code === "23505") return { status: "duplicate", message: "Essa nota já foi adicionada. Nada foi duplicado." };
      return { status: "error", message: "Não foi possível salvar a nota." };
    }
    transactionId = tx.id;
  }

  const { data: receipt, error: rErr } = await supabase
    .from("receipts")
    .insert({
      access_key: key,
      issuer_name: issuerName,
      issuer_cnpj: parsed?.issuerCnpj ?? info.cnpj,
      issued_on: occurredOn,
      total_cents: totalCents,
      url: isAllowedSefazUrl(raw) ? raw : null,
      transaction_id: transactionId,
    })
    .select("id")
    .single();
  if (rErr || !receipt) {
    if (!dup) await supabase.from("transactions").delete().eq("id", transactionId);
    if (rErr?.code === "23505") {
      // receipts_transaction_uniq: outra nota acabou de ser vinculada à mesma transação (corrida).
      if (rErr.message?.includes("receipts_transaction_uniq")) {
        return { status: "error", message: "Essa compra acabou de receber outra nota. Tente de novo." };
      }
      return { status: "duplicate", message: "Essa nota já foi adicionada. Nada foi duplicado." };
    }
    return { status: "error", message: "Não foi possível salvar a nota." };
  }

  const items = parsed?.items.slice(0, 500) ?? [];
  let itemsSaved = 0;
  let itemsFailed = false;
  if (items.length) {
    const { error: iErr } = await supabase.from("receipt_items").insert(
      items.map((i) => ({
        receipt_id: receipt.id,
        description: i.description.slice(0, 200),
        quantity: i.quantity,
        unit: i.unit,
        unit_price_cents: i.unitPriceCents,
        total_cents: i.totalCents,
      })),
    );
    if (iErr) {
      itemsFailed = true;
      console.error("[nfce] falha ao salvar itens", { code: iErr.code });
    } else {
      itemsSaved = items.length;
    }
  }

  refresh();
  const itens = itemsFailed
    ? " (mas não consegui salvar os itens da nota)"
    : itemsSaved
      ? ` com ${itemsSaved} itens`
      : "";
  if (dup) {
    return {
      status: "linked",
      message: `Essa compra já estava lançada ("${dup.description}", ${formatBRL(dup.amount_cents)}). Não dupliquei — só vinculei a nota${itens}.`,
    };
  }
  return { status: "created", message: `Nota adicionada: ${issuerName ?? "compra"} — ${formatBRL(totalCents)}${itens}.` };
}

/* ------------------------------ Open Finance (Meu Pluggy) ------------------------------ */

export type SyncState = { ok?: string; error?: string };

/** Botão "Sincronizar agora". Mesmo código da sincronização automática (`@/lib/sync`). */
export async function syncOpenFinance(): Promise<SyncState> {
  const { supabase, user } = await requireUser();
  if (!isPluggyConfigured()) return { error: "Configure PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET no servidor." };
  // requireUser também aplica ALLOWED_EMAILS (fail closed): só o usuário sincroniza.
  if (!(await readSyncSettings(supabase)).openFinanceEnabled) {
    return { error: "Open Finance está desligado. Ligue em Bancos e saldo para sincronizar." };
  }
  if (!(await claimManualSync(supabase, user.id))) {
    return { error: "Já existe uma sincronização em andamento. Aguarde um pouco e tente de novo." };
  }
  const result = await runOpenFinanceSync(supabase, user.id);
  refresh();
  return result.ok ? { ok: result.message } : { error: result.message };
}
