/**
 * Chamadas HTTP à API Pluggy, sem ler variáveis de ambiente e com `fetch` injetável (testável em unidade).
 * O ponto de entrada do app é `pluggy.ts` (server-only), que lê as credenciais do ambiente.
 *
 * Endpoints (docs.pluggy.ai):
 * - POST /auth {clientId, clientSecret} → {apiKey} (válida por 2 h)
 * - GET  /accounts?itemId=…            → {results: [{id, type: BANK|CREDIT, subtype, name, marketingName, balance,
 *                                          currencyCode, creditData?: {creditLimit, availableCreditLimit, …}}]}
 *        Em contas CREDIT, `balance` é o valor da fatura atual (em aberto); em BANK, o saldo disponível.
 *        creditData.balanceCloseDate (sempre null no Open Finance) e creditData.balanceDueDate (yyyy-mm-dd).
 * - GET  /bills?accountId=…&pageSize=… → {results: [{id, dueDate, billClosingDate, totalAmount, …}]}: faturas
 *        fechadas do cartão (produto Credit Card Bills).
 * - GET  /v2/transactions?accountId=…&dateFrom=YYYY-MM-DD[&after=cursor]
 *        → {results: Transaction[], next: "?accountId=…&after=…" | null} — 500 por página, paginação por cursor.
 *   (Substitui o GET /transactions com page/pageSize/from, descontinuado após 2026-12-31.)
 *
 * Mensagens de erro nunca incluem Client ID/Secret nem a API key.
 */
import type { PluggyTx } from "./open-finance";

export const PLUGGY_BASE_URL = "https://api.pluggy.ai";
/** Limite de segurança: 50 páginas × 500 = 25 mil transações por conta na janela pedida. */
export const PLUGGY_MAX_PAGES = 50;

export type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Erro da integração Pluggy. A `message` é SEMPRE texto nosso (nunca a mensagem crua do Pluggy nem o UUID
 * do item), pois pode chegar ao log. Para o usuário, use `syncFailureMessage`.
 * `code` é o código de erro do Pluggy (só se for um identificador seguro); `itemId` só para lógica interna.
 */
export class PluggyError extends Error {
  readonly code?: string;
  readonly itemId?: string;
  readonly endpoint?: string;
  constructor(
    message: string,
    readonly status?: number,
    extra: { code?: string; itemId?: string; endpoint?: string } = {},
  ) {
    super(message);
    this.name = "PluggyError";
    this.code = extra.code;
    this.itemId = extra.itemId;
    this.endpoint = extra.endpoint;
  }

  /** Mesmo erro, associado ao item que falhou. */
  withItem(itemId: string): PluggyError {
    return new PluggyError(this.message, this.status, { code: this.code, endpoint: this.endpoint, itemId });
  }
}

/** Código de erro externo só se for um identificador curto (evita ecoar texto arbitrário de terceiros). */
export function safeErrorCode(v: unknown): string | undefined {
  const s = typeof v === "number" && Number.isInteger(v) ? String(v) : v;
  return typeof s === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(s) ? s : undefined;
}

/** Campos seguros para log estruturado: status HTTP, código do Pluggy e endpoint. Nada de mensagem/IDs. */
export function pluggyErrorLogFields(e: unknown): { name: string; status?: number; code?: string; endpoint?: string } {
  if (e instanceof PluggyError) return { name: e.name, status: e.status, code: e.code, endpoint: e.endpoint };
  return { name: e instanceof Error ? e.name : typeof e };
}

const GENERIC_SYNC_FAILURE = "Falha ao atualizar os bancos. Tente de novo mais tarde.";

/**
 * Mensagem para o usuário (e para user_settings.last_sync_status) quando a sincronização falha.
 * Usa só o rótulo/instituição que o próprio usuário vê; nunca o UUID do item nem texto do Pluggy.
 */
