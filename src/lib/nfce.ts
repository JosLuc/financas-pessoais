import * as cheerio from "cheerio";
import { parseBRLToCents } from "./money";

/**
 * Chave de acesso NF-e/NFC-e (44 dígitos):
 * cUF(2) AAMM(4) CNPJ(14) mod(2) série(3) nNF(9) tpEmis(1) cNF(8) cDV(1)
 */
export interface AccessKeyInfo {
  key: string;
  uf: string;
  year: number;
  month: number;
  cnpj: string;
  model: string;
  series: string;
  number: string;
}

const UF_CODES: Record<string, string> = {
  "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO",
  "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA",
  "31": "MG", "32": "ES", "33": "RJ", "35": "SP", "41": "PR", "42": "SC", "43": "RS",
  "50": "MS", "51": "MT", "52": "GO", "53": "DF",
};

/** Dígito verificador módulo 11 (pesos 2..9 da direita para a esquerda). */
export function isValidAccessKey(key: string): boolean {
  if (!/^\d{44}$/.test(key)) return false;
  const body = key.slice(0, 43);
  let weight = 2;
  let sum = 0;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  const dv = rest < 2 ? 0 : 11 - rest;
  return dv === Number(key[43]);
}

export function decodeAccessKey(key: string): AccessKeyInfo | null {
  if (!isValidAccessKey(key)) return null;
  const uf = UF_CODES[key.slice(0, 2)];
  if (!uf) return null;
  return {
    key,
    uf,
    year: 2000 + Number(key.slice(2, 4)),
    month: Number(key.slice(4, 6)),
    cnpj: key.slice(6, 20),
    model: key.slice(20, 22),
    series: key.slice(22, 25),
    number: key.slice(25, 34).replace(/^0+/, ""),
  };
}

/**
 * Extrai a chave de acesso do conteúdo do QR Code (URL da SEFAZ com ?p=CHAVE|...),
 * de uma URL com chNFe=, ou de um texto com 44 dígitos (com ou sem espaços).
 */
export function extractAccessKey(raw: string): string | null {
  const text = raw.trim();
  try {
    const url = new URL(text);
    const p = url.searchParams.get("p") ?? url.searchParams.get("chNFe") ?? url.searchParams.get("chave");
    if (p) {
      const m = p.replace(/\s/g, "").match(/^\d{44}/);
      if (m && isValidAccessKey(m[0])) return m[0];
    }
  } catch {
    // não é URL — tenta como texto
  }
  const digits = text.replace(/[\s.\-/]/g, "");
  const m = digits.match(/\d{44}/);
  if (m && isValidAccessKey(m[0])) return m[0];
  return null;
}

const UF_LABELS = new Set(Object.values(UF_CODES).map((uf) => uf.toLowerCase()));

/**
 * Rótulos de host usados pelos portais de consulta NFC-e das 27 UFs (URLs do QR Code), ex.:
 * www.nfce.fazenda.sp.gov.br, portalsped.fazenda.mg.gov.br, www.fazenda.pr.gov.br,
 * www.sefaz.rs.gov.br, nfe.sefaz.ba.gov.br, sistemas.sefaz.am.gov.br, www.sefaznet.ac.gov.br,
 * appnfc.sefa.pa.gov.br, sat.sef.sc.gov.br, nfce.set.rn.gov.br, www.nfce.sefin.ro.gov.br,
 * www.dfe.ms.gov.br, www.nfce.se.gov.br, www4.fazenda.rj.gov.br, www.fazenda.df.gov.br.
 */
const SEFAZ_LABEL = /^(sefaz[a-z0-9-]*|fazenda|sefa|sef|sefin|set|sat|nfce|nfe|dfe|svrs|receita)$/;

/**
 * Proteção contra SSRF: só buscamos páginas de consulta NFC-e das secretarias de fazenda estaduais.
 * Regra: https/http em porta padrão, sem credenciais, host `*.<uf>.gov.br` (uma das 27 UFs) e algum
 * rótulo antes da UF identificando a fazenda/NFC-e. IPs literais e rótulos "localhost" são recusados.
 * (A resolução DNS não é verificada: confiamos na zona gov.br das UFs.)
 */
export function isAllowedSefazUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "80" && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.includes("[")) return false; // IPs literais
  const labels = host.split(".");
  if (labels.some((l) => l === "" || l === "localhost" || !/^[a-z0-9-]+$/.test(l))) return false;
  // ... <rótulos> . <uf> . gov . br
  if (labels.length < 4 || labels.at(-1) !== "br" || labels.at(-2) !== "gov") return false;
  if (!UF_LABELS.has(labels.at(-3)!)) return false;
  return labels.slice(0, -3).some((l) => SEFAZ_LABEL.test(l));
}

