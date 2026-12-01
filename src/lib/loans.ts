/**
 * Empréstimos, carnês e financiamentos parcelados (tabela `loans`): ficam FORA das faturas dos cartões.
 * Regras puras e determinísticas (sem I/O; `today` vem na entrada):
 *  - cronograma das parcelas (pagas / vencidas / próxima / futuras);
 *  - restante, quitação, saldo devedor estimado (valor presente) e economia se quitar hoje;
 *  - casamento de lançamentos do extrato com parcelas (evita contar a parcela duas vezes);
 *  - mapeamento do produto Loans do Pluggy (Open Finance).
 * Dinheiro em centavos inteiros; datas "YYYY-MM-DD" (calendário do fuso do app).
 */
import { z } from "zod";
import { stripAccents } from "./categorize";
import { planRecategorize, type Direction, type RecategorizeUpdate, type TxKind } from "./classify";

export const LOAN_KINDS = ["emprestimo", "carne", "financiamento"] as const;
export type LoanKind = (typeof LOAN_KINDS)[number];

export const LOAN_KIND_LABEL: Record<LoanKind, string> = {
  emprestimo: "Empréstimo",
  carne: "Carnê",
  financiamento: "Financiamento",
};

export interface LoanDef {
  id: string;
  name: string;
  kind: LoanKind;
  installment_cents: number;
  installments_total: number;
  /** Parcelas 1..N pagas (contagem sequencial informada pelo banco/usuário). */
  installments_paid: number;
  first_due_date: string;
  /** 1–31 (31 = último dia do mês). */
  due_day: number;
  outstanding_cents?: number | null;
  /**
   * Parcelas pagas quando `outstanding_cents` foi informado (pelo usuário ou pelo banco). O saldo informado
   * só vale enquanto a contagem de pagas for a mesma; depois o app volta a estimar.
   * `undefined` = o chamador não sabe (trata como a contagem atual: o saldo vale).
   */
  outstanding_paid_count?: number | null;
  /** Taxa mensal decimal (0.0199 = 1,99% a.m.). */
  monthly_rate?: number | null;
  contract_amount_cents?: number | null;
  /** Números de parcela registrados em loan_payments (pagos fora da ordem ou casados com o extrato). */
  paidNumbers?: readonly number[];
}

export type InstallmentStatus = "paid" | "due" | "overdue" | "future";

export interface LoanInstallment {
  number: number;
  dueDate: string;
  amountCents: number;
  status: InstallmentStatus;
}

/* ------------------------------ Datas ------------------------------ */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const pad2 = (n: number) => String(n).padStart(2, "0");

