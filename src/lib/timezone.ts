/**
 * Fuso horário do app: define o que é "hoje" e em que dia civil cai um instante vindo do banco/Pluggy.
 *
 * Configurável por `NEXT_PUBLIC_APP_TIMEZONE` (nome IANA, ex.: "America/Recife"); padrão "America/Sao_Paulo".
 * A variável é pública (NEXT_PUBLIC_) porque componentes do cliente também formatam datas; o Next a
 * embute no build. Valor inválido cai no padrão em vez de derrubar o app.
 */
export const DEFAULT_APP_TIMEZONE = "America/Sao_Paulo";

export function resolveTimezone(value: string | undefined | null): string {
  const tz = value?.trim();
  if (!tz) return DEFAULT_APP_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_APP_TIMEZONE;
  }
}

export const APP_TIMEZONE = resolveTimezone(process.env.NEXT_PUBLIC_APP_TIMEZONE);

const ymdFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Data civil (YYYY-MM-DD) de um instante no fuso do app. en-CA formata como YYYY-MM-DD. */
export function formatYmdInAppTimezone(d: Date): string {
  return ymdFormatter.format(d);
}

/** Data de hoje (YYYY-MM-DD) no fuso do app. Determinística dado `now`. */
export function todayInAppTimezone(now: Date = new Date()): string {
  return formatYmdInAppTimezone(now);
}
