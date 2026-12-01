/**
 * Classificação pura (sem I/O) de transações importadas do banco: categoria + kind
 * (income/expense/transfer). Usada na importação Open Finance e na recategorização.
 */
import { categorize, stripAccents, type Category } from "./categorize";
import { isIncomeValidInMonth, type IncomeSource } from "./income";

/**
 * Versão das regras de classificação. Suba quando mudar `categorize`, `isOwnTransfer` ou
 * `classifyImported`: a próxima sincronização reclassifica os lançamentos importados (não travados).
 */
export const RULES_VERSION = 4;

export type Direction = "credit" | "debit";
export type TxKind = "expense" | "income" | "transfer";

/* ------------------------- Transferência entre contas próprias ------------------------- */

/** Conectivos de nomes brasileiros: não contam como "token significativo". */
const CONNECTORS = new Set(["da", "de", "do", "das", "dos", "e", "d"]);
/** Mínimo de letras (tokens significativos casados) para aceitar um nome truncado. */
export const OWN_NAME_MIN_CHARS = 12;
/** A descrição precisa parecer transferência (evita casar loja com nome de gente). */
const TRANSFER_HINT = /\b(pix|ted|doc|tev|transf\w*)\b/;
/** Token que pode vir imediatamente antes do nome (palavras do cabeçalho, números/datas). */
const NAME_PREFIX_OK =
  /^(\d+|pix|ted|doc|tev|transf\w*|recebid[oa]s?|enviad[oa]s?|realizad[oa]|de|da|do|para|p|pelo|pela|via|favorecido|remetente|origem|destino|ag|cc|conta|banco|qr|code)$/;

