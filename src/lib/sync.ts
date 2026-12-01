import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pickAutoPrimary, shouldClearOverride, type AccountType } from "./accounts";
import { cleanOwnNames, planRecategorize, RULES_VERSION, type StoredTx } from "./classify";
import { deriveCardCycle, planCardCycleUpdate, type StoredCycle } from "./card-cycle";
import { dateWindow } from "./dedupe";
import type { IncomeSource } from "./income";
import {
  planAccountBackfill,
  planOpenFinanceImport,
  planPlaceholderReplacements,
  planRecurringMovesToCard,
  toLocalDate,
} from "./open-finance";
import {
  mapPluggyAccount,
  pluggyErrorLogFields,
  syncFailureMessage,
  type BankAccountRow,
  type PluggyAccount,
  type PluggyBill,
  type PluggyItemInfo,
} from "./pluggy-api";
import { linkLoanPaymentsSafe, syncPluggyLoans } from "./loan-sync";
import { fetchPluggyData, isPluggyConfigured, normalizeItemIds } from "./pluggy";
import { todayInAppTimezone } from "./planner";
import {
  assignExistingPayments,
  matchRecurring,
  paymentWindow,
  type PaymentCandidateTx,
  type RecurringForMatch,
  type TxForMatch,
} from "./recurring-match";
import {
  addMonthsYm,
  isRecurringValidInMonth,
  MATERIALIZE_MONTHS_BACK,
  paymentKey,
  planMaterialize,
  type RecurringDef,
} from "./recurring-plan";
import type { CrossSourceTx } from "./statement/plan";
import { fetchAllRows } from "./supabase/paginate";
import { formatSyncStatus, staleBefore, SYNC_LOCK_TTL_MS } from "./sync-policy";

/**
 * Sincronização Open Finance compartilhada entre o botão "Sincronizar agora" (server action) e a
 * sincronização automática ao abrir o app (`auto-sync.ts`). Não chama revalidatePath: quem chama decide.
 * Sempre usa o client do usuário (RLS) — nunca service_role.
 *
 * Princípio MANUAL-FIRST: lançamentos do usuário (manual, nota, extrato importado) vencem o Open Finance;
 * lançamentos GERADOS por conta recorrente são trocados pelo débito real do banco. Nunca conta duas vezes.
 */

export type Db = SupabaseClient;

export interface SyncResult {
  ok: boolean;
  message: string;
}

/** Fontes que vencem o Open Finance no casamento entre fontes (tudo menos open_finance e recurring). */
const CROSS_SOURCE_SOURCES = ["manual", "nfce", "import"];

/** Janela de transações pedida ao Pluggy. */
export const SYNC_WINDOW_DAYS = 90;

/* --------------------------- user_settings / trava --------------------------- */

async function ensureSettingsRow(supabase: Db, userId: string) {
  // INSERT ... ON CONFLICT DO NOTHING: garante a linha para o UPDATE condicional abaixo.
  await supabase.from("user_settings").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true });
}

export interface SyncSettings {
  ownNames: string[];
  rulesVersion: number;
  openFinanceEnabled: boolean;
}

/** Lê as preferências usadas pela sincronização (defaults seguros se a linha/colunas não existirem). */
export async function readSyncSettings(supabase: Db): Promise<SyncSettings> {
  const { data, error } = await supabase
    .from("user_settings")
    .select("own_names, rules_version, open_finance_enabled")
    .maybeSingle();
  if (error || !data) return { ownNames: [], rulesVersion: 0, openFinanceEnabled: true };
  return {
    ownNames: Array.isArray(data.own_names) ? (data.own_names as string[]) : [],
    rulesVersion: Number(data.rules_version ?? 0),
    openFinanceEnabled: data.open_finance_enabled !== false,
  };
}

/**
 * Reivindica a sincronização automática de forma atômica: só UMA requisição consegue mudar
 * last_sync_at quando ele é nulo ou mais velho que 6 h (o UPDATE reavalia o WHERE após o lock da linha).
 */
export async function claimAutoSync(supabase: Db, userId: string, now = new Date()): Promise<boolean> {
  await ensureSettingsRow(supabase, userId);
  const nowIso = now.toISOString();
  const { data, error } = await supabase
    .from("user_settings")
    .update({ last_sync_at: nowIso, last_sync_status: formatSyncStatus("running"), updated_at: nowIso })
    .eq("user_id", userId)
    .eq("open_finance_enabled", true)
    .or(`last_sync_at.is.null,last_sync_at.lt."${staleBefore(now)}"`)
    .select("user_id");
  return !error && (data?.length ?? 0) > 0;
}

/**
 * Trava curta para a sincronização manual: recusa se outra estiver "running" há menos de 5 min
 * (passado isso, considera a anterior morta por timeout).
 */
