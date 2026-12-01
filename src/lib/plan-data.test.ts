/**
 * Ligação do fluxo de caixa em loadMonthPlan (fake do Supabase, sem rede) e fração do gasto no cartão.
 * Cenário típico (fictício): cartão fecha 18, vence 25, paga dia 20; salários dias 5 e 20.
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

const flags = vi.hoisted(() => ({ failCashflow: false }));
vi.mock("./cashflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cashflow")>();
  return {
    ...actual,
    buildCashflow: (input: Parameters<typeof actual.buildCashflow>[0]) => {
      if (flags.failCashflow) throw new Error("falha simulada");
      return actual.buildCashflow(input);
    },
  };
});

const { computeCardSpendShare, loadMonthPlan } = await import("./plan-data");

type Rows = Record<string, unknown[]>;

/** Query builder mínimo: ignora filtros, devolve as linhas da tabela; `.range` pagina. */
function fakeSupabase(tables: Rows): SupabaseClient {
  const from = (table: string) => {
    const rows = tables[table] ?? [];
    const result = { data: rows, error: null };
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lte", "order", "limit"]) builder[m] = () => builder;
    builder.range = (a: number, b: number) => Promise.resolve({ data: rows.slice(a, b + 1), error: null });
    builder.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    builder.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, ko);
    return builder;
  };
  return { from } as unknown as SupabaseClient;
}

const card = {
  id: "11111111-1111-4111-8111-111111111111",
  external_id: "card-1",
  name: "Cartão Exemplo",
  type: "CREDIT",
  balance_cents: 0,
  balance_override_cents: null,
  override_at: null,
  credit_limit_cents: 500000,
  updated_at: "2026-11-20T00:00:00Z",
  is_primary: false,
  include_in_balance: true,
  source: "manual",
  institution: null,
  closing_day: 18,
  due_day: 25,
  planned_pay_day: 20,
  next_close_date: null,
  next_due_date: null,
  cycle_locked: true,
};
const bank = {
  ...card,
  id: "22222222-2222-4222-8222-222222222222",
  external_id: "bank-1",
  name: "Conta",
  type: "BANK",
  balance_cents: 150000,
  is_primary: true,
  closing_day: null,
  due_day: null,
  planned_pay_day: null,
  cycle_locked: false,
};

let n = 0;
const tx = (occurred_on: string, amount_cents: number, account_external_id: string, category = "Alimentação") => ({
  id: `t${++n}`,
  occurred_on,
  description: `COMPRA ${n}`,
  amount_cents,
  kind: "expense",
  category,
  direction: "debit",
  account_external_id,
  source: "manual",
});

const baseTables = (): Rows => ({
  transactions: [
    tx("2026-09-10", 30000, "card-1"),
    tx("2026-10-10", 30000, "card-1"),
    tx("2026-10-12", 10000, "bank-1"),
    tx("2026-11-15", 20000, "card-1"),
    tx("2026-11-25", 5000, "card-1"),
  ],
  income_sources: [
    { id: "i1", name: "Salário dia 5", amount_cents: 220000, active: true, pay_day: 5, kind: "salario", start_month: null, end_month: null },
    { id: "i2", name: "Salário dia 20", amount_cents: 270000, active: true, pay_day: 20, kind: "salario", start_month: null, end_month: null },
  ],
  recurring_expenses: [],
  recurring_payments: [],
  goals: [],
  category_budgets: [],
  bank_accounts: [bank, card],
  user_settings: [{ last_sync_at: null, last_sync_status: null, own_names: [], open_finance_enabled: false }],
  pluggy_items: [],
});

describe("computeCardSpendShare", () => {
  const ids = new Set(["card-1"]);
  const t = (occurred_on: string, amount_cents: number, acc: string | null, category = "Alimentação", kind = "expense") => ({
    occurred_on,
    amount_cents,
    account_external_id: acc,
    category,
    kind,
  });

  it("cartão ÷ gasto variável dos meses fechados", () => {
    expect(computeCardSpendShare([t("2026-10-01", 7500, "card-1"), t("2026-10-02", 2500, "bank-1")], ids, "2026-11-01")).toBeCloseTo(0.75);
  });
  it("ignora Investimentos/Transferências/Salário e receitas", () => {
    const share = computeCardSpendShare(
      [t("2026-10-01", 5000, "card-1"), t("2026-10-02", 99999, "bank-1", "Investimentos"), t("2026-10-03", 99999, "bank-1", "Outros", "income")],
      ids,
      "2026-11-01",
    );
    expect(share).toBe(1);
  });
  it("sem dados → 1; só mês atual → usa o mês atual", () => {
    expect(computeCardSpendShare([], ids, "2026-11-01")).toBe(1);
    expect(computeCardSpendShare([t("2026-11-05", 1000, "bank-1")], ids, "2026-11-01")).toBe(0);
  });
});

