/**
 * Regras puras da importação Open Finance (Pluggy) — sem I/O, testáveis em unidade.
 * O cliente HTTP fica em `pluggy.ts` (server-only).
 *
 * Princípio: MANUAL-FIRST. O que o usuário lançou ou importou (manual, nota fiscal, extrato OFX/CSV)
 * vence o Open Finance: se o banco trouxer o mesmo lançamento (despesa, crédito ou transferência), o do
 * banco é pulado. Exceção: o lançamento GERADO por conta recorrente é substituído pelo débito real do
 * banco (valor real vence a estimativa), ver planPlaceholderReplacements. Nunca conta o dinheiro duas vezes.
 */
import { classifyImported, type Direction } from "./classify";
import { formatYmdInAppTimezone } from "./timezone";
import type { IncomeSource } from "./income";
import { amountTolerance, deriveMatchHint, normalizeForMatch, paymentWindow } from "./recurring-match";
import { findCrossSourceMatch, type CrossSourceTx } from "./statement/plan";

/**
 * Campos da transação Pluggy que usamos (GET /v2/transactions). Docs: https://docs.pluggy.ai
 * O sinal de `amount` varia conforme o tipo de conta: a direção vem de `type` e o valor de `Math.abs`.
 * O mesmo `id` persiste quando a transação passa de PENDING para POSTED.
 */
export interface PluggyTx {
  id: string;
  description: string;
  amount: number;
  /** Valor convertido para a moeda da conta (compras internacionais no cartão). */
  amountInAccountCurrency?: number | null;
  date: string; // ISO 8601 em UTC
  type: "DEBIT" | "CREDIT";
  status?: "PENDING" | "POSTED" | null;
  category?: string | null;
  currencyCode?: string | null;
  accountId?: string | null;
}

/** Converte um instante (ISO/Date) para a data civil (YYYY-MM-DD) no fuso do app (APP_TIMEZONE). */
export function toLocalDate(value: string | Date): string | null {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return null;
  return formatYmdInAppTimezone(d);
}

export interface NewOpenFinanceRow {
  description: string;
  amount_cents: number;
  occurred_on: string;
  kind: "expense" | "income" | "transfer";
  category: string;
  source: "open_finance";
  external_id: string;
  direction: Direction;
  account_external_id: string | null;
}

/** Lançamento criado por uma conta recorrente (source = 'recurring'). */
export interface RecurringPlaceholder {
  id: string;
  occurred_on: string;
  amount_cents: number;
  /** match_hint da conta recorrente, se houver. */
  match_hint: string | null;
}

export interface ImportPlan {
  rows: NewOpenFinanceRow[];
  /** Transações do banco puladas porque já existem como nota/manual/extrato (casamento 1-para-1). */
  skippedDup: number;
  /** Transações ainda pendentes no banco (não importadas até serem lançadas). */
  skippedPending: number;
}

export interface ImportOptions {
  /** Nomes do titular (transferências entre contas próprias). */
  ownNames?: readonly string[];
  /** Tipo de cada conta Pluggy (accountId → BANK/CREDIT/OTHER). */
  accountTypes?: ReadonlyMap<string, "BANK" | "CREDIT" | "OTHER">;
  /** Renda cadastrada: crédito com valor/data de uma fonte vira Salário. */
  incomeSources?: readonly IncomeSource[];
}

/** Janela (dias) do casamento entre fontes no Open Finance: o cartão pode lançar dias depois da compra. */
export const OPEN_FINANCE_CROSS_SOURCE_DAYS = 3;

const dayDiff = (a: string, b: string) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * O débito `t` pode ser o pagamento real do lançamento recorrente `c`? Data em `paymentWindow(c)`
 * (vencimento − 10 dias, sem sair do mês, até vencimento + 5), valor dentro de `amountTolerance`
 * (máx(10%, R$ 5)) e, com match_hint, a descrição contém o texto. Também aceita a regra exata entre
 * fontes (±1 centavo, até 3 dias), que cobre o pagamento feito no fim do mês anterior ao vencimento.
 * Devolve a distância ou null.
 */
