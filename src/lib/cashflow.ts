/**
 * Fluxo de caixa datado + ciclos de cartão de crédito. Funções puras e determinísticas (sem I/O,
 * sem relógio: `today` vem na entrada).
 *
 * Convenções (iguais a planner.ts / insights.ts):
 *  - dinheiro em centavos inteiros;
 *  - datas "YYYY-MM-DD" no calendário do fuso do app (só aritmética de calendário em UTC);
 *  - textos em pt-BR.
 *
 * Visão geral:
 *  1. Ciclo de cada cartão: fatura = compras em (fechamento anterior, fechamento]. Fechamento/vencimento
 *     vêm de closing_day/due_day (ou das datas do banco); sem dados, assume fecha 24 / vence 1
 *     (`assumed: true`). Dia que não existe no mês (31 em fevereiro) vira o último dia do mês.
 *     Data de pagamento = o dia planejado (planned_pay_day) mais recente que cai em
 *     (fechamento, vencimento]; se não cair nesse intervalo, paga no vencimento e avisa.
 *  2. Linha do tempo de hoje até o fim do mês que vem: parcelas de renda, faturas (fechada a pagar,
 *     atual projetada, futuras estimadas), contas fixas fora do cartão não pagas e aportes das metas,
 *     com saldo corrente projetado depois de cada evento. Na mesma data: renda → contas → parcelas de
 *     empréstimo/carnê → faturas → metas. Empréstimos/carnês saem da conta corrente no vencimento e nunca
 *     entram em fatura, orçamento de cartão ou revisão de fechamento.
 *  3. Quanto dá para gastar por período (até cada salário). Usa a linha do tempo "comprometida"
 *     (faturas só com o que já foi gasto/está agendado) e trata o gasto livre como saída: a parte no
 *     débito/Pix sai no mesmo dia; a parte no cartão sai na data de pagamento da fatura do ciclo da
 *     compra. Taxa diária máxima constante que mantém todo compromisso ≥ piso de segurança (e não
 *     piora um compromisso que já está abaixo do piso); a taxa é fixada até o ponto que a limita e o
 *     cálculo continua dali ("corda esticada"), então as taxas nunca diminuem ao longo do tempo.
 *     O horizonte do gasto vai até a véspera do primeiro salário depois do horizonte da linha do tempo,
 *     e no fim todo gasto livre (inclusive no cartão) precisa caber no saldo final.
 *  4. Orçamento por cartão: parte do gasto livre até o fechamento de cada cartão, dividida pelo peso
 *     de uso de cada cartão (média histórica por dia).
 *  5. Ações concretas em pt-BR ligadas aos ciclos.
 */
import { isIncomeValidInMonth } from "./income";
import { formatBRL } from "./money";
import { MAX_HISTORY_MONTHS, MIN_PACE_DAYS, SAFETY_MARGIN_RATE, monthsBetween } from "./planner";
import { addMonthsYm, isRecurringValidInMonth, type RecurringDef } from "./recurring-plan";

/* ================================ Entrada ================================ */

export interface CashflowIncomeSource {
  id: string;
  name: string;
  amount_cents: number;
  /** Dia do crédito (1–31; 31 = último dia do mês). Fim de semana não desloca a data. null = fora da linha do tempo. */
  pay_day: number | null;
  kind?: string | null;
  start_month?: string | null;
  end_month?: string | null;
  active?: boolean;
}

export interface CashflowCard {
  /** id da conta (bank_accounts.id). */
  id: string;
  name: string;
  /** external_id usado em transactions.account_external_id; padrão = id. */
  external_id?: string | null;
  closing_day: number | null;
  due_day: number | null;
  planned_pay_day: number | null;
  /** Próximo fechamento/vencimento informados pelo banco (Open Finance), se houver. */
  next_close_date?: string | null;
  next_due_date?: string | null;
  /** Fatura em aberto segundo o banco/usuário (positivo = devido). */
  balance_cents?: number | null;
  /** false = cartão fora do saldo: ignorado no fluxo. */
  include_in_balance?: boolean;
  /** Valor da última fatura fechada ainda a pagar, se o usuário/banco informar (tem prioridade). */
  closed_bill_cents?: number | null;
  /** A última fatura fechada já foi paga? null/undefined = deduzir. */
  closed_bill_paid?: boolean | null;
}

export interface CashflowCardTx {
  occurred_on: string;
  amount_cents: number;
  /** expense = compra; income = estorno/crédito; transfer = pagamento da fatura. */
  kind: "expense" | "income" | "transfer";
  category?: string | null;
  description?: string | null;
  account_external_id: string | null;
}

export interface CashflowBill {
  id: string;
  name: string;
  amount_cents: number;
  due_day: number;
  category?: string;
  /** Cobrada no cartão: não sai da conta; se `card_id` vier, entra na fatura daquele cartão. */
  on_card?: boolean;
  card_id?: string | null;
  active?: boolean;
  start_month?: string | null;
  end_month?: string | null;
  installments_total?: number | null;
  /** Paga no mês de hoje. */
  paid?: boolean;
  /** Meses ("YYYY-MM") já pagos. */
  paid_months?: readonly string[];
}

export interface CashflowGoal {
  id: string;
  name: string;
  /** Aporte mensal (ver `goalContributionsFromGoals`). */
  monthly_cents: number;
  /** Quanto falta para a meta: limita a soma dos aportes no horizonte. */
  remaining_cents?: number | null;
  /** Aporte deste mês já feito. */
  done_this_month?: boolean;
}

/**
 * Empréstimo/carnê/financiamento parcelado. É separado das faturas de cartão: cada parcela sai da conta
 * corrente no vencimento e nunca entra em fatura, orçamento de cartão ou revisão de fechamento.
 */
export type CashflowLoanKind = "emprestimo" | "carne" | "financiamento";

export interface CashflowLoanInstallment {
  /** Número da parcela (1..N). */
  number: number;
  dueDate: string;
  amountCents: number;
  paid: boolean;
}

export interface CashflowLoan {
  id: string;
  name: string;
  /** Tipo (usado nos textos: "carnê Loja X"). Sem tipo, os textos usam só o nome. */
  kind?: CashflowLoanKind;
  installments: CashflowLoanInstallment[];
  /** Saldo devedor para quitação informado pelo credor (opcional). */
  outstandingCents?: number | null;
  /** Juros ao mês (fração: 0.05 = 5% a.m.); habilita a sugestão de antecipar parcelas. */
  monthlyRate?: number | null;
}

export interface CashflowInput {
  /** Hoje (YYYY-MM-DD, fuso do app). */
  today: string;
  /** Soma das contas BANK incluídas no saldo (dinheiro de partida). */
  bankBalanceCents: number;
  incomeSources?: readonly CashflowIncomeSource[];
  /**
   * Parcelas recebidas: chave "<sourceId>:<YYYY-MM>" → true/false. Sem a chave, deduz: data < hoje =
   * recebida; data = hoje → `assumeTodayIncomeReceived` (padrão true, conservador).
   */
  incomeReceived?: Readonly<Record<string, boolean>>;
  assumeTodayIncomeReceived?: boolean;
  cards?: readonly CashflowCard[];
  cardTxs?: readonly CashflowCardTx[];
  bills?: readonly CashflowBill[];
  goals?: readonly CashflowGoal[];
  /** Dia do aporte das metas (padrão: dia do maior salário). */
  goalDay?: number | null;
  /** Piso de segurança. Padrão: max(R$ 100, 5% da renda do mês). */
  safetyFloorCents?: number;
  /** Fim da linha do tempo (padrão: último dia do mês que vem). */
  horizonEnd?: string;
  /** Desde quando as transações de cartão estão completas (padrão: a mais antiga). */
  dataStartDate?: string | null;
  /** Fração do gasto livre feita no cartão (0–1). Padrão: 1 se há cartões, senão 0. */
  cardSpendShare?: number;
  /** Revisão do app N dias antes de cada fechamento (padrão 2). */
  checkpointDaysBefore?: number;
  /** Empréstimos/carnês parcelados pagos pela conta corrente (fora dos cartões). */
  loans?: readonly CashflowLoan[];
}

/* ================================ Saída ================================ */

export type CashflowEventKind = "renda" | "conta" | "emprestimo" | "fatura" | "meta";

export interface CashflowEvent {
  id: string;
  date: string;
  kind: CashflowEventKind;
  label: string;
  /** Valor com sinal (+ entrada, − saída), projetado. */
  amountCents: number;
  /** Valor com sinal já comprometido (faturas: só o que já foi gasto/agendado). */
  committedAmountCents: number;
  /** Saldo projetado em conta depois do evento. */
  balanceAfterCents: number;
  refId: string;
  cardId?: string;
  /** Valor estimado (fatura ainda aberta/futura). */
  estimated: boolean;
  /** Atrasado: vencia antes de hoje e foi trazido para hoje. */
  overdue?: boolean;
  /** Parcela de empréstimo/carnê: id do empréstimo e número da parcela. */
  loanId?: string;
  installmentNumber?: number;
}

export interface LoanSummary {
  id: string;
  name: string;
  kind: CashflowLoanKind | null;
  /** Próxima parcela não paga (inclui vencidas); null se tudo pago. */
  nextDueDate: string | null;
  nextAmountCents: number | null;
  /** Parcelas não pagas e a soma nominal delas. */
  remainingCount: number;
  remainingCents: number;
  /** Saldo devedor informado pelo credor (null se não informado). */
  outstandingCents: number | null;
  /** Parcelas com vencimento no mês de hoje (pagas ou não); sem nenhuma, o valor da próxima parcela. */
  monthlyCommitmentCents: number;
  overdueCount: number;
  overdueCents: number;
  /** Vencimento da última parcela não paga (null se quitado). */
  payoffDate: string | null;
  totalInstallments: number;
}

export interface CycleDates {
  /** Primeiro dia do ciclo (dia seguinte ao fechamento anterior). */
  start: string;
  closeDate: string;
  dueDate: string;
  payDate: string;
  /** O dia planejado não cabe em (fechamento, vencimento]: pagamento no vencimento. */
  payDateAdjusted: boolean;
}

export interface CurrentCycle extends CycleDates {
  daysToClose: number;
  cycleDays: number;
  /** Compras líquidas (− estornos) do ciclo até hoje. */
  spentCents: number;
  spentSource: "transações" | "banco";
  /** Já agendado no ciclo depois de hoje (parcelas lançadas, recorrentes no cartão). */
  committedExtraCents: number;
  /** Fatura estimada no fechamento: max(comprometido, média ponderada histórico × ritmo). */
  projectedCloseCents: number;
  historyAvgCents: number;
  historyCycles: number;
}

