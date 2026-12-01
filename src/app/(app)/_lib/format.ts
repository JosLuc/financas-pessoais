/** Formatação de datas/valores para a UI (pt-BR). Datas do banco são "YYYY-MM-DD". */

const dateLong = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthYear = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const rtf = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });

/** "2027-03-15" → "15 de mar. de 2027" */
export function formatDateBR(iso: string): string {
  return dateLong.format(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
}

/** "2026-11" ou "2026-11-26" → "novembro de 2026" */
export function formatMonthYear(iso: string): string {
  return monthYear.format(new Date(`${iso.slice(0, 7)}-15T12:00:00Z`));
}

/** Só a primeira letra em maiúscula ("dezembro de 2026" → "Dezembro de 2026"; CSS `capitalize` faria "De"). */
export function capitalizeFirst(s: string): string {
  return s.charAt(0).toLocaleUpperCase("pt-BR") + s.slice(1);
}

/** "2026-12" ou "2026-12-15" → "Dezembro de 2026" */
export function formatMonthYearTitle(iso: string): string {
  return capitalizeFirst(formatMonthYear(iso));
}

/** Tempo relativo em pt-BR ("há 5 minutos", "ontem"). `now` em ms (padrão: agora; chame após ler dados da requisição). */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const diffSec = Math.round((new Date(iso).getTime() - now) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 60) return "agora há pouco";
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  return rtf.format(Math.round(diffSec / 86400), "day");
}

/** Centavos → texto para um campo de valor ("1234,56"). */
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** Percentual inteiro limitado a 0–100, para barras. */
export function pct(part: number, whole: number): number {
  if (whole <= 0) return part > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round((part / whole) * 100)));
}

/** Agora em ms. Em Server Components, chame só depois de ler dados da requisição (Cache Components). */
export function nowMs(): number {
  return Date.now();
}
