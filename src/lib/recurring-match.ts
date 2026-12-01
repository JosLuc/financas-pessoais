/**
 * Casamento automático de contas fixas (recurring_expenses) com transações do mês. Função pura, sem I/O.
 *
 * Regras (para um mês):
 *  - só contas ativas e ainda não pagas no mês; só transações `expense` do mês ainda não vinculadas
 *    a nenhum pagamento (recurring_payments.transaction_id é único);
 *  - valor dentro de ±10% do valor da conta, ou ±R$ 5 — o que for MAIOR (contas pequenas variam pouco
 *    em reais, contas grandes variam em %);
 *  - com `match_hint`: a descrição contém o texto (sem diferenciar maiúsculas/acentos/espaços extras);
 *    sem `match_hint`: mesma categoria E dia da transação a até 5 dias do vencimento
 *    (vencimento 31 em mês de 30 dias vira dia 30);
 *  - 1-para-1: cada conta casa com no máximo uma transação e vice-versa. Entre todos os pares possíveis,
 *    o de valor mais próximo ganha (desempate: dia mais perto do vencimento, depois ids para ser determinístico).
 */
import { stripAccents } from "./categorize";

export const MATCH_TOLERANCE_RATE = 0.1;
export const MATCH_TOLERANCE_MIN_CENTS = 500;
export const MATCH_DAY_WINDOW = 5;

export interface RecurringForMatch {
  id: string;
  amount_cents: number;
  category: string;
  due_day: number;
  match_hint: string | null;
}

export interface TxForMatch {
  id: string;
  /** YYYY-MM-DD */
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: string;
  category: string | null;
}

export interface RecurringMatch {
  recurring_id: string;
  transaction_id: string;
}

export interface MatchInput {
  /** "YYYY-MM" */
  month: string;
  /** Contas ativas ainda não pagas no mês. */
  recurring: RecurringForMatch[];
  /** Transações do mês (qualquer fonte). Outras datas e tipos são ignorados. */
  transactions: TxForMatch[];
  /** Transações já vinculadas a algum pagamento de conta fixa (qualquer mês). */
  linkedTransactionIds?: ReadonlySet<string>;
}

/** Normaliza para comparar textos: sem acento, minúsculo, espaços colapsados. */
export function normalizeForMatch(s: string): string {
  return stripAccents(s ?? "").replace(/\s+/g, " ").trim();
}

export function amountTolerance(amountCents: number): number {
  return Math.max(Math.round(amountCents * MATCH_TOLERANCE_RATE), MATCH_TOLERANCE_MIN_CENTS);
}

function lastDayOfMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function matchRecurring(input: MatchInput): RecurringMatch[] {
  const { month } = input;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Mês inválido: ${month}`);
  const linked = input.linkedTransactionIds ?? new Set<string>();
  const lastDay = lastDayOfMonth(month);

  const txs = input.transactions.filter(
    (t) => t.kind === "expense" && t.occurred_on.startsWith(`${month}-`) && !linked.has(t.id) && t.amount_cents > 0,
  );

  type Pair = { r: RecurringForMatch; t: TxForMatch; amountDiff: number; dayDiff: number };
  const pairs: Pair[] = [];

  for (const r of input.recurring) {
    if (!(r.amount_cents > 0)) continue;
    const tol = amountTolerance(r.amount_cents);
    const hint = r.match_hint ? normalizeForMatch(r.match_hint) : "";
    const due = Math.min(Math.max(1, r.due_day), lastDay);
    for (const t of txs) {
      const amountDiff = Math.abs(t.amount_cents - r.amount_cents);
      if (amountDiff > tol) continue;
      const day = Number(t.occurred_on.slice(8, 10));
      const dayDiff = Math.abs(day - due);
      if (hint) {
        if (!normalizeForMatch(t.description).includes(hint)) continue;
      } else {
        if ((t.category ?? "Outros") !== r.category) continue;
        if (dayDiff > MATCH_DAY_WINDOW) continue;
      }
      pairs.push({ r, t, amountDiff, dayDiff });
    }
  }

  pairs.sort(
    (a, b) =>
      a.amountDiff - b.amountDiff ||
      a.dayDiff - b.dayDiff ||
      a.r.id.localeCompare(b.r.id) ||
      a.t.id.localeCompare(b.t.id),
  );

  const usedR = new Set<string>();
  const usedT = new Set<string>();
  const out: RecurringMatch[] = [];
  for (const p of pairs) {
    if (usedR.has(p.r.id) || usedT.has(p.t.id)) continue;
    usedR.add(p.r.id);
    usedT.add(p.t.id);
    out.push({ recurring_id: p.r.id, transaction_id: p.t.id });
  }
  return out;
}

/* ------------------------- Janela e pagamento já existente ------------------------- */

/** Dias antes do vencimento em que um pagamento ainda conta (sem sair do mês do vencimento). */
export const PAYMENT_WINDOW_BEFORE_DAYS = 10;
/** Dias depois do vencimento em que um pagamento ainda conta (atraso). */
export const PAYMENT_WINDOW_AFTER_DAYS = 5;

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

/**
 * Janela de datas em que uma despesa pode ser o pagamento da conta que vence em `dueDate` (YYYY-MM-DD):
 * de max(início do mês, vencimento − 10 dias) até vencimento + 5 dias.
 */
export function paymentWindow(dueDate: string): { from: string; to: string } {
  const due = dayMs(dueDate);
  const before = isoDay(due - PAYMENT_WINDOW_BEFORE_DAYS * DAY_MS);
  const monthStart = `${dueDate.slice(0, 7)}-01`;
  return { from: before > monthStart ? before : monthStart, to: isoDay(due + PAYMENT_WINDOW_AFTER_DAYS * DAY_MS) };
}

/** Despesa candidata a ser o pagamento de uma conta fixa (qualquer fonte). */
export interface PaymentCandidateTx {
  id: string;
  occurred_on: string;
  amount_cents: number;
  kind: string;
  description: string;
  direction?: string | null;
}

/** Lançamento recorrente que seria criado (ver planMaterialize). */
export interface PlannedPayment {
  recurring_id: string;
  /** "YYYY-MM-01" */
  month: string;
  amount_cents: number;
  /** Vencimento (YYYY-MM-DD). */
  occurred_on: string;
}

export interface PaymentLink {
  recurring_id: string;
  month: string;
  transaction_id: string;
}

/**
 * Antes de criar um lançamento recorrente: procura uma despesa já lançada (qualquer fonte, qualquer
 * categoria) que seja o pagamento — data em `paymentWindow(vencimento)`, valor dentro de
 * `amountTolerance`, ainda não vinculada a nenhum pagamento. Casamento global 1-para-1: com match_hint
 * que bate na descrição primeiro, depois valor mais próximo, depois data mais próxima.
 * Devolve os vínculos e o que ainda precisa ser criado.
 */
export function assignExistingPayments<T extends PlannedPayment>(input: {
  planned: readonly T[];
  transactions: readonly PaymentCandidateTx[];
  linkedTransactionIds?: ReadonlySet<string>;
  /** match_hint por recurring_id. */
  hints?: ReadonlyMap<string, string | null>;
}): { links: PaymentLink[]; create: T[] } {
  const linked = input.linkedTransactionIds ?? new Set<string>();
  const txs = input.transactions.filter(
    (t) => t.kind === "expense" && t.direction !== "credit" && t.amount_cents > 0 && !linked.has(t.id),
  );
  type Pair = { p: T; t: PaymentCandidateTx; hintRank: number; amountDiff: number; dayDiff: number };
  const pairs: Pair[] = [];
  for (const p of input.planned) {
    if (!(p.amount_cents > 0)) continue;
    const tol = amountTolerance(p.amount_cents);
    const { from, to } = paymentWindow(p.occurred_on);
    const hint = input.hints?.get(p.recurring_id);
    const normHint = hint ? normalizeForMatch(hint) : "";
    for (const t of txs) {
      if (t.occurred_on < from || t.occurred_on > to) continue;
      const amountDiff = Math.abs(t.amount_cents - p.amount_cents);
      if (amountDiff > tol) continue;
      const hintRank = normHint && normalizeForMatch(t.description).includes(normHint) ? 0 : 1;
      pairs.push({ p, t, hintRank, amountDiff, dayDiff: Math.abs(dayMs(t.occurred_on) - dayMs(p.occurred_on)) / DAY_MS });
    }
  }
  pairs.sort(
    (a, b) =>
      a.hintRank - b.hintRank ||
      a.amountDiff - b.amountDiff ||
      a.dayDiff - b.dayDiff ||
      a.p.occurred_on.localeCompare(b.p.occurred_on) ||
      a.p.recurring_id.localeCompare(b.p.recurring_id) ||
      a.t.id.localeCompare(b.t.id),
  );
  const key = (p: T) => `${p.recurring_id}:${p.month}`;
  const usedP = new Set<string>();
  const usedT = new Set<string>();
  const links: PaymentLink[] = [];
  for (const { p, t } of pairs) {
    if (usedP.has(key(p)) || usedT.has(t.id)) continue;
    usedP.add(key(p));
    usedT.add(t.id);
    links.push({ recurring_id: p.recurring_id, month: p.month, transaction_id: t.id });
  }
  return { links, create: input.planned.filter((p) => !usedP.has(key(p))) };
}

/* ------------------------- match_hint a partir da descrição ------------------------- */

const HINT_STOPWORDS = new Set([
  "de", "da", "do", "das", "dos", "e", "em", "na", "no", "nas", "nos", "para", "pra", "por", "com", "sem",
  "the", "and", "br", "www", "ltda", "sa", "me", "eireli",
  // genéricas: aparecem em qualquer extrato e não identificam a conta
  "parcela", "parcelas", "pagamento", "pagto", "pag", "conta", "contas", "compra", "boleto", "fatura",
  "mensalidade", "assinatura", "debito", "credito", "pix", "transferencia", "ted", "doc", "plano",
  "taxa", "servico", "servicos", "mensal", "anual",
]);

/** Máximo da coluna recurring_expenses.match_hint. */
export const MATCH_HINT_MAX = 60;

/**
 * match_hint padrão para uma conta criada a partir de um lançamento: a 1ª palavra significativa
 * (≥ 3 letras, sem números, sem palavras vazias ou genéricas como "parcela"), normalizada.
 * Uma palavra só porque o hint é procurado como trecho contínuo na descrição do banco.
 */
export function deriveMatchHint(description: string): string | null {
  const words = normalizeForMatch(description).split(/[^a-z0-9]+/);
  const word = words.find((w) => w.length >= 3 && !/\d/.test(w) && !HINT_STOPWORDS.has(w));
  return word ? word.slice(0, MATCH_HINT_MAX) : null;
}