/** Sem acentos, minúsculo, só [a-z0-9] separados por um espaço. */
export function normalizeName(s: string): string {
  return stripAccents(s ?? "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Limpa a lista digitada/recebida: normaliza para exibição, remove vazios/duplicados, máx. 10 nomes de 120 chars. */
export function cleanOwnNames(names: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const display = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    const key = normalizeName(display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(display);
    if (out.length >= 10) break;
  }
  return out;
}

/**
 * true se a descrição é uma transferência para/de uma conta do próprio titular.
 * Regras (acentos e caixa ignorados):
 *  - a descrição precisa ter termo de transferência (PIX, TED, DOC, TRANSF...);
 *  - o nome deve aparecer a partir do 1º token, em sequência (o banco trunca o final: aceita o
 *    último token cortado no meio);
 *  - nome completo casado: basta ter ≥ 2 tokens significativos;
 *  - nome truncado: ≥ 2 tokens significativos completos somando ≥ 12 letras — evita casar só
 *    "JOAO DA" ou "MARIA SILVA" de um homônimo comum.
 */
export function isOwnTransfer(description: string, ownNames: readonly string[]): boolean {
  if (!ownNames?.length) return false;
  const d = normalizeName(description);
  if (!d || !TRANSFER_HINT.test(d)) return false;
  const dTokens = d.split(" ");
  for (const name of ownNames) {
    const n = normalizeName(name).split(" ").filter(Boolean);
    if (n.filter((t) => !CONNECTORS.has(t)).length < 2) continue;
    for (let start = 0; start < dTokens.length; start++) {
      // O nome precisa começar logo após o "cabeçalho" da transferência (evita "ANA MARIA JOAQUINA ...").
      if (start > 0 && !NAME_PREFIX_OK.test(dTokens[start - 1])) continue;
      if (matchesFrom(dTokens, start, n)) return true;
    }
  }
  return false;
}

function matchesFrom(d: string[], start: number, name: string[]): boolean {
  let significant = 0;
  let chars = 0;
  let i = 0;
  for (; i < name.length; i++) {
    const dt = d[start + i];
    if (dt === undefined) break;
    if (dt === name[i]) {
      if (!CONNECTORS.has(dt)) {
        significant++;
        chars += dt.length;
      }
      continue;
    }
    // Token diferente (ou o último cortado no meio, ex.: "SAN" de "SANTOS"): para aqui; só contam
    // os tokens completos já casados.
    break;
  }
  const full = i === name.length;
  if (significant < 2) return false;
  return full || chars >= OWN_NAME_MIN_CHARS;
}

/* ------------------------- Classificação ------------------------- */

export interface ClassifyInput {
  description: string;
  direction: Direction;
  /** Tipo da conta de origem, se conhecido (BANK/CREDIT). */
  accountType?: "BANK" | "CREDIT" | "OTHER" | null;
  ownNames?: readonly string[];
  /** Valor em centavos e data (YYYY-MM-DD): usados para reconhecer o salário pela renda cadastrada. */
  amountCents?: number | null;
  date?: string | null;
  /** Renda cadastrada (income_sources). */
  incomeSources?: readonly IncomeSource[];
}

export interface Classification {
  kind: TxKind;
  category: Category;
}

/** Pagamento de fatura visto do lado do cartão (crédito em conta que não é BANK). */
const CARD_PAYMENT_RE = /pagamento com saldo|pagamento (recebido|efetuado)|pagto recebido|pagamento on ?-?line/;
/** Em conta CREDIT confirmada, qualquer crédito "PAGAMENTO"/"PAGTO" é pagamento da fatura. */
const CREDIT_ACCOUNT_PAYMENT_RE = /\bpagamento\b|\bpagto\b|\bpgto\b/;

/* ------------------------- Salário pela renda cadastrada ------------------------- */

/** Dias de folga entre o dia de pagamento cadastrado e o crédito. */
export const SALARY_DAY_WINDOW = 4;
/** Tolerância de valor: o maior entre 1% e R$ 5. */
const SALARY_TOLERANCE_RATE = 0.01;
const SALARY_TOLERANCE_MIN_CENTS = 500;

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, "0");

/** Data de pagamento de uma fonte no mês (y, m 1–12); dia 31 em mês curto → último dia. */
function payDateIn(y: number, m: number, payDay: number): number {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Date.UTC(y, m - 1, Math.min(payDay, last));
}

/**
 * true se um crédito de `amountCents` em `date` é o pagamento de alguma fonte de renda ativa e
 * vigente: valor a ±máx(1%, R$ 5) e data a até ±4 dias do dia de pagamento (no mês do crédito, no
 * anterior ou no seguinte: salário do dia 31 pode cair dia 30 ou dia 1º).
 */
export function matchesIncomeSource(amountCents: number, date: string, sources: readonly IncomeSource[]): boolean {
  if (!(amountCents > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return false;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  for (const s of sources) {
    const payDay = s.pay_day;
    if (!payDay || payDay < 1 || payDay > 31) continue;
    const tol = Math.max(Math.round(s.amount_cents * SALARY_TOLERANCE_RATE), SALARY_TOLERANCE_MIN_CENTS);
    if (Math.abs(amountCents - s.amount_cents) > tol) continue;
    for (const delta of [-1, 0, 1]) {
      const idx = y * 12 + (m - 1) + delta;
      const py = Math.floor(idx / 12);
      const pm = (idx % 12) + 1;
      if (!isIncomeValidInMonth(s, `${py}-${pad2(pm)}`)) continue;
      if (Math.abs(payDateIn(py, pm, payDay) - t) <= SALARY_DAY_WINDOW * DAY_MS) return true;
    }
  }
  return false;
}

export function classifyImported(input: ClassifyInput): Classification {
  const { description, direction, accountType, ownNames = [] } = input;
  // 1) Usuário movendo o próprio dinheiro: nunca é renda nem gasto.
  if (isOwnTransfer(description, ownNames)) return { kind: "transfer", category: "Transferências" };
  const text = stripAccents(description ?? "");
  // 2) Pagamento da fatura visto no cartão.
  if (
    direction === "credit" &&
    accountType !== "BANK" &&
    (CARD_PAYMENT_RE.test(text) || (accountType === "CREDIT" && CREDIT_ACCOUNT_PAYMENT_RE.test(text)))
  ) {
    return { kind: "transfer", category: "Transferências" };
  }
  // 3) Salário: crédito (fora de cartão) com valor e data de uma renda cadastrada.
  if (
    direction === "credit" &&
    accountType !== "CREDIT" &&
    input.incomeSources?.length &&
    input.amountCents != null &&
    input.date &&
    matchesIncomeSource(input.amountCents, input.date, input.incomeSources)
  ) {
    return { kind: "income", category: "Salário" };
  }
  const category = categorize(description);
  if (category === "Transferências") return { kind: "transfer", category };
  // Aplicação (débito) fica "expense" em Investimentos — conta como poupança nos insights.
  // Resgate/rendimento (crédito) não é renda do trabalho: transfer.
  if (category === "Investimentos" && direction === "credit") return { kind: "transfer", category };
  // Crédito desconhecido (estorno, Pix de amigo, reembolso) fica "income" em "Outros"/categoria
  // do comerciante; nunca vira "Salário" sem a regra explícita ou a renda cadastrada.
  return { kind: direction === "credit" ? "income" : "expense", category };
}

/* ------------------------- Recategorização ------------------------- */

export interface StoredTx {
  id: string;
  description: string;
  kind: TxKind;
  category: string;
  direction: Direction | null;
  account_external_id: string | null;
  /** Para reconhecer salário pela renda cadastrada (opcional em linhas antigas/testes). */
  occurred_on?: string | null;
  amount_cents?: number | null;
}

export interface RecategorizeUpdate {
  id: string;
  kind: TxKind;
  category: Category;
  direction: Direction;
}

const CREDIT_HINT = /recebid|resgate|rendimento|estorno|credito em conta|\bdevolucao\b/;
const DEBIT_HINT = /enviad|aplicacao|pagamento|pagto|\bpag\b|compra|saque|debito/;

/** Sentido de uma linha antiga sem `direction`: pelo kind, ou pela descrição em transfers. */
export function inferDirection(t: Pick<StoredTx, "kind" | "description" | "direction">): Direction | null {
  if (t.direction) return t.direction;
  if (t.kind === "income") return "credit";
  if (t.kind === "expense") return "debit";
  const text = stripAccents(t.description ?? "");
  const credit = CREDIT_HINT.test(text);
  const debit = DEBIT_HINT.test(text);
  if (credit && !debit) return "credit";
  if (debit && !credit) return "debit";
  return null;
}

/**
 * Reaplica as regras às linhas importadas (não travadas) e devolve só o que mudou.
 * Linhas cujo sentido não dá para inferir ficam como estão.
 */
export function planRecategorize(
  rows: readonly StoredTx[],
  ownNames: readonly string[],
  accountTypes: ReadonlyMap<string, "BANK" | "CREDIT" | "OTHER"> = new Map(),
  incomeSources: readonly IncomeSource[] = [],
): RecategorizeUpdate[] {
  const out: RecategorizeUpdate[] = [];
  for (const r of rows) {
    const direction = inferDirection(r);
    if (!direction) continue;
    const accountType = r.account_external_id ? (accountTypes.get(r.account_external_id) ?? null) : null;
    const c = classifyImported({
      description: r.description,
      direction,
      accountType,
      ownNames,
      amountCents: r.amount_cents == null ? null : Number(r.amount_cents),
      date: r.occurred_on ?? null,
      incomeSources,
    });
    if (c.kind !== r.kind || c.category !== r.category || r.direction !== direction) {
      out.push({ id: r.id, kind: c.kind, category: c.category, direction });
    }
  }
  return out;
}
