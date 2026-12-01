import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isAllowedEmail, resolveSiteUrl } from "./auth-config";
import { planOpenFinanceImport, toLocalDate, type PluggyTx } from "./open-finance";
import { decodeAccessKey, isValidAccessKey } from "./nfce";
import type { TxLike } from "./dedupe";

describe("isAllowedEmail (fail closed)", () => {
  it("lista vazia ou ausente nega em produção", () => {
    expect(isAllowedEmail("eu@x.com", { NODE_ENV: "production" })).toBe(false);
    expect(isAllowedEmail("eu@x.com", { NODE_ENV: "production", ALLOWED_EMAILS: "" })).toBe(false);
    expect(isAllowedEmail("eu@x.com", { NODE_ENV: "production", ALLOWED_EMAILS: " , " })).toBe(false);
  });
  it("lista vazia libera só fora de produção", () => {
    expect(isAllowedEmail("eu@x.com", { NODE_ENV: "development" })).toBe(true);
    expect(isAllowedEmail("eu@x.com", { NODE_ENV: "test", ALLOWED_EMAILS: "" })).toBe(true);
  });
  it("com lista, só e-mails listados (sem diferenciar maiúsculas/espaços)", () => {
    const env = { NODE_ENV: "production", ALLOWED_EMAILS: " Eu@X.com ,outro@y.com" };
    expect(isAllowedEmail("eu@x.com", env)).toBe(true);
    expect(isAllowedEmail("OUTRO@Y.COM", env)).toBe(true);
    expect(isAllowedEmail("intruso@x.com", env)).toBe(false);
    expect(isAllowedEmail(null, env)).toBe(false);
    expect(isAllowedEmail(undefined, { NODE_ENV: "development", ALLOWED_EMAILS: "eu@x.com" })).toBe(false);
  });
});

describe("resolveSiteUrl", () => {
  it("usa SITE_URL (normalizado para origin)", () => {
    expect(resolveSiteUrl({ SITE_URL: "https://app.exemplo.com/", NODE_ENV: "production" }, "https://evil.com")).toBe(
      "https://app.exemplo.com",
    );
  });
  it("em produção nunca usa a origem da requisição", () => {
    expect(resolveSiteUrl({ NODE_ENV: "production" }, "https://evil.com")).toBeNull();
    expect(resolveSiteUrl({ NODE_ENV: "production", SITE_URL: "javascript:alert(1)" }, null)).toBeNull();
  });
  it("em desenvolvimento cai para a origem", () => {
    expect(resolveSiteUrl({ NODE_ENV: "development" }, "http://localhost:3000")).toBe("http://localhost:3000");
    expect(resolveSiteUrl({ NODE_ENV: "development" }, null)).toBeNull();
  });
});

describe("toLocalDate (fuso do app; padrão America/Sao_Paulo, UTC-3)", () => {
  it("converte o instante UTC para a data civil no fuso do app", () => {
    expect(toLocalDate("2026-11-26T02:30:00.000Z")).toBe("2026-11-25"); // 23:30 do dia 25 em São Paulo
    expect(toLocalDate("2026-11-26T04:00:00.000Z")).toBe("2026-11-26");
    expect(toLocalDate("2026-11-26T00:00:00.000Z")).toBe("2026-11-25");
    expect(toLocalDate("lixo")).toBeNull();
  });
});