function dim(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Vencimento da parcela `n` (1-based): mês do 1º vencimento + (n−1), no dia `dueDay` (limitado ao fim do mês). */
export function dueDateFor(firstDueDate: string, dueDay: number, n: number): string {
  const y = Number(firstDueDate.slice(0, 4));
  const m = Number(firstDueDate.slice(5, 7));
  const idx = y * 12 + (m - 1) + (n - 1);
  const ty = Math.floor(idx / 12);
  const tm = (idx % 12) + 1;
  return `${ty}-${pad2(tm)}-${pad2(Math.min(dueDay, dim(ty, tm)))}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function isValidDate(s: unknown): s is string {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  return m >= 1 && m <= 12 && d >= 1 && d <= dim(y, m);
}

/* ------------------------------ Cronograma ------------------------------ */

export function paidSet(loan: Pick<LoanDef, "installments_paid" | "installments_total" | "paidNumbers">): Set<number> {
  const s = new Set<number>();
  const upTo = Math.min(loan.installments_paid, loan.installments_total);
  for (let i = 1; i <= upTo; i++) s.add(i);
  for (const n of loan.paidNumbers ?? []) if (n >= 1 && n <= loan.installments_total) s.add(n);
  return s;
}

/**
 * Todas as parcelas: paid (contagem ou loan_payments), overdue (venceu antes de hoje e não foi paga),
 * due (a próxima não paga com vencimento hoje ou depois), future (as demais).
 */
export function loanSchedule(loan: LoanDef, today: string): LoanInstallment[] {
  const paid = paidSet(loan);
  const out: LoanInstallment[] = [];
  let nextMarked = false;
  for (let n = 1; n <= loan.installments_total; n++) {
    const dueDate = dueDateFor(loan.first_due_date, loan.due_day, n);
    let status: InstallmentStatus;
    if (paid.has(n)) status = "paid";
    else if (dueDate < today) status = "overdue";
    else if (!nextMarked) {
      status = "due";
      nextMarked = true;
    } else status = "future";
    out.push({ number: n, dueDate, amountCents: loan.installment_cents, status });
  }
  return out;
}

/** Valor presente de `n` parcelas iguais: PMT × (1 − (1+i)^−n) / i (i = 0 → nominal). */
export function presentValue(pmtCents: number, monthlyRate: number, n: number): number {
  if (n <= 0) return 0;
  if (!monthlyRate || monthlyRate <= 0) return pmtCents * n;
  return Math.round((pmtCents * (1 - Math.pow(1 + monthlyRate, -n))) / monthlyRate);
}

export interface LoanComputed {
  schedule: LoanInstallment[];
  paidCount: number;
  remainingCount: number;
  /** Soma nominal das parcelas não pagas. */
  remainingCents: number;
  overdueCount: number;
  overdueCents: number;
  /** Primeira parcela não paga (vencida ou não). */
  nextDue: LoanInstallment | null;
  /** Vencimento da última parcela não paga (null = quitado). */
  payoffDate: string | null;
  /** Saldo devedor: informado (banco/usuário) ou estimado (VP com taxa; senão nominal). */
  outstandingCents: number;
  outstandingEstimated: boolean;
  /** Quanto deixaria de pagar quitando hoje (nominal restante − saldo devedor); 0 sem taxa/saldo informado. */
  savingsIfPayoffCents: number;
  /** Fração paga (0–1). */
  progress: number;
  finished: boolean;
}

export function loanView(loan: LoanDef, today: string): LoanComputed {
  const schedule = loanSchedule(loan, today);
  const unpaid = schedule.filter((i) => i.status !== "paid");
  const overdue = unpaid.filter((i) => i.status === "overdue");
  const remainingCents = unpaid.reduce((s, i) => s + i.amountCents, 0);
  const paidCount = schedule.length - unpaid.length;
  // Saldo informado vale só na contagem de pagas em que foi informado (uma parcela paga depois o deixa velho).
  const storedValid =
    loan.outstanding_cents != null &&
    (loan.outstanding_paid_count === undefined || loan.outstanding_paid_count === paidCount);
  let outstandingCents: number;
  let outstandingEstimated: boolean;
  if (!unpaid.length) {
    outstandingCents = 0;
    outstandingEstimated = loan.outstanding_cents == null;
  } else if (storedValid && loan.outstanding_cents != null) {
    outstandingCents = loan.outstanding_cents;
    outstandingEstimated = false;
  } else {
    // Vencidas valem o nominal (já deveriam ter sido pagas); as a vencer, o valor presente.
    const notOverdue = unpaid.length - overdue.length;
    outstandingCents =
      overdue.length * loan.installment_cents + presentValue(loan.installment_cents, loan.monthly_rate ?? 0, notOverdue);
    outstandingEstimated = true;
  }
  return {
    schedule,
    paidCount,
    remainingCount: unpaid.length,
    remainingCents,
    overdueCount: overdue.length,
    overdueCents: overdue.reduce((s, i) => s + i.amountCents, 0),
    nextDue: unpaid[0] ?? null,
    payoffDate: unpaid.length ? unpaid[unpaid.length - 1].dueDate : null,
    outstandingCents,
    outstandingEstimated,
    savingsIfPayoffCents: Math.max(0, remainingCents - outstandingCents),
    progress: schedule.length ? (schedule.length - unpaid.length) / schedule.length : 1,
    finished: unpaid.length === 0,
  };
}

/* ------------------------------ Entrada do usuário ------------------------------ */

/**
 * Datas do contrato a partir do formulário: `first_due_date` direto, ou `next_due_date` (vencimento da
 * próxima parcela, a de número installments_paid+1) + `due_day`. null se faltar data.
 * O `due_day` informado vence o dia da data (28/02 pode ser um vencimento de dia 30 cortado no fim do mês).
 */
export function resolveLoanDates(input: {
  first_due_date?: string | null;
  next_due_date?: string | null;
  due_day?: number | null;
  installments_paid: number;
}): { first_due_date: string; due_day: number } | null {
  if (isValidDate(input.first_due_date)) {
    const day = input.due_day ?? Number(input.first_due_date.slice(8, 10));
    return { first_due_date: dueDateFor(input.first_due_date, day, 1), due_day: day };
  }
  if (isValidDate(input.next_due_date)) {
    const day = input.due_day ?? Number(input.next_due_date.slice(8, 10));
    // Volta `installments_paid` meses a partir da próxima parcela.
    const first = dueDateFor(input.next_due_date, day, 1 - input.installments_paid);
    return { first_due_date: first, due_day: day };
  }
  return null;
}

/** "1,99" (% a.m.) → 0.0199. Vazio → null. Inválido/fora de 0–99,99% → undefined. */
export function parseMonthlyRatePercent(raw: string): number | null | undefined {
  const s = raw.trim().replace("%", "").replace(",", ".");
  if (!s) return null;
  if (!/^\d{1,2}(\.\d{1,4})?$/.test(s)) return undefined;
  const n = Number(s) / 100;
  return Number.isFinite(n) && n >= 0 && n < 1 ? Math.round(n * 1_000_000) / 1_000_000 : undefined;
}

/* ------------------------------ Casamento com o extrato ------------------------------ */

/** Descrição típica de parcela de empréstimo/carnê/financiamento (sem acentos, minúsculas). */
export const LOAN_DESC_RE = /emprest|financ|parcela|cred(ito)? pessoal|consig|realize/;

export function isLoanPaymentDescription(description: string, matchHint?: string | null): boolean {
  const text = stripAccents(description ?? "");
  const hint = matchHint ? stripAccents(matchHint).trim() : "";
  if (hint && text.includes(hint)) return true;
  return LOAN_DESC_RE.test(text);
}

export const MATCH_DAYS = 5;
export const MATCH_RATE = 0.03;
export const MATCH_MIN_CENTS = 200;

export interface LoanForMatch extends LoanDef {
  match_hint?: string | null;
}

export interface TxForLoanMatch {
  id: string;
  occurred_on: string;
  amount_cents: number;
  description: string;
  kind: string;
  account_external_id?: string | null;
}

export interface LoanPaymentMatch {
  loan_id: string;
  number: number;
  transaction_id: string;
  paid_on: string;
}

/** Chave de um par (empréstimo, lançamento) rejeitado pelo usuário (loan_payment_rejections). */
export function rejectionKey(loanId: string, transactionId: string): string {
  return `${loanId}:${transactionId}`;
}

/**
 * Casa despesas com parcelas: data a ±5 dias do vencimento, valor a ±3% (ou ±R$ 2) da parcela e descrição
 * de empréstimo (ou contendo o match_hint). Ignora lançamentos de cartão (a parcela sai da conta), lançamentos
 * já vinculados e parcelas já registradas em loan_payments (`paidNumbers`): idempotente. Escolhe os pares
 * mais próximos primeiro (data, depois valor); cada lançamento e cada parcela entram uma vez só.
 */
export function matchLoanPayments(input: {
  loans: readonly LoanForMatch[];
  txs: readonly TxForLoanMatch[];
  today: string;
  creditAccountIds?: ReadonlySet<string>;
  linkedTxIds?: ReadonlySet<string>;
  /** Pares que o usuário desfez (`rejectionKey(loan_id, transaction_id)`): nunca casam de novo. */
  rejectedPairs?: ReadonlySet<string>;
}): LoanPaymentMatch[] {
  const credit = input.creditAccountIds ?? new Set<string>();
  const linked = input.linkedTxIds ?? new Set<string>();
  const rejected = input.rejectedPairs ?? new Set<string>();
  const txs = input.txs.filter(
    (t) =>
      t.kind === "expense" &&
      t.amount_cents > 0 &&
      !linked.has(t.id) &&
      !(t.account_external_id && credit.has(t.account_external_id)),
  );
  type Pair = { loan: string; number: number; tx: TxForLoanMatch; dd: number; da: number };
  const pairs: Pair[] = [];
  for (const loan of input.loans) {
    const registered = new Set(loan.paidNumbers ?? []);
    const tol = Math.max(MATCH_MIN_CENTS, Math.round(loan.installment_cents * MATCH_RATE));
    const candidates = txs.filter(
      (t) =>
        !rejected.has(rejectionKey(loan.id, t.id)) &&
        Math.abs(t.amount_cents - loan.installment_cents) <= tol &&
        isLoanPaymentDescription(t.description, loan.match_hint),
    );
    if (!candidates.length) continue;
    for (let n = 1; n <= loan.installments_total; n++) {
      if (registered.has(n)) continue;
      const due = dueDateFor(loan.first_due_date, loan.due_day, n);
      if (daysBetween(input.today, due) > MATCH_DAYS) break; // parcelas futuras ainda não pagas
      for (const t of candidates) {
        const dd = Math.abs(daysBetween(due, t.occurred_on));
        if (dd > MATCH_DAYS) continue;
        pairs.push({ loan: loan.id, number: n, tx: t, dd, da: Math.abs(t.amount_cents - loan.installment_cents) });
      }
    }
  }
  pairs.sort((a, b) => a.dd - b.dd || a.da - b.da || a.tx.id.localeCompare(b.tx.id) || a.number - b.number);
  const usedTx = new Set<string>();
  const usedInst = new Set<string>();
  const out: LoanPaymentMatch[] = [];
  for (const p of pairs) {
    const key = `${p.loan}:${p.number}`;
    if (usedTx.has(p.tx.id) || usedInst.has(key)) continue;
    usedTx.add(p.tx.id);
    usedInst.add(key);
    out.push({ loan_id: p.loan, number: p.number, transaction_id: p.tx.id, paid_on: p.tx.occurred_on });
  }
  return out.sort((a, b) => a.loan_id.localeCompare(b.loan_id) || a.number - b.number);
}

/* ------------------------------ Pluggy (Open Finance) ------------------------------ */

export interface PluggyLoanRow {
  external_id: string;
  name: string;
  institution: string | null;
  kind: LoanKind;
  contract_amount_cents: number | null;
  outstanding_cents: number | null;
  /** Parcelas pagas no momento do saldo devedor do banco (null sem saldo). */
  outstanding_paid_count: number | null;
  installment_cents: number;
  installments_total: number;
  installments_paid: number;
  first_due_date: string;
  due_day: number;
  monthly_rate: number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const toCents = (v: unknown): number | null => {
  const n = num(v);
  return n == null ? null : Math.round(n * 100);
};
const isoDate = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const d = v.slice(0, 10);
  return isValidDate(d) ? d : null;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function humanizeType(type: string): string {
  const t = type.toUpperCase();
  if (t.includes("CONSIGNADO") && !t.includes("SEM_CONSIGNACAO")) return "Empréstimo consignado";
  if (t.includes("CREDITO_PESSOAL")) return "Empréstimo pessoal";
  if (t.includes("VEICULO")) return "Financiamento de veículo";
  if (t.includes("IMOBILIARIO") || t.includes("HABITACIONAL")) return "Financiamento imobiliário";
  if (t.startsWith("FINANCIAMENTO")) return "Financiamento";
  return "Empréstimo";
}

/** Taxa mensal: interestRates[] (AM direto; AA convertida); sem taxa → null. */
function monthlyRateOf(l: Record<string, unknown>): number | null {
  const rates = Array.isArray(l.interestRates) ? l.interestRates : [];
  for (const r of rates) {
    const o = obj(r);
    const rate = num(o.preFixedRate);
    if (rate == null || rate < 0 || rate >= 10) continue;
    const per = String(o.taxPeriodicity ?? "").toUpperCase();
    const m = per === "AA" ? Math.pow(1 + rate, 1 / 12) - 1 : per === "AM" ? rate : null;
    if (m != null && m >= 0 && m < 1) return Math.round(m * 1_000_000) / 1_000_000;
  }
  return null;
}

/**
 * GET /loans → linha de `loans`. Resposta externa não confiável: valida tudo; sem id, datas ou valor da
 * parcela calculável → null. Valor da parcela: último pagamento normal (payments.releases) ou
 * saldo devedor ÷ parcelas restantes, ou valor contratado ÷ total.
 */
export function mapPluggyLoan(raw: unknown, institution: string | null): PluggyLoanRow | null {
  const l = obj(raw);
  const id = typeof l.id === "string" ? l.id.trim() : "";
  if (!id || id.length > 120) return null;

  const inst = obj(l.installments);
  const due = num(inst.dueInstallments);
  const pastDue = num(inst.pastDueInstallments) ?? 0;
  let total = num(inst.totalNumberOfInstallments);
  let paid = num(inst.paidInstallments);
  const remainingByBank = num(inst.contractRemainingNumber);
  if (total == null && paid != null && (due != null || remainingByBank != null)) total = paid + (due ?? remainingByBank ?? 0) + pastDue;
  if (total == null) return null;
  total = Math.round(total);
  if (total < 1 || total > 600) return null;
  if (paid == null) paid = due != null ? total - due - pastDue : 0;
  paid = Math.max(0, Math.min(total, Math.round(paid)));
  const remaining = Math.max(0, due != null ? Math.round(due + pastDue) : total - paid);

  const payments = obj(l.payments);
  const outstanding = toCents(payments.contractOutstandingBalance ?? l.outstandingBalance);
  const contract = toCents(l.contractAmount);

  let installment: number | null = null;
  const releases = (Array.isArray(payments.releases) ? payments.releases : [])
    .map(obj)
    .filter((r) => r.isOverParcelPayment !== true && toCents(r.paidAmount) != null && (toCents(r.paidAmount) ?? 0) > 0)
    .sort((a, b) => String(b.paidDate ?? "").localeCompare(String(a.paidDate ?? "")));
  if (releases.length) installment = toCents(releases[0].paidAmount);
  if (installment == null && outstanding != null && outstanding > 0 && remaining > 0) installment = Math.ceil(outstanding / remaining);
  if (installment == null && contract != null && contract > 0) installment = Math.ceil(contract / total);
  if (installment == null || installment <= 0) return null;

  let first = isoDate(l.firstInstallmentDueDate);
  const last = isoDate(l.dueDate);
  if (!first && last) first = dueDateFor(last, Number(last.slice(8, 10)), 2 - total);
  if (!first) return null;
  // Uma das datas pode ter sido cortada no fim do mês (28/02 num vencimento de dia 30): vale o maior dia.
  const dueDay = Math.max(Number(first.slice(8, 10)), last ? Number(last.slice(8, 10)) : 0);
  const outstandingCents = outstanding != null && outstanding >= 0 ? outstanding : null;

  const type = typeof l.type === "string" ? l.type : "";
  const productName = typeof l.productName === "string" ? l.productName.replace(/\s+/g, " ").trim() : "";
  return {
    external_id: id,
    name: (productName || humanizeType(type)).slice(0, 80),
    institution: institution ? institution.slice(0, 80) : null,
    kind: type.toUpperCase().startsWith("FINANCIAMENTO") ? "financiamento" : "emprestimo",
    contract_amount_cents: contract != null && contract > 0 ? contract : null,
    outstanding_cents: outstandingCents,
    outstanding_paid_count: outstandingCents == null ? null : paid,
    installment_cents: installment,
    installments_total: total,
    installments_paid: paid,
    first_due_date: first,
    due_day: dueDay,
    monthly_rate: monthlyRateOf(l),
  };
}

/* ------------------------------ Linhas do banco ------------------------------ */

/** Colunas de `loans` lidas pelo app. */
export const LOAN_COLUMNS =
  "id, name, institution, kind, source, external_id, contract_amount_cents, outstanding_cents, outstanding_paid_count, installment_cents, installments_total, installments_paid, first_due_date, due_day, monthly_rate, match_hint, pay_account_id, active, user_locked, created_at, updated_at";

export interface LoanDbRow {
  id: string;
  name: string;
  institution: string | null;
  kind: string | null;
  source: string;
  external_id: string | null;
  contract_amount_cents: number | string | null;
  outstanding_cents: number | string | null;
  outstanding_paid_count?: number | string | null;
  installment_cents: number | string;
  installments_total: number | string;
  installments_paid: number | string;
  first_due_date: string;
  due_day: number | string;
  monthly_rate: number | string | null;
  match_hint: string | null;
  pay_account_id: string | null;
  active: boolean;
  user_locked: boolean;
  created_at?: string;
  updated_at?: string;
}

const optNum = (v: number | string | null | undefined): number | null => (v == null ? null : Number(v));

export function toLoanKind(v: unknown): LoanKind {
  return (LOAN_KINDS as readonly string[]).includes(v as string) ? (v as LoanKind) : "emprestimo";
}

/** Linha do banco (bigint/numeric podem vir como string) → LoanDef + match_hint. */
export function loanDefFromRow(r: LoanDbRow, paidNumbers: readonly number[] = []): LoanForMatch {
  return {
    id: r.id,
    name: r.name,
    kind: toLoanKind(r.kind),
    installment_cents: Number(r.installment_cents),
    installments_total: Number(r.installments_total),
    installments_paid: Number(r.installments_paid),
    first_due_date: r.first_due_date,
    due_day: Number(r.due_day),
    outstanding_cents: optNum(r.outstanding_cents),
    // Ausente/null = contagem desconhecida → o saldo informado não vale, estima.
    outstanding_paid_count: optNum(r.outstanding_paid_count),
    monthly_rate: optNum(r.monthly_rate),
    contract_amount_cents: optNum(r.contract_amount_cents),
    match_hint: r.match_hint,
    paidNumbers,
  };
}

/** Maior k tal que as parcelas 1..k estão todas pagas (contagem + avulsas). */
export function contiguousPaidCount(loan: Pick<LoanDef, "installments_paid" | "installments_total" | "paidNumbers">): number {
  const s = paidSet(loan);
  let k = 0;
  while (k < loan.installments_total && s.has(k + 1)) k++;
  return k;
}

/* ------------------------------ Desmarcar, rejeitar, duplicatas ------------------------------ */

/**
 * Desmarcar a parcela `number`. Se ela está dentro da contagem sequencial (1..installments_paid), a
 * contagem cai para number−1 e as parcelas number+1..installments_paid (pagas pela contagem, sem registro
 * em loan_payments) precisam virar registros avulsos para continuarem pagas (`preserve`).
 */
export function planUnmarkInstallment(input: {
  installments_paid: number;
  number: number;
  paidNumbers: readonly number[];
}): { installments_paid: number; preserve: number[] } {
  if (input.number > input.installments_paid) return { installments_paid: input.installments_paid, preserve: [] };
  const registered = new Set(input.paidNumbers);
  const preserve: number[] = [];
  for (let n = input.number + 1; n <= input.installments_paid; n++) if (!registered.has(n)) preserve.push(n);
  return { installments_paid: input.number - 1, preserve };
}

/**
 * Lançamento desvinculado de uma parcela: o vínculo o tinha posto em "Dívidas". Devolve a reclassificação
 * pelas regras (categoria/kind), ou null se travado pelo usuário, se já não está em Dívidas ou se nada muda.
 */
export function recategorizeAfterUnlink(
  tx: {
    id: string;
    description: string;
    kind: TxKind;
    category: string;
    direction: Direction | null;
    account_external_id: string | null;
    category_locked: boolean;
    occurred_on?: string | null;
    amount_cents?: number | null;
  },
  ownNames: readonly string[],
  accountType: "BANK" | "CREDIT" | "OTHER" | null,
): RecategorizeUpdate | null {
  if (tx.category_locked || tx.category !== "Dívidas") return null;
  const types = new Map<string, "BANK" | "CREDIT" | "OTHER">();
  if (tx.account_external_id && accountType) types.set(tx.account_external_id, accountType);
  return planRecategorize([tx], ownNames, types)[0] ?? null;
}

/** Soma das parcelas não pagas (vencidas ou não) com vencimento até `until` (inclusive). */
export function loansDueUntilCents(
  schedules: ReadonlyArray<ReadonlyArray<Pick<LoanInstallment, "dueDate" | "amountCents" | "status">>>,
  until: string,
): number {
  let total = 0;
  for (const s of schedules) for (const i of s) if (i.status !== "paid" && i.dueDate <= until) total += i.amountCents;
  return total;
}

export interface RecurringLike {
  id: string;
  name: string;
  match_hint: string | null;
  amount_cents: number;
  due_day: number;
  category: string;
}

export interface LoanLike {
  id: string;
  name: string;
  match_hint: string | null;
  installment_cents: number;
  due_day: number;
}

export interface RecurringLoanDuplicate {
  recurringId: string;
  recurringName: string;
  loanId: string;
  loanName: string;
}

const norm = (s: string | null | undefined) => stripAccents(s ?? "").replace(/\s+/g, " ").trim();
/** Texto curto demais casa qualquer coisa: só compara a partir de 4 letras. */
const MIN_CONTAINED = 4;
const contains = (hay: string, needle: string) => needle.length >= MIN_CONTAINED && hay.includes(needle);

/** Distância entre dias do mês, dando a volta (30 e 1 estão a 2 dias). */
function dayDistance(a: number, b: number): number {
  const d = Math.abs(a - b);
  return Math.min(d, 31 - d);
}

/**
 * Contas fixas que parecem a parcela de um empréstimo já cadastrado (contariam duas vezes): mesmo texto do
 * extrato, nome de um contido no outro (ou o texto do extrato de um no nome do outro), ou valor a ±3% com
 * dia a ±3 em "Dívidas". Cada conta fixa casa com no máximo um empréstimo.
 */
export function findRecurringLoanDuplicates(
  recurring: readonly RecurringLike[],
  loans: readonly LoanLike[],
): RecurringLoanDuplicate[] {
  const out: RecurringLoanDuplicate[] = [];
  for (const r of recurring) {
    const rName = norm(r.name);
    const rHint = norm(r.match_hint);
    const hit = loans.find((l) => {
      const lName = norm(l.name);
      const lHint = norm(l.match_hint);
      if (rHint && lHint && rHint === lHint) return true;
      if (contains(rName, lName) || contains(lName, rName)) return true;
      if (contains(rName, lHint) || contains(lName, rHint)) return true;
      const tol = Math.round(l.installment_cents * MATCH_RATE);
      return (
        r.category === "Dívidas" &&
        Math.abs(r.amount_cents - l.installment_cents) <= tol &&
        dayDistance(r.due_day, l.due_day) <= 3
      );
    });
    if (hit) out.push({ recurringId: r.id, recurringName: r.name, loanId: hit.id, loanName: hit.name });
  }
  return out;
}

/** Texto do extrato (match_hint): opcional, de 3 a 60 letras; vazio → null; espaços colapsados. */
export const matchHintSchema = z
  .string()
  .trim()
  .max(60, "Texto do extrato muito longo")
  .refine((s) => s === "" || s.length >= 3, { error: "Texto do extrato: use pelo menos 3 letras" })
  .transform((s) => (s ? s.replace(/\s+/g, " ") : null));
