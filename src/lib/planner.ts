/**
 * Motor determinístico do "plano de ação" do mês. Funções puras, sem I/O.
 *
 * Convenções (iguais a insights.ts / money.ts):
 *  - dinheiro sempre em centavos inteiros;
 *  - datas em "YYYY-MM-DD" (data de calendário do fuso do app; não usamos `Date` local
 *    para evitar deslocamento de fuso);
 *  - textos em pt-BR, valores formatados com `formatBRL` (sem ",00" quando o valor é redondo).
 *
 * Visão geral do cálculo:
 *  1. Renda do mês = renda cadastrada válida no mês (é a base do plano). Só sem renda cadastrada
 *     usa o salário que entrou (categoria Salário). Outros créditos (Pix de amigos, estornos,
 *     reembolsos) aparecem como "outras entradas" e NÃO entram na renda do plano.
 *  2. Fixos = contas recorrentes (pagas + a pagar). As pagas JÁ estão nas transações do mês,
 *     então o valor delas é descontado da categoria correspondente para não contar duas vezes.
 *  3. Variáveis = gastos de consumo (exclui NON_SPENDING_CATEGORIES, como em insights.ts) −
 *     contas recorrentes. Projeção do resto do mês por categoria:
 *       esperado = (1 − w)·médiaHistórica + w·ritmoAtual,  w = dia/diasDoMês
 *       ritmoAtual = gasto / max(dia, 7) · diasDoMês   (mín. de 7 dias amortece o início do mês)
 *       total projetado = max(gasto até agora, esperado)
 *     Sem histórico, w = 1 (só ritmo). Categorias "de boleto" (Moradia, Educação, Impostos,
 *     Dívidas) não são extrapoladas pelo ritmo: total = max(gasto, média histórica).
 *  4. Saldo projetado = renda − fixos − variáveis projetadas.
 *     Status: verde se saldo ≥ aportes das metas no mês; amarelo se ≥ 0; vermelho se < 0.
 *  5. Orçamentos sugeridos: base = média histórica da categoria (ou projeção do mês sem
 *     histórico). Se renda − fixos − metas − margem (5% da renda) não cobre a soma das bases,
 *     corta por camadas: jogos/tarifas → desejos (proporcional) → semi-essenciais → essenciais
 *     (pouco). Saúde, Moradia, Educação, Dívidas e Impostos não são cortados.
 */
import { NON_SPENDING_CATEGORIES, stripAccents, normalizeMerchant } from "./categorize";
import { resolveIncome } from "./income";
import type { Tx } from "./insights";
import { formatBRL } from "./money";

/* ================================ Tipos ================================ */

export interface RecurringBill {
  id: string;
  name: string;
  amount_cents: number;
  category: string;
  /** Dia de vencimento (1–31). */
  due_day: number;
  /** true = já casada com uma transação deste mês (portanto já está em currentMonthTxs). */
  paid: boolean;
  /** Cobrada no cartão de crédito: não sai do saldo em conta até o pagamento da fatura. */
  on_card?: boolean;
}

export interface Goal {
  id: string;
  name: string;
  target_cents: number;
  saved_cents: number;
  /** YYYY-MM-DD */
  target_date: string;
}

export interface PlannerInput {
  /** Data de hoje (YYYY-MM-DD) no calendário do fuso do app — use `todayInAppTimezone()`. */
  today: string;
  /** Renda líquida mensal cadastrada (ou salário real). 0 se desconhecida. */
  monthlyIncomeCents: number;
  /** Contas fixas do mês corrente. */
  recurring?: RecurringBill[];
  /**
   * Contas fixas válidas no MÊS QUE VEM (vigência/parcelas do mês seguinte), usadas em "até o salário"
   * quando o salário só cai no mês que vem. Sem isso, usa as do mês corrente como aproximação.
   */
  recurringNextMonth?: RecurringBill[];
  /** Transações do mês corrente (outras datas são ignoradas). */
  currentMonthTxs: Tx[];
  /** Até 3 meses completos anteriores (meses mais antigos ou o mês corrente são ignorados). */
  history?: Tx[];
  goals?: Goal[];
  /** Limites definidos pelo usuário, por categoria, em centavos. */
  budgets?: Record<string, number>;
  /** Soma dos saldos de conta corrente. */
  bankBalanceCents?: number;
  /** Fatura(s) de cartão em aberto. */
  creditCardOpenCents?: number;
  /** Margem de segurança sobre a renda (padrão 0,05 = 5%). */
  safetyMarginRate?: number;
  /** Próximo pagamento de salário (ver `nextPayday` em income.ts). */
  nextPayday?: { date: string; amountCents: number } | null;
}

export type PlanStatus = "verde" | "amarelo" | "vermelho";

export interface CategoryForecast {
  category: string;
  /** Gasto variável no mês até agora (já sem as contas recorrentes pagas). */
  spentCents: number;
  /** Média mensal histórica (variável, sem recorrentes); 0 sem histórico. */
  historyAvgCents: number;
  projectedRestCents: number;
  projectedTotalCents: number;
  userLimitCents?: number;
}

