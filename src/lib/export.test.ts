import { describe, expect, it } from "vitest";
import { buildExportDocument, EXPORT_TABLES, exportFileName } from "./export";

describe("exportFileName", () => {
  it("usa a data no fuso do app (padrão America/Sao_Paulo, UTC-3), não a UTC", () => {
    // 2026-11-27 02:00 UTC = 2026-11-26 23:00 em São Paulo
    expect(exportFileName(new Date("2026-11-27T02:00:00Z"))).toBe("financas-export-2026-11-26.json");
  });
});

describe("EXPORT_TABLES", () => {
  it("inclui todas as tabelas do usuário, cada uma uma vez", () => {
    const names = EXPORT_TABLES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        "transactions", "receipts", "receipt_items", "income_sources", "recurring_expenses", "recurring_payments",
        "goals", "category_budgets", "bank_accounts", "user_settings", "pluggy_items",
      ]),
    );
  });
});

describe("buildExportDocument", () => {
  it("monta o documento com metadados, contagens e as linhas", () => {
    const doc = buildExportDocument({
      userId: "u1",
      email: "demo@example.com",
      now: new Date("2026-11-26T12:00:00Z"),
      tables: { transactions: [{ id: "t1" }, { id: "t2" }], goals: [] },
    });
    expect(doc).toEqual({
      format: "financas-pessoais-export",
      version: 1,
      exported_at: "2026-11-26T12:00:00.000Z",
      user: { id: "u1", email: "demo@example.com" },
      counts: { transactions: 2, goals: 0 },
      tables: { transactions: [{ id: "t1" }, { id: "t2" }], goals: [] },
    });
  });
});
