/**
 * Parser CSV de extrato bancário (puro): detecta delimitador (; , ou tab), linha de cabeçalho,
 * mapeamento de colunas, formato de data e separador decimal. O mapeamento detectado volta para
 * a tela, onde o usuário pode confirmar ou trocar as colunas.
 *
 * Formatos testados (fictícios): Nubank conta ("Data,Valor,Identificador,Descrição"), Nubank
 * fatura ("date,title,amount", positivo = compra), Itaú ("data;lançamento;ag./origem;valor;saldo"),
 * Inter (preâmbulo + "Data Lançamento;Histórico;Descrição;Valor;Saldo") e Mercado Pago
 * (resumo + "RELEASE_DATE;TRANSACTION_TYPE;REFERENCE_ID;TRANSACTION_NET_AMOUNT;PARTIAL_BALANCE").
 */
import { toLocalDate } from "../open-finance";
import { cleanDescription, isBalanceLine, parseAmountCents, stableHash, StatementError } from "./common";
import type { CsvMapping, CsvPreview, DateFormat, DecimalSeparator, StatementAccount, StatementRow } from "./types";

/* ------------------------------- Tokenização ------------------------------- */

const DELIMITERS = [";", ",", "\t"] as const;

function countOutsideQuotes(line: string, delim: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === delim && !quoted) n++;
  }
  return n;
}

/**
 * Delimitador mais consistente nas primeiras linhas: o que aparece com a mesma contagem (>0) no
 * maior número de linhas. Empate: ";" (padrão dos bancos brasileiros, já que "," é decimal).
 */
export function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  let best: string = ";";
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => countOutsideQuotes(l, d)).filter((c) => c > 0);
    if (!counts.length) continue;
    const freq = new Map<number, number>();
    for (const c of counts) freq.set(c, (freq.get(c) ?? 0) + 1);
    const [modeCount, modeLines] = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const score = modeLines * 1000 + modeCount;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** CSV RFC 4180: aspas duplas, aspas escapadas ("") e quebras de linha dentro de aspas. */
export function parseCsvText(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

/* ------------------------------- Cabeçalho ------------------------------- */

function norm(s: string): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

type Role = "balance" | "id" | "date" | "credit" | "debit" | "amount" | "description";

/** Ordem importa: "saldos (R$)" é saldo, não valor; "data lançamento" é data, não descrição. */
const RULES: Array<[Role, RegExp]> = [
  ["balance", /\b(saldo|saldos|balance|partial balance)\b/],
  ["id", /^(id|identificador|reference id|transaction id|fitid|id da transacao|codigo da transacao)$/],
  ["date", /\b(data|date|dt)\b/],
  ["credit", /^(entrada|entradas|credito|creditos|credit|credits|receita|valor entrada|entrada r)\b/],
  ["debit", /^(saida|saidas|debito|debitos|debit|debits|despesa|valor saida|saida r)\b/],
  ["amount", /\b(valor|amount|value|quantia|montante|transaction net amount|net amount)\b/],
  ["description", /\b(descricao|description|historico|lancamento|title|titulo|memo|estabelecimento|transaction type|detalhe|detalhes|favorecido)\b/],
];

function roleOf(header: string): Role | null {
  const h = norm(header);
  if (!h) return null;
  for (const [role, re] of RULES) if (re.test(h)) return role;
  return null;
}

export const EMPTY_MAPPING: CsvMapping = {
  date: null,
  description: [],
  amount: null,
  credit: null,
  debit: null,
  balance: null,
  id: null,
  invertSign: false,
};

/** Mapeamento pelos nomes das colunas. */
export function guessMapping(headers: string[]): CsvMapping {
  const m: CsvMapping = { ...EMPTY_MAPPING, description: [] };
  headers.forEach((h, i) => {
    const role = roleOf(h);
    if (!role) return;
    if (role === "description") {
      if (m.description.length < 2) m.description.push(i);
    } else if (m[role] === null) {
      m[role] = i;
    }
  });
  // Nubank fatura: "date,title,amount" com compras positivas.
  const names = headers.map(norm);
  if (names.includes("title") && names.includes("amount")) m.invertSign = true;
  return m;
}

function usable(m: CsvMapping): boolean {
  return m.date !== null && (m.amount !== null || m.credit !== null || m.debit !== null);
}

/* ------------------------------- Datas e valores ------------------------------- */

const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:\s.*)?$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function detectDateFormat(values: string[]): DateFormat | null {
  const vs = values.map((v) => v.trim()).filter(Boolean);
  if (!vs.length) return null;
  const share = (re: RegExp) => vs.filter((v) => re.test(v)).length / vs.length;
  if (share(ISO_DT) >= 0.8) return "iso-datetime";
  if (share(YMD) >= 0.8) return "ymd";
  if (share(DMY) >= 0.8) return "dmy";
  return null;
}