function placeholderDistance(
  c: RecurringPlaceholder,
  t: { occurred_on: string; amount_cents: number; description: string },
): { diff: number; days: number } | null {
  // match_hint é escolha do usuário: quando existe, o texto precisa bater em qualquer regra.
  const hint = c.match_hint ? normalizeForMatch(c.match_hint) : "";
  if (hint && !normalizeForMatch(t.description).includes(hint)) return null;
  const days = dayDiff(c.occurred_on, t.occurred_on);
  const diff = Math.abs(c.amount_cents - t.amount_cents);
  if (diff <= 1 && days <= OPEN_FINANCE_CROSS_SOURCE_DAYS) return { diff, days };
  const { from, to } = paymentWindow(c.occurred_on);
  if (t.occurred_on < from || t.occurred_on > to) return null;
  if (diff > amountTolerance(c.amount_cents)) return null;
  return { diff, days };
}

export interface PlaceholderReplacement {
  /** Lançamento source 'recurring' que sai. */
  placeholder_id: string;
  /** Débito do banco/extrato que entra no lugar (e passa a ser o pagamento da conta). */
  transaction_id: string;
}

/**
 * Despesas do banco/extrato (já gravadas, ainda não vinculadas a pagamento de conta fixa) que são o
 * pagamento real de um lançamento gerado por conta recorrente. Cada par = trocar o recorrente pelo do
 * banco (valor real vence a estimativa), assim a despesa conta uma vez só. 1-para-1 e global: valor
 * mais próximo primeiro, depois data. Idempotente: depois da troca não sobra par.
 */
export function planPlaceholderReplacements(
  placeholders: readonly RecurringPlaceholder[],
  bankTxs: readonly { id: string; occurred_on: string; amount_cents: number; description: string }[],
  linkedTransactionIds: ReadonlySet<string> = new Set(),
): PlaceholderReplacement[] {
  type Pair = { c: RecurringPlaceholder; t: (typeof bankTxs)[number]; diff: number; days: number };
  const pairs: Pair[] = [];
  for (const t of bankTxs) {
    if (linkedTransactionIds.has(t.id) || !(t.amount_cents > 0)) continue;
    for (const c of placeholders) {
      const d = placeholderDistance(c, t);
      if (d) pairs.push({ c, t, ...d });
    }
  }
  pairs.sort((a, b) => a.diff - b.diff || a.days - b.days || a.c.id.localeCompare(b.c.id) || a.t.id.localeCompare(b.t.id));
  const usedC = new Set<string>();
  const usedT = new Set<string>();
  const out: PlaceholderReplacement[] = [];
  for (const { c, t } of pairs) {
    if (usedC.has(c.id) || usedT.has(t.id)) continue;
    usedC.add(c.id);
    usedT.add(t.id);
    out.push({ placeholder_id: c.id, transaction_id: t.id });
  }
  return out;
}

/**
 * Decide o que importar.
 * - `crossSource`: lançamentos existentes do usuário de todas as fontes exceto open_finance e recurring
 *   (manual, nfce, import), de qualquer tipo. Casam pela mesma regra do extrato (`findCrossSourceMatch`:
 *   valor ±1 centavo, data até 3 dias, sentido compatível): despesas, créditos e transferências.
 * - `knownExternalIds`: ids Pluggy já importados (`source = 'open_finance'`).
 * Lançamentos gerados por conta recorrente NÃO entram aqui: o débito do banco é inserido e depois
 * substitui o recorrente (`planPlaceholderReplacements`).
 * Cada lançamento existente casa com **no máximo uma** transação do banco (1-para-1).
 */