export async function claimManualSync(supabase: Db, userId: string, now = new Date()): Promise<boolean> {
  await ensureSettingsRow(supabase, userId);
  const nowIso = now.toISOString();
  const { data, error } = await supabase
    .from("user_settings")
    .update({ last_sync_at: nowIso, last_sync_status: formatSyncStatus("running"), updated_at: nowIso })
    .eq("user_id", userId)
    .or(
      `last_sync_status.is.null,last_sync_status.neq.running,last_sync_at.is.null,last_sync_at.lt."${staleBefore(now, SYNC_LOCK_TTL_MS)}"`,
    )
    .select("user_id");
  return !error && (data?.length ?? 0) > 0;
}

async function finishSync(supabase: Db, userId: string, result: SyncResult) {
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("user_settings")
    .update({
      last_sync_at: nowIso,
      last_sync_status: formatSyncStatus(result.ok ? "ok" : "error", result.message),
      updated_at: nowIso,
    })
    .eq("user_id", userId);
  if (error) console.error("[sync] falha ao gravar status", { code: error.code });
}

/* --------------------------- renda cadastrada --------------------------- */

/** Fontes de renda (todas; vigência/ativa é checada por quem usa). Falha → [] (só perde o reconhecimento de salário). */
export async function readIncomeSources(supabase: Db): Promise<IncomeSource[]> {
  const { data, error } = await supabase
    .from("income_sources")
    .select("amount_cents, active, pay_day, kind, start_month, end_month");
  if (error) {
    console.error("[sync] falha ao ler renda cadastrada", { code: error.code });
    return [];
  }
  return (data ?? []).map((r) => ({
    amount_cents: Number(r.amount_cents),
    active: r.active !== false,
    pay_day: r.pay_day == null ? null : Number(r.pay_day),
    kind: r.kind,
    start_month: r.start_month,
    end_month: r.end_month,
  }));
}

/** Dias de pagamento de salário/benefício ativos (para o dia padrão de pagar a fatura). */
export function salaryPayDays(sources: readonly IncomeSource[]): number[] {
  return [
    ...new Set(
      sources
        .filter((s) => s.active !== false && s.pay_day && (!s.kind || s.kind === "salario" || s.kind === "beneficio"))
        .map((s) => Number(s.pay_day)),
    ),
  ];
}

/* --------------------------- contas fixas --------------------------- */

const RECURRING_COLUMNS =
  "id, name, amount_cents, category, due_day, match_hint, active, auto_create, on_card, start_month, end_month, installments_total";

interface RecurringDbRow extends RecurringDef {
  match_hint: string | null;
}

async function readActiveRecurring(supabase: Db): Promise<RecurringDbRow[]> {
  const { data, error } = await supabase.from("recurring_expenses").select(RECURRING_COLUMNS).eq("active", true);
  if (error) throw new Error("Falha ao ler contas fixas");
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    amount_cents: Number(r.amount_cents),
    category: r.category,
    due_day: Number(r.due_day),
    match_hint: r.match_hint,
    active: r.active,
    auto_create: r.auto_create,
    on_card: r.on_card,
    start_month: r.start_month,
    end_month: r.end_month,
    installments_total: r.installments_total == null ? null : Number(r.installments_total),
  }));
}

function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  return { start: `${month}-01`, end: `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}` };
}

/**
 * Casa as contas fixas válidas no mês, ainda não pagas, com despesas do mês e grava em recurring_payments.
 * Devolve quantas foram marcadas como pagas. Conflitos de unicidade (corrida) são ignorados.
 */
export async function matchRecurringForMonth(supabase: Db, month: string): Promise<number> {
  const { start: monthStart, end: monthEnd } = monthBounds(month);
  const [recurring, paidRes] = await Promise.all([
    readActiveRecurring(supabase),
    supabase.from("recurring_payments").select("recurring_id").eq("month", monthStart),
  ]);
  if (paidRes.error) throw new Error("Falha ao ler contas fixas");
  const paid = new Set((paidRes.data ?? []).map((p) => p.recurring_id as string));
  const unpaid: RecurringForMatch[] = recurring
    .filter((r) => !paid.has(r.id) && isRecurringValidInMonth(r, month))
    .map((r) => ({ id: r.id, amount_cents: r.amount_cents, category: r.category, due_day: r.due_day, match_hint: r.match_hint }));
  if (!unpaid.length) return 0;

  const [txs, linked] = await Promise.all([
    fetchAllRows<TxForMatch>((a, b) =>
      supabase
        .from("transactions")
        .select("id, occurred_on, description, amount_cents, kind, category")
        .eq("kind", "expense")
        .gte("occurred_on", monthStart)
        .lte("occurred_on", monthEnd)
        .order("id")
        .range(a, b),
    ),
    fetchAllRows<{ transaction_id: string }>((a, b) =>
      supabase.from("recurring_payments").select("transaction_id").not("transaction_id", "is", null).order("id").range(a, b),
    ),
  ]);

  const matches = matchRecurring({
    month,
    recurring: unpaid,
    transactions: txs.map((t) => ({ ...t, amount_cents: Number(t.amount_cents) })),
    linkedTransactionIds: new Set(linked.map((l) => l.transaction_id)),
  });

  let saved = 0;
  for (const mt of matches) {
    const { error } = await supabase
      .from("recurring_payments")
      .insert({ recurring_id: mt.recurring_id, month: monthStart, transaction_id: mt.transaction_id });
    if (!error) saved++;
    else if (error.code !== "23505") console.error("[recurring] falha ao gravar pagamento", { code: error.code });
  }
  return saved;
}