export interface ClosedBill extends CycleDates {
  /** Quanto falta pagar da fatura fechada. */
  amountCents: number;
  paidCents: number;
  source: "informado" | "banco" | "transações";
  overdue: boolean;
}

export type CardStatus = "a_pagar" | "vencida" | "fecha_hoje" | "aberta";

export interface CardCycleInfo {
  cardId: string;
  name: string;
  /** Fechamento/vencimento desconhecidos: usou 24/1. */
  assumed: boolean;
  closingDay: number;
  dueDay: number;
  plannedPayDay: number | null;
  status: CardStatus;
  current: CurrentCycle;
  /** Última fatura fechada ainda não paga (null se paga ou zerada). */
  closedBill: ClosedBill | null;
  nextCycle: CycleDates & { projectedCents: number };
  warnings: string[];
}

export interface AllowancePeriod {
  fromDate: string;
  /** Dia do próximo salário (exclusivo: o período vai até a véspera). */
  untilDate: string;
  days: number;
  totalCents: number;
  perDayCents: number;
  /** Compromisso que limita o período. */
  bindingDate: string | null;
  bindingLabel: string | null;
  explanation: string;
}

export interface CardBudget {
  cardId: string;
  name: string;
  closeDate: string;
  payDate: string;
  spentCents: number;
  projectedCloseCents: number;
  /** Quanto ainda deve gastar até o fechamento pelo ritmo/histórico. */
  expectedRemainingCents: number;
  /** Máximo sugerido de compras novas até o fechamento (múltiplo de R$ 10). */
  suggestedMaxCents: number;
  /** Folga (acima do piso) no dia do pagamento sem novos gastos; null se fora do horizonte. */
  availableAtPayDateCents: number | null;
  level: "ok" | "atencao" | "risco";
  atRisk: boolean;
  message: string;
}

export interface CashflowAction {
  id: string;
  /** 1 urgente · 2 importante · 3 dica · 4 cadastro. */
  priority: number;
  title: string;
  detail: string;
  /** "fechamento" = ligada ao fechamento de um cartão (vem primeiro na lista, por data de fechamento). */
  group: "fechamento" | "geral";
  cardId?: string;
  /** Fechamento a que a ação se refere (grupo "fechamento"). */
  closeDate?: string;
  date?: string;
  amountCents?: number;
}

/** Dia de revisar o app antes do fechamento de um cartão (fechamento − N dias). */
export interface CardCheckpoint {
  cardId: string;
  name: string;
  closeDate: string;
  checkpointDate: string;
  /** Dias de hoje até o checkpoint (negativo = já passou, dentro da janela). */
  daysToCheckpoint: number;
  daysToClose: number;
  isCheckpointToday: boolean;
  /** Hoje está em [checkpoint, fechamento]. */
  inWindow: boolean;
}

export type ClosingStatus = "ok" | "atencao" | "estourado";

/** Revisão de fechamento: o que fazer nos dias que faltam para o cartão fechar. */
export interface ClosingReview {
  cardId: string;
  name: string;
  start: string;
  closeDate: string;
  checkpointDate: string;
  payDate: string;
  daysToClose: number;
  inWindow: boolean;
  /** Compras líquidas no ciclo até hoje e quantidade de lançamentos. */
  spentCents: number;
  purchaseCount: number;
  /** spent + já agendado no ciclo. */
  committedCents: number;
  projectedBillCents: number;
  /** Quanto ainda pode gastar no cartão até o fechamento mantendo o plano (= orçamento do cartão). */
  roomCents: number;
  /** Teto absoluto: acima disso a fatura (somada ao esperado nos outros cartões) deixa o saldo abaixo do piso. */
  hardLimitCents: number;
  /** Folga acima do piso no dia do pagamento, sem novas compras; null fora do horizonte. */
  availableAtPayDateCents: number | null;
  status: ClosingStatus;
  actions: CashflowAction[];
}

export interface CashflowPlan {
  today: string;
  horizonEnd: string;
  /** Até onde o gasto livre foi planejado (véspera do 1º salário após o horizonte). */
  allowanceEnd: string;
  startBalanceCents: number;
  safetyFloorCents: number;
  monthlyIncomeCents: number;
  mainPayDay: number | null;
  goalDay: number;
  cardSpendShare: number;
  cards: CardCycleInfo[];
  timeline: CashflowEvent[];
  endBalanceCents: number;
  lowest: { date: string; balanceCents: number; label: string };
  goesNegative: boolean;
  firstNegativeDate: string | null;
  belowFloor: boolean;
  /** Menor saldo sem nenhum gasto novo (só compromissos já feitos). */
  committedLowest: { date: string; balanceCents: number; label: string };
  /** Período de hoje até o próximo salário. */
  allowance: AllowancePeriod;
  allowances: AllowancePeriod[];
  cardBudgets: CardBudget[];
  /** Empréstimos/carnês (separados dos cartões). */
  loans: LoanSummary[];
  /** Parcelas de empréstimos/carnês do mês ÷ renda do mês (0 sem parcelas; 1 se há parcela e não há renda). */
  debtCommitmentShare: number;
  checkpointDaysBefore: number;
  /** Um por cartão (ciclo atual), por data do checkpoint. */
  checkpoints: CardCheckpoint[];
  /** O checkpoint mais próximo (o primeiro da lista); null sem cartões. */
  nextCheckpoint: CardCheckpoint | null;
  /** Cartões em janela de checkpoint; sem nenhum, os do fechamento mais próximo. */
  closingReviews: ClosingReview[];
  closingReview: ClosingReview | null;
  /** Ações: primeiro as de fechamento (por data de fechamento), depois as gerais (por prioridade). */
  actions: CashflowAction[];
  warnings: string[];
}

/* ============================ Constantes ============================ */

export const DEFAULT_CLOSING_DAY = 24;
export const DEFAULT_DUE_DAY = 1;
export const MIN_SAFETY_FLOOR_CENTS = 10_000;
/** Ganho mínimo no saldo mínimo para sugerir trocar o dia de pagamento de uma fatura. */
export const MOVE_PAYMENT_MIN_GAIN_CENTS = 5_000;
/** Revisão padrão: 2 dias antes do fechamento. */
export const DEFAULT_CHECKPOINT_DAYS_BEFORE = 2;

const KIND_ORDER: Record<CashflowEventKind, number> = { renda: 0, conta: 1, emprestimo: 2, fatura: 3, meta: 4 };
/** Acima disto (parcelas ÷ renda) o plano sugere reduzir dívidas. */
export const DEBT_COMMITMENT_ALERT_SHARE = 0.15;
/** Avisa parcela que vence em até N dias quando o saldo projetado fica baixo. */
export const LOAN_UPCOMING_DAYS = 5;
/** Juros evitados mínimos para sugerir antecipar parcelas. */
export const PREPAY_MIN_SAVINGS_CENTS = 1_000;

/* ============================ Datas ============================ */

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

function assertDate(s: string, what = "Data"): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? "")) throw new Error(`${what} inválida: ${s}`);
  const [, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`${what} inválida: ${s}`);
}

function toUTC(d: string): number {
  const [y, m, dd] = d.split("-").map(Number);
  return Date.UTC(y, m - 1, dd);
}
function fromUTC(ms: number): string {
  const x = new Date(ms);
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}
/** Soma dias a "YYYY-MM-DD". */
export function addDays(date: string, n: number): string {
  return fromUTC(toUTC(date) + n * DAY_MS);
}
/** Dias de `a` até `b` (b − a). */
export function diffDays(a: string, b: string): number {
  return Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
}
const ymOf = (d: string) => d.slice(0, 7);
const dayOf = (d: string) => Number(d.slice(8, 10));
function lastDayOfMonth(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
/** Data do dia `day` no mês "YYYY-MM"; dia inexistente vira o último dia (31 → 30, 29/30/31 → 28 em fev). */
export function dateInMonth(ym: string, day: number): string {
  return `${ym}-${pad(Math.min(Math.max(1, Math.trunc(day)), lastDayOfMonth(ym)))}`;
}
export function endOfMonth(ym: string): string {
  return dateInMonth(ym, 31);
}
function monthsInRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = ymOf(from); m <= ymOf(to); m = addMonthsYm(m, 1)) out.push(m);
  return out;
}
/** "dd/mm" */
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
/** "dia 18" */
const dia = (d: string) => `dia ${dayOf(d)}`;
const brl = (c: number) => formatBRL(c).replace(/,00$/, "");
const floorTens = (c: number) => Math.max(0, Math.floor(c / 1000) * 1000);
const validDay = (n: number | null | undefined): n is number => typeof n === "number" && n >= 1 && n <= 31;

/* ============================ Ciclo do cartão ============================ */

/** Calendário de um cartão: fechamentos, vencimentos e dia de pagamento. */
export interface CardSchedule {
  closingDay: number;
  dueDay: number;
  plannedPayDay: number | null;
  assumed: boolean;
  currentClose: string;
  prevClose: string;
  /** Fechamento seguinte a `close`. */
  nextCloseOf(close: string): string;
  /** Fechamento anterior a `close`. */
  prevCloseOf(close: string): string;
  /** Fechamento do ciclo que contém a data (compras no dia do fechamento entram nele). */
  closeFor(date: string): string;
  /** Datas completas do ciclo que fecha em `close`. */
  cycle(close: string): CycleDates;
}