export interface MonthForecast {
  incomeCents: number;
  incomeSource: "transações" | "renda cadastrada" | "nenhuma";
  /** Salário que já entrou no mês (categoria Salário). Informativo quando há renda cadastrada. */
  salaryReceivedCents: number;
  /** Outras entradas do mês (Pix recebidos, estornos, reembolsos): não contam como renda do plano. */
  otherInflowCents: number;
  fixedCents: number;
  fixedPaidCents: number;
  fixedUnpaidCents: number;
  variableSpentCents: number;
  variableProjectedRestCents: number;
  variableProjectedTotalCents: number;
  /** renda − fixos − variáveis projetadas (antes de guardar para as metas). */
  projectedBalanceCents: number;
  /** Soma do aporte mensal necessário das metas ativas. */
  goalNeedCents: number;
  status: PlanStatus;
  byCategory: CategoryForecast[];
}

export interface GoalPlan {
  id: string;
  name: string;
  targetCents: number;
  savedCents: number;
  remainingCents: number;
  targetDate: string;
  /** Meses de aporte até a data-alvo (mínimo 1). */
  monthsLeft: number;
  /** Aporte mensal necessário, arredondado para cima em R$ 1 (0 se concluída). */
  monthlyNeededCents: number;
  /** Concluída, ou o saldo projetado do mês (distribuído por prazo) cobre o aporte. */
  onTrack: boolean;
  completed: boolean;
  /** Prazo já passou e ainda falta dinheiro. */
  overdue: boolean;
  /** Data viável (YYYY-MM-DD) quando o prazo atual não cabe no orçamento; senão null. */
  suggestedTargetDate: string | null;
  message: string;
}

export interface SuggestedBudget {
  category: string;
  /** Base: média histórica (ou projeção do mês sem histórico). */
  baselineCents: number;
  limitCents: number;
  cutCents: number;
  essential: boolean;
  userLimitCents?: number;
}

export interface BudgetCheck {
  /** true se renda − fixos − Σlimites − metas ≥ margem de segurança. */
  feasible: boolean;
  safetyMarginCents: number;
  baselineVariableCents: number;
  suggestedVariableCents: number;
  /** Quanto precisava ser cortado das bases (0 se já cabia). */
  gapCents: number;
  /** Corte total aplicado nos limites sugeridos. */
  totalCutCents: number;
  /** renda − fixos − Σlimites − metas (deveria ser ≥ margem). */
  freeCashAfterCents: number;
  /** Quanto sobra por mês para metas com os limites sugeridos (renda − fixos − Σlimites − margem). */
  goalCapacityCents: number;
}

export interface PlanAction {
  id: string;
  title: string;
  detail: string;
  monthlySavingCents: number;
  category?: string;
  /** 1 urgente · 2 cortes/ações para as metas · 3 hábitos · 4 opcional. */
  priority: number;
}

export interface CashPosition {
  bankBalanceCents: number;
  creditCardOpenCents: number;
  /** saldo em conta − fatura em aberto */
  netCents: number;
  /** netCents cobre as contas fixas ainda não pagas? */
  coversUnpaidFixed: boolean;
}

export interface MonthPlan {
  today: string;
  /** YYYY-MM */
  month: string;
  daysInMonth: number;
  /** Dias restantes, incluindo hoje. */
  remainingDays: number;
  /** Quantos meses de histórico foram usados (0–3). */
  historyMonths: number;
  forecast: MonthForecast;
  /** Quanto pode gastar por dia (variáveis), incluindo hoje, para fechar no verde. Nunca negativo. */
  dailyAllowanceCents: number;
  /** renda − fixos − variáveis já gastas − metas − boletos variáveis esperados. Pode ser negativo. */
  variableAvailableCents: number;
  goals: GoalPlan[];
  suggestedBudgets: SuggestedBudget[];
  budgetCheck: BudgetCheck;
  actions: PlanAction[];
  warnings: string[];
  cash?: CashPosition;
  /** Próximo dia de salário (YYYY-MM-DD) ou null se nenhuma renda tem dia de pagamento. */
  nextPayday: string | null;
  /** Dias de hoje até o salário (0 = hoje). */
  daysUntilPayday: number | null;
  /** Contas fixas fora do cartão a pagar antes do próximo salário. */
  unpaidFixedBeforePaydayCents: number | null;
  /**
   * Quanto pode gastar por dia até o salário com o dinheiro que está na conta:
   * (saldo em conta − contas fixas a pagar antes do salário) / dias até o salário. Nunca negativo.
   * null sem saldo de conta, sem dia de pagamento ou se o salário cai hoje.
   */
  untilPaydayAllowanceCents: number | null;
}

/* ============================ Constantes ============================ */

/** Margem de segurança padrão: 5% da renda. */
export const SAFETY_MARGIN_RATE = 0.05;
/** Mínimo de dias usado para calcular o ritmo (evita extrapolar 1 compra do dia 1). */
export const MIN_PACE_DAYS = 7;
export const MAX_HISTORY_MONTHS = 3;

/** Essenciais: cortados pouco ou nada. */
export const ESSENTIAL_CATEGORIES = ["Mercado", "Saúde", "Transporte", "Moradia", "Educação", "Dívidas", "Impostos"];

/** Categorias pagas como boleto (1x/mês): não extrapolar pelo ritmo diário. */
const LUMPY_CATEGORIES = new Set(["Moradia", "Educação", "Impostos", "Dívidas", "Doações"]);

