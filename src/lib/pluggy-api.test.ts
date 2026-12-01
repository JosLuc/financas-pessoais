import { describe, expect, it } from "vitest";
import {
  fetchItemsData,
  fetchTransactionsForItems,
  mapPluggyAccount,
  listAccountTransactions,
  parseNextCursor,
  PluggyError,
  syncFailureMessage,
  type FetchImpl,
} from "./pluggy-api";
import type { PluggyTx } from "./open-finance";

const BASE = "https://api.test";

function tx(id: string): PluggyTx {
  return { id, description: `tx ${id}`, amount: -10, date: "2026-11-01T12:00:00.000Z", type: "DEBIT", status: "POSTED" };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** fetch falso: responde em ordem e registra as URLs chamadas. */
function fakeFetch(responses: Array<Response | ((url: string) => Response)>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`chamada inesperada: ${url}`);
    return typeof next === "function" ? next(url) : next;
  };
  return { impl, calls };
}

const ctx = (impl: FetchImpl) => ({ fetchImpl: impl, baseUrl: BASE });

describe("parseNextCursor", () => {
  it("extrai e decodifica o after de uma query string com ?", () => {
    expect(parseNextCursor("?accountId=acc-1&after=MjAy%3D%3D")).toBe("MjAy==");
  });
  it("aceita sem ? e devolve null sem after", () => {
    expect(parseNextCursor("accountId=acc-1&after=abc")).toBe("abc");
    expect(parseNextCursor("?accountId=acc-1")).toBeNull();
  });
});

describe("listAccountTransactions (cursor)", () => {
  it("segue next em várias páginas e para quando next é null", async () => {
    const { impl, calls } = fakeFetch([
      json({ results: [tx("1"), tx("2")], next: "?accountId=acc-1&after=CUR%2B1%3D" }),
      json({ results: [tx("3")], next: "?accountId=acc-1&after=CUR2" }),
      json({ results: [tx("4")], next: null }),
    ]);
    const out = await listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01");
    expect(out.map((t) => t.id)).toEqual(["1", "2", "3", "4"]);
    expect(calls).toHaveLength(3);

    const urls = calls.map((c) => new URL(c.url));
    expect(urls[0].pathname).toBe("/v2/transactions");
    expect(urls[0].searchParams.get("accountId")).toBe("acc-1");
    expect(urls[0].searchParams.get("dateFrom")).toBe("2026-09-01");
    expect(urls[0].searchParams.has("after")).toBe(false);
    expect(urls[0].searchParams.has("page")).toBe(false);
    expect(urls[0].searchParams.has("pageSize")).toBe(false);
    // cursor do next é repassado decodificado (e reencodado uma única vez pela URLSearchParams)
    expect(urls[1].searchParams.get("after")).toBe("CUR+1=");
    expect(urls[1].searchParams.get("dateFrom")).toBe("2026-09-01");
    expect(urls[2].searchParams.get("after")).toBe("CUR2");
    expect(new Headers(calls[0].init?.headers).get("X-API-KEY")).toBe("key");
  });

  it("uma página só quando next é null (ou ausente)", async () => {
    const { impl, calls } = fakeFetch([json({ results: [tx("1")], next: null })]);
    expect(await listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01")).toHaveLength(1);
    expect(calls).toHaveLength(1);

    const second = fakeFetch([json({ results: [] })]);
    expect(await listAccountTransactions(ctx(second.impl), "key", "acc-1", "2026-09-01")).toEqual([]);
  });

  it("lança erro claro ao atingir o limite de páginas (não trunca em silêncio)", async () => {
    let n = 0;
    const impl: FetchImpl = async () => json({ results: [tx(String(++n))], next: `?after=c${n}` });
    await expect(listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01", 3)).rejects.toThrow(/limite de 3 páginas/);
    expect(n).toBe(3);
  });

  it("lança erro se o cursor se repetir ou next vier sem after", async () => {
    const loop = fakeFetch([json({ results: [], next: "?after=X" }), json({ results: [], next: "?after=X" })]);
    await expect(listAccountTransactions(ctx(loop.impl), "key", "acc-1", "2026-09-01")).rejects.toThrow(/cursor repetido/);

    const noAfter = fakeFetch([json({ results: [], next: "?accountId=acc-1" })]);
    await expect(listAccountTransactions(ctx(noAfter.impl), "key", "acc-1", "2026-09-01")).rejects.toThrow(/sem cursor/);
  });

  it("status de erro vira PluggyError com status e código, sem ecoar a mensagem do Pluggy", async () => {
    const { impl } = fakeFetch([json({ message: "Too many requests <script>", code: "RATE_LIMIT" }, 429)]);
    const err = await listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01").catch((e) => e);
    expect(err).toBeInstanceOf(PluggyError);
    expect(err.status).toBe(429);
    expect(err.code).toBe("RATE_LIMIT");
    expect(err.message).toMatch(/\/v2\/transactions falhou \(HTTP 429\)/);
    expect(err.message).not.toMatch(/Too many requests|script/);
  });

  it("código de erro inseguro do Pluggy é descartado", async () => {
    const { impl } = fakeFetch([json({ code: "x".repeat(200) + " <b>" }, 500)]);
    const err = await listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01").catch((e) => e);
    expect(err.code).toBeUndefined();
  });

  it("resposta sem results é rejeitada", async () => {
    const { impl } = fakeFetch([json({ data: [] })]);
    await expect(listAccountTransactions(ctx(impl), "key", "acc-1", "2026-09-01")).rejects.toThrow(/sem results/);
  });
});

describe("fetchTransactionsForItems", () => {
  const creds = { clientId: "cid-123", clientSecret: "super-secret-xyz", from: "2026-09-01", baseUrl: BASE };

  it("autentica, lista contas de cada item e junta as transações", async () => {
    const { impl, calls } = fakeFetch([
      json({ apiKey: "api-key-1" }),
      json({ results: [{ id: "acc-1", type: "BANK" }, { id: "acc-2", type: "CREDIT" }] }),
      json({ results: [tx("a")], next: "?accountId=acc-1&after=p2" }),
      json({ results: [tx("b")], next: null }),
      json({ results: [tx("c")], next: null }),
    ]);
    const out = await fetchTransactionsForItems({ ...creds, itemIds: ["item-1"], fetchImpl: impl });
    expect(out.map((t) => t.id)).toEqual(["a", "b", "c"]);
    expect(new URL(calls[0].url).pathname).toBe("/auth");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ clientId: "cid-123", clientSecret: "super-secret-xyz" });
    expect(new URL(calls[1].url).searchParams.get("itemId")).toBe("item-1");
    expect(new URL(calls[4].url).searchParams.get("accountId")).toBe("acc-2");
  });

  it("401/403 em /accounts sugere item errado ou não autorizado, sem vazar segredos", async () => {
    const { impl } = fakeFetch([json({ apiKey: "api-key-1" }), json({ message: "Forbidden" }, 403)]);
    const err = await fetchTransactionsForItems({ ...creds, itemIds: ["item-x"], fetchImpl: impl }).catch((e) => e);
    expect(err).toBeInstanceOf(PluggyError);
    expect(err.status).toBe(403);
    // O UUID do item não vai na mensagem (que pode chegar ao cliente/log); fica só no campo itemId.
    expect(err.itemId).toBe("item-x");
    expect(err.message).not.toMatch(/item-x/);
    expect(err.message).toMatch(/não autorizado/);
    expect(err.message).not.toMatch(/super-secret-xyz|api-key-1|cid-123/);
  });

  it("401 em /auth aponta as credenciais sem incluí-las nem ecoar o corpo", async () => {
    const { impl } = fakeFetch([json({ message: "invalid clientSecret super-secret-xyz" }, 401)]);
    const err = await fetchTransactionsForItems({ ...creds, itemIds: ["item-1"], fetchImpl: impl }).catch((e) => e);
    expect(err.message).toMatch(/PLUGGY_CLIENT_SECRET/);
    expect(err.message).not.toMatch(/super-secret-xyz|cid-123/);
  });
});