function ymd(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseCsvDate(raw: string, fmt: DateFormat | null): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (fmt === "iso-datetime" || (!fmt && ISO_DT.test(s))) {
    // Com fuso: data civil no fuso do app. Sem fuso: o dia como veio.
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return toLocalDate(s);
    const m = YMD.exec(s.slice(0, 10));
    return m ? ymd(+m[1], +m[2], +m[3]) : null;
  }
  const y = YMD.exec(s);
  if (y && fmt !== "dmy") return ymd(+y[1], +y[2], +y[3]);
  const d = DMY.exec(s);
  if (d && fmt !== "ymd") {
    const year = d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3]);
    return ymd(year, +d[2], +d[1]);
  }
  return null;
}

/** "," se a maioria dos valores termina em ",dd"; "." caso contrário. */
export function detectDecimal(values: string[]): DecimalSeparator {
  let comma = 0;
  let dot = 0;
  for (const raw of values) {
    const v = raw.replace(/[\s ]/g, "").replace(/[DC-]$/i, "");
    if (/,\d{1,2}$/.test(v)) comma++;
    else if (/\.\d{1,2}$/.test(v)) dot++;
  }
  return dot > comma ? "." : ",";
}

/* ------------------------------- Sem cabeçalho ------------------------------- */

/** Sem cabeçalho reconhecível: infere pelo conteúdo (data, primeiro valor, texto mais longo). */
function guessFromContent(rows: string[][]): CsvMapping {
  const m: CsvMapping = { ...EMPTY_MAPPING, description: [] };
  const sample = rows.slice(0, 20);
  const width = Math.max(0, ...sample.map((r) => r.length));
  let bestText = -1;
  let bestLen = 0;
  for (let c = 0; c < width; c++) {
    const vals = sample.map((r) => r[c] ?? "").filter(Boolean);
    if (!vals.length) continue;
    if (m.date === null && detectDateFormat(vals)) {
      m.date = c;
      continue;
    }
    const dec = detectDecimal(vals);
    const amounts = vals.filter((v) => /\d/.test(v) && parseAmountCents(v, dec) !== null).length;
    if (amounts / vals.length >= 0.8) {
      if (m.amount === null) m.amount = c;
      else if (m.balance === null) m.balance = c;
      continue;
    }
    const avg = vals.reduce((s, v) => s + v.length, 0) / vals.length;
    if (avg > bestLen) {
      bestLen = avg;
      bestText = c;
    }
  }
  if (bestText >= 0) m.description = [bestText];
  return m;
}

/** Linha sem nenhuma data nem número: provavelmente um cabeçalho com nomes não reconhecidos. */
function looksLikeHeader(row: string[]): boolean {
  return row.every((c) => !c || (!parseCsvDate(c, null) && !/\d/.test(c)));
}

/* ------------------------------- Parse completo ------------------------------- */

export interface CsvParseResult {
  preview: CsvPreview;
  rows: StatementRow[];
  accounts: StatementAccount[];
  skipped: number;
  warnings: string[];
}

/** Erro com mensagem para o usuário (definido em common.ts; reexportado aqui por compatibilidade). */
export { StatementError };

function cell(row: string[], idx: number | null): string {
  return idx === null ? "" : (row[idx] ?? "").trim();
}

/**
 * Lê o CSV. `override` (do usuário) substitui o mapeamento detectado; índices fora da tabela
 * são ignorados (viram null).
 */