export function buildCardSchedule(card: CashflowCard, today: string): CardSchedule {
  const ncd = card.next_close_date && /^\d{4}-\d{2}-\d{2}$/.test(card.next_close_date) ? card.next_close_date : null;
  const ndd = card.next_due_date && /^\d{4}-\d{2}-\d{2}$/.test(card.next_due_date) ? card.next_due_date : null;
  const closingKnown = validDay(card.closing_day) ? card.closing_day : ncd ? dayOf(ncd) : null;
  const dueKnown = validDay(card.due_day) ? card.due_day : ndd ? dayOf(ndd) : null;
  const assumed = closingKnown == null || dueKnown == null;
  const closingDay = closingKnown ?? DEFAULT_CLOSING_DAY;
  const dueDay = dueKnown ?? DEFAULT_DUE_DAY;
  const plannedPayDay = validDay(card.planned_pay_day) ? card.planned_pay_day : null;

  const closeIn = (ym: string) => dateInMonth(ym, closingDay);
  const nextCloseOf = (close: string) => {
    let c = closeIn(addMonthsYm(ymOf(close), 1));
    while (diffDays(close, c) < 15) c = closeIn(addMonthsYm(ymOf(c), 1));
    return c;
  };
  const prevCloseOf = (close: string) => {
    let c = closeIn(addMonthsYm(ymOf(close), -1));
    while (diffDays(c, close) < 15) c = closeIn(addMonthsYm(ymOf(c), -1));
    return c;
  };

  let currentClose: string;
  if (ncd && ncd >= today && diffDays(today, ncd) <= 45) currentClose = ncd;
  else {
    currentClose = closeIn(ymOf(today));
    if (currentClose < today) currentClose = closeIn(addMonthsYm(ymOf(today), 1));
  }
  const prevClose = prevCloseOf(currentClose);

  const closeFor = (date: string) => {
    if (date > prevClose && date <= currentClose) return currentClose;
    let c = currentClose;
    if (date > currentClose) {
      while (c < date) c = nextCloseOf(c);
      return c;
    }
    c = prevClose;
    while (prevCloseOf(c) >= date) c = prevCloseOf(c);
    return c;
  };

  const dueFor = (close: string) => {
    if (ndd && ndd > close && ndd <= nextCloseOf(close) && (close === currentClose || close === prevClose)) return ndd;
    let d = dateInMonth(ymOf(close), dueDay);
    if (d <= close) d = dateInMonth(addMonthsYm(ymOf(close), 1), dueDay);
    return d;
  };

  const payFor = (close: string, due: string): { payDate: string; payDateAdjusted: boolean } => {
    if (plannedPayDay == null) return { payDate: due, payDateAdjusted: false };
    let cand = dateInMonth(ymOf(due), plannedPayDay);
    if (cand > due) cand = dateInMonth(addMonthsYm(ymOf(due), -1), plannedPayDay);
    if (cand <= close) return { payDate: due, payDateAdjusted: true };
    return { payDate: cand, payDateAdjusted: false };
  };

  const cycle = (close: string): CycleDates => {
    const dueDate = dueFor(close);
    return { start: addDays(prevCloseOf(close), 1), closeDate: close, dueDate, ...payFor(close, dueDate) };
  };

  return { closingDay, dueDay, plannedPayDay, assumed, currentClose, prevClose, nextCloseOf, prevCloseOf, closeFor, cycle };
}

/* ============================ Helpers de dados ============================ */

const isPayment = (t: CashflowCardTx) =>
  t.kind === "transfer" || (t.kind === "income" && (t.category ?? "") === "Transferências");

/** Compras − estornos em (fromExcl, toIncl]. */
function netPurchases(txs: readonly CashflowCardTx[], fromExcl: string, toIncl: string): number {
  let s = 0;
  for (const t of txs) {
    if (t.occurred_on <= fromExcl || t.occurred_on > toIncl) continue;
    if (t.kind === "expense") s += t.amount_cents;
    else if (t.kind === "income" && !isPayment(t)) s -= t.amount_cents;
  }
  return s;
}

function paymentsIn(txs: readonly CashflowCardTx[], fromExcl: string, toIncl: string): number {
  let s = 0;
  for (const t of txs) if (t.occurred_on > fromExcl && t.occurred_on <= toIncl && isPayment(t)) s += Math.abs(t.amount_cents);
  return s;
}

function toRecurringDef(b: CashflowBill): RecurringDef {
  return {
    id: b.id,
    name: b.name,
    amount_cents: b.amount_cents,
    category: b.category ?? "Outros",
    due_day: b.due_day,
    active: b.active,
    on_card: b.on_card,
    start_month: b.start_month ?? null,
    end_month: b.end_month ?? null,
    installments_total: b.installments_total ?? null,
  };
}

function billPaidIn(b: CashflowBill, month: string, today: string): boolean {
  if (b.paid_months?.some((m) => ymOf(m) === month)) return true;
  return month === ymOf(today) && b.paid === true;
}

/** Recorrentes no cartão `cardId` com cobrança em (fromExcl, toIncl], depois de hoje e não pagas. */
function onCardRecurring(bills: readonly CashflowBill[], cardId: string, fromExcl: string, toIncl: string, today: string): number {
  let s = 0;
  for (const b of bills) {
    if (!b.on_card || b.card_id !== cardId) continue;
    const def = toRecurringDef(b);
    for (const m of monthsInRange(addDays(fromExcl, 1), toIncl)) {
      const d = dateInMonth(m, b.due_day);
      if (d <= fromExcl || d > toIncl || d <= today) continue;
      if (!isRecurringValidInMonth(def, m) || billPaidIn(b, m, today)) continue;
      s += b.amount_cents;
    }
  }
  return s;
}

/** Aporte mensal das metas (mesma regra do planner: falta ÷ meses, arredondado para cima em R$ 1). */
export function goalContributionsFromGoals(
  goals: readonly { id: string; name: string; target_cents: number; saved_cents: number; target_date: string }[],
  today: string,
): CashflowGoal[] {
  const out: CashflowGoal[] = [];
  for (const g of goals) {
    const remaining = Math.max(0, g.target_cents - g.saved_cents);
    if (remaining === 0) continue;
    const monthsLeft = Math.max(1, monthsBetween(today, g.target_date));
    out.push({
      id: g.id,
      name: g.name,
      monthly_cents: Math.min(remaining, Math.ceil(remaining / monthsLeft / 100) * 100),
      remaining_cents: remaining,
    });
  }
  return out;
}

/* ============================ Empréstimos / carnês ============================ */

const LOAN_NOUN: Record<CashflowLoanKind, string> = { emprestimo: "empréstimo", carne: "carnê", financiamento: "financiamento" };
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Nome para os textos: "carnê Loja X" (com tipo) ou só o nome (sem tipo / nome já começa com o tipo). */
export function loanTitle(loan: Pick<CashflowLoan, "name" | "kind">): string {
  if (!loan.kind) return loan.name;
  const noun = LOAN_NOUN[loan.kind];
  return fold(loan.name).startsWith(fold(noun)) ? loan.name : `${noun} ${loan.name}`;
}

const isValidDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** Parcelas válidas, ordenadas por vencimento, e o total de parcelas (N). */
function loanInstallments(loan: CashflowLoan): { list: CashflowLoanInstallment[]; total: number } {
  const list = (loan.installments ?? [])
    .filter((i) => isValidDate(i.dueDate) && Number.isFinite(i.amountCents) && i.amountCents > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number);
  const total = Math.max(list.length, ...list.map((i) => i.number), 0);
  return { list, total };
}

function summarizeLoan(loan: CashflowLoan, today: string): LoanSummary {
  const { list, total } = loanInstallments(loan);
  const unpaid = list.filter((i) => !i.paid);
  const overdue = unpaid.filter((i) => i.dueDate < today);
  const thisMonth = list.filter((i) => ymOf(i.dueDate) === ymOf(today)).reduce((s, i) => s + i.amountCents, 0);
  const next = unpaid[0] ?? null;
  return {
    id: loan.id,
    name: loan.name,
    kind: loan.kind ?? null,
    nextDueDate: next?.dueDate ?? null,
    nextAmountCents: next?.amountCents ?? null,
    remainingCount: unpaid.length,
    remainingCents: unpaid.reduce((s, i) => s + i.amountCents, 0),
    outstandingCents: typeof loan.outstandingCents === "number" ? loan.outstandingCents : null,
    monthlyCommitmentCents: thisMonth > 0 ? thisMonth : (next?.amountCents ?? 0),
    overdueCount: overdue.length,
    overdueCents: overdue.reduce((s, i) => s + i.amountCents, 0),
    payoffDate: unpaid.length ? unpaid[unpaid.length - 1].dueDate : null,
    totalInstallments: total,
  };
}

/* ============================ Cartões: análise ============================ */

interface CardAnalysis {
  card: CashflowCard;
  schedule: CardSchedule;
  txs: CashflowCardTx[];
  info: CardCycleInfo;
  /** Fatura estimada por ciclo (para ciclos futuros). */
  estPerCycleCents: number;
  /** Gasto estimado por dia (peso no gasto livre). */
  dailyWeight: number;
  /** Lançamentos de compra no ciclo atual até hoje. */
  purchaseCount: number;
}

