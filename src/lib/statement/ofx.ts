/**
 * Parser OFX puro: OFX 1.x (SGML, cabeçalho "OFXHEADER:100" e tags sem fechamento) e
 * OFX 2.x (XML). Extrai contas (BANKACCTFROM/CCACCTFROM), transações (STMTTRN) e saldo (LEDGERBAL).
 *
 * Particularidades de bancos brasileiros tratadas:
 * - TRNAMT com vírgula decimal ("-50,00") ou ponto ("-50.00");
 * - descrição em MEMO (Itaú, Nubank) ou NAME (Inter): usa a mais completa, ou as duas;
 * - FITID repetido no mesmo arquivo para transações diferentes (vira `<fitid>.<hash>`) e FITID
 *   igual em contas diferentes (o external_id inclui a conta);
 * - FITID vazio: hash estável de data+valor+descrição+ocorrência.
 */
import {
  cleanDescription,
  isBalanceLine,
  parseAmountCents,
  parseOfxDate,
  safeIdPart,
  stableHash,
  StatementError,
} from "./common";

/** Profundidade máxima da árvore (extratos reais ficam abaixo de 10; protege contra `<A>` × N). */
export const MAX_OFX_DEPTH = 64;
/** Quantidade máxima de tags (2 MB de extrato real tem bem menos; aborta cedo arquivos adversariais). */
export const MAX_OFX_TAGS = 200_000;
import type { StatementAccount, StatementRow } from "./types";

/* ------------------------------- Árvore SGML/XML ------------------------------- */

export interface OfxNode {
  name: string;
  value: string | null;
  children: OfxNode[];
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, "&");
}

/** true se o texto parece OFX (cabeçalho SGML, PI do OFX 2 ou a tag raiz). */
export function looksLikeOfx(text: string): boolean {
  const head = text.slice(0, 4096);
  return /OFXHEADER\s*[:=]/i.test(head) || /<\?OFX\b/i.test(head) || /<OFX>/i.test(head);
}

/** Elementos-folha que podem vir vazios no SGML (`<NAME>` sem texto) e não devem virar agregado. */
const KNOWN_LEAVES = new Set([
  "NAME", "MEMO", "PAYEE", "FITID", "CHECKNUM", "REFNUM", "TRNTYPE", "DTPOSTED", "DTUSER", "TRNAMT",
  "BANKID", "BRANCHID", "ACCTID", "ACCTTYPE", "BALAMT", "DTASOF", "DTSTART", "DTEND", "CURDEF",
  "CODE", "SEVERITY", "MESSAGE", "DTSERVER", "LANGUAGE", "ORG", "FID", "TRNUID", "SIC", "PAYEEID",
]);

/**
 * Monta a árvore aceitando SGML (folhas sem fechamento: `<TRNAMT>-50.00`) e XML.
 * Tag com texto = folha; tag sem texto = agregado (fecha no `</TAG>` correspondente,
 * fechando agregados intermediários esquecidos).
 */
