/** Correções da revisão dos empréstimos (regras puras). */
import { describe, expect, it } from "vitest";
import {
  findRecurringLoanDuplicates,
  loanView,
  loansDueUntilCents,
  mapPluggyLoan,
  matchHintSchema,
  matchLoanPayments,
  planUnmarkInstallment,
  recategorizeAfterUnlink,
  rejectionKey,
  resolveLoanDates,
  type LoanDef,
} from "./loans";

const base: LoanDef = {
  id: "L1",
  name: "Empréstimo Banco Exemplo",
  kind: "emprestimo",
  installment_cents: 50_000,
  installments_total: 12,
  installments_paid: 3,
  first_due_date: "2026-08-10",
  due_day: 10,
  outstanding_cents: null,
  monthly_rate: null,
  contract_amount_cents: null,
};

describe("planUnmarkInstallment (#1)", () => {
  it("desmarcar k dentro da contagem preserva k+1..pagas como registros avulsos", () => {
    expect(planUnmarkInstallment({ installments_paid: 5, number: 2, paidNumbers: [] })).toEqual({
      installments_paid: 1,
      preserve: [3, 4, 5],
    });
  });
  it("não duplica as que já têm registro", () => {
    expect(planUnmarkInstallment({ installments_paid: 5, number: 2, paidNumbers: [2, 4] })).toEqual({
      installments_paid: 1,
      preserve: [3, 5],
    });
  });
  it("desmarcar a última da contagem: nada a preservar", () => {
    expect(planUnmarkInstallment({ installments_paid: 5, number: 5, paidNumbers: [] })).toEqual({ installments_paid: 4, preserve: [] });
  });
  it("parcela fora da contagem (avulsa): contagem não muda", () => {
    expect(planUnmarkInstallment({ installments_paid: 3, number: 6, paidNumbers: [6] })).toEqual({ installments_paid: 3, preserve: [] });
  });
  it("resultado: só a parcela desmarcada volta a ficar em aberto", () => {
    const plan = planUnmarkInstallment({ installments_paid: 5, number: 2, paidNumbers: [] });
    const v = loanView({ ...base, installments_paid: plan.installments_paid, paidNumbers: plan.preserve }, "2026-08-01");
    expect(v.schedule.filter((i) => i.status !== "paid" && i.number <= 5).map((i) => i.number)).toEqual([2]);
  });
});

describe("rejeições no casamento (#2)", () => {
  const tx = { id: "t1", occurred_on: "2026-11-12", amount_cents: 50_000, description: "PAGTO EMPRESTIMO", kind: "expense", account_external_id: "b" };
  it("par (empréstimo, lançamento) rejeitado não volta a casar", () => {
    const loan = { ...base, match_hint: null, paidNumbers: [] };
    expect(matchLoanPayments({ loans: [loan], txs: [tx], today: "2026-11-15" })).toHaveLength(1);
    expect(
      matchLoanPayments({ loans: [loan], txs: [tx], today: "2026-11-15", rejectedPairs: new Set([rejectionKey("L1", "t1")]) }),
    ).toEqual([]);
  });
  it("a rejeição vale só para aquele empréstimo", () => {
    const other = { ...base, id: "L2", match_hint: null, paidNumbers: [] };
    const out = matchLoanPayments({ loans: [other], txs: [tx], today: "2026-11-15", rejectedPairs: new Set([rejectionKey("L1", "t1")]) });
    expect(out).toHaveLength(1);
  });

  it("recategorizeAfterUnlink: devolve a categoria das regras; travado ou fora de Dívidas não muda", () => {
    const row = { id: "t1", description: "SUPERMERCADO EXTRA", kind: "expense" as const, category: "Dívidas", direction: "debit" as const, account_external_id: "b", category_locked: false };
    expect(recategorizeAfterUnlink(row, [], null)).toMatchObject({ id: "t1", category: "Mercado", kind: "expense" });
    expect(recategorizeAfterUnlink({ ...row, category_locked: true }, [], null)).toBeNull();
    expect(recategorizeAfterUnlink({ ...row, category: "Lazer" }, [], null)).toBeNull();
    // Descrição que as regras já põem em Dívidas: nada muda.
    expect(recategorizeAfterUnlink({ ...row, description: "PAGTO EMPRESTIMO" }, [], null)).toBeNull();
  });
});

describe("saldo devedor informado vale só na contagem em que foi informado (#3)", () => {
  it("mesma contagem: usa o informado", () => {
    const v = loanView({ ...base, outstanding_cents: 400_000, outstanding_paid_count: 3 }, "2026-10-01");
    expect(v.outstandingCents).toBe(400_000);
    expect(v.outstandingEstimated).toBe(false);
  });
  it("pagou mais uma: volta a estimar (sem taxa → nominal restante)", () => {
    const v = loanView({ ...base, outstanding_cents: 400_000, outstanding_paid_count: 3, paidNumbers: [4] }, "2026-10-01");
    expect(v.outstandingCents).toBe(8 * 50_000);
    expect(v.outstandingEstimated).toBe(true);
  });
  it("com taxa: estimativa pelo valor presente", () => {
    const v = loanView({ ...base, outstanding_cents: 400_000, outstanding_paid_count: 2, monthly_rate: 0.02 }, "2026-10-01");
    expect(v.outstandingEstimated).toBe(true);
    expect(v.outstandingCents).toBe(408_112);
  });
  it("contagem desconhecida (null) com saldo: estima", () => {
    const v = loanView({ ...base, outstanding_cents: 400_000, outstanding_paid_count: null }, "2026-10-01");
    expect(v.outstandingEstimated).toBe(true);
  });
  it("Pluggy grava a contagem junto com o saldo", () => {
    const m = mapPluggyLoan(
      {
        id: "x",
        firstInstallmentDueDate: "2026-06-15",
        installments: { totalNumberOfInstallments: 12, paidInstallments: 5, dueInstallments: 7 },
        payments: { contractOutstandingBalance: 3200 },
      },
      null,
    );
    expect(m?.outstanding_paid_count).toBe(5);
    const noBalance = mapPluggyLoan({ id: "x", firstInstallmentDueDate: "2026-06-15", contractAmount: 1200, installments: { totalNumberOfInstallments: 12, paidInstallments: 5 } }, null);
    expect(noBalance?.outstanding_paid_count).toBeNull();
  });
});