function analyzeCard(
  card: CashflowCard,
  today: string,
  allTxs: readonly CashflowCardTx[],
  bills: readonly CashflowBill[],
  dataStart: string | null,
): CardAnalysis {
  const sch = buildCardSchedule(card, today);
  const ext = card.external_id ?? card.id;
  const txs = allTxs.filter((t) => t.account_external_id === ext);
  const warnings: string[] = [];

  const cur = sch.cycle(sch.currentClose);
  const cycleDays = diffDays(sch.prevClose, sch.currentClose);
  const elapsed = Math.min(cycleDays, Math.max(1, diffDays(sch.prevClose, today)));
  const daysToClose = diffDays(today, sch.currentClose);

  const txSpent = Math.max(0, netPurchases(txs, sch.prevClose, today < sch.currentClose ? today : sch.currentClose));
  const futureInCycle = today < sch.currentClose ? Math.max(0, netPurchases(txs, today, sch.currentClose)) : 0;
  const recurringExtra = onCardRecurring(bills, card.id, sch.prevClose, sch.currentClose, today);

  // Histórico: ciclos fechados inteiramente cobertos pelos dados.
  const hist: number[] = [];
  let c = sch.prevClose;
  for (let k = 0; k < MAX_HISTORY_MONTHS; k++) {
    const p = sch.prevCloseOf(c);
    if (!dataStart || addDays(p, 1) < dataStart) break;
    hist.push(Math.max(0, netPurchases(txs, p, c)));
    c = p;
  }
  const historyAvg = hist.length ? Math.round(hist.reduce((a, b) => a + b, 0) / hist.length) : 0;

  // Fatura fechada (prevClose) ainda a pagar?
  const prev = sch.cycle(sch.prevClose);
  const balance = typeof card.balance_cents === "number" ? card.balance_cents : null;
  const txClosedBill = Math.max(0, netPurchases(txs, sch.prevCloseOf(sch.prevClose), sch.prevClose));
  const paidTx = paymentsIn(txs, sch.prevClose, today);
  let pending: boolean;
  let overdue = false;
  if (card.closed_bill_paid === true) pending = false;
  else if (card.closed_bill_paid === false) {
    pending = true;
    overdue = prev.dueDate < today;
  } else if (card.closed_bill_cents != null) pending = card.closed_bill_cents > 0 && prev.dueDate >= today;
  else if (prev.dueDate < today) pending = false;
  else if (txClosedBill > 0 && paidTx >= txClosedBill - 100) pending = false;
  else if (prev.payDate < today) {
    // Já passou o dia planejado: só considera em aberto se o banco ainda mostra mais que o ciclo atual.
    pending = balance != null ? balance > txSpent + futureInCycle + 100 : false;
    if (!pending) warnings.push(`Considerei a fatura ${card.name} de ${dm(prev.closeDate)} como paga em ${dm(prev.payDate)}; confirme.`);
  } else pending = true;

  let closedBill: ClosedBill | null = null;
  let spent = txSpent;
  let spentSource: CurrentCycle["spentSource"] = "transações";
  if (pending) {
    let amount: number;
    let source: ClosedBill["source"];
    if (card.closed_bill_cents != null) {
      amount = Math.max(0, card.closed_bill_cents);
      source = "informado";
    } else if (balance != null && balance > 0) {
      amount = Math.max(0, balance - txSpent - futureInCycle);
      source = "banco";
    } else {
      amount = Math.max(0, txClosedBill - paidTx);
      source = "transações";
    }
    if (amount > 0) closedBill = { ...prev, amountCents: amount, paidCents: source === "transações" ? paidTx : 0, source, overdue };
  } else if (balance != null && balance > txSpent + futureInCycle) {
    // Sem fatura fechada pendente, o saldo do banco é o ciclo atual (cartão manual ou transações incompletas).
    spent = balance - futureInCycle;
    spentSource = "banco";
  }

  const committed = spent + futureInCycle + recurringExtra;
  const pace = (spent / Math.max(elapsed, MIN_PACE_DAYS)) * cycleDays;
  const w = elapsed / cycleDays;
  const expected = hist.length ? (1 - w) * historyAvg + w * pace : pace;
  const projectedClose = Math.max(committed, Math.round(expected));
  const estPerCycle = hist.length ? historyAvg : projectedClose;

  const nextClose = sch.nextCloseOf(sch.currentClose);
  const nextDates = sch.cycle(nextClose);
  const nextCommitted =
    Math.max(0, netPurchases(txs, sch.currentClose, nextClose)) + onCardRecurring(bills, card.id, sch.currentClose, nextClose, today);

  if (sch.assumed) warnings.push(`Sem fechamento/vencimento do ${card.name}: usei fecha dia ${DEFAULT_CLOSING_DAY} e vence dia ${DEFAULT_DUE_DAY}.`);
  if (cur.payDateAdjusted && sch.plannedPayDay != null) {
    warnings.push(
      `${card.name}: o dia ${sch.plannedPayDay} de pagamento cai depois do vencimento (${dm(cur.dueDate)}) ou antes do fechamento; considerei o pagamento no vencimento.`,
    );
  }
  if (overdue && closedBill) warnings.push(`Fatura ${card.name} venceu em ${dm(closedBill.dueDate)} e não está paga: pague hoje para parar os juros.`);

  const status: CardStatus = closedBill ? (closedBill.overdue ? "vencida" : "a_pagar") : daysToClose === 0 ? "fecha_hoje" : "aberta";

  const info: CardCycleInfo = {
    cardId: card.id,
    name: card.name,
    assumed: sch.assumed,
    closingDay: sch.closingDay,
    dueDay: sch.dueDay,
    plannedPayDay: sch.plannedPayDay,
    status,
    current: {
      ...cur,
      daysToClose,
      cycleDays,
      spentCents: spent,
      spentSource,
      committedExtraCents: futureInCycle + recurringExtra,
      projectedCloseCents: projectedClose,
      historyAvgCents: historyAvg,
      historyCycles: hist.length,
    },
    closedBill,
    nextCycle: { ...nextDates, projectedCents: Math.max(nextCommitted, estPerCycle) },
    warnings,
  };
  const purchaseCount = txs.filter((t) => t.kind === "expense" && t.occurred_on > sch.prevClose && t.occurred_on <= today).length;
  return { card, schedule: sch, txs, info, estPerCycleCents: estPerCycle, dailyWeight: estPerCycle / Math.max(1, cycleDays), purchaseCount };
}

/* ============================ Eventos ============================ */

interface RawEvent {
  id: string;
  date: string;
  kind: CashflowEventKind;
  label: string;
  amount: number;
  committed: number;
  refId: string;
  cardId?: string;
  estimated: boolean;
  overdue?: boolean;
  /** Para faturas: (fechamento, vencimento] — janela onde o pagamento pode ser movido. */
  window?: { close: string; due: string };
  loanId?: string;
  installmentNumber?: number;
}

function sortEvents<T extends { date: string; kind: CashflowEventKind; label: string; id: string }>(evs: T[]): T[] {
  return evs.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
  );
}

function incomeDates(sources: readonly CashflowIncomeSource[], from: string, to: string): { src: CashflowIncomeSource; month: string; date: string }[] {
  const out: { src: CashflowIncomeSource; month: string; date: string }[] = [];
  for (const m of monthsInRange(from, to)) {
    for (const s of sources) {
      if (!validDay(s.pay_day) || !isIncomeValidInMonth(s, m)) continue;
      const date = dateInMonth(m, s.pay_day);
      if (date >= from && date <= to) out.push({ src: s, month: m, date });
    }
  }
  return out;
}

interface EventCtx {
  today: string;
  end: string;
  incomeSources: readonly CashflowIncomeSource[];
  incomeReceived: Readonly<Record<string, boolean>>;
  assumeTodayReceived: boolean;
  bills: readonly CashflowBill[];
  goals: readonly CashflowGoal[];
  goalDay: number;
  cards: CardAnalysis[];
  loans: readonly CashflowLoan[];
}

function buildEvents(ctx: EventCtx): RawEvent[] {
  const { today, end } = ctx;
  const evs: RawEvent[] = [];

  // Renda (parcelas). Recebidas não entram; atrasadas (marcadas como não recebidas) vêm para hoje.
  for (const m of monthsInRange(today, end)) {
    for (const s of ctx.incomeSources) {
      if (!validDay(s.pay_day) || !isIncomeValidInMonth(s, m)) continue;
      const date = dateInMonth(m, s.pay_day);
      if (date > end) continue;
      const key = `${s.id}:${m}`;
      const flag = ctx.incomeReceived[key];
      const received = flag !== undefined ? flag : date < today || (date === today && ctx.assumeTodayReceived);
      if (received) continue;
      if (date < today && m !== ymOf(today)) continue;
      const late = date < today;
      evs.push({
        id: `renda:${key}`,
        date: late ? today : date,
        kind: "renda",
        label: late ? `${s.name} (atrasado, era ${dm(date)})` : s.name,
        amount: s.amount_cents,
        committed: s.amount_cents,
        refId: s.id,
        estimated: false,
        overdue: late || undefined,
      });
    }
  }

  // Contas fixas fora do cartão, não pagas.
  for (const b of ctx.bills) {
    if (b.on_card) continue;
    const def = toRecurringDef(b);
    for (const m of monthsInRange(today, end)) {
      if (!isRecurringValidInMonth(def, m) || billPaidIn(b, m, today)) continue;
      const due = dateInMonth(m, b.due_day);
      if (due > end) continue;
      const late = due < today;
      evs.push({
        id: `conta:${b.id}:${m}`,
        date: late ? today : due,
        kind: "conta",
        label: late ? `${b.name} (vencida em ${dm(due)})` : b.name,
        amount: -b.amount_cents,
        committed: -b.amount_cents,
        refId: b.id,
        estimated: false,
        overdue: late || undefined,
      });
    }
  }

  // Empréstimos/carnês: parcelas não pagas saem da conta no vencimento (nunca entram em fatura de cartão);
  // vencidas vêm para hoje.
  for (const loan of ctx.loans) {
    const { list, total } = loanInstallments(loan);
    const title = loanTitle(loan);
    for (const inst of list) {
      if (inst.paid || inst.dueDate > end) continue;
      const late = inst.dueDate < today;
      const base = `Parcela ${inst.number}/${total} — ${title}`;
      evs.push({
        id: `emprestimo:${loan.id}:${inst.number}`,
        date: late ? today : inst.dueDate,
        kind: "emprestimo",
        label: late ? `${base} (vencida em ${dm(inst.dueDate)})` : base,
        amount: -inst.amountCents,
        committed: -inst.amountCents,
        refId: loan.id,
        estimated: false,
        overdue: late || undefined,
        loanId: loan.id,
        installmentNumber: inst.number,
      });
    }
  }

  // Metas: aporte no dia configurado; a deste mês só se ainda não passou e não foi feita.
  for (const g of ctx.goals) {
    if (!(g.monthly_cents > 0)) continue;
    let left = g.remaining_cents != null ? Math.max(0, g.remaining_cents) : Number.POSITIVE_INFINITY;
    for (const m of monthsInRange(today, end)) {
      const date = dateInMonth(m, ctx.goalDay);
      if (date > end || date < today) continue;
      if (m === ymOf(today) && g.done_this_month) continue;
      const amt = Math.min(g.monthly_cents, left);
      if (amt <= 0) break;
      left -= amt;
      evs.push({
        id: `meta:${g.id}:${m}`,
        date,
        kind: "meta",
        label: `Guardar para ${g.name}`,
        amount: -amt,
        committed: -amt,
        refId: g.id,
        estimated: false,
      });
    }
  }

  // Faturas.
  for (const a of ctx.cards) {
    const { info, schedule } = a;
    if (info.closedBill) {
      const cb = info.closedBill;
      const late = cb.payDate < today;
      evs.push({
        id: `fatura:${info.cardId}:${cb.closeDate}`,
        date: late ? today : cb.payDate,
        kind: "fatura",
        label: `Fatura ${info.name} (fechou ${dm(cb.closeDate)})`,
        amount: -cb.amountCents,
        committed: -cb.amountCents,
        refId: info.cardId,
        cardId: info.cardId,
        estimated: false,
        overdue: cb.overdue || undefined,
        window: { close: cb.closeDate, due: cb.dueDate },
      });
    }
    // Ciclo atual e futuros cujo pagamento cai no horizonte.
    let close = schedule.currentClose;
    for (let k = 0; k < 4; k++) {
      const cyc = k === 0 ? info.current : schedule.cycle(close);
      if (cyc.payDate > end) break;
      let amount: number;
      let committed: number;
      if (k === 0) {
        amount = info.current.projectedCloseCents;
        committed = info.current.spentCents + info.current.committedExtraCents;
      } else {
        const prevC = schedule.prevCloseOf(close);
        committed = Math.max(0, netPurchases(a.txs, prevC, close)) + onCardRecurring(ctx.bills, info.cardId, prevC, close, today);
        amount = Math.max(committed, a.estPerCycleCents);
      }
      if (amount > 0) {
        evs.push({
          id: `fatura:${info.cardId}:${close}`,
          date: cyc.payDate < today ? today : cyc.payDate,
          kind: "fatura",
          label: `Fatura ${info.name} (fecha ${dm(close)})`,
          amount: -amount,
          committed: -committed,
          refId: info.cardId,
          cardId: info.cardId,
          estimated: true,
          window: { close, due: cyc.dueDate },
        });
      }
      close = schedule.nextCloseOf(close);
    }
  }

  return sortEvents(evs);
}

