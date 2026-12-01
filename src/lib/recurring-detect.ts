/**
 * Sugestões de contas fixas a partir do histórico: despesas que se repetem todo mês (mesmo comerciante,
 * valor e dia parecidos) e ainda não estão cadastradas. Pura, sem I/O.
 */
import { NON_SPENDING_CATEGORIES, normalizeMerchant, stripAccents } from "./categorize";
import { deriveMatchHint, normalizeForMatch } from "./recurring-match";

export interface DetectTx {
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: string;
  category: string;
  account_external_id?: string | null;
  source?: string | null;
}

export interface RecurringSuggestion {
  /** Nome do comerciante normalizado (vira match_hint ao aceitar). */
  merchant: string;
  /** Trecho presente em todas as descrições (normalizadas): vira match_hint ao aceitar. */
  matchHint: string;
  avgAmountCents: number;
  /** Dia típico (1–31). */
  typicalDay: number;
  category: string;
  /** Cobrado no cartão (maioria das ocorrências em conta CREDIT). */
  onCard: boolean;
  /** Meses em que apareceu ("YYYY-MM", crescente). */
  months: string[];
}

export interface DetectInput {
  transactions: readonly DetectTx[];
  /** YYYY-MM-DD (fuso do app). Janela = este mês e os 2 anteriores. */
  today: string;
  /** external_ids das contas CREDIT. */
  creditAccountIds?: ReadonlySet<string>;
  /** Contas fixas existentes (ativas): não sugere o que já está cadastrado. */
  existing?: readonly { name: string; match_hint: string | null }[];
}

/** Meses olhados (inclui o atual) e mínimo de meses com a despesa. */
export const DETECT_MONTHS = 3;
export const DETECT_MIN_MONTHS = 2;
/** Valor a ±15% da mediana; dia a até 5 dias (circular: 30 e 1 são vizinhos). */
export const DETECT_AMOUNT_RATE = 0.15;
export const DETECT_DAY_WINDOW = 5;

const INSTALLMENT_RE = /\d{1,2} ?\/ ?\d{1,2}(?!\d)|parc(ela)?\.? ?\d/i;
/** Cidade/país colados pelo cartão no fim ("FIBRANETCURITIBABR", "SMART FITSAO PAULO BRA"). Capitais/grandes cidades. */
const CITY_SUFFIX_RE =
  /\s*(sao paulo|rio de janeiro|belo horizonte|curitiba|porto alegre|florianopolis|salvador|recife|fortaleza|brasilia|goiania|campinas)\s*(bra|br)?$|\s(bra|br)$/;

/** Chave de agrupamento: sem acentos, minúscula, só letras, sem cidade/país colados. */
export function merchantKey(description: string): string {
  return stripAccents(normalizeMerchant(description ?? ""))
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(CITY_SUFFIX_RE, "")
    .trim();
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

const circularDayDist = (a: number, b: number) => {
  const d = Math.abs(a - b);
  return Math.min(d, 31 - d);
};

/** Dia típico tratando a virada do mês (30, 31, 1 → 31). */
function typicalDay(days: number[]): number {
  const wraps = Math.max(...days) - Math.min(...days) > 15;
  const shifted = wraps ? days.map((d) => (d <= 15 ? d + 31 : d)) : days;
  const m = median(shifted);
  return m > 31 ? m - 31 : m;
}

function monthsWindow(today: string): string[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  return Array.from({ length: DETECT_MONTHS }, (_, i) => {
    const idx = y * 12 + (m - 1) - (DETECT_MONTHS - 1 - i);
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
  });
}

const mostCommon = (xs: string[]) => {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0];
};

export function detectRecurringCandidates(input: DetectInput): RecurringSuggestion[] {
  const months = new Set(monthsWindow(input.today));
  const credit = input.creditAccountIds ?? new Set<string>();
  const existingKeys = (input.existing ?? [])
    .flatMap((r) => [r.match_hint ? merchantKey(r.match_hint) : "", merchantKey(r.name)])
    .filter((k) => k.length >= 3);
  const nonSpending = new Set<string>(NON_SPENDING_CATEGORIES);

  const groups = new Map<string, { display: string[]; txs: DetectTx[] }>();
  for (const t of input.transactions) {
    if (t.kind !== "expense" || t.source === "recurring" || nonSpending.has(t.category)) continue;
    if (!(t.amount_cents > 0) || !months.has(t.occurred_on.slice(0, 7))) continue;
    if (INSTALLMENT_RE.test(t.description)) continue; // compra parcelada: tem fim, não é conta fixa
    const key = merchantKey(t.description);
    if (key.length < 3) continue;
    const g = groups.get(key) ?? { display: [], txs: [] };
    g.txs.push(t);
    g.display.push(key.toUpperCase());
    groups.set(key, g);
  }

  const out: RecurringSuggestion[] = [];
  for (const [key, g] of groups) {
    if (existingKeys.some((k) => key.includes(k) || k.includes(key))) continue;
    const byMonth = new Map<string, DetectTx[]>();
    for (const t of g.txs) byMonth.set(t.occurred_on.slice(0, 7), [...(byMonth.get(t.occurred_on.slice(0, 7)) ?? []), t]);
    if (byMonth.size < DETECT_MIN_MONTHS) continue;
    // Mais de uma por mês = compra frequente (iFood, mercado), não conta mensal.
    if ([...byMonth.values()].some((ts) => ts.length > 1)) continue;

    const amounts = g.txs.map((t) => t.amount_cents);
    const med = median(amounts);
    if (amounts.some((a) => Math.abs(a - med) > med * DETECT_AMOUNT_RATE)) continue;
    const days = g.txs.map((t) => Number(t.occurred_on.slice(8, 10)));
    const day = typicalDay(days);
    if (days.some((d) => circularDayDist(d, day) > DETECT_DAY_WINDOW)) continue;

    const onCardCount = g.txs.filter((t) => t.account_external_id && credit.has(t.account_external_id)).length;
    const descs = g.txs.map((t) => normalizeForMatch(t.description));
    const word = deriveMatchHint(g.txs[0].description);
    const matchHint = descs.every((d) => d.includes(key))
      ? key
      : word && descs.every((d) => d.includes(word))
        ? word
        : key;
    out.push({
      merchant: mostCommon(g.display).slice(0, 60),
      matchHint: matchHint.slice(0, 60),
      avgAmountCents: Math.round(amounts.reduce((s, a) => s + a, 0) / amounts.length),
      typicalDay: day,
      category: mostCommon(g.txs.map((t) => t.category)),
      onCard: onCardCount * 2 > g.txs.length,
      months: [...byMonth.keys()].sort(),
    });
  }
  return out.sort((a, b) => b.avgAmountCents - a.avgAmountCents || a.merchant.localeCompare(b.merchant));
}
