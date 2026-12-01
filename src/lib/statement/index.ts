/**
 * Entrada única da importação de extratos: bytes do arquivo → extrato normalizado (OFX ou CSV).
 * Puro, sem I/O: a server action valida tamanho/tipo e chama `parseStatementFile`.
 */
import { decodeBytes, looksBinary } from "./common";
import { parseCsv, StatementError } from "./csv";
import { looksLikeOfx, normalizeOfx, parseOfx } from "./ofx";
import type { CsvMapping, ParsedStatement, StatementRow } from "./types";

export { StatementError } from "./csv";
export type * from "./types";

export const MAX_STATEMENT_BYTES = 2 * 1024 * 1024;
export const MAX_STATEMENT_ROWS = 5000;
export const ALLOWED_EXTENSIONS = [".ofx", ".csv", ".txt"] as const;

export function hasAllowedExtension(fileName: string): boolean {
  const lower = (fileName ?? "").toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Período coberto pelas linhas (menor e maior data). */
export function statementPeriod(rows: readonly StatementRow[]): { from: string; to: string } | null {
  if (!rows.length) return null;
  let from = rows[0].date;
  let to = rows[0].date;
  for (const r of rows) {
    if (r.date < from) from = r.date;
    if (r.date > to) to = r.date;
  }
  return { from, to };
}

/**
 * Decodifica e interpreta o arquivo. O formato vem do conteúdo (não da extensão): OFX se tiver
 * cabeçalho/tag OFX; senão CSV. Lança StatementError com mensagem para o usuário.
 */
export function parseStatementFile(bytes: Uint8Array, csvOverride?: Partial<CsvMapping>): ParsedStatement {
  if (!bytes.length) throw new StatementError("O arquivo está vazio.");
  if (bytes.length > MAX_STATEMENT_BYTES) throw new StatementError("Arquivo maior que 2 MB.");
  if (looksBinary(bytes)) throw new StatementError("Arquivo não é texto. Envie o extrato em OFX ou CSV (não PDF/Excel).");
  const { text, encoding } = decodeBytes(bytes);

  let parsed: ParsedStatement;
  if (looksLikeOfx(text)) {
    let statements;
    try {
      statements = parseOfx(text);
    } catch (e) {
      // Limites do parser (profundidade/quantidade de tags) já trazem mensagem para o usuário.
      if (e instanceof StatementError) throw e;
      throw new StatementError("Não consegui ler esse OFX.");
    }
    if (!statements.length) throw new StatementError("O OFX não tem extrato de conta nem de cartão.");
    const n = normalizeOfx(statements);
    parsed = { format: "ofx", encoding, ...n };
  } else {
    const c = parseCsv(text, csvOverride);
    parsed = {
      format: "csv",
      encoding,
      accounts: c.accounts,
      rows: c.rows,
      skipped: c.skipped,
      warnings: c.warnings,
      csv: c.preview,
    };
  }
  if (parsed.rows.length > MAX_STATEMENT_ROWS) {
    throw new StatementError(`Arquivo com mais de ${MAX_STATEMENT_ROWS} lançamentos. Exporte um período menor.`);
  }
  return parsed;
}

/** Final mascarado da conta para exibir ("•••• 4321"). */
export function maskAccount(acctId: string | null): string {
  if (!acctId || acctId === "csv" || acctId === "sem-conta") return "—";
  const tail = acctId.replace(/[^A-Za-z0-9]/g, "").slice(-4);
  return `•••• ${tail}`;
}