describe("mapPluggyAccount", () => {
  it("conta corrente: saldo em centavos, sem limite, usa marketingName", () => {
    expect(
      mapPluggyAccount({ id: "acc-1", type: "BANK", name: "Conta 1234", marketingName: "Conta  Fintech Exemplo", balance: 1234.56 }),
    ).toEqual({ external_id: "acc-1", name: "Conta Fintech Exemplo", type: "BANK", balance_cents: 123456, credit_limit_cents: null, institution: null });
  });

  it("cartão: fatura em aberto como saldo e limite de crédito", () => {
    expect(
      mapPluggyAccount({ id: "cc", type: "CREDIT", name: "Mastercard Gold", balance: 142.41, creditData: { creditLimit: 5000 } }),
    ).toEqual({ external_id: "cc", name: "Mastercard Gold", type: "CREDIT", balance_cents: 14241, credit_limit_cents: 500000, institution: null });
  });

  it("tolera campos nulos/estranhos (resposta externa não confiável)", () => {
    expect(mapPluggyAccount({ id: "x", type: "INVESTMENT", name: "", balance: null, creditData: null })).toEqual({
      external_id: "x",
      name: "Conta",
      type: "OTHER",
      balance_cents: 0,
      credit_limit_cents: null,
      institution: null,
    });
    expect(mapPluggyAccount({ id: "cc", type: "CREDIT", balance: -10, creditData: { creditLimit: null } })).toMatchObject({
      name: "Cartão de crédito",
      balance_cents: -1000,
      credit_limit_cents: null,
    });
    expect(mapPluggyAccount({ id: "" } as never)).toBeNull();
  });
});