/**
 * Política de corte: camada (menor = corta primeiro) e corte máximo (fração da base).
 * Dentro da mesma camada o corte é proporcional à capacidade de corte de cada categoria.
 */
export const CUT_POLICY: Record<string, { tier: number; maxCut: number }> = {
  "Tarifas e juros": { tier: 0, maxCut: 1 },
  Jogos: { tier: 0, maxCut: 1 },
  Delivery: { tier: 1, maxCut: 0.6 },
  Restaurantes: { tier: 1, maxCut: 0.5 },
  Compras: { tier: 1, maxCut: 0.6 },
  Lazer: { tier: 1, maxCut: 0.5 },
  Assinaturas: { tier: 1, maxCut: 0.5 },
  "Cuidados pessoais": { tier: 2, maxCut: 0.3 },
  Outros: { tier: 2, maxCut: 0.3 },
  Pets: { tier: 2, maxCut: 0.15 },
  Mercado: { tier: 3, maxCut: 0.1 },
  Transporte: { tier: 3, maxCut: 0.15 },
  Saúde: { tier: 3, maxCut: 0 },
  Moradia: { tier: 3, maxCut: 0 },
  Educação: { tier: 3, maxCut: 0 },
  Dívidas: { tier: 3, maxCut: 0 },
  Impostos: { tier: 3, maxCut: 0 },
  // Doações (dízimo, igreja, ONG): decisão pessoal — o plano não sugere corte; só o limite do usuário vale.
  Doações: { tier: 3, maxCut: 0 },
};
const DEFAULT_POLICY = { tier: 2, maxCut: 0.3 };
const policyOf = (c: string) => CUT_POLICY[c] ?? DEFAULT_POLICY;

/* ============================ Datas ============================ */

function parseDate(s: string): { y: number; m: number; d: number } {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(s ?? "");
  if (!match) throw new Error(`Data inválida: ${s}`);
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = match[3] ? Number(match[3]) : 1;
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`Data inválida: ${s}`);
  return { y, m, d };
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Dias do mês de uma data "YYYY-MM-DD" ou "YYYY-MM". */
export function daysInMonth(date: string): number {
  const { y, m } = parseDate(date);
  return lastDay(y, m);
}

/** Dias restantes no mês, incluindo hoje (dia 30 de um mês de 30 dias → 1). */
export function remainingDays(today: string): number {
  const { d } = parseDate(today);
  return daysInMonth(today) - d + 1;
}

/**
 * Meses completos entre duas datas (pode ser negativo). 26/11 → 26/02 = 3; 26/11 → 25/02 = 2.
 * Fim de mês conta como mês completo (31/01 → 28/02 = 1).
 */
export function monthsBetween(from: string, to: string): number {
  const a = parseDate(from);
  const b = parseDate(to);
  let n = (b.y - a.y) * 12 + (b.m - a.m);
  if (n > 0 && b.d < a.d && b.d !== lastDay(b.y, b.m)) n -= 1;
  if (n < 0 && b.d > a.d && a.d !== lastDay(a.y, a.m)) n += 1;
  return n;
}