describe("loadMonthPlan → cashflow", () => {
  it("monta o fluxo com o ciclo do cartão (fecha 18, paga 20) e os dois salários", async () => {
    const data = await loadMonthPlan(fakeSupabase(baseTables()), "2026-11-26");
    expect(data.cashflowWarning).toBeNull();
    const cf = data.cashflow!;
    expect(cf).not.toBeNull();
    expect(cf.cards).toHaveLength(1);
    const c = cf.cards[0];
    expect(c.cardId).toBe(card.id);
    expect(c.assumed).toBe(false);
    expect(c.current.start).toBe("2026-11-19");
    expect(c.current.closeDate).toBe("2026-12-18");
    expect(c.current.payDate).toBe("2026-12-20");
    // Compra de 25/11 entra no ciclo atual; a de 15/11 é da fatura fechada em 18/11.
    expect(c.current.spentCents).toBe(5000);
    expect(cf.timeline.some((e) => e.kind === "renda" && e.date === "2026-12-05")).toBe(true);
    // history traz a janela toda do cartão (base da média de ciclos).
    expect(data.cards[0].history.map((t) => t.occurred_on)).toEqual(["2026-09-10", "2026-10-10", "2026-11-15", "2026-11-25"]);
    expect(cf.cardSpendShare).toBeCloseTo(60000 / 70000);
  });

  it("não derruba o plano se o fluxo de caixa falhar", async () => {
    flags.failCashflow = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const data = await loadMonthPlan(fakeSupabase(baseTables()), "2026-11-26").finally(() => {
      flags.failCashflow = false;
      errSpy.mockRestore();
    });
    expect(data.cashflow).toBeNull();
    expect(data.cashflowWarning).toMatch(/fluxo de caixa/);
    expect(data.plan).toBeTruthy();
  });
});