describe("fetchItemsData", () => {
  it("devolve as contas completas junto com as transações (uma autenticação)", async () => {
    const { impl, calls } = fakeFetch([
      json({ apiKey: "k" }),
      json({ results: [{ id: "acc-1", type: "BANK", balance: 10 }, { id: "cc", type: "CREDIT", balance: 5, creditData: { creditLimit: 100 } }] }),
      json({ results: [tx("a")], next: null }),
      json({ results: [tx("b")], next: null }),
    ]);
    const out = await fetchItemsData({ clientId: "c", clientSecret: "s", itemIds: ["i"], from: "2026-09-01", baseUrl: BASE, fetchImpl: impl });
    expect(out.accounts.map((a) => a.id)).toEqual(["acc-1", "cc"]);
    expect(out.accounts[1].creditData?.creditLimit).toBe(100);
    expect(out.transactions.map((t) => t.id)).toEqual(["a", "b"]);
    expect(calls.filter((c) => c.url.endsWith("/auth"))).toHaveLength(1);
  });
});

describe("fetchItemsData com empréstimos (GET /loans)", () => {
  it("traz os contratos por item e ignora falha do produto Loans", async () => {
    const ok = fakeFetch([json({ apiKey: "k" }), json({ results: [] }), json({ results: [{ id: "loan-1" }, { nope: 1 }] })]);
    const out = await fetchItemsData({ clientId: "c", clientSecret: "s", itemIds: ["i"], from: "2026-09-01", baseUrl: BASE, fetchImpl: ok.impl, includeLoans: true });
    expect(out.loans).toEqual([{ itemId: "i", loan: { id: "loan-1" } }]);
    expect(ok.calls[2].url).toBe(`${BASE}/loans?itemId=i`);

    const bad = fakeFetch([json({ apiKey: "k" }), json({ results: [] }), json({}, 403)]);
    const out2 = await fetchItemsData({ clientId: "c", clientSecret: "s", itemIds: ["i"], from: "2026-09-01", baseUrl: BASE, fetchImpl: bad.impl, includeLoans: true });
    expect(out2.loans).toEqual([]);
  });
});

describe("erros do Pluggy não vazam texto de terceiros nem IDs", () => {
  const creds = { clientId: "cid", clientSecret: "sec", from: "2026-09-01", baseUrl: BASE };
  const ITEM = "11111111-2222-4333-8444-555555555555";

  it("erro do item (GET /items) guarda só o código, nunca a mensagem crua", async () => {
    const { impl } = fakeFetch([
      json({ apiKey: "k" }),
      json({ status: "LOGIN_ERROR", connector: { name: "Banco Exemplo" }, error: { code: "INVALID_CREDENTIALS", message: "Senha errada <img src=x>" } }),
      json({}, 404), // identity
      json({ results: [] }), // accounts
    ]);
    const data = await fetchItemsData({ ...creds, itemIds: [ITEM], fetchImpl: impl });
    expect(data.items[0].error).toBe("Erro reportado pelo banco (INVALID_CREDENTIALS)");
  });

  it("falha em /accounts grava erro do item sem UUID nem mensagem crua", async () => {
    const { impl } = fakeFetch([
      json({ apiKey: "k" }),
      json({ status: "UPDATED", connector: { name: "Fintech Exemplo" } }),
      json({}, 404),
      json({ message: "boom from upstream" }, 500),
    ]);
    const err = await fetchItemsData({ ...creds, itemIds: [ITEM], fetchImpl: impl }).catch((e) => e);
    expect(err).toBeInstanceOf(PluggyError);
    expect(err.message).not.toMatch(/boom|1111/);
  });

  describe("syncFailureMessage", () => {
    const labels = new Map([[ITEM, "Banco Exemplo"]]);
    it("usa o rótulo do banco que falhou", () => {
      expect(syncFailureMessage(new PluggyError("x", 403, { itemId: ITEM }), labels)).toBe("Falha ao atualizar Banco Exemplo.");
    });
    it("credenciais recusadas no /auth", () => {
      expect(syncFailureMessage(new PluggyError("x", 401, { endpoint: "/auth" }), labels)).toMatch(/credenciais/i);
    });
    it("genérico sem rótulo e para erros desconhecidos, sem ecoar a mensagem", () => {
      expect(syncFailureMessage(new PluggyError("segredo", 500), labels)).toBe("Falha ao atualizar os bancos. Tente de novo mais tarde.");
      expect(syncFailureMessage(new Error("detalhe interno"), labels)).toBe("Falha ao atualizar os bancos. Tente de novo mais tarde.");
      expect(syncFailureMessage(new PluggyError("x", 403, { itemId: "outro" }), labels)).toBe("Falha ao atualizar os bancos. Tente de novo mais tarde.");
    });
  });
});