export function syncFailureMessage(e: unknown, labels: ReadonlyMap<string, string | null | undefined>): string {
  if (!(e instanceof PluggyError)) return GENERIC_SYNC_FAILURE;
  if (e.endpoint === "/auth" && (e.status === 401 || e.status === 403)) {
    return "O Pluggy recusou as credenciais do servidor. Confira a configuração do Open Finance.";
  }
  const label = e.itemId ? labels.get(e.itemId.toLowerCase())?.trim() : undefined;
  return label ? `Falha ao atualizar ${label.slice(0, 80)}.` : GENERIC_SYNC_FAILURE;
}

interface Ctx {
  fetchImpl: FetchImpl;
  baseUrl?: string;
}

/** Extrai só o código do corpo de erro do Pluggy ({message, code}); a mensagem é ignorada (não confiável). */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return safeErrorCode(body?.code);
  } catch {
    return undefined;
  }
}

async function request(ctx: Ctx, path: string, init: RequestInit, label: string): Promise<unknown> {
  let res: Response;
  try {
    res = await ctx.fetchImpl(`${ctx.baseUrl ?? PLUGGY_BASE_URL}${path}`, { cache: "no-store", ...init });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new PluggyError(timeout ? `Pluggy ${label}: tempo esgotado.` : `Pluggy ${label}: falha de rede.`, undefined, {
      endpoint: label,
    });
  }
  if (!res.ok) {
    throw new PluggyError(`Pluggy ${label} falhou (HTTP ${res.status})`, res.status, {
      code: await errorCode(res),
      endpoint: label,
    });
  }
  try {
    return await res.json();
  } catch {
    throw new PluggyError(`Pluggy ${label}: resposta não é JSON válido.`, undefined, { endpoint: label });
  }
}

export async function pluggyAuth(ctx: Ctx, clientId: string, clientSecret: string): Promise<string> {
  try {
    const body = await request(
      ctx,
      "/auth",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, clientSecret }),
        signal: AbortSignal.timeout(15_000),
      },
      "/auth",
    );
    const apiKey = (body as { apiKey?: unknown })?.apiKey;
    if (typeof apiKey !== "string" || !apiKey) throw new PluggyError("Pluggy /auth: resposta sem apiKey.");
    return apiKey;
  } catch (e) {
    if (e instanceof PluggyError && (e.status === 401 || e.status === 403)) {
      // Sem detalhe do corpo aqui: não ecoar nada relacionado às credenciais.
      throw new PluggyError(
        `Pluggy /auth recusou as credenciais (HTTP ${e.status}). Confira PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET.`,
        e.status,
        { code: e.code, endpoint: "/auth" },
      );
    }
    throw e;
  }
}

/** Campos da conta Pluggy que usamos (GET /accounts). Tudo opcional além de `id`: resposta externa não confiável. */
export interface PluggyAccount {
  id: string;
  type?: string | null;
  subtype?: string | null;
  name?: string | null;
  marketingName?: string | null;
  balance?: number | null;
  currencyCode?: string | null;
  itemId?: string | null;
  creditData?: {
    creditLimit?: number | null;
    availableCreditLimit?: number | null;
    /** yyyy-mm-dd; sempre null em conectores Open Finance. */
    balanceCloseDate?: string | null;
    /** yyyy-mm-dd; normalmente só com fatura em aberto. */
    balanceDueDate?: string | null;
  } | null;
}

/** Linha de `bank_accounts` (sem user_id: o banco preenche com auth.uid()). */
export interface BankAccountRow {
  external_id: string;
  name: string;
  type: "BANK" | "CREDIT" | "OTHER";
  /** BANK: saldo em conta (pode ser negativo). CREDIT: fatura em aberto (positivo = valor devido). */
  balance_cents: number;
  credit_limit_cents: number | null;
  /** Nome da instituição (connector.name do item), se conhecido. */
  institution: string | null;
}

const toCents = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : null);

const cleanText = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null;