export interface MaterializeResult {
  matched: number;
  created: number;
}

const readLinkedTransactionIds = async (supabase: Db) =>
  new Set(
    (
      await fetchAllRows<{ transaction_id: string }>((a, b) =>
        supabase.from("recurring_payments").select("transaction_id").not("transaction_id", "is", null).order("id").range(a, b),
      )
    ).map((l) => l.transaction_id),
  );

/**
 * Para o mês de `today` e até MATERIALIZE_MONTHS_BACK meses antes (contas que venceram com o app fechado):
 * 1) casa contas fixas com transações existentes (regra estrita: match_hint ou categoria + dia);
 * 2) para as que venceram, seguem sem linha em recurring_payments (paga, vinculada ou dispensada), têm
 *    auto_create e não são do cartão: procura uma despesa já lançada de QUALQUER fonte que seja o
 *    pagamento (`assignExistingPayments`: janela do vencimento, tolerância de valor, não vinculada) e
 *    vincula; só se não houver, cria o lançamento (source 'recurring') e registra o pagamento.
 * Idempotente: external_id "rec:<id>:<YYYY-MM>" é único por usuário e recurring_payments é único por
 * (conta, mês) e por transação.
 */
export async function materializeRecurring(supabase: Db, today: string = todayInAppTimezone()): Promise<MaterializeResult> {
  const current = today.slice(0, 7);
  const months = Array.from({ length: MATERIALIZE_MONTHS_BACK + 1 }, (_, i) => addMonthsYm(current, i - MATERIALIZE_MONTHS_BACK));
  let matched = 0;
  for (const m of months) {
    try {
      matched += await matchRecurringForMonth(supabase, m);
    } catch {
      console.error("[recurring] falha ao casar contas fixas");
    }
  }

  const [recurring, paidRows] = await Promise.all([
    readActiveRecurring(supabase),
    fetchAllRows<{ recurring_id: string; month: string }>((a, b) =>
      supabase
        .from("recurring_payments")
        .select("recurring_id, month")
        .gte("month", `${months[0]}-01`)
        .order("id")
        .range(a, b),
    ),
  ]);
  const planned = planMaterialize({
    today,
    recurring,
    paidKeys: new Set(paidRows.map((p) => paymentKey(p.recurring_id, p.month))),
    monthsBack: MATERIALIZE_MONTHS_BACK,
  });
  if (!planned.length) return { matched, created: 0 };

  // Antes de criar: a conta pode já ter sido paga por um lançamento de outra fonte (nota, manual,
  // extrato, banco) com valor/categoria um pouco diferentes do cadastro.
  const windows = planned.map((p) => paymentWindow(p.occurred_on));
  const from = windows.map((w) => w.from).sort()[0];
  const to = windows.map((w) => w.to).sort()[windows.length - 1];
  const [candidates, linkedIds] = await Promise.all([
    fetchAllRows<PaymentCandidateTx>((a, b) =>
      supabase
        .from("transactions")
        .select("id, occurred_on, amount_cents, kind, description, direction")
        .eq("kind", "expense")
        .gte("occurred_on", from)
        .lte("occurred_on", to)
        .order("id")
        .range(a, b),
    ),
    readLinkedTransactionIds(supabase),
  ]);
  const { links, create } = assignExistingPayments({
    planned,
    transactions: candidates.map((t) => ({ ...t, amount_cents: Number(t.amount_cents) })),
    linkedTransactionIds: linkedIds,
    hints: new Map(recurring.map((r) => [r.id, r.match_hint])),
  });
  for (const l of links) {
    const { error } = await supabase.from("recurring_payments").insert(l);
    if (!error) matched++;
    else if (error.code !== "23505") console.error("[recurring] falha ao vincular pagamento", { code: error.code });
  }

  let created = 0;
  for (const p of create) {
    const { recurring_id, month: payMonth, ...tx } = p;
    const { data: ins, error } = await supabase
      .from("transactions")
      .upsert({ ...tx, direction: "debit" }, { onConflict: "user_id,source,external_id", ignoreDuplicates: true })
      .select("id");
    if (error) {
      console.error("[recurring] falha ao criar lançamento", { code: error.code });
      continue;
    }
    let txId: string | undefined = ins?.[0]?.id;
    if (!txId) {
      // Já existia (queda entre criar o lançamento e registrar o pagamento): reaproveita a mesma linha.
      const { data: existing } = await supabase
        .from("transactions")
        .select("id")
        .eq("source", "recurring")
        .eq("external_id", tx.external_id)
        .maybeSingle();
      txId = existing?.id;
    }
    if (!txId) continue;
    const { error: payErr } = await supabase
      .from("recurring_payments")
      .insert({ recurring_id, month: payMonth, transaction_id: txId });
    if (!payErr) created++;
    else if (payErr.code !== "23505") console.error("[recurring] falha ao registrar pagamento", { code: payErr.code });
  }
  return { matched, created };
}