function runBalance(start: number, evs: RawEvent[], mode: "amount" | "committed"): number[] {
  let b = start;
  return evs.map((e) => (b += mode === "amount" ? e.amount : e.committed));
}

function lowestOf(today: string, start: number, evs: RawEvent[], bals: number[]): { date: string; balanceCents: number; label: string } {
  let low = { date: today, balanceCents: start, label: "Saldo de hoje" };
  evs.forEach((e, i) => {
    if (bals[i] < low.balanceCents) low = { date: e.date, balanceCents: bals[i], label: e.label };
  });
  return low;
}

/* ============================ Gasto livre ============================ */

interface Checkpoint {
  date: string;
  /** Ordem dentro do dia: −1 antes da renda; KIND_ORDER do evento; 99 = final (inclui tudo). */
  order: number;
  slack0: number;
  label: string;
  final?: boolean;
}

interface AllowanceSolution {
  /** Centavos por dia, índice 0 = hoje. */
  rates: number[];
  /** Compromisso que limitou cada dia. */
  binding: (Checkpoint | null)[];
}

/**
 * Taxa diária máxima por "corda esticada": W[e][i] = fração do gasto do dia i que já saiu da conta no
 * compromisso e. Restrição: folga_e − Σ W·taxa ≥ min(0, folga_e sem gasto novo).
 */
function solveAllowance(checkpoints: Checkpoint[], W: number[][], N: number, tailStart: number): AllowanceSolution {
  const rates = new Array<number>(N).fill(0);
  const binding = new Array<Checkpoint | null>(N).fill(null);
  const assigned = new Array<boolean>(N).fill(false);
  let start = 0;
  while (start < N) {
    let best: { r: number; last: number; e: number } | null = null;
    for (let e = 0; e < checkpoints.length; e++) {
      let used = 0;
      for (let i = 0; i < start; i++) used += W[e][i] * rates[i];
      let A = 0;
      let last = -1;
      for (let i = start; i < N; i++) {
        if (W[e][i] > 0) {
          A += W[e][i];
          last = i;
        }
      }
      if (A <= 1e-12) continue;
      const base = checkpoints[e].slack0 - used;
      const r = base > 0 ? Math.floor(base / A + 1e-9) : 0;
      if (!best || r < best.r || (r === best.r && last > best.last)) best = { r, last, e };
    }
    if (!best) break;
    for (let i = start; i <= best.last; i++) {
      rates[i] = best.r;
      binding[i] = checkpoints[best.e];
      assigned[i] = true;
    }
    start = best.last + 1;
  }
  // Cauda: dias cuja compra no cartão só é paga depois do horizonte. Nenhum compromisso do horizonte
  // limita esses dias por inteiro, então mantêm o ritmo do dia anterior (nunca mais que ele).
  for (let i = Math.max(1, tailStart); i < N; i++) {
    const prev = rates[i - 1];
    if (!assigned[i] || rates[i] > prev) {
      rates[i] = prev;
      binding[i] = binding[i - 1];
    }
  }
  return { rates, binding };
}

/* ============================ Motor ============================ */

