/** Utilitários de data no fuso do app (APP_TIMEZONE). Datas do banco são "YYYY-MM-DD". */
import { APP_TIMEZONE, todayInAppTimezone } from "../../../lib/timezone";

export const TZ = APP_TIMEZONE;

export interface YearMonth {
  year: number;
  month: number; // 1-12
}

/** Hoje no fuso do app como "YYYY-MM-DD". Chame só depois de ler dados da requisição (Cache Components). */
export function todayISO(): string {
  return todayInAppTimezone(new Date());
}

export function currentMonth(): YearMonth {
  const [y, m] = todayISO().split("-").map(Number);
  return { year: y, month: m };
}

/** Lê ?mes=YYYY-MM; se ausente/inválido, usa o mês atual no fuso do app. */
export function parseMonthParam(mes: string | string[] | undefined): YearMonth {
  const v = Array.isArray(mes) ? mes[0] : mes;
  const m = v?.match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) return { year, month };
  }
  return currentMonth();
}

export function shiftMonth({ year, month }: YearMonth, delta: number): YearMonth {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

export function monthKey({ year, month }: YearMonth): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** Primeiro e último dia do mês ("YYYY-MM-DD"). */
export function monthRange(ym: YearMonth): { from: string; to: string } {
  const last = new Date(Date.UTC(ym.year, ym.month, 0)).getUTCDate();
  const key = monthKey(ym);
  return { from: `${key}-01`, to: `${key}-${String(last).padStart(2, "0")}` };
}

const monthFmt = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

export function monthLabel(ym: YearMonth): string {
  const s = monthFmt.format(new Date(Date.UTC(ym.year, ym.month - 1, 1)));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isoToUTC(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

const dayFmt = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortFmt = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

/** "quarta-feira, 26 de novembro" */
export function formatDayLong(iso: string): string {
  const s = dayFmt.format(isoToUTC(iso));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "26/11/2026" */
export function formatDateShort(iso: string): string {
  return shortFmt.format(isoToUTC(iso));
}