/** "rec:<recurring_id>:<YYYY-MM>" → partes (null se não for desse formato). */
function parseRecurringExternalId(externalId: string | null): { recurringId: string; month: string } | null {
  const m = externalId?.match(/^rec:([0-9a-f-]{36}):(\d{4}-\d{2})$/i);
  return m ? { recurringId: m[1], month: `${m[2]}-01` } : null;
}

/**
 * Troca lançamentos gerados por conta recorrente (source 'recurring') pelo débito real do banco/extrato
 * (open_finance/import) que os paga: o valor real vence a estimativa e a despesa conta uma vez só.
 * `from`/`to`: datas dos débitos do banco a considerar (`to` opcional = sem limite).
 * Para cada par: (1) o pagamento da conta passa a apontar para o débito do banco; (2) o recorrente é
 * apagado. O débito já está gravado antes, então não há momento em que a despesa some. Idempotente e
 * convergente: se cair no meio, a próxima rodada acha o mesmo par (o recorrente ainda existe e o débito
 * continua sem vínculo) ou nada (já trocado). Devolve quantos foram trocados.
 */
export async function replaceRecurringPlaceholders(supabase: Db, range: { from: string; to?: string }): Promise<number> {
  // Débito em [vencimento − 10, vencimento + 5] (ou exato a ±3 dias) ⇒ recorrente em [débito − 5, débito + 10].
  const phFrom = dateWindow(range.from, 5).from;
  const phTo = range.to ? dateWindow(range.to, 10).to : null;
  const [placeholders, bank, linkedIds] = await Promise.all([
    fetchAllRows<{ id: string; occurred_on: string; amount_cents: number; external_id: string | null }>((a, b) => {
      let q = supabase
        .from("transactions")
        .select("id, occurred_on, amount_cents, external_id")
        .eq("source", "recurring")
        .gte("occurred_on", phFrom);
      if (phTo) q = q.lte("occurred_on", phTo);
      return q.order("id").range(a, b);
    }),
    fetchAllRows<{
      id: string;
      occurred_on: string;
      amount_cents: number;
      description: string;
      direction: string | null;
      account_external_id: string | null;
    }>(
      (a, b) => {
        let q = supabase
          .from("transactions")
          .select("id, occurred_on, amount_cents, description, direction, account_external_id")
          .in("source", ["open_finance", "import"])
          .eq("kind", "expense")
          .gte("occurred_on", range.from);
        if (range.to) q = q.lte("occurred_on", range.to);
        return q.order("id").range(a, b);
      },
    ),
    readLinkedTransactionIds(supabase),
  ]);
  if (!placeholders.length || !bank.length) return 0;

  const { data: recs, error: recErr } = await supabase.from("recurring_expenses").select("id, match_hint");
  if (recErr) throw new Error("Falha ao ler contas fixas");
  const hints = new Map((recs ?? []).map((r) => [r.id as string, r.match_hint as string | null]));
  const refs = new Map(placeholders.map((p) => [p.id, parseRecurringExternalId(p.external_id)]));
  const pairs = planPlaceholderReplacements(
    placeholders.map((p) => ({
      id: p.id,
      occurred_on: p.occurred_on,
      amount_cents: Number(p.amount_cents),
      match_hint: hints.get(refs.get(p.id)?.recurringId ?? "") ?? null,
    })),
    bank.filter((t) => t.direction !== "credit").map((t) => ({ ...t, amount_cents: Number(t.amount_cents) })),
    linkedIds,
  );

  let replaced = 0;
  const done: typeof pairs = [];
  for (const { placeholder_id, transaction_id } of pairs) {
    // 1) Religa o pagamento ao débito real (unique em transaction_id barra corrida com outro vínculo).
    const { data: moved, error: moveErr } = await supabase
      .from("recurring_payments")
      .update({ transaction_id })
      .eq("transaction_id", placeholder_id)
      .select("id");
    if (moveErr) {
      if (moveErr.code !== "23505") console.error("[recurring] falha ao religar pagamento", { code: moveErr.code });
      continue;
    }
    if (!moved?.length) {
      // Recorrente sem pagamento registrado (queda entre criar e registrar): registra com o débito real.
      const ref = refs.get(placeholder_id);
      if (ref) {
        const { error: insErr } = await supabase
          .from("recurring_payments")
          .insert({ recurring_id: ref.recurringId, month: ref.month, transaction_id });
        if (insErr && insErr.code !== "23505") {
          console.error("[recurring] falha ao registrar pagamento", { code: insErr.code });
          continue;
        }
      }
    }
    // 2) Remove o lançamento estimado (só se ainda for um recorrente).
    const { error: delErr } = await supabase.from("transactions").delete().eq("id", placeholder_id).eq("source", "recurring");
    if (delErr) {
      console.error("[recurring] falha ao remover lançamento recorrente", { code: delErr.code });
      continue;
    }
    replaced++;
    done.push({ placeholder_id, transaction_id });
  }
  if (done.length) await moveRecurringToCard(supabase, done, bank, refs, hints);
  return replaced;
}

