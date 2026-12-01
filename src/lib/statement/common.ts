/**
 * Utilidades compartilhadas pelos parsers de extrato: decodificação de bytes, valores, datas,
 * hash estável e limpeza de descrição. Puro (só depende de node:crypto para o hash).
 */
import { createHash } from "node:crypto";
import { toLocalDate } from "../open-finance";
import type { DecimalSeparator } from "./types";

/* ------------------------------- Bytes → texto ------------------------------- */

export interface DecodedText {
  text: string;
  /** Codificação efetivamente usada. */
  encoding: "utf-8" | "windows-1252" | "iso-8859-1";
  /** O que o arquivo declarou (CHARSET/ENCODING do OFX ou encoding="" do XML), se algo. */
  declared: string | null;
}

/** Lê a declaração de charset no início do arquivo (cabeçalho OFX 1.x ou prólogo XML). */
export function declaredCharset(head: string): string | null {
  const xml = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head);
  if (xml) return xml[1].trim().toUpperCase();
  const enc = /^\s*ENCODING\s*:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim().toUpperCase();
  const cs = /^\s*CHARSET\s*:\s*([^\r\n]+)/im.exec(head)?.[1]?.trim().toUpperCase();
  if (enc === "UTF-8" || enc === "UTF8") return "UTF-8";
  if (cs && cs !== "NONE") return cs;
  return enc ?? null;
}

function legacyFor(declared: string | null): "windows-1252" | "iso-8859-1" {
  if (declared && /8859-?1|LATIN-?1/.test(declared)) return "iso-8859-1";
  return "windows-1252";
}

/**
 * Decodifica os bytes do arquivo. BOM UTF-8 vence; depois UTF-8 estrito; se não for UTF-8 válido,
 * usa o charset legado declarado (1252/ISO-8859-1) ou windows-1252.
 * Bancos brasileiros às vezes declaram CHARSET:1252 e mandam UTF-8: bytes UTF-8 válidos com
 * acentos praticamente nunca acontecem em texto 1252 real, então UTF-8 válido sempre ganha.
 */
export function decodeBytes(bytes: Uint8Array): DecodedText {
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const body = bytes.subarray(start);
  // O cabeçalho é ASCII em qualquer uma das codificações aceitas.
  const head = new TextDecoder("windows-1252").decode(body.subarray(0, 1024));
  const declared = declaredCharset(head);
  if (start === 3) return { text: new TextDecoder("utf-8").decode(body), encoding: "utf-8", declared };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(body), encoding: "utf-8", declared };
  } catch {
    const enc = legacyFor(declared);
    return { text: new TextDecoder(enc).decode(body), encoding: enc, declared };
  }
}

/** Arquivo binário (PDF, XLSX, imagem...)? Bytes NUL não aparecem em OFX/CSV de texto. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 4096);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/* ------------------------------- Valores ------------------------------- */

/**
 * Converte um valor textual em centavos com sinal. `decimal` diz o separador decimal esperado;
 * se o texto tiver os dois separadores, o último é o decimal. Aceita "R$", espaços, sinal no fim
 * ("50,00-"), parênteses ("(50,00)") e sufixo D/C ("50,00 D" = saída). null se inválido.
 */
export function parseAmountCents(raw: string, decimal: DecimalSeparator = "."): number | null {
  let s = (raw ?? "").replace(/[\s ]/g, "").replace(/^R\$|R\$/gi, "");
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  const dc = /^(.*?)([DC])$/i.exec(s);
  if (dc) {
    s = dc[1];
    if (dc[2].toUpperCase() === "D") negative = !negative;
  }
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let dec: string = decimal;
  if (lastComma !== -1 && lastDot !== -1) dec = lastComma > lastDot ? "," : ".";
  const thousands = dec === "," ? "." : ",";
  s = s.split(thousands).join("");
  if (dec === ",") s = s.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

/* ------------------------------- Datas ------------------------------- */

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Data do OFX (DTPOSTED/DTASOF): YYYYMMDD[HHMMSS[.XXX]][[±H[:TZ]]].
 * - Só a data, ou hora 00:00:00 (bancos que usam "meia-noite" como "só o dia"): usa o dia como veio.
 *   Converter meia-noite BRT para um fuso mais a oeste (ex.: UTC−4) jogaria a transação para o dia anterior.
 * - Com hora e fuso: converte o instante para a data civil no fuso do app.
 * - Com hora e sem fuso: o padrão diz GMT, mas bancos brasileiros mandam hora local; usa o dia como veio.
 */
export function parseOfxDate(raw: string): string | null {
  const m = /^\s*(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?(?:\.\d+)?)?\s*(?:\[\s*([+-]?\d{1,2}(?:[.:]\d{1,2})?)(?::[^\]]*)?\])?/.exec(
    raw ?? "",
  );
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, tz] = m;
  const civil = validYmd(Number(y), Number(mo), Number(d));
  if (!civil) return null;
  if (hh === undefined || tz === undefined) return civil;
  const h = Number(hh);
  const min = Number(mi ?? 0);
  const sec = Number(ss ?? 0);
  if (h === 0 && min === 0 && sec === 0) return civil;
  if (h > 23 || min > 59 || sec > 59) return civil;
  const [tzH, tzFrac] = tz.split(/[.:]/);
  const sign = tzH.startsWith("-") ? -1 : 1;
  const offsetMin = sign * (Math.abs(Number(tzH)) * 60 + (tzFrac ? Number(tzFrac) : 0));
  if (!Number.isFinite(offsetMin) || Math.abs(offsetMin) > 14 * 60) return civil;
  const utcMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), h, min, sec) - offsetMin * 60_000;
  return toLocalDate(new Date(utcMs)) ?? civil;
}

/* ------------------------------- Texto ------------------------------- */

/** Espaços colapsados, sem caracteres de controle, máx. 200 chars (limite da tabela). */
export function cleanDescription(s: string): string {
  return (s ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** Linhas de saldo que alguns extratos (Itaú) misturam com as transações. */
const BALANCE_LINE = /^(saldo (anterior|do dia|final|inicial|total|disponivel|em conta|bloqueado)\b|s a l d o\b|saldo$)/;

export function isBalanceLine(description: string): boolean {
  const d = description
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
  return BALANCE_LINE.test(d);
}

/** Hash curto e estável (SHA-256, 24 hex = 96 bits). */
export function stableHash(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, 24);
}

/** Só caracteres seguros para compor o external_id. */
export function safeIdPart(s: string, max = 60): string {
  const cleaned = (s ?? "").replace(/[^A-Za-z0-9._-]/g, "");
  return cleaned.length > max ? stableHash(cleaned) : cleaned;
}

/** Erro de leitura do extrato com mensagem segura para mostrar ao usuário. */
export class StatementError extends Error {
  override name = "StatementError";
}