/** Tamanho máximo da página da SEFAZ (bytes). */
export const MAX_SEFAZ_PAGE_BYTES = 2_000_000;

/**
 * Lê o corpo da resposta em streaming, abortando ao passar de `maxBytes` (não carrega tudo na memória antes
 * de checar). Respeita o charset do Content-Type (muitas SEFAZ usam ISO-8859-1), com UTF-8 como padrão.
 */
export async function readBodyCapped(res: Response, maxBytes = MAX_SEFAZ_PAGE_BYTES): Promise<string> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error("Página grande demais");
  }
  const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get("content-type") ?? "")?.[1];
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset ?? "utf-8");
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("Página grande demais");
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return decoder.decode(buf);
}

export interface ParsedReceiptItem {
  description: string;
  quantity: number | null;
  unit: string | null;
  unitPriceCents: number | null;
  totalCents: number | null;
}

export interface ParsedReceipt {
  issuerName: string | null;
  issuerCnpj: string | null;
  issuedOn: string | null; // YYYY-MM-DD
  totalCents: number | null;
  items: ParsedReceiptItem[];
}

function clean(s: string | undefined | null): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function afterColon(s: string): string {
  const i = s.indexOf(":");
  return clean(i >= 0 ? s.slice(i + 1) : s);
}

/**
 * Lê a página de consulta pública da NFC-e. A maioria das SEFAZ (AM, SP, BA, RS, PR...) usa o
 * layout padrão do portal NFC-e (#tabResult, .txtTit, .Rqtd, .RUN, .RvlUnit, .valor, .totalNumb).
 * Campos não encontrados voltam como null — o app então pede para o usuário completar.
 */
export function parseNfceHtml(html: string): ParsedReceipt {
  const $ = cheerio.load(html);
  const bodyText = clean($("body").text());

  const issuerName = clean($("#u20").first().text() || $(".txtTopo").first().text()) || null;

  const cnpjMatch = bodyText.match(/CNPJ:?\s*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/i);
  const issuerCnpj = cnpjMatch ? cnpjMatch[1].replace(/\D/g, "") : null;

  const dateMatch = bodyText.match(/Emiss[aã]o:?\s*(\d{2})\/(\d{2})\/(\d{4})/i);
  const issuedOn = dateMatch ? `${dateMatch[3]}-${dateMatch[2]}-${dateMatch[1]}` : null;

  const items: ParsedReceiptItem[] = [];
  $("#tabResult tr").each((_, tr) => {
    const row = $(tr);
    const description = clean(row.find(".txtTit, .txtTit2").first().text());
    if (!description) return;
    const qtyText = afterColon(clean(row.find(".Rqtd").text()));
    const unit = afterColon(clean(row.find(".RUN").text())) || null;
    const unitPrice = afterColon(clean(row.find(".RvlUnit").text()));
    const total = clean(row.find(".valor").last().text());
    const qty = Number(qtyText.replace(/\./g, "").replace(",", "."));
    items.push({
      description,
      quantity: qtyText && Number.isFinite(qty) ? qty : null,
      unit,
      unitPriceCents: parseBRLToCents(unitPrice),
      totalCents: parseBRLToCents(total),
    });
  });

  let totalCents: number | null = null;
  $("#linhaTotal, #totalNota .linhaShade, #totalNota div").each((_, el) => {
    const label = clean($(el).find("label").text()).toLowerCase();
    if (totalCents === null && /valor a pagar/.test(label)) {
      totalCents = parseBRLToCents(clean($(el).find(".totalNumb").text()));
    }
  });
  if (totalCents === null) {
    const m = bodyText.match(/Valor a pagar R?\$?:?\s*([\d.]+,\d{2})/i);
    if (m) totalCents = parseBRLToCents(m[1]);
  }
  if (totalCents === null && items.length > 0 && items.every((i) => i.totalCents !== null)) {
    totalCents = items.reduce((s, i) => s + (i.totalCents ?? 0), 0);
  }

  return { issuerName, issuerCnpj, issuedOn, totalCents, items };
}

/** Busca a página da SEFAZ seguindo até 3 redirecionamentos, todos validados contra a allowlist. */
export async function fetchSefazPage(rawUrl: string): Promise<string> {
  let current = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedSefazUrl(current)) throw new Error("URL fora dos portais NFC-e das SEFAZ");
    const res = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "Mozilla/5.0 (financas-pessoais)", Accept: "text/html" },
      cache: "no-store",
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirecionamento sem destino");
      current = new URL(loc, current).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`SEFAZ respondeu ${res.status}`);
    }
    return readBodyCapped(res, MAX_SEFAZ_PAGE_BYTES);
  }
  throw new Error("Redirecionamentos demais");
}