describe("parcelas até o próximo salário (#4)", () => {
  it("soma vencidas + as que vencem até a data (inclusive), sem as pagas", () => {
    // pagas 1..3; 4ª venceu 10/11 (vencida); 5ª 10/12; 6ª 10/01
    const v = loanView(base, "2026-11-20");
    expect(loansDueUntilCents([v.schedule], "2026-12-10")).toBe(2 * 50_000);
    expect(loansDueUntilCents([v.schedule], "2026-12-09")).toBe(50_000);
  });
});

describe("dia de vencimento sem o corte do fim do mês (#6)", () => {
  const raw = {
    id: "pl",
    contractAmount: 1200,
    installments: { totalNumberOfInstallments: 12, paidInstallments: 0 },
  };
  it("1º vencimento 28/02 e vencimento final dia 30 → due_day 30", () => {
    const m = mapPluggyLoan({ ...raw, firstInstallmentDueDate: "2026-02-28", dueDate: "2027-01-30" }, null);
    expect(m?.due_day).toBe(30);
    expect(m?.first_due_date).toBe("2026-02-28");
  });
  it("final em fevereiro (cortado) e 1º dia 30 → 30", () => {
    const m = mapPluggyLoan({ ...raw, firstInstallmentDueDate: "2026-03-30", dueDate: "2027-02-28" }, null);
    expect(m?.due_day).toBe(30);
  });
  it("só o 1º vencimento: dia dele", () => {
    expect(mapPluggyLoan({ ...raw, firstInstallmentDueDate: "2026-03-15" }, null)?.due_day).toBe(15);
  });
  it("resolveLoanDates: dia explícito vence o dia cortado da data", () => {
    expect(resolveLoanDates({ first_due_date: "2026-02-28", due_day: 30, installments_paid: 0 })).toEqual({
      first_due_date: "2026-02-28",
      due_day: 30,
    });
    expect(resolveLoanDates({ next_due_date: "2026-02-28", due_day: 30, installments_paid: 2 })).toEqual({
      first_due_date: "2025-12-30",
      due_day: 30,
    });
    expect(resolveLoanDates({ next_due_date: "2026-02-28", installments_paid: 0 })).toEqual({ first_due_date: "2026-02-28", due_day: 28 });
  });
});

describe("conta fixa duplicando empréstimo (#8)", () => {
  const loan = { id: "L1", name: "Carnê Lojas Aurora", match_hint: "LOJAS AURORA", installment_cents: 18_900, due_day: 10 };
  const rec = (over: object = {}) => ({ id: "r1", name: "Academia", match_hint: null, amount_cents: 9_900, due_day: 5, category: "Saúde", ...over });
  it("mesmo texto do extrato", () => {
    expect(findRecurringLoanDuplicates([rec({ name: "Parcela loja", match_hint: "lojas aurora " })], [loan])).toEqual([
      { recurringId: "r1", recurringName: "Parcela loja", loanId: "L1", loanName: "Carnê Lojas Aurora" },
    ]);
  });
  it("nome contido (sem acentos/caixa)", () => {
    expect(findRecurringLoanDuplicates([rec({ name: "carne lojas aurora" })], [loan])).toHaveLength(1);
    expect(findRecurringLoanDuplicates([rec({ name: "PAGTO LOJAS AURORA" })], [loan])).toHaveLength(1);
  });
  it("valor ±3%, dia ±3 e categoria Dívidas", () => {
    expect(findRecurringLoanDuplicates([rec({ name: "Parcela", amount_cents: 19_300, due_day: 12, category: "Dívidas" })], [loan])).toHaveLength(1);
    // dia que dá a volta no mês: 30 vs 1
    expect(
      findRecurringLoanDuplicates([rec({ name: "X", amount_cents: 18_900, due_day: 30, category: "Dívidas" })], [{ ...loan, name: "Y", match_hint: null, due_day: 1 }]),
    ).toHaveLength(1);
  });
  it("não confunde: valor parecido fora de Dívidas, dia longe, nome curto", () => {
    expect(findRecurringLoanDuplicates([rec({ amount_cents: 18_900, due_day: 10 })], [loan])).toEqual([]);
    expect(findRecurringLoanDuplicates([rec({ name: "Parcela", amount_cents: 18_900, due_day: 20, category: "Dívidas" })], [loan])).toEqual([]);
    expect(findRecurringLoanDuplicates([rec({ name: "Luz" })], [{ ...loan, name: "Lu", match_hint: null }])).toEqual([]);
  });
});

describe("match_hint (#10)", () => {
  it("mínimo 3 letras; vazio = null; espaços colapsados", () => {
    expect(matchHintSchema.safeParse("ab").success).toBe(false);
    expect(matchHintSchema.parse("")).toBeNull();
    expect(matchHintSchema.parse("  LOJAS   AURORA ")).toBe("LOJAS AURORA");
  });
});