export function parseOfxTree(text: string): OfxNode {
  const start = text.search(/<OFX>/i);
  if (start === -1) throw new Error("Arquivo OFX sem a tag <OFX>.");
  const body = stripCommentsAndPIs(text.slice(start));
  const root: OfxNode = { name: "#root", value: null, children: [] };
  const stack: OfxNode[] = [root];
  const re = /<(\/?)([A-Za-z0-9_.]+)\s*(\/?)>([^<]*)/g;
  let m: RegExpExecArray | null;
  let tags = 0;
  while ((m = re.exec(body))) {
    if (++tags > MAX_OFX_TAGS) throw new StatementError("OFX com tags demais. Exporte um período menor.");
    const [, closing, rawName, selfClosing, rawText] = m;
    const name = rawName.toUpperCase();
    const top = stack[stack.length - 1];
    if (closing) {
      // Fecha até o agregado de mesmo nome (se não houver, é o fechamento de uma folha: ignora).
      // A pilha tem no máximo MAX_OFX_DEPTH níveis, então esta busca é O(1) amortizado.
      for (let idx = stack.length - 1; idx > 0; idx--) {
        if (stack[idx].name === name) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }
    const value = rawText.trim();
    if (selfClosing || (!value && KNOWN_LEAVES.has(name))) {
      top.children.push({ name, value: "", children: [] });
    } else if (value) {
      top.children.push({ name, value: decodeEntities(value), children: [] });
    } else {
      if (stack.length >= MAX_OFX_DEPTH) {
        throw new StatementError("OFX com aninhamento profundo demais: o arquivo parece corrompido.");
      }
      const node: OfxNode = { name, value: null, children: [] };
      top.children.push(node);
      stack.push(node);
    }
  }
  return root;
}

/**
 * Remove comentários (`<!-- … -->`) e instruções de processamento (`<? … ?>`) em tempo linear.
 * (As regex lazy anteriores eram O(n²) com muitas aberturas sem fechamento.) Um comentário/PI sem
 * fechamento consome o resto do arquivo, como num parser XML.
 */
export function stripCommentsAndPIs(s: string): string {
  const out: string[] = [];
  let i = 0;
  let nextComment = s.indexOf("<!--");
  let nextPi = s.indexOf("<?");
  while (i < s.length) {
    // Só reprocura quando a posição em cache ficou para trás: cada trecho é varrido no máximo uma vez.
    if (nextComment !== -1 && nextComment < i) nextComment = s.indexOf("<!--", i);
    if (nextPi !== -1 && nextPi < i) nextPi = s.indexOf("<?", i);
    if (nextComment === -1 && nextPi === -1) break;
    const isComment = nextComment !== -1 && (nextPi === -1 || nextComment < nextPi);
    const open = isComment ? nextComment : nextPi;
    out.push(s.slice(i, open));
    const close = isComment ? "-->" : "?>";
    const end = s.indexOf(close, open + (isComment ? 4 : 2));
    if (end === -1) return out.join("");
    i = end + close.length;
  }
  out.push(s.slice(i));
  return out.join("");
}

function child(node: OfxNode | undefined, name: string): OfxNode | undefined {
  return node?.children.find((c) => c.name === name);
}

function val(node: OfxNode | undefined, name: string): string | null {
  const c = child(node, name);
  return c?.value != null && c.value !== "" ? c.value : null;
}

function findAll(node: OfxNode, name: string, out: OfxNode[] = []): OfxNode[] {
  for (const c of node.children) {
    if (c.name === name) out.push(c);
    else findAll(c, name, out);
  }
  return out;
}

/* ------------------------------- Extração ------------------------------- */

export interface OfxTransaction {
  fitId: string | null;
  trnType: string | null;
  date: string;
  /** Centavos com sinal (negativo = saída). */
  amountCents: number;
  description: string;
}

export interface OfxStatement {
  account: StatementAccount;
  transactions: OfxTransaction[];
  /** STMTTRN sem data/valor válidos. */
  invalid: number;
}

/** Junta NAME e MEMO sem repetir: a mais completa, ou "NAME - MEMO" se forem diferentes. */
export function ofxDescription(name: string | null, memo: string | null): string {
  const n = cleanDescription(name ?? "");
  const m = cleanDescription(memo ?? "");
  if (!n) return m;
  if (!m) return n;
  const nl = n.toLowerCase();
  const ml = m.toLowerCase();
  if (ml.includes(nl)) return m;
  if (nl.includes(ml)) return n;
  return cleanDescription(`${n} - ${m}`);
}

function parseStatement(stmtrs: OfxNode, isCard: boolean, decimal: "," | "."): OfxStatement {
  const from = child(stmtrs, isCard ? "CCACCTFROM" : "BANKACCTFROM") ?? child(stmtrs, "BANKACCTFROM");
  const acctIdRaw = val(from, "ACCTID") ?? "";
  const ledger = child(stmtrs, "LEDGERBAL");
  const balAmt = val(ledger, "BALAMT");
  const balDate = val(ledger, "DTASOF");
  const account: StatementAccount = {
    bankId: val(from, "BANKID"),
    acctId: safeIdPart(acctIdRaw) || "sem-conta",
    acctType: isCard ? "CREDITCARD" : val(from, "ACCTTYPE"),
    type: isCard ? "CREDIT" : "BANK",
    ledgerBalanceCents: balAmt != null ? parseAmountCents(balAmt, decimal) : null,
    balanceDate: balDate ? parseOfxDate(balDate) : null,
  };

  const transactions: OfxTransaction[] = [];
  let invalid = 0;
  for (const t of findAll(stmtrs, "STMTTRN")) {
    const date = parseOfxDate(val(t, "DTPOSTED") ?? val(t, "DTUSER") ?? "");
    const amountCents = parseAmountCents(val(t, "TRNAMT") ?? "", decimal);
    if (!date || amountCents == null) {
      invalid++;
      continue;
    }
    transactions.push({
      fitId: val(t, "FITID"),
      trnType: val(t, "TRNTYPE")?.toUpperCase() ?? null,
      date,
      amountCents,
      description: ofxDescription(val(t, "NAME") ?? val(t, "PAYEE"), val(t, "MEMO")),
    });
  }
  return { account, transactions, invalid };
}

/**
 * Separador decimal do arquivo: se algum TRNAMT/BALAMT tem vírgula seguida de 1–2 dígitos no
 * fim e nenhum tem ponto decimal, é vírgula. Padrão OFX: ponto.
 */
function detectOfxDecimal(text: string): "," | "." {
  const values = [...text.matchAll(/<(?:TRNAMT|BALAMT)>\s*([^<\r\n]+)/gi)].map((m) => m[1].trim());
  const comma = values.some((v) => /,\d{1,2}$/.test(v));
  const dot = values.some((v) => /\.\d{1,2}$/.test(v) && !/,/.test(v));
  return comma && !dot ? "," : ".";
}

export function parseOfx(text: string): OfxStatement[] {
  const tree = parseOfxTree(text);
  const decimal = detectOfxDecimal(text);
  const statements: OfxStatement[] = [];
  for (const s of findAll(tree, "STMTRS")) statements.push(parseStatement(s, false, decimal));
  for (const s of findAll(tree, "CCSTMTRS")) statements.push(parseStatement(s, true, decimal));
  return statements;
}

/* ------------------------------- Normalização ------------------------------- */

export interface OfxNormalized {
  accounts: StatementAccount[];
  rows: StatementRow[];
  skipped: number;
  warnings: string[];
}

/** Converte as transações em linhas normalizadas com external_id estável e sem duplicatas internas. */
export function normalizeOfx(statements: OfxStatement[]): OfxNormalized {
  const rows: StatementRow[] = [];
  const warnings: string[] = [];
  let skipped = 0;
  for (const st of statements) {
    skipped += st.invalid;
    const acct = st.account.acctId;
    const byFitId = new Map<string, string>(); // fitid → assinatura da 1ª ocorrência
    const sigCount = new Map<string, number>();
    let reusedFitIds = 0;
    for (const t of st.transactions) {
      const description = t.description || t.trnType || "Sem descrição";
      if (t.amountCents === 0 || isBalanceLine(description)) {
        skipped++;
        continue;
      }
      const signature = `${t.date}|${t.amountCents}|${description.toLowerCase()}`;
      let id: string;
      const fit = t.fitId ? safeIdPart(t.fitId, 80) : "";
      if (fit) {
        const first = byFitId.get(fit);
        if (first === undefined) {
          byFitId.set(fit, signature);
          id = fit;
        } else if (first === signature) {
          // Mesma transação repetida no arquivo (alguns bancos repetem no fim da página).
          skipped++;
          continue;
        } else {
          // FITID reaproveitado para outra transação: desambigua de forma estável.
          reusedFitIds++;
          id = `${fit}.${stableHash(signature).slice(0, 10)}`;
        }
      } else {
        const n = sigCount.get(signature) ?? 0;
        sigCount.set(signature, n + 1);
        id = `h${stableHash(`${signature}|${n}`)}`;
      }
      rows.push({
        externalId: `ofx:${acct}:${id}`,
        date: t.date,
        amountCents: Math.abs(t.amountCents),
        direction: t.amountCents < 0 ? "debit" : "credit",
        description,
        accountHint: acct,
      });
    }
    if (reusedFitIds) {
      warnings.push(`${reusedFitIds} transações com identificador (FITID) repetido no arquivo foram diferenciadas pelo conteúdo.`);
    }
  }
  return { accounts: statements.map((s) => s.account), rows, skipped, warnings };
}
