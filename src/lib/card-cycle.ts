/**
 * Ciclo do cartão de crédito (fechamento, vencimento, dia em que o usuário paga a fatura). Funções puras.
 *
 * Fontes (docs.pluggy.ai):
 *  - GET /accounts → creditData.balanceCloseDate (yyyy-mm-dd; SEMPRE null em conectores Open Finance) e
 *    creditData.balanceDueDate (yyyy-mm-dd; normalmente só com fatura em aberto);
 *  - GET /bills?accountId=… → faturas fechadas com dueDate e billClosingDate (ISO).
 * Datas em "YYYY-MM-DD"; dias 1–31 (31 = último dia do mês).
 */

export interface PluggyBillLike {
  id: string;
  dueDate: string;
  billClosingDate?: string | null;
  totalAmount?: number | null;
}

export interface DerivedCycle {
  next_close_date: string | null;
  next_due_date: string | null;
  closing_day: number | null;
  due_day: number | null;
}

export interface StoredCycle extends DerivedCycle {
  planned_pay_day: number | null;
  cycle_locked: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * "2026-12-01" ou "2026-12-01T00:00:00.000Z" → "2026-12-01". Lê a parte da data como veio (não converte
 * fuso: o Pluggy manda meia-noite UTC e converter para um fuso a oeste de UTC jogaria para o dia anterior).
 */
export function isoDay(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > lastDay(y, mo)) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const dayOf = (date: string) => Number(date.slice(8, 10));

/** Dia mais frequente nas últimas 3 datas (empate → a mais recente). */
function typicalDay(dates: string[]): number | null {
  const recent = [...dates].sort().reverse().slice(0, 3);
  if (!recent.length) return null;
  const count = new Map<number, number>();
  for (const d of recent) count.set(dayOf(d), (count.get(dayOf(d)) ?? 0) + 1);
  let best = dayOf(recent[0]);
  for (const d of recent) if ((count.get(dayOf(d)) ?? 0) > (count.get(best) ?? 0)) best = dayOf(d);
  return best;
}

/**
 * Datas e dias do ciclo a partir do que o banco mandou. O dia do fechamento/vencimento vem da data do
 * banco; sem ela, do padrão das faturas fechadas.
 */
export function deriveCardCycle(input: {
  balanceCloseDate?: unknown;
  balanceDueDate?: unknown;
  bills?: readonly PluggyBillLike[];
}): DerivedCycle {
  const nextClose = isoDay(input.balanceCloseDate);
  const nextDue = isoDay(input.balanceDueDate);
  const bills = input.bills ?? [];
  const billDue = bills.map((b) => isoDay(b.dueDate)).filter((d): d is string => !!d);
  const billClose = bills.map((b) => isoDay(b.billClosingDate)).filter((d): d is string => !!d);
  return {
    next_close_date: nextClose,
    next_due_date: nextDue,
    closing_day: nextClose ? dayOf(nextClose) : typicalDay(billClose),
    due_day: nextDue ? dayOf(nextDue) : typicalDay(billDue),
  };
}

/**
 * Dia padrão para pagar a fatura: o dia de salário que cai no vencimento ou antes dele, o mais perto
 * possível (ex.: vence dia 1–2 e o salário cai no último dia do mês → paga no último dia do mês anterior).
 */
export function defaultPlannedPayDay(dueDay: number | null, payDays: readonly number[]): number | null {
  if (!dueDay || dueDay < 1 || dueDay > 31) return null;
  let best: number | null = null;
  let bestDist = Infinity;
  for (const p of payDays) {
    if (!Number.isInteger(p) || p < 1 || p > 31) continue;
    // Mesmo mês se p ≤ vencimento; senão é o salário do mês anterior.
    const dist = p <= dueDay ? dueDay - p : dueDay - p + 31;
    if (dist < bestDist || (dist === bestDist && best != null && p > best)) {
      best = p;
      bestDist = dist;
    }
  }
  return best;
}

export type CyclePatch = Partial<Omit<StoredCycle, "cycle_locked">>;

/**
 * O que gravar em bank_accounts na sincronização (null = nada muda).
 *  - next_close_date/next_due_date: fatos do banco, gravados sempre que vierem;
 *  - closing_day/due_day: derivados, só sem trava do usuário e nunca apagando um valor conhecido;
 *  - planned_pay_day: só preenche quando está vazio (e sem trava).
 */
export function planCardCycleUpdate(prev: StoredCycle, derived: DerivedCycle, payDays: readonly number[]): CyclePatch | null {
  const patch: CyclePatch = {};
  if (derived.next_close_date && derived.next_close_date !== prev.next_close_date) patch.next_close_date = derived.next_close_date;
  if (derived.next_due_date && derived.next_due_date !== prev.next_due_date) patch.next_due_date = derived.next_due_date;
  if (!prev.cycle_locked) {
    if (derived.closing_day && derived.closing_day !== prev.closing_day) patch.closing_day = derived.closing_day;
    if (derived.due_day && derived.due_day !== prev.due_day) patch.due_day = derived.due_day;
    if (prev.planned_pay_day == null) {
      const planned = defaultPlannedPayDay(patch.due_day ?? prev.due_day, payDays);
      if (planned != null) patch.planned_pay_day = planned;
    }
  }
  return Object.keys(patch).length ? patch : null;
}

/* ------------------------------ Janelas do ciclo ------------------------------ */

export interface DateRange {
  start: string;
  end: string;
}

export interface CycleWindows {
  /** Ciclo já fechado mais recente (fatura que vence a seguir/que acabou de vencer). */
  previous: DateRange;
  /** Ciclo em aberto (compras de hoje entram nele). */
  current: DateRange;
}

function shiftMonth(y: number, m: number, delta: number): [number, number] {
  const idx = y * 12 + (m - 1) + delta;
  return [Math.floor(idx / 12), (idx % 12) + 1];
}

function closeDateOf(y: number, m: number, closingDay: number): string {
  return `${y}-${pad(m)}-${pad(Math.min(closingDay, lastDay(y, m)))}`;
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Ciclos (fatura anterior e atual) para um dia de fechamento: compras de (fechamento anterior + 1) até o
 * fechamento. Fechamento hoje → hoje ainda é do ciclo atual. Sem fechamento: meses civis.
 */
export function cardCycleWindows(closingDay: number | null, today: string): CycleWindows {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  if (!closingDay || closingDay < 1 || closingDay > 31) {
    const [py, pm] = shiftMonth(y, m, -1);
    return {
      previous: { start: `${py}-${pad(pm)}-01`, end: `${py}-${pad(pm)}-${pad(lastDay(py, pm))}` },
      current: { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay(y, m))}` },
    };
  }
  // Mês (offset) cujo fechamento encerra o ciclo atual.
  const endOffset = today > closeDateOf(y, m, closingDay) ? 1 : 0;
  const close = (offset: number) => {
    const [cy, cm] = shiftMonth(y, m, offset);
    return closeDateOf(cy, cm, closingDay);
  };
  return {
    previous: { start: nextDay(close(endOffset - 2)), end: close(endOffset - 1) },
    current: { start: nextDay(close(endOffset - 1)), end: close(endOffset) },
  };
}
