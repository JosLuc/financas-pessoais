/** linkLoanPayments com um Supabase falso (sem rede): rejeições e falha ao ler os cartões. */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
const { linkLoanPayments } = await import("./loan-sync");

type Rows = Record<string, unknown[]>;

function fakeSupabase(tables: Rows, failing: ReadonlySet<string> = new Set()) {
  const inserts: Array<{ table: string; row: unknown }> = [];
  const from = (table: string) => {
    const rows = tables[table] ?? [];
    const fail = failing.has(table);
    const result = fail ? { data: null, error: { code: "XX000" } } : { data: rows, error: null };
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lte", "lt", "order", "in", "not", "limit"]) builder[m] = () => builder;
    builder.range = (a: number, b: number) => Promise.resolve(fail ? result : { data: rows.slice(a, b + 1), error: null });
    builder.insert = (row: unknown) => {
      inserts.push({ table, row });
      return Promise.resolve({ error: null });
    };
    builder.update = () => builder;
    builder.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
    return builder;
  };
  return { db: { from } as unknown as SupabaseClient, inserts };
}

const loan = {
  id: "L1",
  name: "Empréstimo",
  institution: null,
  kind: "emprestimo",
  source: "manual",
  external_id: null,
  contract_amount_cents: null,
  outstanding_cents: null,
  outstanding_paid_count: null,
  installment_cents: 50_000,
  installments_total: 12,
  installments_paid: 3,
  first_due_date: "2026-08-10",
  due_day: 10,
  monthly_rate: null,
  match_hint: null,
  pay_account_id: null,
  active: true,
  user_locked: false,
};
const tx = {
  id: "t1",
  occurred_on: "2026-11-10",
  description: "PAGTO EMPRESTIMO",
  amount_cents: 50_000,
  kind: "expense",
  account_external_id: "bank-1",
  category: "Dívidas",
  category_locked: false,
};
const tables = (over: Rows = {}): Rows => ({
  loans: [loan],
  loan_payments: [],
  loan_payment_rejections: [],
  transactions: [tx],
  bank_accounts: [],
  ...over,
});

describe("linkLoanPayments", () => {
  it("vincula a parcela casada", async () => {
    const { db, inserts } = fakeSupabase(tables());
    expect(await linkLoanPayments(db, "2026-11-15")).toBe(1);
    expect(inserts).toEqual([{ table: "loan_payments", row: expect.objectContaining({ loan_id: "L1", installment_number: 4, transaction_id: "t1" }) }]);
  });

  it("não recria vínculo que o usuário desfez (#2)", async () => {
    const { db, inserts } = fakeSupabase(tables({ loan_payment_rejections: [{ loan_id: "L1", transaction_id: "t1" }] }));
    expect(await linkLoanPayments(db, "2026-11-15")).toBe(0);
    expect(inserts).toEqual([]);
  });

  it("falha ao ler os cartões: aborta em vez de casar lançamento de cartão (#9)", async () => {
    const { db, inserts } = fakeSupabase(tables(), new Set(["bank_accounts"]));
    await expect(linkLoanPayments(db, "2026-11-15")).rejects.toThrow();
    expect(inserts).toEqual([]);
  });

  it("falha ao ler rejeições: aborta", async () => {
    const { db } = fakeSupabase(tables(), new Set(["loan_payment_rejections"]));
    await expect(linkLoanPayments(db, "2026-11-15")).rejects.toThrow();
  });
});