/**
 * Conta fixa paga por um débito de cartão (conta CREDIT): passa a ser "no cartão" e para de gerar
 * lançamento (os próximos meses esperam a compra do cartão). Falha aqui não desfaz a troca.
 */
async function moveRecurringToCard(
  supabase: Db,
  pairs: Parameters<typeof planRecurringMovesToCard>[0],
  bank: Parameters<typeof planRecurringMovesToCard>[1],
  refs: ReadonlyMap<string, { recurringId: string } | null>,
  hints: ReadonlyMap<string, string | null>,
) {
  const { data: cards, error } = await supabase.from("bank_accounts").select("external_id").eq("type", "CREDIT");
  if (error || !cards?.length) return;
  const placeholderRecurring = new Map<string, string>();
  for (const [ph, ref] of refs) if (ref) placeholderRecurring.set(ph, ref.recurringId);
  const moves = planRecurringMovesToCard(
    pairs,
    bank,
    placeholderRecurring,
    hints,
    new Set(cards.map((c) => c.external_id as string)),
  );
  for (const { recurring_id, patch } of moves) {
    const { match_hint, ...flags } = patch;
    const { error: upErr } = await supabase.from("recurring_expenses").update(flags).eq("id", recurring_id);
    if (upErr) console.error("[recurring] falha ao mover conta fixa para o cartão", { code: upErr.code });
    // match_hint só entra se ainda estiver vazio (não sobrescreve o que o usuário digitou nesse meio-tempo).
    if (match_hint) {
      const { error: hintErr } = await supabase
        .from("recurring_expenses")
        .update({ match_hint })
        .eq("id", recurring_id)
        .is("match_hint", null);
      if (hintErr) console.error("[recurring] falha ao gravar texto do extrato", { code: hintErr.code });
    }
  }
}

/* --------------------------- Recategorização --------------------------- */

const UPDATE_CHUNK = 200;

/**
 * Reaplica as regras (categoria, transferência própria, kind) aos lançamentos importados
 * (open_finance/import) que o usuário não travou. Devolve quantos mudaram.
 */
export async function recategorizeImported(
  supabase: Db,
  ownNames: readonly string[],
  incomeSources?: readonly IncomeSource[],
): Promise<number> {
  const [rows, accountsRes, sources] = await Promise.all([
    fetchAllRows<StoredTx>((a, b) =>
      supabase
        .from("transactions")
        .select("id, description, kind, category, direction, account_external_id, occurred_on, amount_cents")
        .in("source", ["open_finance", "import"])
        .eq("category_locked", false)
        .order("id")
        .range(a, b),
    ),
    supabase.from("bank_accounts").select("external_id, type"),
    incomeSources ? Promise.resolve(incomeSources) : readIncomeSources(supabase),
  ]);
  const types = new Map<string, AccountType>(
    (accountsRes.data ?? []).map((a) => [a.external_id as string, a.type as AccountType]),
  );
  const updates = planRecategorize(rows, ownNames, types, sources);

  // Agrupa por (kind, category, direction) para poucos UPDATEs.
  const groups = new Map<string, { patch: Omit<(typeof updates)[number], "id">; ids: string[] }>();
  for (const u of updates) {
    const key = `${u.kind}|${u.category}|${u.direction}`;
    const g = groups.get(key) ?? { patch: { kind: u.kind, category: u.category, direction: u.direction }, ids: [] };
    g.ids.push(u.id);
    groups.set(key, g);
  }
  let changed = 0;
  for (const { patch, ids } of groups.values()) {
    for (let i = 0; i < ids.length; i += UPDATE_CHUNK) {
      const chunk = ids.slice(i, i + UPDATE_CHUNK);
      const { data, error } = await supabase
        .from("transactions")
        .update(patch)
        .in("id", chunk)
        .eq("category_locked", false)
        .select("id");
      if (error) throw new Error("Falha ao recategorizar");
      // Só o que o UPDATE realmente mudou (linha travada/apagada no meio do caminho não conta).
      changed += data?.length ?? 0;
    }
  }
  return changed;
}

/* --------------------------- Open Finance --------------------------- */

/**
 * Importa transações e saldos do Pluggy, atualiza a saúde dos items, reclassifica se as regras
 * mudaram, gera/casa as contas recorrentes do mês e grava o status em user_settings.
 * Pressupõe que o chamador já reivindicou a sincronização (claimAutoSync/claimManualSync).
 */
export async function runOpenFinanceSync(supabase: Db, userId: string): Promise<SyncResult> {
  const result = await doSync(supabase, userId);
  await finishSync(supabase, userId, result);
  return result;
}