export function buildCashflow(input: CashflowInput): CashflowPlan {
  const today = input.today;
  assertDate(today);
  const horizonEnd = input.horizonEnd ?? endOfMonth(addMonthsYm(ymOf(today), 1));
  assertDate(horizonEnd, "Horizonte");
  if (horizonEnd < today) throw new Error(`Horizonte antes de hoje: ${horizonEnd}`);

  const incomeSources = input.incomeSources ?? [];
  const bills = input.bills ?? [];
  const goals = input.goals ?? [];
  const cardTxs = input.cardTxs ?? [];
  const loans = input.loans ?? [];
  const warnings: string[] = [];

  /* ---------- Renda, piso, dia das metas ---------- */
  const monthlyIncomeCents = incomeSources.filter((s) => isIncomeValidInMonth(s, ymOf(today))).reduce((t, s) => t + s.amount_cents, 0);
  const safetyFloorCents =
    input.safetyFloorCents != null ? Math.max(0, input.safetyFloorCents) : Math.max(MIN_SAFETY_FLOOR_CENTS, Math.round(monthlyIncomeCents * SAFETY_MARGIN_RATE));
  const salaryLike = incomeSources
    .filter((s) => validDay(s.pay_day) && isIncomeValidInMonth(s, ymOf(today)))
    .filter((s) => !s.kind || s.kind === "salario" || s.kind === "beneficio");
  const main = [...salaryLike].sort((a, b) => b.amount_cents - a.amount_cents || (b.pay_day ?? 0) - (a.pay_day ?? 0))[0];
  const mainPayDay = main?.pay_day ?? null;
  const goalDay = validDay(input.goalDay) ? input.goalDay : (mainPayDay ?? 31);
  for (const s of incomeSources) {
    if (!validDay(s.pay_day) && isIncomeValidInMonth(s, ymOf(today))) {
      warnings.push(`${s.name} não tem dia de pagamento: ficou fora da linha do tempo.`);
    }
  }

  /* ---------- Cartões ---------- */
  const dataStart =
    input.dataStartDate !== undefined
      ? input.dataStartDate
      : cardTxs.length
        ? cardTxs.reduce((m, t) => (t.occurred_on < m ? t.occurred_on : m), cardTxs[0].occurred_on)
        : null;
  const activeCards = (input.cards ?? []).filter((c) => c.include_in_balance !== false);
  const analyses = activeCards.map((c) => analyzeCard(c, today, cardTxs, bills, dataStart));
  for (const a of analyses) warnings.push(...a.info.warnings);
  const cardSpendShare = Math.min(1, Math.max(0, input.cardSpendShare ?? (analyses.length ? 1 : 0)));

  /* ---------- Horizonte do gasto livre: véspera do 1º salário após o horizonte ---------- */
  const after = incomeDates(incomeSources, addDays(horizonEnd, 1), endOfMonth(addMonthsYm(ymOf(horizonEnd), 2)));
  const nextIncomeAfter = after.length ? after.map((x) => x.date).sort()[0] : null;
  const allowanceEnd = nextIncomeAfter ? addDays(nextIncomeAfter, -1) : horizonEnd;

  const ctx: EventCtx = {
    today,
    end: allowanceEnd,
    incomeSources,
    incomeReceived: input.incomeReceived ?? {},
    assumeTodayReceived: input.assumeTodayIncomeReceived ?? true,
    bills,
    goals,
    goalDay,
    cards: analyses,
    loans,
  };
  const allEvents = buildEvents(ctx);
  const start = input.bankBalanceCents;

  /* ---------- Linha do tempo (projetada) ---------- */
  const horizonEvents = allEvents.filter((e) => e.date <= horizonEnd);
  const projBals = runBalance(start, horizonEvents, "amount");
  const timeline: CashflowEvent[] = horizonEvents.map((e, i) => ({
    id: e.id,
    date: e.date,
    kind: e.kind,
    label: e.label,
    amountCents: e.amount,
    committedAmountCents: e.committed,
    balanceAfterCents: projBals[i],
    refId: e.refId,
    ...(e.cardId ? { cardId: e.cardId } : {}),
    estimated: e.estimated,
    ...(e.overdue ? { overdue: true } : {}),
    ...(e.loanId ? { loanId: e.loanId, installmentNumber: e.installmentNumber } : {}),
  }));
  const endBalanceCents = projBals.length ? projBals[projBals.length - 1] : start;
  const lowest = lowestOf(today, start, horizonEvents, projBals);
  const firstNeg = timeline.find((e) => e.balanceAfterCents < 0)?.date ?? (start < 0 ? today : null);
  const committedBals = runBalance(start, horizonEvents, "committed");
  const committedLowest = lowestOf(today, start, horizonEvents, committedBals);

  /* ---------- Gasto livre ---------- */
  const N = diffDays(today, allowanceEnd) + 1;
  const days = Array.from({ length: N }, (_, i) => addDays(today, i));
  const allCommitted = runBalance(start, allEvents, "committed");
  const checkpoints: Checkpoint[] = [];
  allEvents.forEach((e, i) => {
    if (e.kind === "renda") {
      const before = i === 0 ? start : allCommitted[i - 1];
      checkpoints.push({ date: e.date, order: -1, slack0: before - safetyFloorCents, label: `antes de ${e.label}` });
    }
    checkpoints.push({ date: e.date, order: KIND_ORDER[e.kind], slack0: allCommitted[i] - safetyFloorCents, label: e.label });
  });
  const endCommitted = allCommitted.length ? allCommitted[allCommitted.length - 1] : start;
  checkpoints.push({ date: allowanceEnd, order: 99, slack0: endCommitted - safetyFloorCents, label: "saldo final", final: true });

  // Pesos dos cartões no gasto livre.
  const totalWeight = analyses.reduce((s, a) => s + a.dailyWeight, 0);
  const cardWeights = analyses.map((a) => (totalWeight > 0 ? a.dailyWeight / totalWeight : 1 / analyses.length));
  // Saídas do gasto de cada dia: [data, ordem, fração].
  const outflows: { date: string; order: number; w: number }[][] = days.map((d) => {
    const list: { date: string; order: number; w: number }[] = [];
    const cash = analyses.length ? 1 - cardSpendShare : 1;
    if (cash > 0) list.push({ date: d, order: 100, w: cash });
    if (analyses.length && cardSpendShare > 0) {
      analyses.forEach((a, k) => {
        const close = a.schedule.closeFor(d);
        const pay = close === a.schedule.currentClose ? a.info.current.payDate : a.schedule.cycle(close).payDate;
        list.push({ date: pay < today ? today : pay, order: KIND_ORDER.fatura, w: cardSpendShare * cardWeights[k] });
      });
    }
    return list;
  });
  // Peso do gasto do dia i no compromisso: o que já saiu da conta até ele (o final conta tudo que sai até allowanceEnd).
  const W = checkpoints.map((cp) =>
    outflows.map((list) => {
      let s = 0;
      for (const o of list) if (o.date < cp.date || (o.date === cp.date && (cp.final || o.order <= cp.order))) s += o.w;
      return s;
    }),
  );
  const tailIdx = outflows.findIndex((list) => list.some((o) => o.date > allowanceEnd));
  const sol = solveAllowance(checkpoints, W, N, tailIdx < 0 ? N : tailIdx);

  // Períodos: cortes nos dias de salário.
  const boundaries = Array.from(new Set(allEvents.filter((e) => e.kind === "renda" && e.date > today).map((e) => e.date))).sort();
  const cuts = [today, ...boundaries.filter((b) => b <= allowanceEnd), addDays(allowanceEnd, 1)];
  const allowances: AllowancePeriod[] = [];
  for (let p = 0; p + 1 < cuts.length; p++) {
    const from = cuts[p];
    const until = cuts[p + 1];
    if (from > horizonEnd) break;
    const i0 = diffDays(today, from);
    const i1 = diffDays(today, until);
    const n = i1 - i0;
    if (n <= 0) continue;
    let total = 0;
    for (let i = i0; i < i1; i++) total += sol.rates[i];
    const bind = sol.binding[i0];
    const perDay = Math.floor(total / n);
    const bindText = bind
      ? bind.final
        ? ` O limite vem do saldo final em ${dm(bind.date)} (o dinheiro precisa durar até o próximo salário).`
        : ` Ponto mais apertado: ${dm(bind.date)} (${bind.label}).`
      : "";
    const explanation =
      total > 0
        ? `De ${dm(from)} a ${dm(addDays(until, -1))} (${n} ${n === 1 ? "dia" : "dias"}) dá para gastar até ${brl(total)} no total, ` +
          `${brl(perDay)}/dia somando cartão e débito/Pix, sem o saldo ficar abaixo de ${brl(safetyFloorCents)} ` +
          `em nenhum compromisso até ${dm(allowanceEnd)} e com as metas em dia.${bindText}`
        : `De ${dm(from)} a ${dm(addDays(until, -1))} não sobra nada para gastos novos: os compromissos já usam todo o dinheiro ` +
          `acima da reserva de ${brl(safetyFloorCents)}.${bindText}`;
    allowances.push({
      fromDate: from,
      untilDate: until,
      days: n,
      totalCents: total,
      perDayCents: perDay,
      bindingDate: bind?.date ?? null,
      bindingLabel: bind?.label ?? null,
      explanation,
    });
  }

  /* ---------- Orçamento por cartão ---------- */
  const cardBudgets: CardBudget[] = analyses.map((a, k) => {
    const cur = a.info.current;
    const lastIdx = Math.min(N - 1, diffDays(today, cur.closeDate));
    let pool = 0;
    for (let i = 0; i <= lastIdx; i++) pool += sol.rates[i];
    const suggested = floorTens(pool * cardSpendShare * cardWeights[k]);
    const expectedRemaining = Math.max(0, cur.projectedCloseCents - cur.spentCents - cur.committedExtraCents);
    let available: number | null = null;
    if (cur.payDate <= allowanceEnd) {
      for (const cp of checkpoints) {
        if (cp.date > cur.payDate || (cp.date === cur.payDate && cp.order >= KIND_ORDER.fatura)) {
          available = available == null ? cp.slack0 : Math.min(available, cp.slack0);
        }
      }
    }
    const level: CardBudget["level"] =
      expectedRemaining > suggested ? "risco" : expectedRemaining > suggested * 0.8 ? "atencao" : "ok";
    const payIncome = allEvents.find((e) => e.kind === "renda" && e.date === cur.payDate);
    const payText = payIncome ? `no salário do ${dia(cur.payDate)}` : `no pagamento de ${dm(cur.payDate)}`;
    const closeText = cur.daysToClose === 0 ? "fecha hoje" : `fecha ${dia(cur.closeDate)}`;
    const message =
      `Fatura ${a.info.name} ${closeText}: já tem ${brl(cur.spentCents + cur.committedExtraCents)}; ` +
      (suggested > 0
        ? `para caber ${payText} gaste no máximo ${brl(suggested)} até o fechamento.`
        : `não cabe mais nada até o fechamento para caber ${payText}.`);
    return {
      cardId: a.info.cardId,
      name: a.info.name,
      closeDate: cur.closeDate,
      payDate: cur.payDate,
      spentCents: cur.spentCents,
      projectedCloseCents: cur.projectedCloseCents,
      expectedRemainingCents: expectedRemaining,
      suggestedMaxCents: suggested,
      availableAtPayDateCents: available,
      level,
      atRisk: level === "risco",
      message,
    };
  });

  /* ---------- Ações ---------- */
  type ActionDraft = Omit<CashflowAction, "group"> & { group?: CashflowAction["group"] };
  const actions: ActionDraft[] = [];

  if (firstNeg) {
    const neg = timeline.find((e) => e.balanceAfterCents < 0);
    actions.push({
      id: "saldo-negativo",
      priority: 1,
      title: `Saldo fica negativo em ${dm(firstNeg)}`,
      detail:
        `Pelo ritmo atual, depois de "${neg?.label ?? "hoje"}" a conta fica em ${brl(neg?.balanceAfterCents ?? start)}. ` +
        `O ponto mais baixo é ${brl(lowest.balanceCents)} em ${dm(lowest.date)}. Segure gastos no cartão e no débito até lá ` +
        `ou antecipe alguma entrada; cheque especial custa mais de 8% a.m.`,
      date: firstNeg,
      amountCents: lowest.balanceCents,
    });
  } else if (lowest.balanceCents < safetyFloorCents) {
    actions.push({
      id: "saldo-abaixo-reserva",
      priority: 1,
      title: `Saldo fica apertado em ${dm(lowest.date)}`,
      detail: `O saldo chega a ${brl(lowest.balanceCents)} em ${dm(lowest.date)} (${lowest.label}), abaixo da reserva mínima de ${brl(safetyFloorCents)}.`,
      date: lowest.date,
      amountCents: lowest.balanceCents,
    });
  }
  if (committedLowest.balanceCents < safetyFloorCents) {
    actions.push({
      id: "compromissos-acima-do-saldo",
      priority: 1,
      title: `Até ${dm(committedLowest.date)}, evite débito e Pix`,
      detail:
        `Mesmo sem nenhuma compra nova, os compromissos já marcados levam o saldo a ${brl(committedLowest.balanceCents)} em ` +
        `${dm(committedLowest.date)} (${committedLowest.label}). Qualquer gasto no débito/Pix antes disso piora esse ponto.`,
      date: committedLowest.date,
      amountCents: committedLowest.balanceCents,
    });
  }

  for (const a of analyses) {
    const cb = a.info.closedBill;
    if (!cb) continue;
    const payOn = cb.payDate < today ? today : cb.payDate;
    actions.push({
      id: `pagar-fatura:${a.info.cardId}`,
      priority: cb.overdue || diffDays(today, payOn) <= 7 ? 1 : 2,
      title: cb.overdue
        ? `Pague hoje a fatura ${a.info.name} (${brl(cb.amountCents)}), vencida em ${dm(cb.dueDate)}`
        : `Pague a fatura ${a.info.name} de ${brl(cb.amountCents)} em ${dm(payOn)}`,
      detail: `Fechou em ${dm(cb.closeDate)} e vence em ${dm(cb.dueDate)}. Pague o valor total: rotativo e parcelamento de fatura são os juros mais caros do país.`,
      cardId: a.info.cardId,
      date: payOn,
      amountCents: cb.amountCents,
    });
  }

  /* ---------- Checkpoints de fechamento (revisão N dias antes) ---------- */
  const checkpointDaysBefore = Math.max(0, Math.trunc(input.checkpointDaysBefore ?? DEFAULT_CHECKPOINT_DAYS_BEFORE));
  const checkpointsByCard: CardCheckpoint[] = analyses
    .map((a) => {
      const closeDate = a.info.current.closeDate;
      const checkpointDate = addDays(closeDate, -checkpointDaysBefore);
      return {
        cardId: a.info.cardId,
        name: a.info.name,
        closeDate,
        checkpointDate,
        daysToCheckpoint: diffDays(today, checkpointDate),
        daysToClose: diffDays(today, closeDate),
        isCheckpointToday: checkpointDate === today,
        inWindow: today >= checkpointDate && today <= closeDate,
      };
    })
    .sort((x, y) => x.checkpointDate.localeCompare(y.checkpointDate) || x.name.localeCompare(y.name));

  /* ---------- Revisão de fechamento ---------- */
  const inWindow = checkpointsByCard.filter((c) => c.inWindow);
  const nearestClose = checkpointsByCard.length ? checkpointsByCard.map((c) => c.closeDate).sort()[0] : null;
  const reviewed = inWindow.length ? inWindow : checkpointsByCard.filter((c) => c.closeDate === nearestClose);
  const reviewedIds = new Set(reviewed.map((c) => c.cardId));
  const closingReviews: ClosingReview[] = reviewed
    .map((cp) => {
      const k = analyses.findIndex((x) => x.info.cardId === cp.cardId);
      const a = analyses[k];
      const b = cardBudgets[k];
      const cur = a.info.current;
      const others = cardBudgets.filter((o, j) => j !== k && o.payDate <= allowanceEnd).reduce((s, o) => s + o.expectedRemainingCents, 0);
      const available = b.availableAtPayDateCents;
      const hardLimit = available == null ? b.suggestedMaxCents : floorTens(available - others);
      const status: ClosingStatus =
        (available != null && available < 0) || b.expectedRemainingCents > Math.max(hardLimit, b.suggestedMaxCents)
          ? "estourado"
          : b.expectedRemainingCents > b.suggestedMaxCents
            ? "atencao"
            : "ok";
      const d = cp.daysToClose;
      const daysText = d === 0 ? `O ${a.info.name} fecha hoje` : d === 1 ? `Falta 1 dia para fechar o ${a.info.name}` : `Faltam ${d} dias para fechar o ${a.info.name}`;
      const payDay = dia(cur.payDate);
      const base = { group: "fechamento" as const, cardId: a.info.cardId, closeDate: cur.closeDate };
      const reviewActions: CashflowAction[] = [];
      reviewActions.push({
        ...base,
        id: `fechamento-limite:${a.info.cardId}`,
        priority: status === "ok" ? 2 : 1,
        title:
          available != null && available < 0
            ? `${daysText}: a fatura já não cabe no ${payDay}; não use mais esse cartão até o fechamento`
            : b.suggestedMaxCents > 0
              ? `${daysText}: você pode gastar até ${brl(b.suggestedMaxCents)} no cartão até o ${dia(cur.closeDate)} sem apertar o ${payDay}`
              : `${daysText}: evite novas compras nele até o ${dia(cur.closeDate)} para não apertar o ${payDay}`,
        detail:
          `Já tem ${brl(cur.spentCents + cur.committedExtraCents)} neste ciclo (${a.purchaseCount} ${a.purchaseCount === 1 ? "lançamento" : "lançamentos"}); ` +
          `fatura estimada em ${brl(cur.projectedCloseCents)}, paga em ${dm(cur.payDate)}. ` +
          `Teto absoluto: ${brl(Math.max(0, hardLimit))} — acima disso o saldo fica abaixo de ${brl(safetyFloorCents)} depois das contas fixas e metas.` +
          (status !== "ok" ? ` Pelo ritmo ainda entrariam ${brl(b.expectedRemainingCents)}: segure as compras nele.` : ""),
        date: cur.closeDate,
        amountCents: b.suggestedMaxCents,
      });
      const nextPay = a.info.nextCycle.payDate;
      const nextText = ymOf(nextPay) === addMonthsYm(ymOf(cur.closeDate), 1) ? `${dia(nextPay)} do mês que vem` : `${dia(nextPay)} (${dm(nextPay)})`;
      reviewActions.push({
        ...base,
        id: `fechamento-segurar:${a.info.cardId}`,
        priority: 2,
        title: `Segure compras grandes no ${a.info.name} até o ${dia(addDays(cur.closeDate, 1))}: entram só na fatura que você paga no ${nextText}`,
        detail: `Depois do fechamento em ${dm(cur.closeDate)}, a compra só é cobrada em ${dm(nextPay)} — quase um mês a mais de prazo sem juros.`,
        date: addDays(cur.closeDate, 1),
      });
      reviewActions.push({
        ...base,
        id: `fechamento-revisar:${a.info.cardId}`,
        priority: cp.inWindow ? 2 : 3,
        title: `Revise os lançamentos e categorias deste ciclo do ${a.info.name}`,
        detail:
          `De ${dm(cur.start)} a ${dm(cur.closeDate)}: ${a.purchaseCount} ${a.purchaseCount === 1 ? "lançamento" : "lançamentos"} somando ${brl(cur.spentCents)}. ` +
          `Confira compras que não reconhece, parcelas e estornos antes de a fatura fechar.`,
        date: cp.checkpointDate < today ? today : cp.checkpointDate,
      });
      return {
        cardId: a.info.cardId,
        name: a.info.name,
        start: cur.start,
        closeDate: cur.closeDate,
        checkpointDate: cp.checkpointDate,
        payDate: cur.payDate,
        daysToClose: d,
        inWindow: cp.inWindow,
        spentCents: cur.spentCents,
        purchaseCount: a.purchaseCount,
        committedCents: cur.spentCents + cur.committedExtraCents,
        projectedBillCents: cur.projectedCloseCents,
        roomCents: b.suggestedMaxCents,
        hardLimitCents: Math.max(0, hardLimit),
        availableAtPayDateCents: available,
        status,
        actions: reviewActions,
      };
    })
    .sort((x, y) => x.closeDate.localeCompare(y.closeDate) || x.name.localeCompare(y.name));
  for (const r of closingReviews) actions.push(...r.actions);

  for (const b of cardBudgets) {
    const a = analyses.find((x) => x.info.cardId === b.cardId)!;
    if (a.info.current.daysToClose > 40 || reviewedIds.has(b.cardId)) continue;
    actions.push({
      group: "fechamento",
      closeDate: b.closeDate,
      id: `limite-cartao:${b.cardId}`,
      priority: b.atRisk ? 1 : 2,
      title: b.message,
      detail:
        `Pelo ritmo/histórico ainda devem entrar ${brl(b.expectedRemainingCents)} nesse cartão até ${dm(b.closeDate)}; ` +
        `a fatura (estimada em ${brl(b.projectedCloseCents)}) será paga em ${dm(b.payDate)}.` +
        (b.atRisk ? " Nesse ritmo a fatura não cabe: reduza as compras nele até o fechamento." : ""),
      cardId: b.cardId,
      date: b.closeDate,
      amountCents: b.suggestedMaxCents,
    });
  }

  // Trocar o dia de pagamento de uma fatura (dentro de fechamento < dia ≤ vencimento) quando melhora o saldo mínimo.
  const incomeEventDates = Array.from(new Set(horizonEvents.filter((e) => e.kind === "renda").map((e) => e.date)));
  const baseMin = Math.min(start, ...projBals);
  for (const ev of horizonEvents) {
    if (ev.kind !== "fatura" || !ev.window) continue;
    const name = analyses.find((x) => x.info.cardId === ev.cardId)?.info.name ?? "";
    let best: { date: string; min: number } | null = null;
    for (const d of incomeEventDates) {
      if (d === ev.date || d <= ev.window.close || d > ev.window.due || d < today) continue;
      const moved = sortEvents(horizonEvents.map((e) => (e === ev ? { ...e, date: d } : e)));
      const min = Math.min(start, ...runBalance(start, moved, "amount"));
      if (!best || min > best.min) best = { date: d, min };
    }
    if (best && best.min - baseMin >= MOVE_PAYMENT_MIN_GAIN_CENTS) {
      const earlier = best.date < ev.date;
      actions.push({
        id: `mover-pagamento:${ev.id}`,
        priority: 2,
        title: earlier
          ? `Pague a fatura do ${name} com o dinheiro do ${dia(best.date)} para aliviar o ${dia(ev.date)}`
          : `Pague a fatura do ${name} com o dinheiro do ${dia(best.date)} em vez do ${dia(ev.date)}`,
        detail:
          `Ela vence em ${dm(ev.window.due)}, então dá para pagar em ${dm(best.date)}. ` +
          `O menor saldo do período sobe de ${brl(baseMin)} para ${brl(best.min)}.`,
        cardId: ev.cardId,
        date: best.date,
        amountCents: -ev.amount,
      });
    }
  }
  // Dia planejado inválido (cai depois do vencimento): sugere o salário que cabe na janela.
  for (const a of analyses) {
    const cyc = a.info.closedBill ?? a.info.current;
    if (!cyc.payDateAdjusted || a.info.plannedPayDay == null) continue;
    const fit = incomeDates(incomeSources, addDays(cyc.closeDate, 1), cyc.dueDate)
      .map((x) => x.date)
      .filter((d) => d >= today)
      .sort()
      .pop();
    actions.push({
      id: `dia-pagamento:${a.info.cardId}`,
      priority: 2,
      title: fit
        ? `Pague a fatura do ${a.info.name} com o dinheiro do ${dia(fit)}`
        : `Pague a fatura do ${a.info.name} até ${dm(cyc.dueDate)}`,
      detail:
        `O dia ${a.info.plannedPayDay} que você planejou cai depois do vencimento (${dm(cyc.dueDate)}) — pagar depois gera juros e multa. ` +
        (fit ? `O salário de ${dm(fit)} cai entre o fechamento e o vencimento.` : `Considerei o pagamento no dia do vencimento.`),
      cardId: a.info.cardId,
      date: fit ?? cyc.dueDate,
    });
  }

  // Dica do ciclo: compra grande logo depois do fechamento.
  const groups = new Map<string, { close: string; pay: string; names: string[] }>();
  for (const a of analyses) {
    if (reviewedIds.has(a.info.cardId)) continue; // a revisão de fechamento já traz a dica
    const close = a.info.current.closeDate;
    const pay = a.info.nextCycle.payDate;
    const key = `${close}|${pay}`;
    const g = groups.get(key) ?? { close, pay, names: [] };
    g.names.push(a.info.name);
    groups.set(key, g);
  }
  for (const g of Array.from(groups.values()).sort((x, y) => x.close.localeCompare(y.close))) {
    const sameMonthPay = ymOf(g.pay) === addMonthsYm(ymOf(g.close), 1) ? "do mês que vem" : `de ${dm(g.pay)}`;
    actions.push({
      group: "fechamento",
      closeDate: g.close,
      id: `dica-fechamento:${g.close}`,
      priority: 3,
      title: `Compras no ${g.names.join(", ")} depois do ${dia(g.close)} só serão pagas no ${dia(g.pay)} ${sameMonthPay}`,
      detail:
        `O ciclo fecha em ${dm(g.close)}. Se precisar fazer uma compra grande, deixe para ${dm(addDays(g.close, 1))} ou depois: ` +
        `ela entra na fatura paga em ${dm(g.pay)} e você ganha cerca de um mês de prazo sem juros.`,
      date: addDays(g.close, 1),
    });
  }

  /* ---------- Empréstimos / carnês (grupo "geral", fora dos cartões) ---------- */
  const loanSummaries = loans.map((l) => summarizeLoan(l, today));
  const loanMonthlyCents = loanSummaries.reduce((s, l) => s + l.monthlyCommitmentCents, 0);
  const debtCommitmentShare = loanMonthlyCents <= 0 ? 0 : monthlyIncomeCents > 0 ? loanMonthlyCents / monthlyIncomeCents : 1;

  loans.forEach((loan, k) => {
    const sum = loanSummaries[k];
    const { list, total } = loanInstallments(loan);
    const title = loanTitle(loan);
    const unpaid = list.filter((i) => !i.paid);
    const overdue = unpaid.filter((i) => i.dueDate < today);
    if (overdue.length) {
      const first = overdue[0];
      warnings.push(`Parcela ${first.number}/${total} do ${title} venceu em ${dm(first.dueDate)} e não está paga.`);
      actions.push({
        id: `parcela-vencida:${loan.id}`,
        priority: 1,
        title:
          overdue.length === 1
            ? `Parcela ${first.number}/${total} do ${title} venceu dia ${dm(first.dueDate)}: pague hoje para evitar juros e multa`
            : `${overdue.length} parcelas do ${title} estão vencidas desde ${dm(first.dueDate)}: pague hoje ${brl(sum.overdueCents)} para evitar juros e multa`,
        detail:
          `${brl(sum.overdueCents)} em atraso (${overdue.map((i) => `${i.number}/${total} de ${dm(i.dueDate)}`).join(", ")}). ` +
          `Atraso gera multa (até 2%), juros de mora e pode negativar o CPF. Pague pela conta corrente — não use o cartão nem o cheque especial para isso. ` +
          `Se não couber, ligue para o credor e peça para renegociar antes de atrasar mais.`,
        date: today,
        amountCents: sum.overdueCents,
      });
    }
    // Próxima parcela em até N dias com saldo projetado baixo depois dela.
    for (const inst of unpaid) {
      if (inst.dueDate < today) continue;
      if (diffDays(today, inst.dueDate) > LOAN_UPCOMING_DAYS) break;
      const ev = timeline.find((e) => e.id === `emprestimo:${loan.id}:${inst.number}`);
      if (!ev) continue;
      const low = ev.balanceAfterCents < safetyFloorCents;
      const when = inst.dueDate === today ? "vence hoje" : `vence dia ${dm(inst.dueDate)}`;
      actions.push({
        id: `parcela-proxima:${loan.id}:${inst.number}`,
        priority: ev.balanceAfterCents < 0 ? 1 : low ? 2 : 3,
        title: low
          ? `Parcela ${inst.number}/${total} do ${title} (${brl(inst.amountCents)}) ${when}: o saldo fica em ${brl(ev.balanceAfterCents)}`
          : `Parcela ${inst.number}/${total} do ${title} (${brl(inst.amountCents)}) ${when}`,
        detail: low
          ? `Depois de pagar a parcela a conta fica em ${brl(ev.balanceAfterCents)}, abaixo da reserva mínima de ${brl(safetyFloorCents)}. ` +
            `Até lá evite débito/Pix e compras que não são essenciais; a parcela tem prioridade sobre gastos novos.`
          : `Deixe ${brl(inst.amountCents)} separado na conta para pagar em dia (sai da conta corrente, não da fatura do cartão).`,
        date: inst.dueDate,
        amountCents: inst.amountCents,
      });
    }
  });

  if (debtCommitmentShare > DEBT_COMMITMENT_ALERT_SHARE) {
    const pctText = `${(debtCommitmentShare * 100).toFixed(1).replace(".", ",")}%`;
    const names = loanSummaries.filter((l) => l.monthlyCommitmentCents > 0).map((l) => loanTitle({ name: l.name, kind: l.kind ?? undefined }));
    actions.push({
      id: "dividas-comprometimento",
      priority: 2,
      title: `Parcelas de empréstimos/carnês levam ${pctText} da renda (${brl(loanMonthlyCents)}/mês): acima dos 15% saudáveis`,
      detail:
        `Parcelas: ${names.join(", ")}. Não assuma novas parcelas até baixar esse número. ` +
        `Quite primeiro a de maior juros (método avalanche); peça ao credor desconto para quitar à vista ou renegociar; ` +
        `veja a portabilidade de crédito (levar a dívida para um banco com juros menores é direito seu) e compare sempre pelo CET. ` +
        `Consulte o Registrato do Banco Central (gratuito) para ver todas as dívidas no seu CPF.`,
      amountCents: loanMonthlyCents,
    });
  }

  // Antecipar parcelas: só com sobra acima do piso em todo o período (≈ 2 meses, até a véspera do salário
  // depois do horizonte), metas já descontadas, nada vencido e saldo nunca abaixo da reserva mínima.
  const anyOverdue = loanSummaries.some((l) => l.overdueCount > 0) || analyses.some((a) => a.info.closedBill?.overdue);
  if (!anyOverdue && !firstNeg && start >= safetyFloorCents && lowest.balanceCents >= safetyFloorCents && committedLowest.balanceCents >= safetyFloorCents) {
    const allProj = runBalance(start, allEvents, "amount");
    let spare = Math.min(start, ...allProj) - safetyFloorCents;
    const rateOf = (l: CashflowLoan) => {
      const r = typeof l.monthlyRate === "number" && Number.isFinite(l.monthlyRate) ? l.monthlyRate : 0;
      return r >= 1 ? r / 100 : r; // aceita "5" como 5% a.m.
    };
    const byRate = [...loans].filter((l) => rateOf(l) > 0).sort((x, y) => rateOf(y) - rateOf(x));
    for (const loan of byRate) {
      if (spare <= 0) break;
      const i = rateOf(loan);
      const { list, total } = loanInstallments(loan);
      // Antecipa as últimas parcelas (as mais distantes têm o maior desconto de juros), fora do período planejado.
      const candidates = list.filter((x) => !x.paid && x.dueDate > allowanceEnd).sort((a, b) => b.dueDate.localeCompare(a.dueDate));
      const picked: { inst: CashflowLoanInstallment; pv: number }[] = [];
      let pvSum = 0;
      for (const inst of candidates) {
        const months = diffDays(today, inst.dueDate) / 30;
        const pv = Math.round(inst.amountCents / Math.pow(1 + i, months));
        if (pvSum + pv > spare) break;
        picked.push({ inst, pv });
        pvSum += pv;
      }
      const nominal = picked.reduce((s, p) => s + p.inst.amountCents, 0);
      const saved = nominal - pvSum;
      if (!picked.length || saved < PREPAY_MIN_SAVINGS_CENTS) continue;
      spare -= pvSum;
      const title = loanTitle(loan);
      const nums = picked.map((p) => p.inst.number).sort((a, b) => a - b);
      const which = nums.length === 1 ? `a parcela ${nums[0]}/${total}` : `as ${nums.length} últimas parcelas (${nums.map((n) => `${n}/${total}`).join(", ")})`;
      const annual = Math.pow(1 + i, 12) - 1;
      const pctTxt = (x: number) => `${(x * 100).toFixed(1).replace(".", ",")}%`;
      actions.push({
        id: `antecipar:${loan.id}`,
        priority: 3,
        title: `Antecipe ${which} do ${title}: paga cerca de ${brl(pvSum)} em vez de ${brl(nominal)} (${brl(saved)} de juros a menos)`,
        detail:
          `Com juros de ${pctTxt(i)} a.m. (${pctTxt(annual)} a.a.), antecipar dá desconto proporcional dos juros (direito previsto no Código de Defesa do Consumidor, art. 52 §2º). ` +
          `Valor presente ≈ ${brl(pvSum)} contra ${brl(nominal)} nominais. Mesmo pagando isso hoje, o saldo projetado não fica abaixo da reserva mínima de ` +
          `${brl(safetyFloorCents)} até ${dm(allowanceEnd)}, com as metas em dia. Peça ao credor o valor com desconto no app antes de pagar e ` +
          `só faça se a reserva de emergência (pelo menos 1 mês de custo de vida) já estiver guardada fora da conta corrente.`,
        date: today,
        amountCents: pvSum,
      });
    }
  }

  if (allowances[0]) {
    const al = allowances[0];
    actions.push({
      id: "gasto-ate-salario",
      priority: 2,
      title: `Até ${dm(addDays(al.untilDate, -1))}: no máximo ${brl(al.perDayCents)}/dia (${brl(al.totalCents)} no total)`,
      detail: al.explanation,
      date: al.untilDate,
      amountCents: al.totalCents,
    });
  }

  for (const a of analyses) {
    if (!a.info.assumed) continue;
    actions.push({
      id: `cadastrar-ciclo:${a.info.cardId}`,
      priority: 4,
      title: `Informe o fechamento e o vencimento do ${a.info.name}`,
      detail: `Sem esses dias usei fecha ${DEFAULT_CLOSING_DAY} e vence ${DEFAULT_DUE_DAY}; as datas e limites desse cartão podem estar errados.`,
      cardId: a.info.cardId,
    });
  }

  // Ordem: primeiro as de fechamento (por data de fechamento, depois prioridade), depois as gerais.
  const alertRank = (id: string) => (id === "saldo-negativo" ? 0 : id === "saldo-abaixo-reserva" ? 1 : 2);
  const kindRank = (id: string) => (id.startsWith("fechamento-limite") ? 0 : id.startsWith("fechamento-segurar") ? 1 : id.startsWith("fechamento-revisar") ? 2 : 3);
  const finalActions: CashflowAction[] = actions.map((a) => ({ ...a, group: a.group ?? "geral" }));
  finalActions.sort((x, y) => {
    if (x.group !== y.group) return x.group === "fechamento" ? -1 : 1;
    if (x.group === "fechamento") {
      return (
        (x.closeDate ?? "").localeCompare(y.closeDate ?? "") ||
        x.priority - y.priority ||
        (x.cardId ?? "").localeCompare(y.cardId ?? "") ||
        kindRank(x.id) - kindRank(y.id) ||
        x.id.localeCompare(y.id)
      );
    }
    return (
      x.priority - y.priority ||
      alertRank(x.id) - alertRank(y.id) ||
      (x.date ?? "9999").localeCompare(y.date ?? "9999") ||
      x.id.localeCompare(y.id)
    );
  });

  if (start < safetyFloorCents) warnings.push(`O saldo de hoje (${brl(start)}) já está abaixo da reserva mínima de ${brl(safetyFloorCents)}.`);

  const emptyAllowance: AllowancePeriod = {
    fromDate: today,
    untilDate: addDays(allowanceEnd, 1),
    days: 0,
    totalCents: 0,
    perDayCents: 0,
    bindingDate: null,
    bindingLabel: null,
    explanation: "Sem período para planejar.",
  };

  return {
    today,
    horizonEnd,
    allowanceEnd,
    startBalanceCents: start,
    safetyFloorCents,
    monthlyIncomeCents,
    mainPayDay,
    goalDay,
    cardSpendShare,
    cards: analyses.map((a) => a.info),
    timeline,
    endBalanceCents,
    lowest,
    goesNegative: firstNeg != null,
    firstNegativeDate: firstNeg,
    belowFloor: lowest.balanceCents < safetyFloorCents,
    committedLowest,
    allowance: allowances[0] ?? emptyAllowance,
    allowances,
    cardBudgets,
    loans: loanSummaries,
    debtCommitmentShare,
    checkpointDaysBefore,
    checkpoints: checkpointsByCard,
    nextCheckpoint: checkpointsByCard[0] ?? null,
    closingReviews,
    closingReview: closingReviews[0] ?? null,
    actions: finalActions,
    warnings,
  };
}
