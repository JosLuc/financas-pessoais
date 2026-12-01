/**
 * Tipos da importação de extratos (OFX/CSV). Tudo aqui é puro (sem I/O).
 */
import type { Direction } from "../classify";

export type StatementFormat = "ofx" | "csv";

/** Linha normalizada de um extrato, pronta para classificar/deduplicar. */
export interface StatementRow {
  /** Estável entre importações do mesmo arquivo: `ofx:<conta>:<fitid>` ou `csv:<hash>`. */
  externalId: string;
  /** Data civil YYYY-MM-DD (fuso do app). */
  date: string;
  /** Valor absoluto em centavos (> 0). */
  amountCents: number;
  direction: Direction;
  description: string;
  /** Conta de origem no arquivo (ACCTID do OFX); null no CSV. */
  accountHint: string | null;
}

export type OfxAccountType = "BANK" | "CREDIT";

export interface StatementAccount {
  /** BANKID (código do banco), se houver. */
  bankId: string | null;
  /** ACCTID como veio no arquivo (só dígitos/letras/hífen). */
  acctId: string;
  /** CHECKING/SAVINGS/... do OFX, ou CREDITCARD. */
  acctType: string | null;
  /** Tipo do app: BANK (conta) ou CREDIT (cartão). */
  type: OfxAccountType;
  /** LEDGERBAL/BALAMT em centavos (sinal como no arquivo), se houver. */
  ledgerBalanceCents: number | null;
  /** LEDGERBAL/DTASOF (YYYY-MM-DD), se houver. */
  balanceDate: string | null;
}

export interface ParsedStatement {
  format: StatementFormat;
  /** Codificação usada para decodificar os bytes. */
  encoding: string;
  accounts: StatementAccount[];
  rows: StatementRow[];
  /** Linhas descartadas (sem data/valor, valor zero, linha de saldo, duplicadas no arquivo). */
  skipped: number;
  warnings: string[];
  /** Só CSV: mapeamento usado + cabeçalho e amostra crua (para o usuário confirmar/ajustar). */
  csv?: CsvPreview;
}

/* ------------------------------- CSV ------------------------------- */

export type DateFormat = "dmy" | "ymd" | "iso-datetime";
export type DecimalSeparator = "," | ".";

/** Índices (0-based) das colunas. null = não usada. */
export interface CsvMapping {
  date: number | null;
  /** Uma ou duas colunas (ex.: Inter "Histórico" + "Descrição"), unidas por " - ". */
  description: number[];
  /** Valor com sinal (negativo = saída). */
  amount: number | null;
  /** Colunas separadas de entrada e saída (usadas quando não há `amount`). */
  credit: number | null;
  debit: number | null;
  balance: number | null;
  /** Identificador único da transação no banco (ex.: Nubank "Identificador"). */
  id: number | null;
  /** Inverte o sinal de `amount` (fatura de cartão: positivo = compra). */
  invertSign: boolean;
}

export interface CsvPreview {
  delimiter: string;
  headerRow: number;
  headers: string[];
  /** Até 5 linhas cruas depois do cabeçalho. */
  sample: string[][];
  mapping: CsvMapping;
  dateFormat: DateFormat | null;
  decimal: DecimalSeparator;
}