async function doSync(supabase: Db, userId: string): Promise<SyncResult> {
  if (!isPluggyConfigured()) {
    return { ok: false, message: "Configure PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET no servidor." };
  }
  const settings = await readSyncSettings(supabase);
  if (!settings.openFinanceEnabled) return { ok: false, message: "Open Finance desligado nas configurações." };

  // Só os items do próprio usuário (RLS + filtro explícito): não existe mais lista global por env.
  const { data: dbItems, error: itemsErr } = await supabase
    .from("pluggy_items")
    .select("item_id, label, institution")
    .eq("user_id", userId);
  if (itemsErr) console.error("[sync] falha ao ler pluggy_items", { code: itemsErr.code });
  const itemIds = normalizeItemIds((dbItems ?? []).map((i) => i.item_id as string));
  if (!itemIds.length) return { ok: false, message: "Nenhum banco conectado. Cadastre o ID do item do Meu Pluggy." };
  const itemLabels = new Map(
    (dbItems ?? []).map((i) => [String(i.item_id).toLowerCase(), (i.label as string | null) ?? (i.institution as string | null)]),
  );

  const from = toLocalDate(new Date(Date.now() - SYNC_WINDOW_DAYS * 86_400_000))!;
  let data;
  try {
    data = await fetchPluggyData(from, itemIds);
  } catch (e) {
    // Log só com status/código; ao usuário (e em last_sync_status), o nome do banco — nunca UUID ou texto do Pluggy.
    console.error("[sync] Pluggy falhou", pluggyErrorLogFields(e));
    return { ok: false, message: syncFailureMessage(e, itemLabels) };
  }

  // Nomes do titular: soma o que veio do Identity aos já cadastrados (nunca remove os do usuário).
  const ownNames = cleanOwnNames([...settings.ownNames, ...data.identityNames]);
  const namesChanged = ownNames.length !== settings.ownNames.length;
  if (namesChanged) {
    const { error } = await supabase.from("user_settings").update({ own_names: ownNames }).eq("user_id", userId);
    if (error) console.error("[sync] falha ao gravar nomes do titular", { code: error.code });
  }

  const incomeSources = await readIncomeSources(supabase);

  const accountTypes = new Map<string, AccountType>();
  for (const a of data.accounts) {
    accountTypes.set(a.id, a.type === "BANK" || a.type === "CREDIT" ? a.type : "OTHER");
  }

  // Janela um pouco maior que a do Pluggy: o casamento entre fontes aceita ±3 dias.
  const since = dateWindow(from, 5).from;
  let crossSource: CrossSourceTx[];
  let knownIds: Set<string>;
  let knownRows: { external_id: string | null; account_external_id: string | null }[] = [];
  try {
    // Candidatos ao casamento entre fontes: TUDO que o usuário lançou ou importou (manual, nota, extrato),
    // de qualquer tipo (despesas, créditos como salário, transferências), na janela inteira (paginado).
    // Os gerados por conta recorrente ficam de fora: o débito do banco os substitui logo abaixo.
    crossSource = (
      await fetchAllRows<CrossSourceTx>((a, b) =>
        supabase
          .from("transactions")
          .select("id, occurred_on, amount_cents, kind, source, direction, description")
          .in("source", CROSS_SOURCE_SOURCES)
          .gte("occurred_on", since)
          .order("id")
          .range(a, b),
      )
    ).map((t) => ({ ...t, amount_cents: Number(t.amount_cents) }));
    // ...e os ids Pluggy já importados (consulta leve; a unique constraint é a garantia final).
    const known = await fetchAllRows<{ external_id: string | null; account_external_id: string | null }>((a, b) =>
      supabase
        .from("transactions")
        .select("external_id, account_external_id")
        .eq("source", "open_finance")
        .gte("occurred_on", since)
        .order("id")
        .range(a, b),
    );
    knownIds = new Set(known.map((r) => r.external_id).filter((id): id is string => !!id));
    knownRows = known;
  } catch {
    return { ok: false, message: "Erro ao ler transações existentes." };
  }

  const { rows, skippedDup, skippedPending } = planOpenFinanceImport(data.transactions, crossSource, knownIds, {
    ownNames,
    accountTypes,
    incomeSources,
  });

  let inserted = 0;
  if (rows.length) {
    // ignoreDuplicates => ON CONFLICT DO NOTHING; .select('id') devolve só as linhas realmente inseridas.
    const { data: ins, error } = await supabase
      .from("transactions")
      .upsert(rows, { onConflict: "user_id,source,external_id", ignoreDuplicates: true })
      .select("id");
    if (error) return { ok: false, message: "Erro ao salvar transações." };
    inserted = ins?.length ?? 0;
  }

  // Conta de origem nas linhas antigas que ficaram sem ela (o Pluggy trouxe o accountId desta vez).
  await backfillAccountIds(supabase, planAccountBackfill(knownRows, data.transactions));

  // Débito real do banco que paga um lançamento recorrente: entra no lugar dele (inclusive os de rodadas
  // anteriores que tenham ficado pela metade).
  let replaced = 0;
  try {
    replaced = await replaceRecurringPlaceholders(supabase, { from: since });
  } catch {
    console.error("[sync] falha ao trocar lançamentos recorrentes");
  }

  await saveItemHealth(supabase, userId, data.items);

  // Saldos: conta corrente e cartão (fatura em aberto + limite).
  const itemInfo = new Map(data.items.map((i) => [i.id, i]));
  const accountsOk = await upsertAccounts(
    supabase,
    userId,
    data.accounts.map((a) => ({
      row: mapPluggyAccount(a, a.itemId ? (itemInfo.get(a.itemId.toLowerCase())?.institution ?? null) : null),
      itemUpdatedAt: a.itemId ? (itemInfo.get(a.itemId.toLowerCase())?.lastUpdatedAt ?? null) : null,
    })),
  );

  // Ciclo dos cartões (fechamento/vencimento/dia de pagar), sem sobrescrever o que o usuário travou.
  if (accountsOk) await updateCardCycles(supabase, data.accounts, data.bills, salaryPayDays(incomeSources));

  // Regras mudaram (ou nomes do titular novos): reclassifica os importados não travados.
  let recategorized = 0;
  if (settings.rulesVersion < RULES_VERSION || namesChanged) {
    try {
      recategorized = await recategorizeImported(supabase, ownNames, incomeSources);
      await supabase.from("user_settings").update({ rules_version: RULES_VERSION }).eq("user_id", userId);
    } catch {
      console.error("[sync] falha ao recategorizar");
    }
  }

  // Contas fixas: casa com o que entrou e gera os lançamentos recorrentes vencidos.
  let rec: MaterializeResult = { matched: 0, created: 0 };
  try {
    rec = await materializeRecurring(supabase);
  } catch {
    console.error("[sync] falha ao processar contas fixas");
  }

  // Empréstimos do Open Finance (GET /loans) e vínculo das parcelas pagas com os lançamentos.
  let loansSaved = 0;
  try {
    const institutions = new Map(data.items.map((i) => [i.id.toLowerCase(), i.institution ?? itemLabels.get(i.id.toLowerCase()) ?? null]));
    loansSaved = await syncPluggyLoans(supabase, userId, data.loans ?? [], institutions);
  } catch {
    console.error("[sync] falha ao gravar empréstimos");
  }
  const loanLinks = await linkLoanPaymentsSafe(supabase);

  const failedItems = data.items.filter((i) => i.error).length;
  const plural = (n: number, s: string, p: string) => (n === 1 ? s : p);
  const extras = [
    skippedDup ? `${skippedDup} ignoradas por já existirem (lançadas por você)` : "",
    skippedPending ? `${skippedPending} pendentes (entram quando forem lançadas)` : "",
    replaced ? `${replaced} ${plural(replaced, "conta recorrente trocada pelo valor real do banco", "contas recorrentes trocadas pelo valor real do banco")}` : "",
    rec.matched ? `${rec.matched} ${plural(rec.matched, "conta fixa marcada como paga", "contas fixas marcadas como pagas")}` : "",
    rec.created ? `${rec.created} ${plural(rec.created, "lançamento recorrente criado", "lançamentos recorrentes criados")}` : "",
    loansSaved ? `${loansSaved} ${plural(loansSaved, "empréstimo atualizado", "empréstimos atualizados")}` : "",
    loanLinks ? `${loanLinks} ${plural(loanLinks, "parcela de empréstimo vinculada", "parcelas de empréstimo vinculadas")}` : "",
    recategorized ? `${recategorized} ${plural(recategorized, "lançamento reclassificado", "lançamentos reclassificados")}` : "",
    accountsOk ? "" : "saldos das contas não atualizados",
    failedItems ? `${failedItems} ${plural(failedItems, "banco com erro", "bancos com erro")}` : "",
  ].filter(Boolean);
  return { ok: true, message: `${inserted} novas transações importadas${extras.length ? `, ${extras.join(", ")}` : ""}.` };
}