export function parseCsv(text: string, override?: Partial<CsvMapping>): CsvParseResult {
  const delimiter = detectDelimiter(text);
  const table = parseCsvText(text, delimiter);
  if (!table.length) throw new StatementError("O arquivo CSV está vazio.");

  let headerRow = -1;
  let mapping: CsvMapping = { ...EMPTY_MAPPING, description: [] };
  for (let i = 0; i < Math.min(40, table.length); i++) {
    const g = guessMapping(table[i]);
    if (usable(g)) {
      headerRow = i;
      mapping = g;
      break;
    }
  }
  if (headerRow === -1 && table.length > 1 && looksLikeHeader(table[0])) headerRow = 0;
  const dataRows = table.slice(headerRow + 1);
  if (!usable(mapping)) mapping = guessFromContent(dataRows);
  const headers =
    headerRow >= 0 ? table[headerRow] : Array.from({ length: Math.max(0, ...dataRows.slice(0, 20).map((r) => r.length)) }, (_, i) => `Coluna ${i + 1}`);

  if (override) {
    const width = headers.length;
    const fix = (v: number | null | undefined) => (v == null || v < 0 || v >= width ? null : v);
    mapping = {
      date: override.date !== undefined ? fix(override.date) : mapping.date,
      description: override.description
        ? override.description.filter((v) => v >= 0 && v < width).slice(0, 2)
        : mapping.description,
      amount: override.amount !== undefined ? fix(override.amount) : mapping.amount,
      credit: override.credit !== undefined ? fix(override.credit) : mapping.credit,
      debit: override.debit !== undefined ? fix(override.debit) : mapping.debit,
      balance: override.balance !== undefined ? fix(override.balance) : mapping.balance,
      id: override.id !== undefined ? fix(override.id) : mapping.id,
      invertSign: override.invertSign ?? mapping.invertSign,
    };
  }

  const dateFormat = mapping.date !== null ? detectDateFormat(dataRows.slice(0, 50).map((r) => cell(r, mapping.date))) : null;
  const amountCols = [mapping.amount, mapping.credit, mapping.debit, mapping.balance].filter((c): c is number => c !== null);
  const decimal = detectDecimal(dataRows.slice(0, 100).flatMap((r) => amountCols.map((c) => cell(r, c))));

  const preview: CsvPreview = {
    delimiter,
    headerRow,
    headers,
    sample: dataRows.slice(0, 5),
    mapping,
    dateFormat,
    decimal,
  };
  if (!usable(mapping)) {
    return {
      preview,
      rows: [],
      accounts: [],
      skipped: dataRows.length,
      warnings: ["Não reconheci as colunas de data e valor. Escolha-as abaixo."],
    };
  }

  const rows: StatementRow[] = [];
  const occurrences = new Map<string, number>();
  let skipped = 0;
  const balances: Array<{ date: string; cents: number }> = [];
  const seenIds = new Set<string>();

  for (const r of dataRows) {
    const date = parseCsvDate(cell(r, mapping.date), dateFormat);
    const description =
      cleanDescription(
        mapping.description
          .map((c) => cell(r, c))
          .filter(Boolean)
          .join(" - "),
      ) || "Sem descrição";
    const bal = mapping.balance !== null ? parseAmountCents(cell(r, mapping.balance), decimal) : null;
    if (date && bal !== null && cell(r, mapping.balance)) balances.push({ date, cents: bal });

    let signed: number | null = null;
    if (mapping.amount !== null) {
      const raw = cell(r, mapping.amount);
      signed = raw ? parseAmountCents(raw, decimal) : null;
      if (signed !== null && mapping.invertSign) signed = -signed;
    } else {
      const cr = cell(r, mapping.credit);
      const db = cell(r, mapping.debit);
      const c = cr ? parseAmountCents(cr, decimal) : null;
      const d = db ? parseAmountCents(db, decimal) : null;
      if (c !== null || d !== null) signed = Math.abs(c ?? 0) - Math.abs(d ?? 0);
    }

    if (!date || signed === null || signed === 0 || isBalanceLine(description)) {
      skipped++;
      continue;
    }

    const idValue = cell(r, mapping.id);
    let externalId: string;
    if (idValue) {
      externalId = `csv:${stableHash(`id|${idValue}`)}`;
      if (seenIds.has(externalId)) {
        skipped++;
        continue;
      }
      seenIds.add(externalId);
    } else {
      const sig = `${date}|${signed}|${description.toLowerCase()}`;
      const n = occurrences.get(sig) ?? 0;
      occurrences.set(sig, n + 1);
      externalId = `csv:${stableHash(`row|${sig}|${n}`)}`;
    }
    rows.push({
      externalId,
      date,
      amountCents: Math.abs(signed),
      direction: signed < 0 ? "debit" : "credit",
      description,
      accountHint: null,
    });
  }

  const warnings: string[] = [];
  if (mapping.date !== null && !dateFormat && dataRows.length) warnings.push("Formato de data não reconhecido em parte das linhas.");

  const accounts: StatementAccount[] = [];
  const balance = latestBalance(balances);
  if (balance) {
    accounts.push({
      bankId: null,
      acctId: "csv",
      acctType: null,
      type: mapping.invertSign ? "CREDIT" : "BANK",
      ledgerBalanceCents: balance.cents,
      balanceDate: balance.date,
    });
  }
  return { preview, rows, accounts, skipped, warnings };
}

/**
 * Saldo mais recente da coluna de saldo: maior data; entre linhas do mesmo dia, a última na ordem
 * cronológica do arquivo (que pode estar em ordem crescente ou decrescente).
 */
function latestBalance(list: Array<{ date: string; cents: number }>): { date: string; cents: number } | null {
  if (!list.length) return null;
  const descending = list[0].date > list[list.length - 1].date;
  const maxDate = list.reduce((m, b) => (b.date > m ? b.date : m), list[0].date);
  const sameDay = list.filter((b) => b.date === maxDate);
  return descending ? sameDay[0] : sameDay[sameDay.length - 1];
}
