/**
 * Renda cadastrada (income_sources): vigência por mês e dia de pagamento. Funções puras.
 * Meses em "YYYY-MM"; datas em "YYYY-MM-DD" (calendário do fuso do app).
 */

import type { Tx } from "./insights";

export interface ResolvedIncome {
  incomeCents: number;
  incomeSource: "transações" | "renda cadastrada" | "nenhuma";
  /** Salário que entrou no mês (categoria Salário). */
  salaryReceivedCents: number;
  /** Outros créditos do mês (Pix recebidos, estornos, reembolsos): "outras entradas", não renda. */
  otherInflowCents: number;
}

/**
 * Renda do plano/insights: a renda cadastrada (se > 0) é a base; só sem ela usa o salário que entrou.
 * Créditos que não são Salário nunca contam como renda.
 */
export function resolveIncome(monthTxs: readonly Tx[], declaredIncomeCents: number): ResolvedIncome {
  let salaryReceivedCents = 0;
  let otherInflowCents = 0;
  for (const t of monthTxs) {
    if (t.kind !== "income") continue;
    if (t.category === "Salário") salaryReceivedCents += t.amount_cents;
    else otherInflowCents += t.amount_cents;
  }
  const declared = Math.max(0, declaredIncomeCents || 0);
  if (declared > 0) return { incomeCents: declared, incomeSource: "renda cadastrada", salaryReceivedCents, otherInflowCents };
  if (salaryReceivedCents > 0) {
    return { incomeCents: salaryReceivedCents, incomeSource: "transações", salaryReceivedCents, otherInflowCents };
  }
  return { incomeCents: 0, incomeSource: "nenhuma", salaryReceivedCents, otherInflowCents };
}

export const INCOME_KINDS = ["salario", "extra", "beneficio", "outro"] as const;
export type IncomeKind = (typeof INCOME_KINDS)[number];

export interface IncomeSource {
  amount_cents: number;
  active?: boolean;
  /** Dia em que cai na conta (1–31); null = não informado. */
  pay_day?: number | null;
  kind?: IncomeKind | string | null;
  /** Primeiro mês de vigência ("YYYY-MM-01" ou "YYYY-MM"); null = desde sempre. */
  start_month?: string | null;
  /** Último mês de vigência (inclusivo); null = sem fim. start = end → renda única daquele mês. */
  end_month?: string | null;
}

const ym = (s: string) => s.slice(0, 7);
const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** A fonte vale no mês "YYYY-MM"? (ativa e dentro de start/end, inclusivos). */
export function isIncomeValidInMonth(s: IncomeSource, month: string): boolean {
  if (s.active === false) return false;
  if (!(s.amount_cents > 0)) return false;
  const m = ym(month);
  if (s.start_month && ym(s.start_month) > m) return false;
  if (s.end_month && ym(s.end_month) < m) return false;
  return true;
}

/** Soma da renda cadastrada válida no mês. */
export function incomeForMonth(sources: readonly IncomeSource[], month: string): number {
  return sources.filter((s) => isIncomeValidInMonth(s, month)).reduce((t, s) => t + s.amount_cents, 0);
}

function nextMonth(month: string): string {
  const [y, m] = ym(month).split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

/** Data de pagamento de uma fonte num mês (dia 31 em mês de 30 dias → dia 30). */
function payDate(month: string, payDay: number): string {
  const [y, m] = ym(month).split("-").map(Number);
  return `${ym(month)}-${pad(Math.min(payDay, lastDay(y, m)))}`;
}

export interface Payday {
  /** YYYY-MM-DD */
  date: string;
  /** Quanto entra nesse dia (soma das fontes com essa data). */
  amountCents: number;
  /** Dias de hoje até o pagamento (0 = hoje). */
  daysUntil: number;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * Próximo pagamento de salário/benefício com `pay_day` a partir de hoje (inclusive), olhando este mês
 * e o próximo. Se nenhuma fonte tem `pay_day`, devolve null.
 */
export function nextPayday(sources: readonly IncomeSource[], today: string): Payday | null {
  const candidates: Array<{ date: string; amount: number }> = [];
  for (const month of [ym(today), nextMonth(today)]) {
    for (const s of sources) {
      if (!s.pay_day || s.pay_day < 1 || s.pay_day > 31) continue;
      if (s.kind && s.kind !== "salario" && s.kind !== "beneficio") continue;
      if (!isIncomeValidInMonth(s, month)) continue;
      const date = payDate(month, s.pay_day);
      if (date >= today) candidates.push({ date, amount: s.amount_cents });
    }
  }
  if (!candidates.length) return null;
  const first = candidates.reduce((a, b) => (b.date < a.date ? b : a)).date;
  return {
    date: first,
    amountCents: candidates.filter((c) => c.date === first).reduce((t, c) => t + c.amount, 0),
    daysUntil: daysBetween(today, first),
  };
}