/** Preenche account_external_id das linhas OF antigas sem conta (nunca troca uma conta já gravada). */
async function backfillAccountIds(supabase: Db, plan: Map<string, string[]>) {
  for (const [accountId, ids] of plan) {
    for (let i = 0; i < ids.length; i += UPDATE_CHUNK) {
      const { error } = await supabase
        .from("transactions")
        .update({ account_external_id: accountId })
        .eq("source", "open_finance")
        .in("external_id", ids.slice(i, i + UPDATE_CHUNK))
        .is("account_external_id", null);
      if (error) console.error("[sync] falha ao preencher conta de origem", { code: error.code });
    }
  }
}

const CYCLE_COLUMNS = "external_id, closing_day, due_day, planned_pay_day, next_close_date, next_due_date, cycle_locked";

/**
 * Para cada cartão do Pluggy: grava as datas do banco (creditData) e, sem trava do usuário, deriva os dias de
 * fechamento/vencimento (das datas ou das faturas fechadas) e o dia padrão de pagamento.
 */
async function updateCardCycles(
  supabase: Db,
  accounts: readonly PluggyAccount[],
  bills: ReadonlyMap<string, PluggyBill[]>,
  payDays: readonly number[],
) {
  const cards = accounts.filter((a) => a.type === "CREDIT");
  if (!cards.length) return;
  const { data, error } = await supabase.from("bank_accounts").select(CYCLE_COLUMNS).eq("type", "CREDIT");
  if (error) {
    console.error("[sync] falha ao ler ciclo dos cartões", { code: error.code });
    return;
  }
  const prev = new Map((data ?? []).map((r) => [r.external_id as string, r]));
  for (const a of cards) {
    const p = prev.get(a.id.slice(0, 100));
    if (!p) continue;
    const stored: StoredCycle = {
      closing_day: p.closing_day == null ? null : Number(p.closing_day),
      due_day: p.due_day == null ? null : Number(p.due_day),
      planned_pay_day: p.planned_pay_day == null ? null : Number(p.planned_pay_day),
      next_close_date: (p.next_close_date as string | null) ?? null,
      next_due_date: (p.next_due_date as string | null) ?? null,
      cycle_locked: !!p.cycle_locked,
    };
    const patch = planCardCycleUpdate(
      stored,
      deriveCardCycle({
        balanceCloseDate: a.creditData?.balanceCloseDate,
        balanceDueDate: a.creditData?.balanceDueDate,
        bills: bills.get(a.id) ?? [],
      }),
      payDays,
    );
    if (!patch) continue;
    let q = supabase.from("bank_accounts").update(patch).eq("external_id", p.external_id as string);
    // Se o usuário travou o ciclo entre a leitura e aqui, os dias não mudam (o UPDATE não acha a linha).
    if ("closing_day" in patch || "due_day" in patch || "planned_pay_day" in patch) q = q.eq("cycle_locked", false);
    const { error: upErr } = await q;
    if (upErr) console.error("[sync] falha ao gravar ciclo do cartão", { code: upErr.code });
  }
}