/**
 * Converte a conta do Pluggy na linha de `bank_accounts`. Retorna null se a conta não tiver id.
 * Não inclui is_primary/include_in_balance: a sincronização nunca sobrescreve as escolhas do usuário.
 */
export function mapPluggyAccount(a: PluggyAccount, institution?: string | null): BankAccountRow | null {
  if (!a || typeof a.id !== "string" || !a.id) return null;
  const type = a.type === "BANK" || a.type === "CREDIT" ? a.type : "OTHER";
  const rawName = [a.marketingName, a.name].find((n): n is string => typeof n === "string" && n.trim().length > 0);
  const name = (rawName ?? (type === "CREDIT" ? "Cartão de crédito" : "Conta")).replace(/\s+/g, " ").trim().slice(0, 80);
  const limit = type === "CREDIT" ? toCents(a.creditData?.creditLimit) : null;
  return {
    external_id: a.id.slice(0, 100),
    name,
    type,
    balance_cents: toCents(a.balance) ?? 0,
    credit_limit_cents: limit != null && limit >= 0 ? limit : null,
    institution: cleanText(institution, 80),
  };
}

/* ------------------------------ Items e identidade ------------------------------ */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** item_id do Pluggy é um UUID. Usado antes de montar qualquer URL com ele. */
export function isValidItemId(id: unknown): id is string {
  return typeof id === "string" && UUID_RE.test(id.trim());
}

