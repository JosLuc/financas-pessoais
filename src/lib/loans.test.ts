import { describe, expect, it } from "vitest";
import {
  dueDateFor,
  isLoanPaymentDescription,
  loanSchedule,
  loanView,
  mapPluggyLoan,
  matchLoanPayments,
  parseMonthlyRatePercent,
  presentValue,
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

describe("dueDateFor", () => {
  it("soma meses e usa o dia de vencimento, limitado ao fim do mês", () => {
    expect(dueDateFor("2026-01-31", 31, 1)).toBe("2026-01-31");
    expect(dueDateFor("2026-01-31", 31, 2)).toBe("2026-02-28");
    expect(dueDateFor("2026-01-31", 31, 3)).toBe("2026-03-31");
    expect(dueDateFor("2026-11-10", 10, 3)).toBe("2027-01-10");
  });
});

describe("loanSchedule", () => {
  it("marca pagas (contagem + números avulsos), vencidas, a próxima e futuras", () => {
    const s = loanSchedule({ ...base, paidNumbers: [5] }, "2026-11-12");
    expect(s).toHaveLength(12);
    expect(s.slice(0, 3).every((i) => i.status === "paid")).toBe(true);
    // 4ª venceu 2026-11-10 (< hoje, não paga)
    expect(s[3]).toMatchObject({ number: 4, dueDate: "2026-11-10", status: "overdue", amountCents: 50_000 });
    expect(s[4].status).toBe("paid");
    expect(s[5]).toMatchObject({ number: 6, dueDate: "2027-01-10", status: "due" });
    expect(s[6].status).toBe("future");
  });

  it("vencimento hoje ainda é 'due'", () => {
    const s = loanSchedule(base, "2026-11-10");
    expect(s[3]).toMatchObject({ number: 4, status: "due" });
  });
});

describe("presentValue", () => {
  it("PMT×(1−(1+i)^−n)/i; taxa 0 = nominal", () => {
    expect(presentValue(50_000, 0, 9)).toBe(450_000);
    // 500 × (1 − 1.02^−9)/0.02 = 4081,12
    expect(presentValue(50_000, 0.02, 9)).toBe(408_112);
  });
});

describe("loanView", () => {
  it("restante, próxima parcela, quitação e saldo estimado sem taxa", () => {
    const v = loanView(base, "2026-10-01");
    expect(v.remainingCount).toBe(9);
    expect(v.remainingCents).toBe(450_000);
    expect(v.nextDue).toMatchObject({ number: 4, dueDate: "2026-11-10" });
    expect(v.payoffDate).toBe("2027-07-10");
    expect(v.outstandingCents).toBe(450_000);
    expect(v.outstandingEstimated).toBe(true);
    expect(v.savingsIfPayoffCents).toBe(0);
    expect(v.progress).toBeCloseTo(0.25);
  });

  it("com taxa mensal: saldo = valor presente e economia = nominal − VP", () => {
    const v = loanView({ ...base, monthly_rate: 0.02 }, "2026-10-01");
    expect(v.outstandingCents).toBe(408_112);
    expect(v.savingsIfPayoffCents).toBe(450_000 - 408_112);
  });

  it("saldo informado pelo banco vence a estimativa", () => {
    const v = loanView({ ...base, outstanding_cents: 400_000, monthly_rate: 0.02 }, "2026-10-01");
    expect(v.outstandingCents).toBe(400_000);
    expect(v.outstandingEstimated).toBe(false);
    expect(v.savingsIfPayoffCents).toBe(50_000);
  });

  it("quitado: sem próxima parcela e restante zero", () => {
    const v = loanView({ ...base, installments_paid: 12 }, "2026-10-01");
    expect(v.remainingCount).toBe(0);
    expect(v.nextDue).toBeNull();
    expect(v.outstandingCents).toBe(0);
    expect(v.finished).toBe(true);
  });
});

describe("resolveLoanDates", () => {
  it("primeiro vencimento direto", () => {
    expect(resolveLoanDates({ first_due_date: "2026-05-15", installments_paid: 2 })).toEqual({
      first_due_date: "2026-05-15",
      due_day: 15,
    });
  });
  it("próximo vencimento + parcelas pagas → primeiro vencimento", () => {
    expect(resolveLoanDates({ next_due_date: "2026-12-31", due_day: 31, installments_paid: 2 })).toEqual({
      first_due_date: "2026-10-31",
      due_day: 31,
    });
  });
  it("sem data → null", () => {
    expect(resolveLoanDates({ installments_paid: 0 })).toBeNull();
  });
});

describe("parseMonthlyRatePercent", () => {
  it("'1,99' → 0.0199; vazio → null; inválido → undefined", () => {
    expect(parseMonthlyRatePercent("1,99")).toBeCloseTo(0.0199);
    expect(parseMonthlyRatePercent("")).toBeNull();
    expect(parseMonthlyRatePercent("150")).toBeUndefined();
    expect(parseMonthlyRatePercent("abc")).toBeUndefined();
  });
});

describe("isLoanPaymentDescription", () => {
  it.each([
    ["PAGAMENTO DE BOLETO REALIZE SOCIEDADE DE CREDITO", true],
    ["PARCELA CREDIARIO LOJAS AURORA", true],
    ["Parcela empréstimo Banco Exemplo", true],
    ["DEB AUT FINANCIAMENTO VEICULO", true],
    ["CRED PESSOAL PARC 03/12", true],
    ["IFOOD *RESTAURANTE", false],
  ])("%s → %s", (d, ok) => {
    expect(isLoanPaymentDescription(d)).toBe(ok);
  });
});

describe("matchLoanPayments", () => {
  const loan = {
    ...base,
    match_hint: null,
    paidNumbers: [] as number[],
  };
  const tx = (id: string, occurred_on: string, amount: number, description: string, extra: object = {}) => ({
    id,
    occurred_on,
    amount_cents: amount,
    description,
    kind: "expense" as const,
    account_external_id: "acc-bank",
    ...extra,
  });

  it("casa despesa ±5 dias e ±3% com descrição de empréstimo", () => {
    const out = matchLoanPayments({
      loans: [loan],
      txs: [tx("t1", "2026-11-12", 50_900, "PAGTO EMPRESTIMO BANCO EXEMPLO")],
      today: "2026-11-15",
    });
    expect(out).toEqual([{ loan_id: "L1", number: 4, transaction_id: "t1", paid_on: "2026-11-12" }]);
  });

  it("aceita ±R$ 2 em parcela pequena e usa match_hint", () => {
    const small = { ...loan, kind: "carne" as const, installment_cents: 18_900, match_hint: "lojas aurora" };
    const out = matchLoanPayments({
      loans: [small],
      txs: [tx("t1", "2026-11-08", 19_090, "PAGAMENTO EFETUADO|LOJAS AURORA")],
      today: "2026-11-15",
    });
    expect(out).toHaveLength(1);
  });

  it("não casa: fora da janela, valor longe, descrição genérica, receita, cartão, já vinculada", () => {
    const out = matchLoanPayments({
      loans: [loan],
      txs: [
        tx("t1", "2026-11-17", 50_000, "EMPRESTIMO"),
        tx("t2", "2026-11-10", 60_000, "EMPRESTIMO"),
        tx("t3", "2026-11-10", 50_000, "MERCADO"),
        tx("t4", "2026-11-10", 50_000, "EMPRESTIMO", { kind: "income" }),
        tx("t5", "2026-11-10", 50_000, "EMPRESTIMO", { account_external_id: "card" }),
        tx("t6", "2026-11-10", 50_000, "EMPRESTIMO"),
      ],
      today: "2026-11-15",
      creditAccountIds: new Set(["card"]),
      linkedTxIds: new Set(["t6"]),
    });
    expect(out).toEqual([]);
  });

  it("idempotente: parcela já registrada não casa de novo; cada lançamento/parcela uma vez só", () => {
    const out = matchLoanPayments({
      loans: [{ ...loan, paidNumbers: [4] }],
      txs: [tx("t1", "2026-11-10", 50_000, "EMPRESTIMO"), tx("t2", "2026-12-10", 50_000, "EMPRESTIMO"), tx("t3", "2026-12-11", 50_000, "EMPRESTIMO")],
      today: "2026-12-15",
    });
    // 4 já registrada; t1 não casa com a 5 (fora da janela); 5 casa com t2 (mais perto)
    expect(out).toEqual([{ loan_id: "L1", number: 5, transaction_id: "t2", paid_on: "2026-12-10" }]);
  });
});

describe("mapPluggyLoan", () => {
  const raw = {
    id: "pl-1",
    productName: "Empréstimo pessoal",
    type: "EMPRESTIMO_CREDITO_PESSOAL_SEM_CONSIGNACAO",
    contractAmount: 6000,
    contractNumber: "123",
    firstInstallmentDueDate: "2026-06-15T00:00:00.000Z",
    installmentPeriodicity: "MENSAL",
    installments: { totalNumberOfInstallments: 12, paidInstallments: 5, dueInstallments: 7, pastDueInstallments: 0 },
    payments: { contractOutstandingBalance: 3200.5, releases: [{ paidDate: "2026-10-15", paidAmount: 612.34, isOverParcelPayment: false }] },
    interestRates: [{ taxPeriodicity: "AM", preFixedRate: 0.025 }],
  };

  it("mapeia contrato do Open Finance", () => {
    expect(mapPluggyLoan(raw, "Banco Exemplo")).toEqual({
      external_id: "pl-1",
      name: "Empréstimo pessoal",
      institution: "Banco Exemplo",
      kind: "emprestimo",
      contract_amount_cents: 600_000,
      outstanding_cents: 320_050,
      outstanding_paid_count: 5,
      installment_cents: 61_234,
      installments_total: 12,
      installments_paid: 5,
      first_due_date: "2026-06-15",
      due_day: 15,
      monthly_rate: 0.025,
    });
  });

  it("sem valor da parcela: estima saldo ÷ restantes; taxa anual convertida; financiamento", () => {
    const m = mapPluggyLoan(
      {
        ...raw,
        type: "FINANCIAMENTO_AQUISICAO_BENS_VEICULOS",
        payments: { contractOutstandingBalance: 3500 },
        interestRates: [{ taxPeriodicity: "AA", preFixedRate: 0.268242 }],
      },
      null,
    );
    expect(m?.installment_cents).toBe(50_000);
    expect(m?.kind).toBe("financiamento");
    expect(m?.monthly_rate).toBeCloseTo(0.02, 4);
  });

  it("deriva o 1º vencimento da data final; descarta sem id/datas/valores", () => {
    const m = mapPluggyLoan({ ...raw, firstInstallmentDueDate: undefined, dueDate: "2027-05-15" }, null);
    expect(m?.first_due_date).toBe("2026-06-15");
    expect(mapPluggyLoan({ ...raw, id: "" }, null)).toBeNull();
    expect(mapPluggyLoan({ ...raw, firstInstallmentDueDate: undefined }, null)).toBeNull();
    expect(mapPluggyLoan({ ...raw, payments: {}, contractAmount: null }, null)).toBeNull();
  });
});

describe("contiguousPaidCount", () => {
  it("conta só o prefixo contínuo de parcelas pagas", async () => {
    const { contiguousPaidCount } = await import("./loans");
    expect(contiguousPaidCount({ installments_paid: 3, installments_total: 12, paidNumbers: [4, 6] })).toBe(4);
    expect(contiguousPaidCount({ installments_paid: 0, installments_total: 12, paidNumbers: [2] })).toBe(0);
  });
});

describe("contas: apelido e base do saldo", () => {
  it("displayName usa o apelido; normalizeNickname limpa/valida", async () => {
    const { displayName, normalizeNickname } = await import("./accounts");
    expect(displayName({ name: "BANCO EXEMPLO CC", nickname: "Conta salário" })).toBe("Conta salário");
    expect(displayName({ name: "BANCO EXEMPLO CC", nickname: "  " })).toBe("BANCO EXEMPLO CC");
    expect(normalizeNickname("  Conta   salário ")).toBe("Conta salário");
    expect(normalizeNickname("")).toBeNull();
    expect(normalizeNickname("x".repeat(61))).toBeUndefined();
  });

  it("planBalance: principal por padrão, soma das incluídas como alternativa/fallback", async () => {
    const { planBalance } = await import("./accounts");
    const accs = [
      { id: "a", type: "BANK" as const, balance_cents: 100_00, balance_override_cents: 120_00, is_primary: true },
      { id: "b", type: "BANK" as const, balance_cents: 50_00, is_primary: false },
      { id: "c", type: "BANK" as const, balance_cents: 999_00, include_in_balance: false },
      { id: "d", type: "CREDIT" as const, balance_cents: 300_00 },
    ];
    expect(planBalance(accs, "primary")).toEqual({ cents: 120_00, basisUsed: "primary" });
    expect(planBalance(accs, "included")).toEqual({ cents: 170_00, basisUsed: "included" });
    expect(planBalance(accs.slice(1), "primary")).toEqual({ cents: 50_00, basisUsed: "included" });
    expect(planBalance([], "primary")).toEqual({ cents: undefined, basisUsed: null });
  });
});