/** Soma meses a uma data, limitando o dia ao fim do mês (31/01 + 1 → 28/02). */
export function addMonths(date: string, months: number): string {
  const { y, m, d } = parseDate(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${pad(nm)}-${pad(Math.min(d, lastDay(ny, nm)))}`;
}

/** Data de hoje (YYYY-MM-DD) no fuso do app (ver `./timezone`). */
export { todayInAppTimezone } from "./timezone";

function formatDateBR(date: string): string {
  const { y, m, d } = parseDate(date);
  return `${pad(d)}/${pad(m)}/${y}`;
}

/* ============================ Texto / números ============================ */

/** formatBRL sem ",00" quando o valor é redondo: "R$ 1.200". */
function brl(cents: number): string {
  return formatBRL(cents).replace(/,00$/, "");
}
const meses = (n: number) => (n === 1 ? "1 mês" : `${n} meses`);
const ceilReais = (c: number) => Math.ceil(c / 100) * 100;
const floorReais = (c: number) => Math.floor(c / 100) * 100;
const floorTens = (c: number) => Math.floor(c / 1000) * 1000;
const sum = <T>(arr: T[], f: (t: T) => number) => arr.reduce((s, x) => s + f(x), 0);
const slug = (s: string) =>
  stripAccents(s)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const CATEGORY_LABEL: Record<string, string> = {
  Restaurantes: "Lanches e restaurantes",
};
const labelOf = (c: string) => CATEGORY_LABEL[c] ?? c;

const CATEGORY_TIP: Record<string, string> = {
  Delivery: "Escolha 1–2 dias fixos para pedir, cozinhe em lote no domingo e tire o cartão salvo do app.",
  Restaurantes: "Leve lanche ou marmita para o trabalho e combine quantos lanches na rua por semana cabem no limite.",
  Compras: "Regra das 72 horas para compras não planejadas e some as parcelas futuras antes de parcelar.",
  Lazer: "Lazer não precisa zerar: defina o teto e alterne programas pagos com gratuitos.",
  Assinaturas: "Cancele o que não usou nos últimos 30 dias e faça rodízio de streaming (um por mês).",
  "Tarifas e juros": "Migre para conta e cartão sem tarifa e pague sempre 100% da fatura (rotativo passa de 10% a.m.).",
  Mercado: "Lista de compras fechada, atacarejo para itens de estoque e marca própria.",
  Transporte: "Troque parte das corridas por app por ônibus ou carona nos trajetos fixos.",
  "Cuidados pessoais": "Espace um pouco os serviços e compre cosméticos em promoção/refil.",
};

/* ============================ Motor ============================ */

const NON_SPENDING = NON_SPENDING_CATEGORIES as readonly string[];
const isSpending = (t: Tx) => t.kind === "expense" && !NON_SPENDING.includes(t.category);

function byCategory(txs: Tx[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of txs) if (isSpending(t)) m.set(t.category, (m.get(t.category) ?? 0) + t.amount_cents);
  return m;
}

/** Subtrai valores por categoria, sem deixar negativo. */
function subtractClamped(base: Map<string, number>, minus: Map<string, number>): Map<string, number> {
  const out = new Map(base);
  for (const [c, v] of minus) {
    if (out.has(c)) out.set(c, Math.max(0, (out.get(c) ?? 0) - v));
  }
  return out;
}

export { resolveIncome, type ResolvedIncome } from "./income";

export function buildMonthPlan(input: PlannerInput): MonthPlan {
  const today = input.today;
  const { d: day } = parseDate(today);
  const month = today.slice(0, 7);
  const dim = daysInMonth(today);
  const remDays = dim - day + 1;
  const marginRate = input.safetyMarginRate ?? SAFETY_MARGIN_RATE;
  const recurring = (input.recurring ?? []).filter((r) => r.amount_cents > 0);
  const budgets = input.budgets ?? {};
  const warnings: string[] = [];

  /* ---------- Transações do mês e histórico ---------- */
  const cur = input.currentMonthTxs.filter((t) => t.occurred_on.slice(0, 7) === month);
  const histAll = (input.history ?? []).filter((t) => t.occurred_on.slice(0, 7) < month);
  const histMonths = [...new Set(histAll.map((t) => t.occurred_on.slice(0, 7)))]
    .sort()
    .reverse()
    .slice(0, MAX_HISTORY_MONTHS);
  const historyMonths = histMonths.length;

  /* ---------- Renda ---------- */
  const { incomeCents, incomeSource, salaryReceivedCents, otherInflowCents } = resolveIncome(
    cur,
    input.monthlyIncomeCents,
  );

  /* ---------- Fixos ---------- */
  const fixedCents = sum(recurring, (r) => r.amount_cents);
  const fixedPaidCents = sum(recurring.filter((r) => r.paid), (r) => r.amount_cents);
  const fixedUnpaidCents = fixedCents - fixedPaidCents;
  const recurringByCat = new Map<string, number>();
  const paidByCat = new Map<string, number>();
  for (const r of recurring) {
    recurringByCat.set(r.category, (recurringByCat.get(r.category) ?? 0) + r.amount_cents);
    if (r.paid) paidByCat.set(r.category, (paidByCat.get(r.category) ?? 0) + r.amount_cents);
  }

  /* ---------- Variáveis: gasto atual e média histórica ---------- */
  const rawCurrent = byCategory(cur);
  const spent = subtractClamped(rawCurrent, paidByCat);

  const histSum = new Map<string, number>();
  for (const mk of histMonths) {
    // Supõe que as contas recorrentes também foram pagas nos meses do histórico.
    const monthCats = subtractClamped(
      byCategory(histAll.filter((t) => t.occurred_on.startsWith(mk))),
      recurringByCat,
    );
    for (const [c, v] of monthCats) histSum.set(c, (histSum.get(c) ?? 0) + v);
  }
  const histAvg = new Map<string, number>();
  for (const [c, v] of histSum) histAvg.set(c, Math.round(v / historyMonths));

  const categories = [...new Set([...spent.keys(), ...histAvg.keys()])].filter(
    (c) => (spent.get(c) ?? 0) > 0 || (histAvg.get(c) ?? 0) > 0,
  );

  const w = historyMonths === 0 ? 1 : day / dim;
  const forecastByCat: CategoryForecast[] = categories.map((c) => {
    const s = spent.get(c) ?? 0;
    const h = histAvg.get(c) ?? 0;
    let expected: number;
    if (LUMPY_CATEGORIES.has(c)) {
      expected = historyMonths > 0 ? h : s;
    } else {
      const paceTotal = (s / Math.max(day, MIN_PACE_DAYS)) * dim;
      expected = (1 - w) * h + w * paceTotal;
    }
    const projectedTotalCents = Math.max(s, Math.round(expected));
    const f: CategoryForecast = {
      category: c,
      spentCents: s,
      historyAvgCents: h,
      projectedRestCents: projectedTotalCents - s,
      projectedTotalCents,
    };
    if (budgets[c] !== undefined) f.userLimitCents = budgets[c];
    return f;
  });
  forecastByCat.sort((a, b) => b.projectedTotalCents - a.projectedTotalCents || a.category.localeCompare(b.category));

  const variableSpentCents = sum(forecastByCat, (f) => f.spentCents);
  const variableProjectedRestCents = sum(forecastByCat, (f) => f.projectedRestCents);
  const variableProjectedTotalCents = variableSpentCents + variableProjectedRestCents;
  const projectedBalanceCents = incomeCents - fixedCents - variableProjectedTotalCents;

  /* ---------- Metas ---------- */
  type GoalCalc = Omit<GoalPlan, "onTrack" | "suggestedTargetDate" | "message">;
  const goalCalcs: GoalCalc[] = (input.goals ?? []).map((g) => {
    const remainingCents = Math.max(0, g.target_cents - g.saved_cents);
    const completed = remainingCents === 0;
    const overdue = !completed && g.target_date < today;
    const monthsLeft = Math.max(1, monthsBetween(today, g.target_date));
    const monthlyNeededCents = completed ? 0 : Math.min(remainingCents, ceilReais(remainingCents / monthsLeft));
    return {
      id: g.id,
      name: g.name,
      targetCents: g.target_cents,
      savedCents: g.saved_cents,
      remainingCents,
      targetDate: g.target_date,
      monthsLeft,
      monthlyNeededCents,
      completed,
      overdue,
    };
  });
  const activeGoals = goalCalcs
    .filter((g) => !g.completed)
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate) || a.name.localeCompare(b.name));
  const goalNeedCents = sum(activeGoals, (g) => g.monthlyNeededCents);

  const status: PlanStatus =
    projectedBalanceCents < 0 ? "vermelho" : projectedBalanceCents >= goalNeedCents ? "verde" : "amarelo";

  // onTrack: distribui o saldo projetado do mês pelas metas, prazo mais próximo primeiro.
  const onTrack = new Map<string, boolean>();
  let pool = Math.max(0, projectedBalanceCents);
  for (const g of activeGoals) {
    const ok = pool >= g.monthlyNeededCents;
    onTrack.set(g.id, ok);
    pool = Math.max(0, pool - g.monthlyNeededCents);
  }

  /* ---------- Quanto pode gastar por dia ---------- */
  const lumpyRest = sum(
    forecastByCat.filter((f) => LUMPY_CATEGORIES.has(f.category)),
    (f) => f.projectedRestCents,
  );
  const variableAvailableCents = incomeCents - fixedCents - variableSpentCents - goalNeedCents - lumpyRest;
  const dailyAllowanceCents = variableAvailableCents > 0 ? Math.floor(variableAvailableCents / remDays) : 0;
  if (incomeCents > 0 && dailyAllowanceCents === 0) {
    warnings.push(
      variableAvailableCents < 0
        ? `Sem espaço para gastos variáveis: faltam ${brl(-variableAvailableCents)} para pagar os fixos e guardar para as metas este mês.`
        : "Sem espaço para gastos variáveis até o fim do mês.",
    );
  }

  /* ---------- Orçamentos sugeridos ---------- */
  const safetyMarginCents = Math.round(incomeCents * marginRate);
  const baseline = new Map<string, number>();
  for (const f of forecastByCat) {
    baseline.set(f.category, historyMonths > 0 && f.historyAvgCents > 0 ? f.historyAvgCents : f.projectedTotalCents);
  }
  const baselineVariableCents = sum([...baseline.values()], (v) => v);
  const allowedVariable = incomeCents - fixedCents - goalNeedCents - safetyMarginCents;
  const gapCents = Math.max(0, baselineVariableCents - allowedVariable);

  const cutTarget = new Map<string, number>();
  let remainingGap = gapCents;
  const tiers = [...new Set([...baseline.keys()].map((c) => policyOf(c).tier))].sort((a, b) => a - b);
  for (const tier of tiers) {
    if (remainingGap <= 0) break;
    const cats = [...baseline.keys()].filter((c) => policyOf(c).tier === tier);
    const caps = cats.map((c) => (baseline.get(c) ?? 0) * policyOf(c).maxCut);
    const capTotal = sum(caps, (x) => x);
    if (capTotal <= 0) continue;
    const ratio = Math.min(1, remainingGap / capTotal);
    cats.forEach((c, i) => cutTarget.set(c, caps[i] * ratio));
    remainingGap -= Math.min(remainingGap, capTotal);
  }

  const suggestedBudgets: SuggestedBudget[] = [...baseline.entries()].map(([category, base]) => {
    const cut = cutTarget.get(category) ?? 0;
    // Cortado → arredonda o limite para baixo em R$ 10; sem corte → para baixo em R$ 1.
    const limitCents = cut > 0 ? Math.max(0, floorTens(base - cut)) : floorReais(base);
    const sb: SuggestedBudget = {
      category,
      baselineCents: base,
      limitCents,
      cutCents: cut > 0 ? base - limitCents : 0,
      essential: ESSENTIAL_CATEGORIES.includes(category),
    };
    if (budgets[category] !== undefined) sb.userLimitCents = budgets[category];
    return sb;
  });
  suggestedBudgets.sort((a, b) => b.baselineCents - a.baselineCents || a.category.localeCompare(b.category));

  const suggestedVariableCents = sum(suggestedBudgets, (b) => b.limitCents);
  const totalCutCents = sum(suggestedBudgets, (b) => b.cutCents);
  const freeCashAfterCents = incomeCents - fixedCents - suggestedVariableCents - goalNeedCents;
  const feasible = freeCashAfterCents >= safetyMarginCents;
  const goalCapacityCents = incomeCents - fixedCents - suggestedVariableCents - safetyMarginCents;
  const shortfallCents = Math.max(0, safetyMarginCents - freeCashAfterCents);

  /* ---------- Datas viáveis para as metas ---------- */
  const suggestedDate = new Map<string, string | null>();
  if (!feasible && activeGoals.length > 0) {
    // Quita as metas em sequência (prazo mais próximo primeiro) com a capacidade mensal possível.
    let cumulative = 0;
    for (const g of activeGoals) {
      cumulative += g.remainingCents;
      if (goalCapacityCents <= 0) {
        suggestedDate.set(g.id, null);
        continue;
      }
      const months = Math.ceil(cumulative / goalCapacityCents);
      const date = addMonths(today, months);
      suggestedDate.set(g.id, date > g.targetDate ? date : null);
    }
  }

  const goals: GoalPlan[] = goalCalcs.map((g) => {
    const sug = suggestedDate.get(g.id) ?? null;
    let message: string;
    if (g.completed) {
      message = `Meta ${g.name} atingida: ${brl(g.targetCents)} guardados.`;
    } else if (g.overdue) {
      message =
        `O prazo da meta ${g.name} (${formatDateBR(g.targetDate)}) já passou e faltam ${brl(g.remainingCents)}.` +
        (sug
          ? ` Novo prazo viável: ${formatDateBR(sug)}.`
          : feasible
            ? ` Dá para concluir este mês guardando ${brl(g.monthlyNeededCents)}.`
            : " Com a renda atual não sobra para essa meta; reveja o valor ou aumente a renda.");
    } else {
      message =
        `Para a meta ${g.name} faltam ${brl(g.remainingCents)} em ${meses(g.monthsLeft)}: guarde ${brl(g.monthlyNeededCents)}/mês.` +
        (sug ? ` No orçamento possível, a data viável é ${formatDateBR(sug)}.` : "");
    }
    return {
      ...g,
      onTrack: g.completed || (!g.overdue && (onTrack.get(g.id) ?? false)),
      suggestedTargetDate: sug,
      message,
    };
  });

  /* ---------- Caixa ---------- */
  let cash: CashPosition | undefined;
  if (input.bankBalanceCents !== undefined || input.creditCardOpenCents !== undefined) {
    const bank = input.bankBalanceCents ?? 0;
    const card = input.creditCardOpenCents ?? 0;
    cash = {
      bankBalanceCents: bank,
      creditCardOpenCents: card,
      netCents: bank - card,
      coversUnpaidFixed: bank - card >= fixedUnpaidCents,
    };
  }

  /* ---------- Até o salário ---------- */
  let nextPaydayDate: string | null = null;
  let daysUntilPayday: number | null = null;
  let unpaidFixedBeforePaydayCents: number | null = null;
  let untilPaydayAllowanceCents: number | null = null;
  const np = input.nextPayday;
  if (np && /^\d{4}-\d{2}-\d{2}$/.test(np.date) && np.date >= today) {
    nextPaydayDate = np.date;
    daysUntilPayday = Math.round((Date.parse(`${np.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    const paydayThisMonth = np.date.slice(0, 7) === month;
    const payDay = Number(np.date.slice(8, 10));
    const cashBills = recurring.filter((r) => !r.on_card);
    const nextMonthCashBills = (input.recurringNextMonth ?? recurring).filter((r) => !r.on_card && r.amount_cents > 0);
    unpaidFixedBeforePaydayCents =
      sum(cashBills.filter((r) => !r.paid && (!paydayThisMonth || r.due_day < payDay)), (r) => r.amount_cents) +
      // Salário só no mês que vem: as contas válidas no mês que vem que vencem antes dele também saem do saldo.
      (paydayThisMonth ? 0 : sum(nextMonthCashBills.filter((r) => r.due_day < payDay), (r) => r.amount_cents));
    if (input.bankBalanceCents !== undefined && daysUntilPayday >= 1) {
      untilPaydayAllowanceCents = Math.max(
        0,
        Math.floor((input.bankBalanceCents - unpaidFixedBeforePaydayCents) / daysUntilPayday),
      );
    }
  }

  /* ---------- Ações ---------- */
  const actions: PlanAction[] = [];
  const firstGoal = activeGoals[0];
  const forecastOf = (c: string) => forecastByCat.find((f) => f.category === c);

  // Prioridade 1 — urgente
  if (incomeCents === 0) {
    warnings.push("Renda não informada: cadastre a renda líquida para calcular o plano.");
    actions.push({
      id: "cadastrar-renda",
      title: "Cadastre sua renda líquida",
      detail:
        "Sem a renda não dá para saber quanto pode gastar por dia nem quanto guardar para as metas. Use o valor que cai na conta (após INSS e IR).",
      monthlySavingCents: 0,
      priority: 1,
    });
  }

  if (incomeCents > 0 && status === "vermelho") {
    actions.push({
      id: "mes-no-vermelho",
      title: `Mês projetado no vermelho: faltam ${brl(-projectedBalanceCents)}`,
      detail:
        `No ritmo atual os gastos passam a renda. Segure os gastos variáveis até o fim do mês (limite diário: ${brl(dailyAllowanceCents)}) ` +
        "e não cubra a diferença com rotativo do cartão ou cheque especial.",
      monthlySavingCents: 0,
      priority: 1,
    });
    warnings.push(`Projeção de fechar o mês ${brl(-projectedBalanceCents)} no negativo.`);
  }

  for (const [category, limit] of Object.entries(budgets)) {
    const raw = rawCurrent.get(category) ?? 0;
    const projected = raw + (forecastOf(category)?.projectedRestCents ?? 0);
    if (raw > limit) {
      actions.push({
        id: `limite-estourado-${slug(category)}`,
        title: `${labelOf(category)}: limite de ${brl(limit)} estourado (${brl(raw)})`,
        detail: `Você já passou ${brl(raw - limit)} do limite que definiu. Evite novos gastos nessa categoria até o fim do mês.`,
        monthlySavingCents: 0,
        category,
        priority: 1,
      });
    } else if (projected > limit) {
      actions.push({
        id: `limite-em-risco-${slug(category)}`,
        title: `${labelOf(category)}: no ritmo atual vai passar do limite de ${brl(limit)}`,
        detail: `Gasto até agora: ${brl(raw)}; projeção para o mês: ${brl(projected)}. Restam ${brl(limit - raw)} para ${remDays === 1 ? "hoje" : `${remDays} dias`}.`,
        monthlySavingCents: 0,
        category,
        priority: 2,
      });
    }
  }

  if (cash && cash.creditCardOpenCents > cash.bankBalanceCents) {
    actions.push({
      id: "fatura-maior-que-saldo",
      title: `Fatura em aberto (${brl(cash.creditCardOpenCents)}) maior que o saldo (${brl(cash.bankBalanceCents)})`,
      detail:
        "Reserve o salário para pagar 100% da fatura no vencimento. Pagar o mínimo leva ao rotativo, os juros mais caros do país.",
      monthlySavingCents: 0,
      priority: 1,
    });
    warnings.push("Fatura do cartão maior que o saldo em conta.");
  }

  for (const g of goals.filter((x) => x.overdue)) {
    actions.push({
      id: `meta-vencida-${g.id}`,
      title: `Meta ${g.name}: prazo vencido`,
      detail: g.message,
      monthlySavingCents: 0,
      priority: 1,
    });
  }

  // Prioridade 2 — guardar para as metas e cortes necessários
  if (incomeCents > 0 && goalNeedCents > 0) {
    actions.push({
      id: "pague-se-primeiro",
      title: `Guarde ${brl(goalNeedCents)} no dia do salário`,
      detail:
        `Agende uma transferência automática para uma caixinha/CDB de liquidez diária separada para ${activeGoals.map((g) => g.name).join(", ")}. ` +
        "O que sobra depois é o que dá para gastar.",
      monthlySavingCents: 0,
      priority: 2,
    });
  }

  const subsNames = [
    ...new Set(
      [...cur, ...histAll]
        .filter((t) => isSpending(t) && t.category === "Assinaturas")
        .map((t) => normalizeMerchant(t.description))
        .filter(Boolean),
    ),
  ].slice(0, 6);

  if (incomeCents > 0 && gapCents > 0) {
    const cutActions: PlanAction[] = [];
    for (const b of suggestedBudgets) {
      if (b.cutCents < 1000) continue;
      const thisMonth = forecastOf(b.category)?.spentCents ?? 0;
      const tip = CATEGORY_TIP[b.category] ?? "Defina o limite e acompanhe toda semana.";
      if (b.category === "Jogos" && b.limitCents === 0) {
        cutActions.push({
          id: "cut-jogos",
          title: `Jogos: pausar compras até ${firstGoal ? `concluir ${firstGoal.name}` : "o mês fechar no azul"} → +${brl(b.cutCents)}/mês`,
          detail:
            `${brl(thisMonth)} em jogos este mês; média de ${brl(b.baselineCents)}/mês. ` +
            "Coloque os jogos na lista de desejos e espere as promoções sazonais da Steam/PSN — o jogo continua lá depois da meta.",
          monthlySavingCents: b.cutCents,
          category: b.category,
          priority: 2,
        });
        continue;
      }
      const extra = b.category === "Assinaturas" && subsNames.length > 0 ? ` Atuais: ${subsNames.join(", ")}.` : "";
      cutActions.push({
        id: `cut-${slug(b.category)}`,
        title: `${labelOf(b.category)}: você gasta em média ${brl(b.baselineCents)}/mês. Limite de ${brl(b.limitCents)} → economiza ${brl(b.cutCents)}/mês`,
        detail: `${tip}${extra} Economia de ${brl(b.cutCents * 12)}/ano.`,
        monthlySavingCents: b.cutCents,
        category: b.category,
        priority: 2,
      });
    }
    cutActions.sort((a, b) => b.monthlySavingCents - a.monthlySavingCents);
    actions.push(...cutActions);
  }

  if (incomeCents > 0 && !feasible) {
    const datePart = activeGoals
      .filter((g) => suggestedDate.get(g.id))
      .map((g) => `${g.name} para ${formatDateBR(suggestedDate.get(g.id)!)}`)
      .join("; ");
    actions.push({
      id: "meta-inviavel",
      title: `Mesmo com cortes máximos faltam ${brl(ceilReais(shortfallCents))}/mês`,
      detail:
        (activeGoals.length > 0
          ? datePart
            ? `Opções: estender o prazo (${datePart}) ou aumentar a renda em ${brl(ceilReais(shortfallCents))}/mês (freela, hora extra, venda de algo parado).`
            : `Com a renda atual não sobra nada para as metas depois dos gastos essenciais. Aumente a renda em ${brl(ceilReais(shortfallCents))}/mês ou reduza o valor das metas.`
          : `Os gastos essenciais e fixos passam da renda. Reveja contas fixas (plano de celular, internet) e busque renda extra de ${brl(ceilReais(shortfallCents))}/mês.`),
      monthlySavingCents: 0,
      priority: 2,
    });
  }

  // Prioridade 3 — hábitos
  const has = (c: string) => baseline.has(c);
  if (has("Mercado")) {
    actions.push({
      id: "tip-lista-compras",
      title: "Vá ao mercado com lista (e sem fome)",
      detail: "Planeje o cardápio da semana, compre só o que está na lista e prefira atacarejo e marca própria para itens de estoque.",
      monthlySavingCents: 0,
      category: "Mercado",
      priority: 3,
    });
  }
  if (has("Restaurantes") || has("Delivery")) {
    actions.push({
      id: "tip-levar-lanche",
      title: "Leve lanche de casa",
      detail: "Fruta, sanduíche ou marmita no trabalho evitam o lanche de impulso na rua e o delivery no fim do expediente.",
      monthlySavingCents: 0,
      category: has("Restaurantes") ? "Restaurantes" : "Delivery",
      priority: 3,
    });
  }
  if (has("Jogos")) {
    actions.push(
      {
        id: "tip-72h-jogos",
        title: "Regra das 72 horas para jogos",
        detail: "Deu vontade de comprar um jogo ou diamantes? Espere 3 dias. Se ainda quiser e couber no limite, compre.",
        monthlySavingCents: 0,
        category: "Jogos",
        priority: 3,
      },
      {
        id: "tip-wishlist-steam",
        title: "Lista de desejos e promoção",
        detail: "Adicione os jogos à lista de desejos da Steam/PSN/Epic e compre só em promoção (é comum 50–80% de desconto); confira também os jogos grátis da Epic.",
        monthlySavingCents: 0,
        category: "Jogos",
        priority: 3,
      },
    );
  }
  if (has("Assinaturas") && !actions.some((a) => a.id === "cut-assinaturas")) {
    actions.push({
      id: "tip-revisar-assinaturas",
      title: "Revise as assinaturas",
      detail: `Cancele o que não usou nos últimos 30 dias e faça rodízio de streaming.${subsNames.length ? ` Atuais: ${subsNames.join(", ")}.` : ""}`,
      monthlySavingCents: 0,
      category: "Assinaturas",
      priority: 3,
    });
  }
  if (incomeCents > 0) {
    actions.push({
      id: "tip-revisao-semanal",
      title: `Confira o limite diário (${brl(dailyAllowanceCents)}) toda semana`,
      detail: "10 minutos por semana olhando o plano evitam surpresa no fim do mês.",
      monthlySavingCents: 0,
      priority: 3,
    });
  }

  // Prioridade 4 — opcional (quando já cabe): acelerar metas aparando desejos grandes
  if (incomeCents > 0 && gapCents === 0) {
    for (const b of suggestedBudgets) {
      const p = policyOf(b.category);
      if (p.tier > 1 || b.baselineCents < incomeCents * 0.05) continue;
      const save = b.baselineCents - floorTens(b.baselineCents * 0.8);
      if (save < 1000) continue;
      actions.push({
        id: `opcional-${slug(b.category)}`,
        title: `Opcional — ${labelOf(b.category)}: reduzir 20% → +${brl(save)}/mês`,
        detail: `Média de ${brl(b.baselineCents)}/mês. ${CATEGORY_TIP[b.category] ?? ""}`.trim(),
        monthlySavingCents: save,
        category: b.category,
        priority: 4,
      });
    }
  }

  if (historyMonths === 0) warnings.push("Sem histórico: a projeção usa só o ritmo de gastos deste mês.");

  const ordered = actions
    .map((a, i) => ({ a, i }))
    .sort((x, y) => x.a.priority - y.a.priority || x.i - y.i)
    .map(({ a }) => a);

  return {
    today,
    month,
    daysInMonth: dim,
    remainingDays: remDays,
    historyMonths,
    forecast: {
      incomeCents,
      incomeSource,
      salaryReceivedCents,
      otherInflowCents,
      fixedCents,
      fixedPaidCents,
      fixedUnpaidCents,
      variableSpentCents,
      variableProjectedRestCents,
      variableProjectedTotalCents,
      projectedBalanceCents,
      goalNeedCents,
      status,
      byCategory: forecastByCat,
    },
    dailyAllowanceCents,
    variableAvailableCents,
    goals,
    suggestedBudgets,
    budgetCheck: {
      feasible,
      safetyMarginCents,
      baselineVariableCents,
      suggestedVariableCents,
      gapCents,
      totalCutCents,
      freeCashAfterCents,
      goalCapacityCents,
    },
    actions: ordered,
    warnings,
    ...(cash ? { cash } : {}),
    nextPayday: nextPaydayDate,
    daysUntilPayday,
    unpaidFixedBeforePaydayCents,
    untilPaydayAllowanceCents,
  };
}