/** Grava status/última atualização/erro de cada item do usuário (upsert por user_id,item_id). */
async function saveItemHealth(supabase: Db, userId: string, items: PluggyItemInfo[]) {
  if (!items.length) return;
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("pluggy_items").upsert(
    items.map((i) => ({
      user_id: userId,
      item_id: i.id.toLowerCase(),
      institution: i.institution,
      status: i.status,
      execution_status: i.executionStatus,
      last_updated_at: i.lastUpdatedAt,
      consent_expires_at: i.consentExpiresAt,
      last_error: i.error,
      checked_at: nowIso,
    })),
    { onConflict: "user_id,item_id" },
  );
  if (error) console.error("[sync] falha ao gravar saúde dos items", { code: error.code });
}

/**
 * Atualiza saldos sem tocar em is_primary/include_in_balance/source (escolhas do usuário).
 * Limpa o override de saldo quando o banco trouxe dado mais novo; marca a 1ª conta corrente como
 * principal se nenhuma for.
 */
async function upsertAccounts(
  supabase: Db,
  userId: string,
  mapped: Array<{ row: BankAccountRow | null; itemUpdatedAt: string | null }>,
): Promise<boolean> {
  const byId = new Map<string, { row: BankAccountRow; itemUpdatedAt: string | null }>();
  for (const m of mapped) if (m.row) byId.set(m.row.external_id, { row: m.row, itemUpdatedAt: m.itemUpdatedAt });
  if (!byId.size) return true;

  const { data: existing, error: readErr } = await supabase
    .from("bank_accounts")
    .select("id, external_id, name, type, balance_cents, institution, override_at, is_primary");
  if (readErr) {
    console.error("[sync] falha ao ler contas", { code: readErr.code });
    return false;
  }
  const prev = new Map((existing ?? []).map((a) => [a.external_id as string, a]));

  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("bank_accounts").upsert(
    [...byId.values()].map(({ row }) => ({
      ...row,
      // Instituição desconhecida nesta rodada: mantém a que já estava gravada.
      institution: row.institution ?? (prev.get(row.external_id)?.institution as string | null) ?? null,
      user_id: userId,
      updated_at: nowIso,
    })),
    { onConflict: "user_id,external_id" },
  );
  if (error) {
    console.error("[sync] falha ao salvar contas", { code: error.code });
    return false;
  }

  const clearIds = [...byId.values()]
    .map(({ row, itemUpdatedAt }) => {
      const p = prev.get(row.external_id);
      if (!p) return null;
      return shouldClearOverride({
        overrideAt: (p.override_at as string | null) ?? null,
        itemUpdatedAt,
        previousSyncedCents: Number(p.balance_cents),
        newSyncedCents: row.balance_cents,
      })
        ? (p.id as string)
        : null;
    })
    .filter((id): id is string => !!id);
  if (clearIds.length) {
    const { error: clrErr } = await supabase
      .from("bank_accounts")
      .update({ balance_override_cents: null, override_at: null })
      .in("id", clearIds);
    if (clrErr) console.error("[sync] falha ao limpar saldo editado", { code: clrErr.code });
  }

  const { data: all } = await supabase.from("bank_accounts").select("id, name, type, balance_cents, is_primary");
  const primaryId = pickAutoPrimary(
    (all ?? []).map((a) => ({
      id: a.id as string,
      name: a.name as string,
      type: a.type as AccountType,
      balance_cents: Number(a.balance_cents),
      is_primary: !!a.is_primary,
    })),
  );
  if (primaryId) {
    // O índice único parcial garante no máximo uma principal mesmo em corrida (erro é ignorado).
    await supabase.from("bank_accounts").update({ is_primary: true }).eq("id", primaryId);
  }
  return true;
}
