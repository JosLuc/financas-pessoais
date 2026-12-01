/**
 * Contas recorrentes e parceladas: vigência por mês e geração automática do lançamento do mês.
 * Funções puras (sem I/O). Meses em "YYYY-MM"; datas em "YYYY-MM-DD" (fuso do app).
 */

export interface RecurringDef {
  id: string;
  name: string;
  amount_cents: number;
  category: string;
  due_day: number;
  active?: boolean;
  /** Cria o lançamento sozinho no vencimento se nenhum pagamento for encontrado. */
  auto_create?: boolean;
  /** Cobrada no cartão: nunca cria lançamento (vem pela fatura/Open Finance). */
  on_card?: boolean;
  /** "YYYY-MM-01" ou "YYYY-MM"; null = sem início definido. */
  start_month?: string | null;
  /** Último mês (inclusivo); null = até cancelar. */
  end_month?: string | null;
  /** Parcelado em N vezes a partir de start_month. */
  installments_total?: number | null;
}

const ym = (s: string) => s.slice(0, 7);
const pad = (n: number) => String(n).padStart(2, "0");
const toIndex = (month: string) => {
  const [y, m] = ym(month).split("-").map(Number);
  return y * 12 + (m - 1);
};
const fromIndex = (i: number) => `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;

/** Diferença em meses (b − a). */
export function monthDiff(a: string, b: string): number {
  return toIndex(b) - toIndex(a);
}

/** Soma meses a "YYYY-MM". */
export function addMonthsYm(month: string, n: number): string {
  return fromIndex(toIndex(month) + n);
}

/** Último mês de vigência: o menor entre end_month e o fim das parcelas; null = sem fim. */
export function effectiveEndMonth(r: RecurringDef): string | null {
  const ends: string[] = [];
  if (r.end_month) ends.push(ym(r.end_month));
  if (r.installments_total && r.installments_total > 0 && r.start_month) {
    ends.push(addMonthsYm(r.start_month, r.installments_total - 1));
  }
  return ends.length ? ends.sort()[0] : null;
}

/** A conta vale no mês? (ativa e dentro de início/fim/parcelas). */
export function isRecurringValidInMonth(r: RecurringDef, month: string): boolean {
  if (r.active === false || !(r.amount_cents > 0)) return false;
  const m = ym(month);
  if (r.start_month && ym(r.start_month) > m) return false;
  const end = effectiveEndMonth(r);
  return !(end && end < m);
}

/** Número da parcela no mês (1..N) ou null se não for parcelada. */
export function installmentNumber(r: RecurringDef, month: string): number | null {
  if (!r.installments_total || !r.start_month) return null;
  const k = monthDiff(r.start_month, month) + 1;
  return k >= 1 && k <= r.installments_total ? k : null;
}

/** Data de vencimento no mês (dia 31 em mês de 30 dias → dia 30). */
export function dueDate(month: string, dueDay: number): string {
  const [y, m] = ym(month).split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym(month)}-${pad(Math.min(Math.max(1, dueDay), last))}`;
}

/** Descrição do lançamento: nome + " (parcela k/N)" quando parcelado. */
export function recurringDescription(r: RecurringDef, month: string): string {
  const k = installmentNumber(r, month);
  const base = r.name.trim().slice(0, 170) || "Conta recorrente";
  return k ? `${base} (parcela ${k}/${r.installments_total})` : base;
}

/** external_id do lançamento gerado: único por conta e mês (idempotência via unique constraint). */
export function recurringExternalId(recurringId: string, month: string): string {
  return `rec:${recurringId}:${ym(month)}`;
}

export interface MaterializeTx {
  recurring_id: string;
  /** "YYYY-MM-01" (coluna month de recurring_payments). */
  month: string;
  description: string;
  amount_cents: number;
  occurred_on: string;
  kind: "expense";
  category: string;
  source: "recurring";
  external_id: string;
}

/** Quantos meses antes do atual a materialização ainda cobre (contas vencidas sem abrir o app). */
export const MATERIALIZE_MONTHS_BACK = 3;

/** Chave de pagamento por conta e mês: "<recurring_id>:<YYYY-MM>". */
export const paymentKey = (recurringId: string, month: string) => `${recurringId}:${ym(month)}`;

/**
 * Quais lançamentos criar hoje: contas válidas no mês, com auto_create e fora do cartão, cujo vencimento
 * já chegou (dia ≤ hoje) e que ainda não têm linha em recurring_payments no mês — paga, vinculada ou
 * dispensada pelo usuário (`paidKeys`, "<id>:<YYYY-MM>"; `paidIds` = só o mês de hoje).
 * Com `monthsBack` > 0 também cobre os meses anteriores (sem passar de start_month): contas que
 * venceram enquanto o app não foi aberto. Saída em ordem de mês. Idempotente pelo external_id
 * "rec:<id>:<YYYY-MM>".
 */
export function planMaterialize(input: {
  today: string;
  recurring: readonly RecurringDef[];
  paidIds?: ReadonlySet<string>;
  paidKeys?: ReadonlySet<string>;
  monthsBack?: number;
}): MaterializeTx[] {
  const current = ym(input.today);
  const back = Math.max(0, Math.floor(input.monthsBack ?? 0));
  const out: MaterializeTx[] = [];
  for (let i = back; i >= 0; i--) {
    const month = addMonthsYm(current, -i);
    for (const r of input.recurring) {
      if (!r.auto_create || r.on_card) continue;
      if (month === current && input.paidIds?.has(r.id)) continue;
      if (input.paidKeys?.has(paymentKey(r.id, month))) continue;
      if (!isRecurringValidInMonth(r, month)) continue;
      // Sem start_month (dados antigos) não volta no tempo: só o mês atual.
      if (!r.start_month && month !== current) continue;
      const occurred_on = dueDate(month, r.due_day);
      if (occurred_on > input.today) continue;
      out.push({
        recurring_id: r.id,
        month: `${month}-01`,
        description: recurringDescription(r, month),
        amount_cents: r.amount_cents,
        occurred_on,
        kind: "expense",
        category: r.category,
        source: "recurring",
        external_id: recurringExternalId(r.id, month),
      });
    }
  }
  return out;
}