export function planOpenFinanceImport(
  txs: PluggyTx[],
  crossSource: readonly CrossSourceTx[],
  knownExternalIds: ReadonlySet<string>,
  opts: ImportOptions = {},
): ImportPlan {
  const seen = new Set(knownExternalIds);
  const usedIds = new Set<string>();
  const rows: NewOpenFinanceRow[] = [];
  let skippedDup = 0;
  let skippedPending = 0;

  for (const t of txs) {
    if (!t || typeof t.id !== "string" || !t.id || seen.has(t.id)) continue;
    seen.add(t.id);
    if (t.status === "PENDING") {
      skippedPending++;
      continue;
    }
    const value = t.amountInAccountCurrency ?? t.amount;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const amount = Math.round(Math.abs(value) * 100);
    if (amount === 0) continue;
    if (typeof t.date !== "string") continue;
    const occurred_on = toLocalDate(t.date);
    if (!occurred_on) continue;
    // Resposta de terceiro: não confiamos nos tipos declarados.
    const description = (typeof t.description === "string" ? t.description.trim().slice(0, 200) : "") || "Sem descrição";
    const direction: Direction = t.type === "CREDIT" ? "credit" : "debit";
    const account_external_id = typeof t.accountId === "string" && t.accountId ? t.accountId.slice(0, 100) : null;
    const accountType = account_external_id ? (opts.accountTypes?.get(account_external_id) ?? null) : null;
    const { kind, category } = classifyImported({
      description,
      direction,
      accountType,
      ownNames: opts.ownNames,
      amountCents: amount,
      date: occurred_on,
      incomeSources: opts.incomeSources,
    });

    const match = findCrossSourceMatch(
      crossSource,
      usedIds,
      { date: occurred_on, amountCents: amount, direction },
      OPEN_FINANCE_CROSS_SOURCE_DAYS,
    );
    if (match) {
      usedIds.add(match.id);
      skippedDup++;
      continue;
    }
    rows.push({
      description,
      amount_cents: amount,
      occurred_on,
      kind,
      category,
      source: "open_finance",
      external_id: t.id,
      direction,
      account_external_id,
    });
  }
  return { rows, skippedDup, skippedPending };
}

/* ------------------------------ Conta de origem (backfill) ------------------------------ */

/**
 * Linhas Open Finance já gravadas sem `account_external_id` cuja transação o Pluggy trouxe de novo com
 * `accountId`: accountId → external_ids a atualizar. Nunca troca uma conta já gravada.
 */
export function planAccountBackfill(
  known: readonly { external_id: string | null; account_external_id: string | null }[],
  txs: readonly Pick<PluggyTx, "id" | "accountId">[],
): Map<string, string[]> {
  const missing = new Set(known.filter((k) => k.external_id && !k.account_external_id).map((k) => k.external_id as string));
  const out = new Map<string, string[]>();
  for (const t of txs) {
    if (!t || typeof t.id !== "string" || !missing.has(t.id)) continue;
    const acc = typeof t.accountId === "string" && t.accountId ? t.accountId.slice(0, 100) : null;
    if (!acc) continue;
    missing.delete(t.id);
    out.set(acc, [...(out.get(acc) ?? []), t.id]);
  }
  return out;
}

/* ------------------------------ Conta fixa que passou para o cartão ------------------------------ */

export interface RecurringCardMove {
  recurring_id: string;
  patch: { on_card: true; auto_create: false; match_hint?: string };
}

/**
 * Quando o débito que substitui um lançamento recorrente veio de uma conta CREDIT, a conta fixa passou a
 * ser cobrada no cartão: on_card = true e auto_create = false (os próximos meses esperam a compra do
 * cartão em vez de gerar lançamento). match_hint existente é mantido; se faltava, vem da descrição do banco.
 * `placeholderRecurring`: placeholder_id → recurring_id (do external_id "rec:<id>:<mês>").
 */
export function planRecurringMovesToCard(
  pairs: readonly PlaceholderReplacement[],
  bankTxs: readonly { id: string; description: string; account_external_id: string | null }[],
  placeholderRecurring: ReadonlyMap<string, string>,
  hints: ReadonlyMap<string, string | null>,
  creditAccountIds: ReadonlySet<string>,
): RecurringCardMove[] {
  const byId = new Map(bankTxs.map((t) => [t.id, t]));
  const out: RecurringCardMove[] = [];
  const seen = new Set<string>();
  for (const { placeholder_id, transaction_id } of pairs) {
    const recurringId = placeholderRecurring.get(placeholder_id);
    const tx = byId.get(transaction_id);
    if (!recurringId || !tx || seen.has(recurringId)) continue;
    if (!tx.account_external_id || !creditAccountIds.has(tx.account_external_id)) continue;
    seen.add(recurringId);
    const patch: RecurringCardMove["patch"] = { on_card: true, auto_create: false };
    if (!hints.get(recurringId)) {
      const hint = deriveMatchHint(tx.description);
      if (hint) patch.match_hint = hint;
    }
    out.push({ recurring_id: recurringId, patch });
  }
  return out;
}
