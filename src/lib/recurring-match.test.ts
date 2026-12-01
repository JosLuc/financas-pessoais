import { describe, expect, it } from "vitest";
import { amountTolerance, matchRecurring, type RecurringForMatch, type TxForMatch } from "./recurring-match";

const bill = (p: Partial<RecurringForMatch> & { id: string }): RecurringForMatch => ({
  amount_cents: 10_000,
  category: "Moradia",
  due_day: 10,
  match_hint: null,
  ...p,
});

const tx = (p: Partial<TxForMatch> & { id: string }): TxForMatch => ({
  occurred_on: "2026-11-10",
  description: "PAGAMENTO",
  amount_cents: 10_000,
  kind: "expense",
  category: "Moradia",
  ...p,
});

describe("amountTolerance", () => {
  it("usa o maior entre 10% e R$ 5", () => {
    expect(amountTolerance(2_000)).toBe(500); // 10% = R$ 2 < R$ 5
    expect(amountTolerance(100_000)).toBe(10_000);
  });
});

describe("matchRecurring", () => {
  it("casa por match_hint sem diferenciar acentos/maiúsculas, ignorando categoria e dia", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1", match_hint: "Vivo Fibra", category: "Contas", due_day: 5 })],
      transactions: [tx({ id: "t1", description: "DEB AUT VIVÓ  FIBRA 123", occurred_on: "2026-11-25", amount_cents: 10_500 })],
    });
    expect(out).toEqual([{ recurring_id: "r1", transaction_id: "t1" }]);
  });

  it("com match_hint, descrição diferente não casa", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1", match_hint: "claro" })],
      transactions: [tx({ id: "t1", description: "VIVO" })],
    });
    expect(out).toEqual([]);
  });

  it("sem hint exige mesma categoria e dia a até 5 dias do vencimento", () => {
    const base = { month: "2026-11", recurring: [bill({ id: "r1", due_day: 10 })] };
    expect(matchRecurring({ ...base, transactions: [tx({ id: "t1", occurred_on: "2026-11-15" })] })).toHaveLength(1);
    expect(matchRecurring({ ...base, transactions: [tx({ id: "t1", occurred_on: "2026-11-16" })] })).toEqual([]);
    expect(matchRecurring({ ...base, transactions: [tx({ id: "t1", category: "Lazer" })] })).toEqual([]);
  });

  it("vencimento 31 em mês de 30 dias é tratado como dia 30", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1", due_day: 31 })],
      transactions: [tx({ id: "t1", occurred_on: "2026-11-25" })],
    });
    expect(out).toHaveLength(1);
  });

  it("respeita a tolerância de valor (±10% ou ±R$ 5)", () => {
    const r = [bill({ id: "r1", amount_cents: 10_000 })];
    expect(matchRecurring({ month: "2026-11", recurring: r, transactions: [tx({ id: "t", amount_cents: 11_000 })] })).toHaveLength(1);
    expect(matchRecurring({ month: "2026-11", recurring: r, transactions: [tx({ id: "t", amount_cents: 11_001 })] })).toEqual([]);
    const small = [bill({ id: "r2", amount_cents: 2_000 })];
    expect(matchRecurring({ month: "2026-11", recurring: small, transactions: [tx({ id: "t", amount_cents: 2_500 })] })).toHaveLength(1);
  });

  it("ignora outros meses, receitas/transferências e transações já vinculadas", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1" })],
      transactions: [
        tx({ id: "outubro", occurred_on: "2026-10-10" }),
        tx({ id: "receita", kind: "income" }),
        tx({ id: "transf", kind: "transfer" }),
        tx({ id: "ja", occurred_on: "2026-11-10" }),
      ],
      linkedTransactionIds: new Set(["ja"]),
    });
    expect(out).toEqual([]);
  });

  it("1-para-1: o valor mais próximo ganha e cada transação é usada uma vez", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [
        bill({ id: "luz", amount_cents: 20_000, match_hint: "energia" }),
        bill({ id: "luz2", amount_cents: 19_000, match_hint: "energia" }),
      ],
      transactions: [
        tx({ id: "a", description: "ENERGIA XYZ", amount_cents: 19_100 }),
        tx({ id: "b", description: "ENERGIA XYZ", amount_cents: 20_050 }),
      ],
    });
    expect(out).toEqual([
      { recurring_id: "luz", transaction_id: "b" },
      { recurring_id: "luz2", transaction_id: "a" },
    ]);
  });

  it("duas contas disputando uma transação: só a de valor mais próximo leva", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1", amount_cents: 10_000 }), bill({ id: "r2", amount_cents: 10_300 })],
      transactions: [tx({ id: "t1", amount_cents: 10_250 })],
    });
    expect(out).toEqual([{ recurring_id: "r2", transaction_id: "t1" }]);
  });

  it("empate no valor: ganha a transação mais perto do vencimento", () => {
    const out = matchRecurring({
      month: "2026-11",
      recurring: [bill({ id: "r1", due_day: 10 })],
      transactions: [tx({ id: "longe", occurred_on: "2026-11-14" }), tx({ id: "perto", occurred_on: "2026-11-11" })],
    });
    expect(out).toEqual([{ recurring_id: "r1", transaction_id: "perto" }]);
  });

  it("rejeita mês inválido", () => {
    expect(() => matchRecurring({ month: "2026-13", recurring: [], transactions: [] })).toThrow();
  });
});