describe("loadMonthPlan → apelido, base do saldo e empréstimos", () => {
  const loan = {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Empréstimo Banco Exemplo",
    institution: "Banco Exemplo",
    kind: "emprestimo",
    source: "manual",
    external_id: null,
    contract_amount_cents: null,
    outstanding_cents: null,
    installment_cents: "50000",
    installments_total: 10,
    installments_paid: 2,
    first_due_date: "2026-09-10",
    due_day: 10,
    monthly_rate: null,
    match_hint: null,
    pay_account_id: null,
    active: true,
    user_locked: false,
  };
  const tables = (over: Partial<Rows> = {}): Rows => ({
    ...baseTables(),
    bank_accounts: [
      { ...bank, nickname: "Conta salário" },
      { ...bank, id: "44444444-4444-4444-8444-444444444444", external_id: "bank-2", name: "Poupança", is_primary: false, balance_cents: 70000, nickname: null },
      { ...card, nickname: "Cartão do dia a dia" },
    ],
    loans: [loan],
    loan_payments: [{ loan_id: loan.id, installment_number: 3, transaction_id: "t-pay", paid_on: "2026-11-10" }],
    ...over,
  });

  it("usa o saldo da conta principal por padrão e expõe os saldos de hoje", async () => {
    const data = await loadMonthPlan(fakeSupabase(tables()), "2026-11-26");
    expect(data.balanceBasis).toBe("primary");
    expect(data.planBalanceCents).toBe(150000);
    expect(data.bankBalanceCents).toBe(220000);
    expect(data.primaryAccount?.display_name).toBe("Conta salário");
    expect(data.cards[0].name).toBe("Cartão do dia a dia");
    expect(data.cards[0].bank_name).toBe("Cartão Exemplo");
    // Livre de verdade NÃO tira a dívida toda: só as parcelas até o próximo salário (05/12, nenhuma).
    expect(data.todayBalances).toEqual({
      primaryCents: 150000,
      includedBankCents: 220000,
      cardsOpenCents: 0,
      loansOutstandingCents: 7 * 50000,
      loansDueSoonCents: 0,
      loansDueSoonUntil: "2026-12-05",
      netCents: 150000,
    });
  });

  it("parcelas até o próximo salário: vencidas + as que vencem até o dia do salário", async () => {
    // Sem o vínculo da 3ª (10/11): ela está vencida e entra; a 4ª (10/12) fica para depois do salário de 05/12.
    const data = await loadMonthPlan(fakeSupabase(tables({ loan_payments: [] })), "2026-11-26");
    expect(data.todayBalances.loansDueSoonCents).toBe(50000);
    expect(data.todayBalances.netCents).toBe(150000 - 50000);
    expect(data.todayBalances.loansOutstandingCents).toBe(8 * 50000);
  });

  it("sem salário cadastrado: até o fim do mês", async () => {
    const data = await loadMonthPlan(fakeSupabase(tables({ income_sources: [], loan_payments: [] })), "2026-11-05");
    expect(data.todayBalances.loansDueSoonUntil).toBe("2026-11-30");
    expect(data.todayBalances.loansDueSoonCents).toBe(50000);
  });

  it("parcela paga por outra conta (fora da base do plano) sai do fluxo de caixa, com aviso (#7)", async () => {
    const t = tables({
      loans: [{ ...loan, pay_account_id: "44444444-4444-4444-8444-444444444444" }],
      loan_payments: [],
    });
    const data = await loadMonthPlan(fakeSupabase(t), "2026-11-26");
    expect(data.loans).toHaveLength(1);
    expect(data.cashflow?.loans).toEqual([]);
    expect(data.cashflow?.timeline.some((e) => e.kind === "emprestimo")).toBe(false);
    expect(data.todayBalances.loansDueSoonCents).toBe(0);
    expect(data.loanWarnings).toEqual([expect.stringMatching(/Empréstimo Banco Exemplo.*Poupança/)]);
    expect(data.plan.warnings).toEqual(expect.arrayContaining(data.loanWarnings));

    // Base "soma das contas": a Poupança está no saldo → a parcela volta para o fluxo.
    t.user_settings = [{ ...(t.user_settings[0] as object), balance_basis: "included" }];
    const inc = await loadMonthPlan(fakeSupabase(t), "2026-11-26");
    expect(inc.cashflow?.loans).toHaveLength(1);
    expect(inc.loanWarnings).toEqual([]);
  });

  it("conta fixa que repete o empréstimo conta uma vez só, com aviso (#8)", async () => {
    const rec = {
      id: "r-dup",
      name: "Parcela empréstimo banco exemplo",
      amount_cents: 50000,
      category: "Dívidas",
      due_day: 10,
      match_hint: null,
      auto_create: false,
      on_card: false,
      start_month: "2026-01-01",
      end_month: null,
      installments_total: null,
    };
    const without = await loadMonthPlan(fakeSupabase(tables()), "2026-11-26");
    const data = await loadMonthPlan(fakeSupabase(tables({ recurring_expenses: [rec] })), "2026-11-26");
    expect(data.plan.forecast.fixedCents).toBe(without.plan.forecast.fixedCents);
    expect(data.cashflow?.timeline.some((e) => e.refId === "r-dup")).toBe(false);
    expect(data.loanWarnings).toEqual([
      "Conta fixa Parcela empréstimo banco exemplo parece o empréstimo Empréstimo Banco Exemplo — contei só uma vez; encerre a conta fixa.",
    ]);
    // Continua listada para o usuário poder encerrar.
    expect(data.recurring.map((r) => r.id)).toContain("r-dup");
  });

  it("base 'included' soma as contas no saldo", async () => {
    const t = tables();
    t.user_settings = [{ ...(t.user_settings[0] as object), balance_basis: "included" }];
    const data = await loadMonthPlan(fakeSupabase(t), "2026-11-26");
    expect(data.planBalanceCents).toBe(220000);
    expect(data.balanceBasisUsed).toBe("included");
  });

  it("empréstimos: cronograma com parcela vinculada, plano em Dívidas e parcelas no fluxo de caixa", async () => {
    const data = await loadMonthPlan(fakeSupabase(tables()), "2026-11-26");
    expect(data.loans).toHaveLength(1);
    const l = data.loans[0];
    expect(l.paid_count).toBe(3);
    expect(l.schedule[2]).toMatchObject({ number: 3, status: "paid", transaction_id: "t-pay" });
    expect(l.next_due).toMatchObject({ number: 4, dueDate: "2026-12-10" });
    expect(l.payoff_date).toBe("2027-06-10");
    expect(l.kind_label).toBe("Empréstimo");
    // Parcela de novembro (paga) conta como conta fixa paga em Dívidas.
    expect(data.plan.forecast.fixedPaidCents).toBe(50000);
    expect(data.cashflow?.loans[0]).toMatchObject({ id: loan.id, nextDueDate: "2026-12-10", remainingCount: 7, totalInstallments: 10 });
  });
});