/** União sem duplicatas (case-insensitive) de listas de item ids, descartando o que não é UUID. */
export function mergeItemIdLists(...lists: ReadonlyArray<readonly string[]>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of lists.flat()) {
    const v = (id ?? "").trim().toLowerCase();
    if (!isValidItemId(v) || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export interface PluggyItemInfo {
  id: string;
  /** connector.name: nome da instituição. */
  institution: string | null;
  status: string | null;
  executionStatus: string | null;
  /** ISO; quando o Pluggy atualizou os dados do item pela última vez. */
  lastUpdatedAt: string | null;
  /** ISO; quando vence o consentimento Open Finance, se informado. */
  consentExpiresAt: string | null;
  /** Erro do item em texto nosso (com o código do Pluggy, se seguro); nunca a mensagem crua do Pluggy. */
  error: string | null;
}

/**
 * GET /items/{id} (permitido para items do Meu Pluggy autorizados na aplicação).
 * 401/403/404 viram PluggyError com status, para o chamador dar uma mensagem amigável.
 */
export async function getItem(ctx: Ctx, apiKey: string, itemId: string): Promise<PluggyItemInfo> {
  if (!isValidItemId(itemId)) throw new PluggyError("ID do item inválido.", 400);
  const body = (await request(
    ctx,
    `/items/${encodeURIComponent(itemId)}`,
    { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(15_000) },
    "/items",
  )) as {
    status?: unknown;
    executionStatus?: unknown;
    lastUpdatedAt?: unknown;
    consentExpiresAt?: unknown;
    connector?: { name?: unknown } | null;
    error?: { code?: unknown; message?: unknown } | null;
  };
  const isoOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
  return {
    id: itemId,
    institution: cleanText(body?.connector?.name, 80),
    status: cleanText(body?.status, 40),
    executionStatus: cleanText(body?.executionStatus, 40),
    lastUpdatedAt: isoOrNull(body?.lastUpdatedAt),
    consentExpiresAt: isoOrNull(body?.consentExpiresAt),
    error: itemErrorText(body?.error),
  };
}

function itemErrorText(err: { code?: unknown; message?: unknown } | null | undefined): string | null {
  if (!err || typeof err !== "object") return null;
  const code = safeErrorCode(err.code);
  if (code) return `Erro reportado pelo banco (${code})`;
  return err.message != null ? "Erro reportado pelo banco" : null;
}

/** GET /identity?itemId=… → nome do titular (`fullName`, ou `companyName` em conta PJ). null se não houver. */
export async function getIdentityName(ctx: Ctx, apiKey: string, itemId: string): Promise<string | null> {
  if (!isValidItemId(itemId)) return null;
  const body = (await request(
    ctx,
    `/identity?itemId=${encodeURIComponent(itemId)}`,
    { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(15_000) },
    "/identity",
  )) as { fullName?: unknown; companyName?: unknown };
  return cleanText(body?.fullName, 120) ?? cleanText(body?.companyName, 120);
}

/** Autentica (credenciais do servidor) e valida um item: usado ao cadastrar um banco novo. */
export async function verifyItem(opts: {
  clientId: string;
  clientSecret: string;
  itemId: string;
  fetchImpl?: FetchImpl;
  baseUrl?: string;
}): Promise<PluggyItemInfo> {
  const ctx: Ctx = { fetchImpl: opts.fetchImpl ?? fetch, baseUrl: opts.baseUrl };
  const key = await pluggyAuth(ctx, opts.clientId, opts.clientSecret);
  return getItem(ctx, key, opts.itemId);
}

export async function listAccounts(ctx: Ctx, apiKey: string, itemId: string): Promise<PluggyAccount[]> {
  let body: unknown;
  try {
    body = await request(
      ctx,
      `/accounts?itemId=${encodeURIComponent(itemId)}`,
      { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(20_000) },
      "/accounts",
    );
  } catch (e) {
    if (e instanceof PluggyError && (e.status === 401 || e.status === 403 || e.status === 404)) {
      throw new PluggyError(
        `Pluggy /accounts falhou (HTTP ${e.status}): o ID do item pode estar errado ou ` +
          `não autorizado para esta aplicação (autorize o Meu Pluggy na aplicação do Dashboard). Confira os bancos cadastrados no app.`,
        e.status,
        { code: e.code, endpoint: "/accounts", itemId },
      );
    }
    throw e instanceof PluggyError ? e.withItem(itemId) : e;
  }
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new PluggyError("Pluggy /accounts: resposta inesperada (sem results).");
  return results.filter((a): a is PluggyAccount => typeof a?.id === "string" && a.id.length > 0);
}

/** Lê o cursor `after` do `next` devolvido pela API (ex.: "?accountId=…&after=MjAy…"). */
export function parseNextCursor(next: string): string | null {
  const qs = next.includes("?") ? next.slice(next.indexOf("?") + 1) : next;
  const after = new URLSearchParams(qs).get("after"); // já vem decodificado
  return after ? after : null;
}

/**
 * Busca todas as transações de uma conta desde `dateFrom` (YYYY-MM-DD, inclusivo), seguindo o cursor `next`
 * até ele vir nulo. Monta a URL com os próprios parâmetros (não concatena o `next` às cegas) e lança erro
 * se o limite de páginas for atingido ou se o cursor se repetir, em vez de truncar em silêncio.
 */
export async function listAccountTransactions(
  ctx: Ctx,
  apiKey: string,
  accountId: string,
  dateFrom: string,
  maxPages = PLUGGY_MAX_PAGES,
): Promise<PluggyTx[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) throw new PluggyError(`dateFrom inválido: ${dateFrom}`);
  const all: PluggyTx[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({ accountId, dateFrom });
    if (after) qs.set("after", after);
    const body = await request(
      ctx,
      `/v2/transactions?${qs.toString()}`,
      { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(20_000) },
      "/v2/transactions",
    );
    const { results, next } = (body ?? {}) as { results?: unknown; next?: unknown };
    if (!Array.isArray(results)) throw new PluggyError("Pluggy /v2/transactions: resposta inesperada (sem results).");
    all.push(...(results as PluggyTx[]));

    if (next == null || next === "") return all;
    if (typeof next !== "string") throw new PluggyError("Pluggy /v2/transactions: campo next inválido.");
    const cursor = parseNextCursor(next);
    if (!cursor) throw new PluggyError("Pluggy /v2/transactions: next sem cursor after.");
    if (seen.has(cursor)) throw new PluggyError("Pluggy /v2/transactions: cursor repetido; paginação interrompida.");
    seen.add(cursor);
    after = cursor;
  }
  throw new PluggyError(
    `Pluggy /v2/transactions: limite de ${maxPages} páginas atingido para uma conta; sincronização interrompida ` +
      `para não importar dados incompletos. Reduza a janela de datas.`,
  );
}

/** Fatura fechada do cartão (GET /bills). Datas em ISO (meia-noite UTC). */
export interface PluggyBill {
  id: string;
  dueDate: string;
  billClosingDate: string | null;
  totalAmount: number | null;
}

const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

/**
 * GET /bills?accountId=… (uma página só: as faturas recentes bastam para o fechamento/vencimento).
 * Resposta externa não confiável: itens sem id ou com dueDate inválido são descartados.
 */
export async function listBills(ctx: Ctx, apiKey: string, accountId: string, pageSize = 24): Promise<PluggyBill[]> {
  const qs = new URLSearchParams({ accountId, pageSize: String(pageSize) });
  const body = await request(
    ctx,
    `/bills?${qs.toString()}`,
    { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(15_000) },
    "/bills",
  );
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const isDate = (v: unknown): v is string => typeof v === "string" && ISO_DATE_PREFIX.test(v);
  const out: PluggyBill[] = [];
  for (const r of results as unknown[]) {
    if (!r || typeof r !== "object") continue;
    const b = r as Record<string, unknown>;
    if (typeof b.id !== "string" || !b.id || !isDate(b.dueDate)) continue;
    out.push({
      id: b.id.slice(0, 100),
      dueDate: b.dueDate.slice(0, 40),
      billClosingDate: isDate(b.billClosingDate) ? b.billClosingDate.slice(0, 40) : null,
      totalAmount: typeof b.totalAmount === "number" && Number.isFinite(b.totalAmount) ? b.totalAmount : null,
    });
  }
  return out;
}

/**
 * GET /loans?itemId=… (produto Loans do Open Finance: contratos de empréstimo/financiamento). Devolve os
 * objetos crus (validados depois em `mapPluggyLoan`); só filtra os que não têm id.
 */
export async function listLoans(ctx: Ctx, apiKey: string, itemId: string): Promise<unknown[]> {
  const body = await request(
    ctx,
    `/loans?${new URLSearchParams({ itemId }).toString()}`,
    { headers: { "X-API-KEY": apiKey }, signal: AbortSignal.timeout(15_000) },
    "/loans",
  );
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  return results.filter((l) => !!l && typeof l === "object" && typeof (l as { id?: unknown }).id === "string").slice(0, 50);
}

export interface FetchItemsOptions {
  clientId: string;
  clientSecret: string;
  itemIds: string[];
  /** YYYY-MM-DD (inclusivo). */
  from: string;
  fetchImpl?: FetchImpl;
  baseUrl?: string;
  maxPages?: number;
  /** Também busca GET /bills de cada conta CREDIT (opcional; falha não interrompe). */
  includeBills?: boolean;
  /** Também busca GET /loans de cada item (opcional; falha/produto indisponível não interrompe). */
  includeLoans?: boolean;
}

export interface ItemsData {
  accounts: PluggyAccount[];
  transactions: PluggyTx[];
  /** Metadados dos items (instituição, última atualização). Ausente se GET /items falhou. */
  items: PluggyItemInfo[];
  /** Nomes do titular vindos de GET /identity (vazio se o produto Identity não estiver disponível). */
  identityNames: string[];
  /** Faturas fechadas por conta CREDIT (accountId → faturas), quando `includeBills`. Falha → conta ausente. */
  bills: Map<string, PluggyBill[]>;
  /** Contratos de empréstimo crus por item (GET /loans), quando `includeLoans`. Item que falhou fica de fora. */
  loans: Array<{ itemId: string; loan: unknown }>;
}

/**
 * Autentica uma vez e busca as contas (com saldos) e as transações de todas as contas dos items informados.
 * GET /items e GET /identity são opcionais: falhas neles não interrompem a sincronização.
 */
export async function fetchItemsData(opts: FetchItemsOptions): Promise<ItemsData> {
  const ctx: Ctx = { fetchImpl: opts.fetchImpl ?? fetch, baseUrl: opts.baseUrl };
  const key = await pluggyAuth(ctx, opts.clientId, opts.clientSecret);
  const accounts: PluggyAccount[] = [];
  const transactions: PluggyTx[] = [];
  const items: PluggyItemInfo[] = [];
  const identityNames: string[] = [];
  const bills = new Map<string, PluggyBill[]>();
  const loans: Array<{ itemId: string; loan: unknown }> = [];
  let okItems = 0;
  let firstError: unknown = null;
  for (const itemId of opts.itemIds) {
    if (isValidItemId(itemId)) {
      try {
        items.push(await getItem(ctx, key, itemId));
      } catch (e) {
        // opcional: sem nome da instituição / data de atualização; registra o erro para a saúde do item
        items.push({
          id: itemId,
          institution: null,
          status: null,
          executionStatus: null,
          lastUpdatedAt: null,
          consentExpiresAt: null,
          error: (e instanceof PluggyError ? e.message : "Falha ao consultar o item").slice(0, 300),
        });
      }
      try {
        const name = await getIdentityName(ctx, key, itemId);
        if (name) identityNames.push(name);
      } catch {
        // opcional: Identity pode não estar disponível para o item
      }
    }
    // Um banco com problema não derruba os outros: o item fica com o erro e a sincronização segue.
    // Só lança se TODOS os items falharem.
    try {
      const itemAccounts: PluggyAccount[] = [];
      const itemTxs: PluggyTx[] = [];
      for (const acc of await listAccounts(ctx, key, itemId)) {
        itemAccounts.push({ ...acc, itemId: acc.itemId ?? itemId });
        if (opts.includeBills && acc.type === "CREDIT") {
          try {
            bills.set(acc.id, await listBills(ctx, key, acc.id));
          } catch {
            // opcional: sem faturas, o ciclo usa só creditData (ou o que o usuário digitou)
          }
        }
        itemTxs.push(
          ...(await listAccountTransactions(ctx, key, acc.id, opts.from, opts.maxPages)).map((t) => ({
            ...t,
            accountId: t.accountId ?? acc.id,
          })),
        );
      }
      accounts.push(...itemAccounts);
      transactions.push(...itemTxs);
      okItems++;
      if (opts.includeLoans) {
        try {
          for (const loan of await listLoans(ctx, key, itemId)) loans.push({ itemId, loan });
        } catch {
          // opcional: o produto Loans pode não estar disponível para o item (cadastro manual cobre)
        }
      }
    } catch (e) {
      // Mensagem sempre nossa (PluggyError) e associada ao item, para o chamador nomear o banco ao usuário.
      const err = e instanceof PluggyError ? e.withItem(itemId) : new PluggyError("Falha ao buscar contas.", undefined, { itemId });
      firstError ??= err;
      const msg = err.message.slice(0, 300);
      const info = items.find((i) => i.id === itemId);
      if (info) info.error = msg;
      else items.push({ id: itemId, institution: null, status: null, executionStatus: null, lastUpdatedAt: null, consentExpiresAt: null, error: msg });
    }
  }
  if (opts.itemIds.length && okItems === 0 && firstError) throw firstError;
  return { accounts, transactions, items, identityNames, bills, loans };
}

/** Autentica e busca as transações de todas as contas dos items informados. */
export async function fetchTransactionsForItems(opts: FetchItemsOptions): Promise<PluggyTx[]> {
  return (await fetchItemsData(opts)).transactions;
}
