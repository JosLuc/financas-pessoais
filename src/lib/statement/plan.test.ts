import { describe, expect, it } from "vitest";
const utf8Bytes = (s: string) => new TextEncoder().encode(s);
import { NUBANK_CARD_OFX_XML, ITAU_OFX_SGML } from "./fixtures";
import { parseStatementFile } from "./index";
import { planPlaceholderReplacements } from "../open-finance";
import { findCrossSourceMatch, planStatementImport, type ExistingTx } from "./plan";
import type { StatementRow } from "./types";

const row = (p: Partial<StatementRow> & { externalId: string }): StatementRow => ({
  date: "2026-11-10",
  amountCents: 5000,
  direction: "debit",
  description: "COMPRA MERCADO",
  accountHint: null,
  ...p,
});

const tx = (p: Partial<ExistingTx> & { id: string }): ExistingTx => ({
  occurred_on: "2026-11-10",
  amount_cents: 5000,
  kind: "expense",
  source: "manual",
  direction: null,
  description: "Mercado",
  ...p,
});

describe("findCrossSourceMatch", () => {
  it("casa mesmo valor (±1 centavo), até 2 dias e sentido compatível; prefere a data mais próxima", () => {
    const cands = [tx({ id: "far", occurred_on: "2026-11-12" }), tx({ id: "near", occurred_on: "2026-11-11", amount_cents: 5001 })];
    expect(findCrossSourceMatch(cands, new Set(), row({ externalId: "x" }))?.id).toBe("near");
  });

  it("não casa fora da janela, valor diferente, sentido oposto ou já usado", () => {
    const r = row({ externalId: "x" });
    expect(findCrossSourceMatch([tx({ id: "a", occurred_on: "2026-11-13" })], new Set(), r)).toBeNull();
    expect(findCrossSourceMatch([tx({ id: "a", amount_cents: 5002 })], new Set(), r)).toBeNull();
    expect(findCrossSourceMatch([tx({ id: "a", kind: "income" })], new Set(), r)).toBeNull();
    expect(findCrossSourceMatch([tx({ id: "a", direction: "credit", kind: "transfer" })], new Set(), r)).toBeNull();
    expect(findCrossSourceMatch([tx({ id: "a" })], new Set(["a"]), r)).toBeNull();
  });

  it("transferência sem sentido conhecido é compatível com os dois", () => {
    const t = tx({ id: "a", kind: "transfer", direction: null, description: "Ajuste" });
    expect(findCrossSourceMatch([t], new Set(), row({ externalId: "x", direction: "credit" }))?.id).toBe("a");
  });
});

describe("planStatementImport", () => {
  it("idempotente: reimportar com os ids já gravados não insere nada", () => {
    const st = parseStatementFile(utf8Bytes(ITAU_OFX_SGML));
    const first = planStatementImport(st.rows, [], new Set());
    expect(first.rows).toHaveLength(4);
    expect(first.rows.every((r) => r.source === "import" && r.external_id.startsWith("ofx:1234567890:"))).toBe(true);

    const again = planStatementImport(st.rows, [], new Set(first.rows.map((r) => r.external_id)));
    expect(again).toMatchObject({ rows: [], alreadyExisted: 4, matchedOtherSource: 0 });
  });

  it("manual-first: pula o que já existe como manual/nota/Open Finance (1-para-1)", () => {
    const rows = [
      row({ externalId: "csv:1", amountCents: 500, description: "CAFE" }),
      row({ externalId: "csv:2", amountCents: 500, description: "CAFE" }),
      row({ externalId: "csv:3", amountCents: 9990, date: "2026-11-12", description: "LOJA" }),
      row({ externalId: "csv:4", amountCents: 320000, direction: "credit", description: "SALARIO" }),
    ];
    const existing = [
      tx({ id: "manual-cafe", amount_cents: 500, source: "manual" }),
      tx({ id: "nota-loja", amount_cents: 9990, occurred_on: "2026-11-11", source: "nfce" }),
      tx({ id: "of-sal", amount_cents: 320000, kind: "income", source: "open_finance", direction: "credit" }),
    ];
    const plan = planStatementImport(rows, existing, new Set());
    expect(plan.matchedOtherSource).toBe(3);
    expect(plan.rows.map((r) => r.external_id)).toEqual(["csv:2"]); // 2º café não tem par
    expect(plan.matchedIds.sort()).toEqual(["manual-cafe", "nota-loja", "of-sal"]);
  });

  it("lançamento recorrente não é candidato aqui: a linha entra e o substitui depois (valor real vence)", () => {
    const rows = [row({ externalId: "csv:luz", amountCents: 13250, date: "2026-11-12", description: "DEB AUT ENERGIA ELETRICA" })];
    const plan = planStatementImport(rows, [], new Set());
    expect(plan.rows.map((r) => r.external_id)).toEqual(["csv:luz"]);
    const pairs = planPlaceholderReplacements(
      [{ id: "rec-1", occurred_on: "2026-11-10", amount_cents: 12500, match_hint: "energia" }],
      plan.rows.map((r) => ({ ...r, id: "new-luz" })),
    );
    expect(pairs).toEqual([{ placeholder_id: "rec-1", transaction_id: "new-luz" }]);
  });

  it("classifica com o mesmo pipeline do Open Finance (transferência própria, fatura no cartão)", () => {
    const own = planStatementImport(
      [row({ externalId: "a", description: "PIX TRANSF JOAO DA SILVA SAURO", direction: "debit" })],
      [],
      new Set(),
      { ownNames: ["João da Silva Sauro"] },
    );
    expect(own.rows[0]).toMatchObject({ kind: "transfer", category: "Transferências" });

    const card = parseStatementFile(utf8Bytes(NUBANK_CARD_OFX_XML));
    const plan = planStatementImport(card.rows, [], new Set(), { accountType: "CREDIT", accountExternalId: "manual:abc" });
    const payment = plan.rows.find((r) => r.description === "Pagamento recebido");
    expect(payment).toMatchObject({ kind: "transfer", direction: "credit", account_external_id: "manual:abc" });
    expect(plan.rows.filter((r) => r.kind === "expense")).toHaveLength(2);
  });

  it("linhas repetidas com o mesmo external_id no lote contam como já existentes", () => {
    const plan = planStatementImport([row({ externalId: "dup" }), row({ externalId: "dup" })], [], new Set());
    expect(plan.rows).toHaveLength(1);
    expect(plan.alreadyExisted).toBe(1);
  });
});