describe("planOpenFinanceImport", () => {
  const tx = (id: string, amount: number, date = "2026-11-25T15:00:00.000Z", extra: Partial<PluggyTx> = {}): PluggyTx => ({
    id,
    description: "SUPERMERCADO XYZ",
    amount: -amount,
    date,
    type: "DEBIT",
    ...extra,
  });
  const existing = (id: string, amount_cents: number, occurred_on = "2026-11-25", source = "nfce"): TxLike => ({
    id,
    occurred_on,
    amount_cents,
    kind: "expense",
    source,
    description: "nota",
  });

  it("casamento 1-para-1: uma nota só absorve uma transação do banco", () => {
    const plan = planOpenFinanceImport([tx("p1", 34.53), tx("p2", 34.53)], [existing("n1", 3453)], new Set());
    expect(plan.skippedDup).toBe(1);
    expect(plan.rows.map((r) => r.external_id)).toEqual(["p2"]);
  });

  it("duas notas iguais casam com duas transações do banco", () => {
    const plan = planOpenFinanceImport(
      [tx("p1", 10), tx("p2", 10)],
      [existing("n1", 1000), existing("m1", 1000, "2026-11-24", "manual")],
      new Set(),
    );
    expect(plan.skippedDup).toBe(2);
    expect(plan.rows).toHaveLength(0);
  });

  it("ids já importados não consomem candidatos nem se repetem no lote", () => {
    const plan = planOpenFinanceImport([tx("p1", 34.53), tx("p2", 34.53), tx("p2", 34.53)], [existing("n1", 3453)], new Set(["p1"]));
    expect(plan.skippedDup).toBe(1); // p2 casa com n1 (p1 já existia e não "gastou" n1)
    expect(plan.rows).toHaveLength(0);
  });

  it("ignora pendentes e usa amountInAccountCurrency e data no fuso do app", () => {
    const plan = planOpenFinanceImport(
      [
        tx("pend", 50, undefined, { status: "PENDING" }),
        tx("usd", 10, "2026-11-26T02:00:00.000Z", { amountInAccountCurrency: -55.4, status: "POSTED" }),
      ],
      [],
      new Set(),
    );
    expect(plan.skippedPending).toBe(1);
    expect(plan.rows).toEqual([
      expect.objectContaining({ external_id: "usd", amount_cents: 5540, occurred_on: "2026-11-25", kind: "expense", source: "open_finance" }),
    ]);
  });

  it("créditos não casam com notas e investimentos resgatados viram transfer", () => {
    const plan = planOpenFinanceImport(
      [
        tx("c1", 34.53, undefined, { type: "CREDIT", amount: 34.53, description: "PIX RECEBIDO" }),
        tx("c2", 100, undefined, { type: "CREDIT", amount: 100, description: "RESGATE CDB" }),
      ],
      [existing("n1", 3453)],
      new Set(),
    );
    expect(plan.skippedDup).toBe(0);
    expect(plan.rows.map((r) => r.kind)).toEqual(["income", "transfer"]);
  });

  it("tolera dados malformados do terceiro", () => {
    const bad = [
      { id: 1, amount: 1, date: "2026-11-25T00:00:00Z", type: "DEBIT" },
      { id: "x", amount: "1", date: "2026-11-25T00:00:00Z", type: "DEBIT" },
      { id: "y", amount: 1, date: null, type: "DEBIT" },
      { id: "z", amount: 0, date: "2026-11-25T00:00:00Z", type: "DEBIT" },
      { id: "ok", description: null, amount: -1, date: "2026-11-25T12:00:00Z", type: "DEBIT" },
    ] as unknown as PluggyTx[];
    const plan = planOpenFinanceImport(bad, [], new Set());
    expect(plan.rows).toEqual([expect.objectContaining({ external_id: "ok", description: "Sem descrição", amount_cents: 100 })]);
  });
});

describe("decodeAccessKey com UF desconhecida", () => {
  it("retorna null (a action responde com erro amigável)", () => {
    const body = "99" + "2611" + "12345678000190" + "65" + "001" + "000001234" + "1" + "12345678";
    const key = [...Array(10).keys()].map((d) => body + d).find(isValidAccessKey)!;
    expect(key).toBeDefined();
    expect(decodeAccessKey(key)).toBeNull();
  });
});

describe("z.iso.date (datas impossíveis)", () => {
  it("rejeita datas fora do calendário", () => {
    const isoDate = z.iso.date();
    expect(isoDate.safeParse("2026-11-26").success).toBe(true);
    expect(isoDate.safeParse("2028-02-29").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").success).toBe(false);
    expect(isoDate.safeParse("2026-13-01").success).toBe(false);
  });
});
