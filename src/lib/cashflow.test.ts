import { describe, expect, it } from "vitest";
import {
  addDays,
  buildCardSchedule,
  buildCashflow,
  dateInMonth,
  diffDays,
  goalContributionsFromGoals,
  type CashflowCard,
  type CashflowCardTx,
  type CashflowInput,
  type CashflowLoan,
} from "./cashflow";

/* ------------------------------ Fábricas ------------------------------ */

function card(over: Partial<CashflowCard> & { id: string }): CashflowCard {
  return {
    name: over.id,
    closing_day: 24,
    due_day: 1,
    planned_pay_day: 31,
    next_close_date: null,
    next_due_date: null,
    balance_cents: null,
    include_in_balance: true,
    ...over,
  };
}

/** Compras de `amount` a cada `every` dias entre from e to (inclusive). */
function purchases(cardId: string, from: string, to: string, every: number, amount: number, offset = 0): CashflowCardTx[] {
  const out: CashflowCardTx[] = [];
  for (let d = addDays(from, offset); d <= to; d = addDays(d, every)) {
    out.push({ occurred_on: d, amount_cents: amount, kind: "expense", category: "Compras", account_external_id: cardId });
  }
  return out;
}

const SALARY = [
  { id: "sal15", name: "Salário (dia 15)", amount_cents: 220_000, pay_day: 15, kind: "salario" },
  { id: "sal31", name: "Salário (dia 31)", amount_cents: 270_000, pay_day: 31, kind: "salario" },
];

/* ------------------------------ Datas e ciclos ------------------------------ */

describe("helpers de data", () => {
  it("dia inexistente vira o último dia do mês", () => {
    expect(dateInMonth("2026-11", 31)).toBe("2026-11-30");
    expect(dateInMonth("2027-02", 31)).toBe("2027-02-28");
    expect(dateInMonth("2028-02", 30)).toBe("2028-02-29");
    expect(dateInMonth("2026-12", 31)).toBe("2026-12-31");
  });
  it("addDays/diffDays atravessam o ano", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(diffDays("2026-12-25", "2027-01-02")).toBe(8);
  });
  it("rejeita data inválida", () => {
    expect(() => buildCashflow({ today: "26/11/2026", bankBalanceCents: 0 })).toThrow(/inválida/);
  });
});

describe("buildCardSchedule", () => {
  it("fecha 24, vence 1, paga 31 → paga no último dia do mês (30/11)", () => {
    const s = buildCardSchedule(card({ id: "cx" }), "2026-11-26");
    expect(s.currentClose).toBe("2026-12-24");
    expect(s.prevClose).toBe("2026-11-24");
    const closed = s.cycle(s.prevClose);
    expect(closed).toMatchObject({ start: "2026-10-25", dueDate: "2026-12-01", payDate: "2026-11-30", payDateAdjusted: false });
    const cur = s.cycle(s.currentClose);
    expect(cur).toMatchObject({ start: "2026-11-25", dueDate: "2027-01-01", payDate: "2026-12-31" });
  });

  it("ciclo atravessando o ano", () => {
    const s = buildCardSchedule(card({ id: "x" }), "2026-12-27");
    expect(s.prevClose).toBe("2026-12-24");
    expect(s.currentClose).toBe("2027-01-24");
    expect(s.cycle(s.prevClose)).toMatchObject({ dueDate: "2027-01-01", payDate: "2026-12-31" });
    expect(s.cycle(s.currentClose)).toMatchObject({ start: "2026-12-25", dueDate: "2027-02-01", payDate: "2027-01-31" });
  });

  it("fechamento 31 em fevereiro e em meses de 30 dias", () => {
    const s = buildCardSchedule(card({ id: "x", closing_day: 31, due_day: 8, planned_pay_day: null }), "2027-02-10");
    expect(s.currentClose).toBe("2027-02-28");
    expect(s.prevClose).toBe("2027-01-31");
    expect(s.nextCloseOf("2027-02-28")).toBe("2027-03-31");
    expect(s.nextCloseOf("2027-03-31")).toBe("2027-04-30");
    expect(s.cycle("2027-02-28")).toMatchObject({ start: "2027-02-01", dueDate: "2027-03-08", payDate: "2027-03-08" });
    expect(s.closeFor("2027-03-01")).toBe("2027-03-31");
    expect(s.closeFor("2027-01-31")).toBe("2027-01-31");
    expect(s.closeFor("2027-01-15")).toBe("2027-01-31");
    expect(s.closeFor("2026-12-31")).toBe("2026-12-31");
  });

  it("hoje é o dia do fechamento: compras de hoje ainda entram no ciclo que fecha hoje", () => {
    const s = buildCardSchedule(card({ id: "x" }), "2026-11-24");
    expect(s.currentClose).toBe("2026-11-24");
    expect(s.closeFor("2026-11-24")).toBe("2026-11-24");
    expect(s.closeFor("2026-11-25")).toBe("2026-12-24");
  });

  it("sem dados assume fecha 24 / vence 1", () => {
    const s = buildCardSchedule(card({ id: "x", closing_day: null, due_day: null, planned_pay_day: null }), "2026-11-26");
    expect(s.assumed).toBe(true);
    expect(s.closingDay).toBe(24);
    expect(s.dueDay).toBe(1);
    expect(s.cycle(s.prevClose).payDate).toBe("2026-12-01");
  });

  it("usa as datas do banco quando informadas", () => {
    const s = buildCardSchedule(
      card({ id: "x", closing_day: null, due_day: null, next_close_date: "2026-12-03", next_due_date: "2026-12-10", planned_pay_day: null }),
      "2026-11-26",
    );
    expect(s.assumed).toBe(false);
    expect(s.currentClose).toBe("2026-12-03");
    expect(s.prevClose).toBe("2026-11-03");
    expect(s.cycle("2026-12-03").dueDate).toBe("2026-12-10");
  });

  it("dia planejado depois do vencimento → paga no vencimento e marca ajuste", () => {
    // fecha 5, vence 20, planejado 31: 30/11 é antes do fechamento de 05/12 → inválido.
    const s = buildCardSchedule(card({ id: "x", closing_day: 5, due_day: 20, planned_pay_day: 31 }), "2026-11-26");
    expect(s.cycle(s.currentClose)).toMatchObject({ closeDate: "2026-12-05", dueDate: "2026-12-20", payDate: "2026-12-20", payDateAdjusted: true });
  });
});

/* ------------------------------ Cenário típico ------------------------------ */

/** Data dos casos de borda. */
const TODAY = "2026-11-26";

/**
 * Usuário típico (fictício): salários nos dias 5 e 20; três cartões com fechamentos espalhados no mês.
 * Hoje é 21/11 (o salário do dia 20 já caiu); a fatura do Prata fechou em 18/11 e vence em 25/11.
 */
const TYPICAL_TODAY = "2026-11-21";
const TYPICAL_SALARY = [
  { id: "sal05", name: "Salário (dia 5)", amount_cents: 220_000, pay_day: 5, kind: "salario" },
  { id: "sal20", name: "Salário (dia 20)", amount_cents: 270_000, pay_day: 20, kind: "salario" },
];
const CARDS: CashflowCard[] = [
  card({ id: "azul", name: "Azul", closing_day: 3, due_day: 10, planned_pay_day: 5 }),
  card({ id: "verde", name: "Verde", closing_day: 10, due_day: 20, planned_pay_day: 20 }),
  card({ id: "prata", name: "Prata", closing_day: 18, due_day: 25, planned_pay_day: 25 }),
];
const typicalTxs = (to: string): CashflowCardTx[] => [
  ...purchases("azul", "2026-08-01", to, 2, 6_500), // ~R$ 975/ciclo
  ...purchases("verde", "2026-08-01", to, 7, 12_000, 3), // ~R$ 515/ciclo
  ...purchases("prata", "2026-08-01", to, 3, 6_000, 1), // ~R$ 600/ciclo
];

function typicalInput(over: Partial<CashflowInput> = {}): CashflowInput {
  return {
    today: TYPICAL_TODAY,
    bankBalanceCents: 194_500,
    incomeSources: TYPICAL_SALARY,
    cards: CARDS,
    cardTxs: typicalTxs(TYPICAL_TODAY),
    bills: [
      { id: "aluguel", name: "Aluguel", amount_cents: 120_000, due_day: 2, paid: true },
      { id: "energia", name: "Energia", amount_cents: 18_000, due_day: 8, paid: true },
      { id: "internet", name: "Internet", amount_cents: 10_000, due_day: 22, paid: true },
      { id: "netflix", name: "Netflix", amount_cents: 4_490, due_day: 12, on_card: true, card_id: "prata" },
    ],
    goals: [{ id: "reserva", name: "Reserva", monthly_cents: 30_000 }],
    ...over,
  };
}

describe("buildCashflow — cenário típico (fictício)", () => {
  const plan = buildCashflow(typicalInput());

  it("piso de segurança = max(R$ 100, 5% da renda)", () => {
    expect(plan.monthlyIncomeCents).toBe(490_000);
    expect(plan.safetyFloorCents).toBe(24_500);
    expect(plan.mainPayDay).toBe(20);
    expect(plan.goalDay).toBe(20);
    expect(plan.horizonEnd).toBe("2026-12-31");
    expect(plan.allowanceEnd).toBe("2027-01-04");
  });

  it("ciclos: só a fatura do Prata (fechou 18/11) está a pagar; as fechadas antes já venceram", () => {
    for (const c of plan.cards) expect(c.current.historyCycles).toBe(3);
    const byId = Object.fromEntries(plan.cards.map((c) => [c.cardId, c]));
    expect(byId.prata.status).toBe("a_pagar");
    expect(byId.prata.closedBill).toMatchObject({ closeDate: "2026-11-18", dueDate: "2026-11-25", payDate: "2026-11-25", source: "transações" });
    // 11 compras de R$ 60 entre 19/10 e 18/11
    expect(byId.prata.closedBill!.amountCents).toBe(11 * 6_000);
    for (const id of ["azul", "verde"]) {
      expect(byId[id].status).toBe("aberta");
      expect(byId[id].closedBill).toBeNull();
    }
    expect(byId.azul.current).toMatchObject({ closeDate: "2026-12-03", dueDate: "2026-12-10", payDate: "2026-12-05" });
    expect(byId.verde.current).toMatchObject({ closeDate: "2026-12-10", dueDate: "2026-12-20", payDate: "2026-12-20" });
    expect(byId.prata.current).toMatchObject({ closeDate: "2026-12-18", dueDate: "2026-12-25", payDate: "2026-12-25" });
    // Netflix (12/12) no Prata entra como comprometido no ciclo atual
    expect(byId.prata.current.committedExtraCents).toBe(4_490);
  });

  it("linha do tempo ordenada, sem salário já recebido e com saldo corrente", () => {
    const tl = plan.timeline;
    expect(tl[0].date >= TYPICAL_TODAY).toBe(true);
    for (let i = 1; i < tl.length; i++) expect(tl[i].date >= tl[i - 1].date).toBe(true);
    const rendas = tl.filter((e) => e.kind === "renda").map((e) => e.date);
    expect(rendas).toEqual(["2026-12-05", "2026-12-20"]);
    // 20/11 já recebido (antes de hoje) não volta
    expect(tl.some((e) => e.id === "renda:sal20:2026-11")).toBe(false);
    // Contas pagas em novembro não entram; as de dezembro entram no vencimento
    expect(tl.some((e) => e.id === "conta:aluguel:2026-11")).toBe(false);
    expect(tl.find((e) => e.id === "conta:aluguel:2026-12")?.date).toBe("2026-12-02");
    expect(tl.find((e) => e.id === "conta:energia:2026-12")?.date).toBe("2026-12-08");
    expect(tl.some((e) => e.id === "conta:energia:2026-11")).toBe(false);
    // Netflix no cartão não sai da conta
    expect(tl.some((e) => e.refId === "netflix")).toBe(false);
    // Meta no dia do maior salário (20); a de novembro já passou
    expect(tl.filter((e) => e.kind === "meta").map((e) => e.date)).toEqual(["2026-12-20"]);
    // Faturas: a fechada do Prata em 25/11 + as 3 atuais (estimadas) nos dias de pagamento
    const faturas = tl.filter((e) => e.kind === "fatura");
    expect(faturas.filter((e) => !e.estimated).map((e) => [e.cardId, e.date])).toEqual([["prata", "2026-11-25"]]);
    expect(faturas.filter((e) => e.estimated).map((e) => [e.cardId, e.date])).toEqual([
      ["azul", "2026-12-05"],
      ["verde", "2026-12-20"],
      ["prata", "2026-12-25"],
    ]);
    // Mesma data: renda antes das saídas
    for (const d of ["2026-12-05", "2026-12-20"]) expect(tl.filter((e) => e.date === d)[0].kind).toBe("renda");
    // Saldo corrente consistente
    let b = plan.startBalanceCents;
    for (const e of tl) {
      b += e.amountCents;
      expect(e.balanceAfterCents).toBe(b);
    }
    expect(plan.endBalanceCents).toBe(b);
  });

  it("ponto mais baixo: 02/12 (aluguel antes do salário do dia 5), abaixo do piso mas não negativo", () => {
    // 1.945 − fatura Prata 660 (25/11) − aluguel 1.200 (02/12) = 85,00
    expect(plan.lowest).toEqual({ date: "2026-12-02", balanceCents: 8_500, label: "Aluguel" });
    expect(plan.goesNegative).toBe(false);
    expect(plan.belowFloor).toBe(true);
    expect(plan.actions.filter((a) => a.group === "geral")[0].id).toBe("saldo-abaixo-reserva");
    expect(plan.actions.map((a) => a.id)).toContain("compromissos-acima-do-saldo");
  });

  it("gasto livre honesto: perto de (renda − fixos − metas) / 30 ≈ R$ 100/dia", () => {
    // renda 4.900 − aluguel/energia/internet 1.480 − meta 300 ≈ 3.120/mês; o compromisso que limita é o
    // aluguel de 02/01, pago com o que sobrar do salário de 20/12.
    expect(plan.allowance.fromDate).toBe(TYPICAL_TODAY);
    expect(plan.allowance.untilDate).toBe("2026-12-05");
    expect(plan.allowance.perDayCents).toBeGreaterThan(8_000);
    expect(plan.allowance.perDayCents).toBeLessThan(11_500);
    expect(plan.allowance.bindingDate).toBe("2027-01-02");
    expect(plan.allowance.bindingLabel).toBe("Aluguel");
    // ritmo nunca diminui ao longo do tempo
    const rates = plan.allowances.map((p) => p.perDayCents);
    for (let i = 1; i < rates.length; i++) expect(rates[i]).toBeGreaterThanOrEqual(rates[i - 1]);
  });

  it("orçamento por cartão: o ritmo histórico (~R$ 2.100/mês) cabe", () => {
    const total = plan.cardBudgets.reduce((s, b) => s + b.suggestedMaxCents, 0);
    const expected = plan.cardBudgets.reduce((s, b) => s + b.expectedRemainingCents, 0);
    expect(total).toBeGreaterThanOrEqual(expected);
    expect(plan.cardBudgets.some((b) => b.atRisk)).toBe(false);
    const prata = plan.cardBudgets.find((b) => b.cardId === "prata")!;
    expect(prata.message).toMatch(/^Fatura Prata fecha dia 18: já tem R\$\s104,90; para caber no pagamento de 25\/12 gaste no máximo R\$\s[\d.]+ até o fechamento\.$/);
    expect(prata.availableAtPayDateCents).toBeGreaterThan(0);
    const verde = plan.cardBudgets.find((b) => b.cardId === "verde")!;
    expect(verde.message).toMatch(/para caber no salário do dia 20 gaste no máximo/);
  });

  it("com um financiamento de R$ 1.000 a mais, os cartões entram em risco", () => {
    const p = buildCashflow(
      typicalInput({
        bills: [...typicalInput().bills!, { id: "fin", name: "Financiamento", amount_cents: 100_000, due_day: 20 }],
      }),
    );
    expect(p.cardBudgets.every((b) => b.atRisk)).toBe(true);
    expect(p.actions.filter((a) => a.id.startsWith("limite-cartao:")).every((a) => a.priority === 1)).toBe(true);
    expect(p.allowance.perDayCents).toBeLessThan(plan.allowance.perDayCents);
  });

  it("gasto livre até o salário: períodos cortados nos dias de pagamento", () => {
    expect(plan.allowances.map((p) => [p.fromDate, p.untilDate])).toEqual([
      ["2026-11-21", "2026-12-05"],
      ["2026-12-05", "2026-12-20"],
      ["2026-12-20", "2027-01-05"],
    ]);
    expect(plan.allowance).toEqual(plan.allowances[0]);
    for (const p of plan.allowances) {
      expect(p.totalCents).toBeGreaterThanOrEqual(0);
      expect(p.perDayCents).toBe(Math.floor(p.totalCents / p.days));
      expect(p.explanation).toMatch(/dá para gastar|não sobra/);
    }
  });

  it("orçamento por cartão e ações em pt-BR", () => {
    expect(plan.cardBudgets).toHaveLength(3);
    for (const b of plan.cardBudgets) {
      expect(b.suggestedMaxCents % 1000).toBe(0);
      expect(b.message).toMatch(/^Fatura .+ fecha dia (3|10|18): já tem R\$/);
    }
    const ids = plan.actions.map((a) => a.id);
    expect(ids).toContain("pagar-fatura:prata");
    expect(ids).toContain("limite-cartao:verde"); // 10/12: fora da revisão (a mais próxima é 03/12)
    expect(ids).toContain("fechamento-limite:azul");
    expect(ids).toContain("gasto-ate-salario");
    const dica = plan.actions.find((a) => a.id === "dica-fechamento:2026-12-10")!;
    expect(dica.title).toBe("Compras no Verde depois do dia 10 só serão pagas no dia 20 do mês que vem");
    expect(ids).not.toContain("dica-fechamento:2026-12-03"); // coberta pela revisão de fechamento
    // fechamento primeiro (por data de fechamento); depois as gerais por prioridade
    const groups = plan.actions.map((a) => a.group);
    expect(groups.indexOf("geral")).toBe(groups.lastIndexOf("fechamento") + 1);
    const closes = plan.actions.filter((a) => a.group === "fechamento").map((a) => a.closeDate!);
    expect(closes).toEqual([...closes].sort());
    const gerais = plan.actions.filter((a) => a.group === "geral");
    for (let i = 1; i < gerais.length; i++) expect(gerais[i].priority).toBeGreaterThanOrEqual(gerais[i - 1].priority);
  });
});

/* ------------------------------ Casos de borda ------------------------------ */

describe("buildCashflow — casos de borda", () => {
  it("conta fixa vencida e não paga vem para hoje", () => {
    const plan = buildCashflow({
      today: TODAY,
      bankBalanceCents: 500_000,
      incomeSources: SALARY,
      bills: [{ id: "aluguel", name: "Aluguel", amount_cents: 120_000, due_day: 10 }],
    });
    expect(plan.timeline.find((e) => e.id === "conta:aluguel:2026-11")).toMatchObject({ date: TODAY, overdue: true, label: "Aluguel (vencida em 10/11)" });
  });

  it("salário de hoje: padrão = já recebido; marcado como não recebido entra hoje", () => {
    const base = { today: "2026-11-30", bankBalanceCents: 100_000, incomeSources: SALARY };
    expect(buildCashflow(base).timeline.some((e) => e.id === "renda:sal31:2026-11")).toBe(false);
    const p = buildCashflow({ ...base, incomeReceived: { "sal31:2026-11": false } });
    expect(p.timeline[0]).toMatchObject({ id: "renda:sal31:2026-11", date: "2026-11-30", amountCents: 270_000 });
    const p2 = buildCashflow({ ...base, assumeTodayIncomeReceived: false });
    expect(p2.timeline[0].id).toBe("renda:sal31:2026-11");
  });

  it("parcela do dia 15 já recebida não conta de novo; atrasada explícita vem para hoje", () => {
    const p = buildCashflow({ today: "2026-11-20", bankBalanceCents: 100_000, incomeSources: SALARY });
    expect(p.timeline.filter((e) => e.kind === "renda").map((e) => e.id)).toEqual([
      "renda:sal31:2026-11",
      "renda:sal15:2026-12",
      "renda:sal31:2026-12",
    ]);
    const late = buildCashflow({ today: "2026-11-20", bankBalanceCents: 100_000, incomeSources: SALARY, incomeReceived: { "sal15:2026-11": false } });
    expect(late.timeline[0]).toMatchObject({ id: "renda:sal15:2026-11", date: "2026-11-20", overdue: true });
  });

  it("fevereiro: pay_day 31 → 28/02, metas no mesmo dia", () => {
    const p = buildCashflow({
      today: "2027-02-10",
      bankBalanceCents: 100_000,
      incomeSources: SALARY,
      goals: [{ id: "g", name: "Viagem", monthly_cents: 20_000 }],
    });
    expect(p.horizonEnd).toBe("2027-03-31");
    expect(p.timeline.filter((e) => e.kind === "renda").map((e) => e.date)).toEqual(["2027-02-15", "2027-02-28", "2027-03-15", "2027-03-31"]);
    expect(p.timeline.filter((e) => e.kind === "meta").map((e) => e.date)).toEqual(["2027-02-28", "2027-03-31"]);
    expect(p.allowanceEnd).toBe("2027-04-14");
  });

  it("virada de ano: fatura fechada em 24/12 paga em 31/12, atual em 31/01", () => {
    const txs = purchases("cx", "2026-12-01", "2026-12-27", 1, 3_000);
    const p = buildCashflow({
      today: "2026-12-27",
      bankBalanceCents: 100_000,
      incomeSources: SALARY,
      cards: [card({ id: "cx", name: "Delta" })],
      cardTxs: txs,
    });
    const c = p.cards[0];
    expect(c.closedBill).toMatchObject({ closeDate: "2026-12-24", dueDate: "2027-01-01", payDate: "2026-12-31", amountCents: 24 * 3_000 });
    expect(c.current).toMatchObject({ start: "2026-12-25", closeDate: "2027-01-24", payDate: "2027-01-31", spentCents: 3 * 3_000 });
    expect(p.horizonEnd).toBe("2027-01-31");
    expect(p.timeline.filter((e) => e.kind === "fatura").map((e) => e.date)).toEqual(["2026-12-31", "2027-01-31"]);
  });

  it("hoje é dia de fechamento e de salário", () => {
    const p = buildCashflow({
      today: "2026-12-24",
      bankBalanceCents: 100_000,
      incomeSources: [{ id: "s", name: "Salário", amount_cents: 300_000, pay_day: 24, kind: "salario" }],
      cards: [card({ id: "cx", name: "Delta" })],
      cardTxs: [{ occurred_on: "2026-12-24", amount_cents: 10_000, kind: "expense", account_external_id: "cx" }],
    });
    const c = p.cards[0];
    expect(c.status).toBe("fecha_hoje");
    expect(c.current).toMatchObject({ closeDate: "2026-12-24", daysToClose: 0, spentCents: 10_000, payDate: "2026-12-31" });
    expect(p.cardBudgets[0].message).toMatch(/^Fatura Delta fecha hoje: já tem R\$\s100; para caber no pagamento de 31\/12 gaste/);
    expect(p.timeline.some((e) => e.id === "renda:s:2026-12")).toBe(false);
    expect(p.allowance.fromDate).toBe("2026-12-24");
  });

  it("cartão sem dados: assume 24/1 e pede cadastro", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 100_000,
      incomeSources: SALARY,
      cards: [card({ id: "x", name: "Cartão X", closing_day: null, due_day: null, planned_pay_day: null })],
    });
    expect(p.cards[0]).toMatchObject({ assumed: true, closingDay: 24, dueDay: 1 });
    expect(p.actions.some((a) => a.id === "cadastrar-ciclo:x" && a.priority === 4)).toBe(true);
    expect(p.warnings.join(" ")).toMatch(/Cartão X/);
  });

  it("fatura fechada só pelo saldo do banco (cartão manual, sem transações)", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 300_000,
      incomeSources: SALARY,
      cards: [card({ id: "m", name: "Manual", balance_cents: 80_000 })],
    });
    expect(p.cards[0].closedBill).toMatchObject({ amountCents: 80_000, source: "banco", payDate: "2026-11-30" });
    expect(p.timeline.find((e) => e.id === "fatura:m:2026-11-24")?.amountCents).toBe(-80_000);
  });

  it("fatura fechada já paga (pagamento no cartão) não entra; informado tem prioridade", () => {
    const txs: CashflowCardTx[] = [
      ...purchases("cx", "2026-10-25", "2026-11-24", 5, 10_000),
      { occurred_on: "2026-11-25", amount_cents: 70_000, kind: "transfer", category: "Transferências", account_external_id: "cx" },
    ];
    const base = { today: TODAY, bankBalanceCents: 300_000, incomeSources: SALARY, cardTxs: txs };
    expect(buildCashflow({ ...base, cards: [card({ id: "cx" })] }).cards[0].closedBill).toBeNull();
    const informed = buildCashflow({ ...base, cards: [card({ id: "cx", closed_bill_cents: 12_345 })] });
    expect(informed.cards[0].closedBill).toMatchObject({ amountCents: 12_345, source: "informado" });
    const overdue = buildCashflow({ ...base, today: "2026-12-03", cards: [card({ id: "cx", closed_bill_paid: false, closed_bill_cents: 50_000 })] });
    expect(overdue.cards[0].status).toBe("vencida");
    expect(overdue.timeline.find((e) => e.kind === "fatura")).toMatchObject({ date: "2026-12-03", overdue: true });
    expect(overdue.actions.find((a) => a.id === "pagar-fatura:cx")?.title).toMatch(/Pague hoje a fatura cx/);
  });

  it("estorno reduz a fatura; cartão fora do saldo é ignorado", () => {
    const txs: CashflowCardTx[] = [
      { occurred_on: "2026-11-10", amount_cents: 50_000, kind: "expense", account_external_id: "cx" },
      { occurred_on: "2026-11-12", amount_cents: 20_000, kind: "income", category: "Compras", account_external_id: "cx" },
    ];
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 300_000,
      incomeSources: SALARY,
      cards: [card({ id: "cx" }), card({ id: "fora", include_in_balance: false, balance_cents: 999_999 })],
      cardTxs: txs,
    });
    expect(p.cards.map((c) => c.cardId)).toEqual(["cx"]);
    expect(p.cards[0].closedBill?.amountCents).toBe(30_000);
  });

  it("saldo negativo: alerta com data", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 10_000,
      incomeSources: SALARY,
      bills: [{ id: "aluguel", name: "Aluguel", amount_cents: 150_000, due_day: 28 }],
    });
    expect(p.goesNegative).toBe(true);
    expect(p.firstNegativeDate).toBe("2026-11-28");
    expect(p.lowest).toMatchObject({ date: "2026-11-28", balanceCents: -140_000 });
    expect(p.actions[0]).toMatchObject({ id: "saldo-negativo", priority: 1, title: "Saldo fica negativo em 28/11" });
    expect(p.actions[0].detail).toMatch(/conta fica em -R\$\s1\.400\./);
    // Antes do salário não sobra nada para gastar
    expect(p.allowance.totalCents).toBe(0);
  });

  it("cartões pagos em dias diferentes: Gama com o dinheiro do dia 15", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 300_000,
      incomeSources: SALARY,
      cards: [
        card({ id: "cx", name: "Delta" }),
        card({ id: "gama", name: "Gama", closing_day: 5, due_day: 20, planned_pay_day: 15 }),
      ],
      cardTxs: [
        ...purchases("cx", "2026-08-01", TODAY, 3, 6_000),
        ...purchases("gama", "2026-08-01", TODAY, 4, 5_000),
      ],
    });
    const gama = p.cards.find((c) => c.cardId === "gama")!;
    expect(gama.closedBill).toBeNull(); // fechou 05/11, venceu 20/11 (já paga)
    expect(gama.current).toMatchObject({ closeDate: "2026-12-05", dueDate: "2026-12-20", payDate: "2026-12-15", payDateAdjusted: false });
    const faturas = p.timeline.filter((e) => e.kind === "fatura").map((e) => [e.cardId, e.date]);
    expect(faturas).toEqual([
      ["cx", "2026-11-30"],
      ["gama", "2026-12-15"],
      ["cx", "2026-12-31"],
    ]);
    const ib = p.cardBudgets.find((b) => b.cardId === "gama")!;
    expect(ib.message).toMatch(/para caber no salário do dia 15/);
  });

  it("dia planejado depois do vencimento: sugere pagar com o dinheiro do dia 15", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 300_000,
      incomeSources: SALARY,
      cards: [card({ id: "gama", name: "Gama", closing_day: 5, due_day: 20, planned_pay_day: 31 })],
      cardTxs: purchases("gama", "2026-11-06", TODAY, 2, 5_000),
    });
    expect(p.cards[0].current).toMatchObject({ payDate: "2026-12-20", payDateAdjusted: true });
    const a = p.actions.find((x) => x.id === "dia-pagamento:gama")!;
    expect(a.title).toBe("Pague a fatura do Gama com o dinheiro do dia 15");
    expect(p.warnings.join(" ")).toMatch(/dia 31 de pagamento cai depois do vencimento/);
  });

  it("sugere mudar o dia de pagamento quando isso sobe o saldo mínimo", () => {
    // Fecha 12, vence 2 do mês seguinte: dá para pagar no dia 15 ou no dia 31. Planejado 15 aperta o aluguel do dia 20.
    const p = buildCashflow({
      today: "2026-12-01",
      bankBalanceCents: 20_000,
      incomeSources: SALARY,
      incomeReceived: { "sal31:2026-11": true },
      cards: [card({ id: "c6", name: "C6", closing_day: 12, due_day: 2, planned_pay_day: 15 })],
      cardTxs: purchases("c6", "2026-11-13", "2026-12-01", 1, 10_000), // R$ 1.900 já no ciclo
      bills: [{ id: "aluguel", name: "Aluguel", amount_cents: 120_000, due_day: 20 }],
    });
    expect(p.cards[0].current).toMatchObject({ closeDate: "2026-12-12", dueDate: "2027-01-02", payDate: "2026-12-15" });
    const mv = p.actions.find((a) => a.id.startsWith("mover-pagamento:fatura:c6:2026-12-12"));
    expect(mv?.title).toBe("Pague a fatura do C6 com o dinheiro do dia 31 em vez do dia 15");
    expect(mv?.date).toBe("2026-12-31");
  });

  it("gasto livre no débito respeita o piso em todos os compromissos", () => {
    const input = typicalInput({ cardSpendShare: 0, bankBalanceCents: 400_000 });
    const p = buildCashflow(input);
    // Simula gastar exatamente perDay em todos os dias (no débito) e confere o saldo nos eventos.
    let bal = p.startBalanceCents;
    let day = p.today;
    const spendUntil = (d: string) => {
      while (day < d) {
        const period = p.allowances.find((x) => x.fromDate <= day && day < x.untilDate)!;
        bal -= period.perDayCents;
        day = addDays(day, 1);
      }
    };
    for (const e of p.timeline) {
      spendUntil(e.date);
      bal += e.committedAmountCents;
      expect(bal).toBeGreaterThanOrEqual(p.safetyFloorCents);
    }
    expect(p.allowance.perDayCents).toBeGreaterThan(0);
  });

  it("aportes das metas respeitam o que falta", () => {
    const goals = goalContributionsFromGoals(
      [
        { id: "a", name: "Viagem", target_cents: 1_000_000, saved_cents: 400_000, target_date: "2027-11-26" },
        { id: "b", name: "Celular", target_cents: 100_000, saved_cents: 100_000, target_date: "2027-01-01" },
        { id: "c", name: "Curso", target_cents: 50_000, saved_cents: 20_000, target_date: "2026-12-26" },
      ],
      TODAY,
    );
    expect(goals).toEqual([
      { id: "a", name: "Viagem", monthly_cents: 50_000, remaining_cents: 600_000 },
      { id: "c", name: "Curso", monthly_cents: 30_000, remaining_cents: 30_000 },
    ]);
    const p = buildCashflow({ today: TODAY, bankBalanceCents: 500_000, incomeSources: SALARY, goals });
    // Curso: só R$ 300 no total (não repete em dezembro)
    expect(p.timeline.filter((e) => e.refId === "c").map((e) => e.amountCents)).toEqual([-30_000]);
    expect(p.timeline.filter((e) => e.refId === "a")).toHaveLength(2);
  });
});

/* ------------------------------ Checkpoints de fechamento ------------------------------ */

describe("buildCashflow — checkpoints e revisão de fechamento", () => {
  it("cenário típico em 21/11: checkpoints 2 dias antes; revisão do fechamento mais próximo", () => {
    const p = buildCashflow(typicalInput());
    expect(p.checkpointDaysBefore).toBe(2);
    expect(p.checkpoints.map((c) => [c.name, c.checkpointDate, c.daysToCheckpoint, c.inWindow])).toEqual([
      ["Azul", "2026-12-01", 10, false],
      ["Verde", "2026-12-08", 17, false],
      ["Prata", "2026-12-16", 25, false],
    ]);
    expect(p.nextCheckpoint?.name).toBe("Azul");
    expect(p.closingReviews.map((r) => r.cardId)).toEqual(["azul"]);
    expect(p.closingReview).toMatchObject({ closeDate: "2026-12-03", payDate: "2026-12-05", inWindow: false, daysToClose: 12 });
    expect(p.actions[0].group).toBe("fechamento");
    expect(p.actions[0].closeDate).toBe("2026-12-03");
  });

  it("no dia do checkpoint (08/12): revisão do cartão que fecha dia 10, com ações concretas", () => {
    const today = "2026-12-08";
    const p = buildCashflow(
      typicalInput({
        today,
        cardTxs: typicalTxs(today),
        bills: [{ id: "aluguel", name: "Aluguel", amount_cents: 120_000, due_day: 2, paid: true }],
        goals: [],
      }),
    );
    const verde = p.checkpoints.find((c) => c.cardId === "verde")!;
    expect(verde).toMatchObject({ checkpointDate: "2026-12-08", isCheckpointToday: true, inWindow: true, daysToCheckpoint: 0, daysToClose: 2 });
    expect(p.checkpoints.find((c) => c.cardId === "prata")).toMatchObject({ inWindow: false, daysToCheckpoint: 8 });
    expect(p.closingReviews.map((r) => r.cardId)).toEqual(["verde"]);
    const r = p.closingReviews.find((x) => x.cardId === "verde")!;
    expect(r.inWindow).toBe(true);
    // 4 compras de R$ 120 no ciclo 11/11..08/12
    expect(r.spentCents).toBe(4 * 12_000);
    expect(r.purchaseCount).toBe(4);
    expect(r.projectedBillCents).toBeGreaterThanOrEqual(r.committedCents);
    expect(r.hardLimitCents).toBeGreaterThanOrEqual(r.roomCents);
    expect(r.status).toBe("ok");
    const titles = r.actions.map((a) => a.title);
    expect(titles[0]).toMatch(/^Faltam 2 dias para fechar o Verde: você pode gastar até R\$\s[\d.,]+ no cartão até o dia 10 sem apertar o dia 20$/);
    expect(titles[1]).toBe("Segure compras grandes no Verde até o dia 11: entram só na fatura que você paga no dia 20 do mês que vem");
    expect(titles[2]).toBe("Revise os lançamentos e categorias deste ciclo do Verde");
    expect(r.actions.every((a) => a.group === "fechamento" && a.closeDate === "2026-12-10")).toBe(true);
    // A lista geral começa pelo fechamento de 10/12
    expect(p.actions.slice(0, 3).every((a) => a.closeDate === "2026-12-10")).toBe(true);
    expect(p.actions[0].id).toBe("fechamento-limite:verde");
  });

  it("com janela maior (16 dias), em 02/12 os três cartões estão na janela", () => {
    const p = buildCashflow(typicalInput({ today: "2026-12-02", checkpointDaysBefore: 16, bills: [], goals: [] }));
    expect(p.checkpoints.every((c) => c.inWindow)).toBe(true);
    expect(p.closingReviews.map((r) => r.closeDate)).toEqual(["2026-12-03", "2026-12-10", "2026-12-18"]);
    expect(p.closingReviews.find((r) => r.cardId === "azul")!.actions[0].title).toMatch(/^Falta 1 dia para fechar o Azul/);
    expect(p.closingReviews.find((r) => r.cardId === "verde")!.actions[0].title).toMatch(/^Faltam 8 dias para fechar o Verde/);
  });

  it("fechamento no dia 1: checkpoint cai no mês anterior", () => {
    const c = card({ id: "c", name: "C", closing_day: 1, due_day: 8, planned_pay_day: null });
    const p29 = buildCashflow({ today: "2026-11-29", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(p29.checkpoints[0]).toMatchObject({ closeDate: "2026-12-01", checkpointDate: "2026-11-29", isCheckpointToday: true, inWindow: true });
    const p30 = buildCashflow({ today: "2026-11-30", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(p30.checkpoints[0]).toMatchObject({ daysToCheckpoint: -1, daysToClose: 1, inWindow: true, isCheckpointToday: false });
    expect(p30.closingReview!.actions[0].title).toMatch(/^Falta 1 dia para fechar o C/);
    const p28 = buildCashflow({ today: "2026-11-28", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(p28.checkpoints[0].inWindow).toBe(false);
    expect(p28.closingReview?.inWindow).toBe(false); // ainda assim revisa o fechamento mais próximo
  });

  it("fechamento no dia 2 atravessando o ano", () => {
    const c = card({ id: "c", name: "C", closing_day: 2, due_day: 10, planned_pay_day: null });
    const p = buildCashflow({ today: "2026-12-31", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(p.checkpoints[0]).toMatchObject({ closeDate: "2027-01-02", checkpointDate: "2026-12-31", isCheckpointToday: true });
    const p2 = buildCashflow({ today: "2027-01-02", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(p2.checkpoints[0]).toMatchObject({ closeDate: "2027-01-02", daysToClose: 0, inWindow: true });
    expect(p2.closingReview!.actions[0].title).toMatch(/^O C fecha hoje/);
  });

  it("fechamento 31 em mês curto: checkpoint conta a partir do último dia", () => {
    const c = card({ id: "c", name: "C", closing_day: 31, due_day: 8, planned_pay_day: null });
    const feb = buildCashflow({ today: "2027-02-26", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(feb.checkpoints[0]).toMatchObject({ closeDate: "2027-02-28", checkpointDate: "2027-02-26", isCheckpointToday: true });
    const nov = buildCashflow({ today: "2026-11-28", bankBalanceCents: 100_000, incomeSources: SALARY, cards: [c] });
    expect(nov.checkpoints[0]).toMatchObject({ closeDate: "2026-11-30", checkpointDate: "2026-11-28", isCheckpointToday: true });
  });

  it("checkpointDaysBefore configurável", () => {
    const p = buildCashflow({ ...typicalInput(), today: "2026-12-05", checkpointDaysBefore: 5 });
    expect(p.checkpoints.find((c) => c.cardId === "verde")).toMatchObject({ checkpointDate: "2026-12-05", isCheckpointToday: true });
    expect(p.checkpoints.find((c) => c.cardId === "prata")).toMatchObject({ checkpointDate: "2026-12-13", inWindow: false });
  });

  it("fatura que já não cabe no dia do pagamento: estourado", () => {
    const p = buildCashflow({
      today: "2026-12-22",
      bankBalanceCents: 10_000,
      incomeSources: SALARY,
      cards: [card({ id: "cx", name: "Delta" })],
      cardTxs: [{ occurred_on: "2026-12-01", amount_cents: 400_000, kind: "expense", account_external_id: "cx" }],
    });
    const r = p.closingReview!;
    expect(r.status).toBe("estourado");
    expect(r.availableAtPayDateCents).toBeLessThan(0);
    expect(r.roomCents).toBe(0);
    expect(r.actions[0]).toMatchObject({ priority: 1, title: "Faltam 2 dias para fechar o Delta: a fatura já não cabe no dia 31; não use mais esse cartão até o fechamento" });
  });
});

/* ------------------------------ Empréstimos / carnês ------------------------------ */

/** N parcelas mensais de `amount` a partir de `first` (mesmo dia do mês); as `paidCount` primeiras pagas. */
function installments(first: string, n: number, amount: number, paidCount = 0) {
  const day = Number(first.slice(8, 10));
  const [y0, m0] = first.slice(0, 7).split("-").map(Number);
  return Array.from({ length: n }, (_, k) => {
    const t = y0 * 12 + (m0 - 1) + k;
    const ym = `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
    return { number: k + 1, dueDate: dateInMonth(ym, day), amountCents: amount, paid: k < paidCount };
  });
}

const CARNE: CashflowLoan = { id: "aurora", name: "Lojas Aurora", kind: "carne", installments: installments("2026-10-03", 12, 18_900, 2) };

describe("buildCashflow — empréstimos e carnês (fora dos cartões)", () => {
  const base = buildCashflow(typicalInput());
  const plan = buildCashflow(typicalInput({ loans: [CARNE] }));

  it("parcela 12x R$ 189 dia 3 entra na linha do tempo como emprestimo, saindo da conta", () => {
    const evs = plan.timeline.filter((e) => e.kind === "emprestimo");
    expect(evs).toHaveLength(1); // 3/12 em 03/12; 4/12 (03/01) fica além do horizonte (31/12)
    expect(evs[0]).toMatchObject({
      id: "emprestimo:aurora:3",
      date: "2026-12-03",
      label: "Parcela 3/12 — carnê Lojas Aurora",
      amountCents: -18_900,
      committedAmountCents: -18_900,
      refId: "aurora",
      loanId: "aurora",
      installmentNumber: 3,
      estimated: false,
    });
    expect(evs[0].cardId).toBeUndefined();
    let b = plan.startBalanceCents;
    for (const e of plan.timeline) {
      b += e.amountCents;
      expect(e.balanceAfterCents).toBe(b);
    }
    // 85,00 depois do aluguel (02/12) − 189 em 03/12, antes do salário de 05/12 → negativo
    expect(plan.lowest).toEqual({ date: "2026-12-03", balanceCents: 8_500 - 18_900, label: "Parcela 3/12 — carnê Lojas Aurora" });
    expect(plan.firstNegativeDate).toBe("2026-12-03");
    expect(plan.actions.filter((a) => a.group === "geral")[0].id).toBe("saldo-negativo");
  });

  it("parcelas reduzem o gasto livre (contam como compromisso, como as contas fixas)", () => {
    expect(plan.allowance.totalCents).toBeLessThan(base.allowance.totalCents);
    const sumBase = base.allowances.reduce((s, p) => s + p.totalCents, 0);
    const sumLoan = plan.allowances.reduce((s, p) => s + p.totalCents, 0);
    expect(sumLoan).toBeLessThan(sumBase);
  });

  it("não entra em fatura, orçamento de cartão nem revisão de fechamento", () => {
    expect(plan.cards.map((c) => c.current.projectedCloseCents)).toEqual(base.cards.map((c) => c.current.projectedCloseCents));
    expect(plan.cards.map((c) => c.closedBill?.amountCents)).toEqual(base.cards.map((c) => c.closedBill?.amountCents));
    expect(plan.timeline.filter((e) => e.kind === "fatura").map((e) => e.amountCents)).toEqual(
      base.timeline.filter((e) => e.kind === "fatura").map((e) => e.amountCents),
    );
    expect(plan.closingReviews.map((r) => [r.cardId, r.committedCents, r.projectedBillCents])).toEqual(
      base.closingReviews.map((r) => [r.cardId, r.committedCents, r.projectedBillCents]),
    );
    for (const r of plan.closingReviews) for (const a of r.actions) expect(`${a.title} ${a.detail}`).not.toMatch(/carnê|Parcela/);
    for (const a of plan.actions.filter((x) => x.group === "fechamento")) expect(a.title).not.toMatch(/carnê/);
    for (const b of plan.cardBudgets) expect(b.message).not.toMatch(/carnê/);
  });

  it("resumo do empréstimo e comprometimento da renda", () => {
    expect(plan.loans).toEqual([
      {
        id: "aurora",
        name: "Lojas Aurora",
        kind: "carne",
        nextDueDate: "2026-12-03",
        nextAmountCents: 18_900,
        remainingCount: 10,
        remainingCents: 189_000,
        outstandingCents: null,
        monthlyCommitmentCents: 18_900, // 2/12 de 03/11 (paga) é a parcela deste mês
        overdueCount: 0,
        overdueCents: 0,
        payoffDate: "2027-09-03",
        totalInstallments: 12,
      },
    ]);
    expect(plan.debtCommitmentShare).toBeCloseTo(18_900 / 490_000, 6);
    expect(plan.actions.some((a) => a.id === "dividas-comprometimento")).toBe(false);
    expect(base.loans).toEqual([]);
    expect(base.debtCommitmentShare).toBe(0);
  });

  it("parcelas pagas são ignoradas", () => {
    const allPaid = { ...CARNE, installments: CARNE.installments.map((i) => ({ ...i, paid: true })) };
    const p = buildCashflow(typicalInput({ loans: [allPaid] }));
    expect(p.timeline.some((e) => e.kind === "emprestimo")).toBe(false);
    expect(p.allowances).toEqual(base.allowances);
    expect(p.loans[0]).toMatchObject({ remainingCount: 0, remainingCents: 0, nextDueDate: null, payoffDate: null, monthlyCommitmentCents: 18_900 });
  });

  it("parcela vencida e não paga vem para hoje e vira ação urgente no grupo geral", () => {
    const late = { ...CARNE, installments: installments("2026-10-03", 12, 18_900, 1) }; // 2/12 de 03/11 em aberto
    const p = buildCashflow(typicalInput({ loans: [late], bankBalanceCents: 500_000 }));
    expect(p.timeline.find((e) => e.id === "emprestimo:aurora:2")).toMatchObject({
      date: TYPICAL_TODAY,
      overdue: true,
      label: "Parcela 2/12 — carnê Lojas Aurora (vencida em 03/11)",
      amountCents: -18_900,
    });
    expect(p.loans[0]).toMatchObject({ overdueCount: 1, overdueCents: 18_900, nextDueDate: "2026-11-03" });
    expect(p.actions.find((a) => a.id === "parcela-vencida:aurora")).toMatchObject({
      priority: 1,
      group: "geral",
      title: "Parcela 2/12 do carnê Lojas Aurora venceu dia 03/11: pague hoje para evitar juros e multa",
      date: TYPICAL_TODAY,
      amountCents: 18_900,
    });
    const groups = p.actions.map((a) => a.group);
    expect(groups.indexOf("geral")).toBe(groups.lastIndexOf("fechamento") + 1);
    expect(p.actions.some((a) => a.id.startsWith("antecipar:"))).toBe(false);
  });

  it("várias parcelas vencidas: soma no título", () => {
    const late = { ...CARNE, installments: installments("2026-09-03", 12, 18_900, 1) }; // 03/10 e 03/11 em aberto
    const p = buildCashflow(typicalInput({ loans: [late], bankBalanceCents: 500_000 }));
    expect(p.actions.find((a) => a.id === "parcela-vencida:aurora")!.title).toMatch(
      /^2 parcelas do carnê Lojas Aurora estão vencidas desde 03\/10: pague hoje R\$\s378 para evitar juros e multa$/,
    );
    expect(p.timeline.filter((e) => e.kind === "emprestimo" && e.overdue)).toHaveLength(2);
  });

  it("parcela em até 5 dias com saldo baixo: aviso; com saldo folgado, lembrete", () => {
    const p = buildCashflow(typicalInput({ today: "2026-11-29", bankBalanceCents: 20_000, loans: [CARNE] }));
    const a = p.actions.find((x) => x.id === "parcela-proxima:aurora:3")!;
    expect(a.priority).toBeLessThanOrEqual(2);
    expect(a.title).toMatch(/^Parcela 3\/12 do carnê Lojas Aurora \(R\$\s189\) vence dia 03\/12: o saldo fica em /);
    const ok = buildCashflow(typicalInput({ today: "2026-11-29", bankBalanceCents: 1_000_000, loans: [CARNE] }));
    const r = ok.actions.find((x) => x.id === "parcela-proxima:aurora:3")!;
    expect(r.priority).toBe(3);
    expect(r.title).toMatch(/^Parcela 3\/12 do carnê Lojas Aurora \(R\$\s189\) vence dia 03\/12$/);
    expect(plan.actions.some((x) => x.id.startsWith("parcela-proxima:"))).toBe(false); // 03/12 está a 12 dias
  });

  it("sem tipo, o texto usa só o nome; nome que já começa com o tipo não repete", () => {
    const cx: CashflowLoan = { id: "cx", name: "Delta", installments: installments("2026-12-05", 6, 30_000) };
    const fin: CashflowLoan = { id: "f", name: "Empréstimo Delta", kind: "emprestimo", installments: installments("2026-12-06", 6, 10_000) };
    const p = buildCashflow({ today: TODAY, bankBalanceCents: 500_000, incomeSources: SALARY, loans: [cx, fin] });
    expect(p.timeline.find((e) => e.id === "emprestimo:cx:1")?.label).toBe("Parcela 1/6 — Delta");
    expect(p.timeline.find((e) => e.id === "emprestimo:f:1")?.label).toBe("Parcela 1/6 — Empréstimo Delta");
  });

  it("comprometimento > 15% da renda: conselho de dívidas", () => {
    const p = buildCashflow({
      today: TODAY,
      bankBalanceCents: 300_000,
      incomeSources: [{ id: "s", name: "Salário", amount_cents: 200_000, pay_day: 5 }],
      loans: [{ id: "cx", name: "Delta", kind: "emprestimo", installments: installments("2026-11-20", 10, 40_000) }],
    });
    expect(p.debtCommitmentShare).toBeCloseTo(0.2, 6);
    const a = p.actions.find((x) => x.id === "dividas-comprometimento")!;
    expect(a).toMatchObject({ group: "geral", priority: 2, amountCents: 40_000 });
    expect(a.title).toMatch(/20,0% da renda/);
    expect(a.detail).toMatch(/avalanche/);
    expect(a.detail).toMatch(/portabilidade/);
    expect(a.detail).toMatch(/Registrato/);
  });

  it("antecipar parcelas: com juros e sobra acima do piso, mostra juros evitados (valor presente)", () => {
    const loan: CashflowLoan = { id: "cx", name: "Delta", kind: "emprestimo", monthlyRate: 0.05, installments: installments("2026-12-20", 12, 50_000) };
    const rich = buildCashflow({ today: TODAY, bankBalanceCents: 1_000_000, incomeSources: SALARY, loans: [loan] });
    const a = rich.actions.find((x) => x.id === "antecipar:cx")!;
    expect(a).toMatchObject({ group: "geral", priority: 3 });
    expect(a.title).toMatch(/^Antecipe as \d+ últimas parcelas \(.*12\/12\) do empréstimo Delta: paga cerca de R\$/);
    expect(a.detail).toMatch(/5,0% a\.m\. \(79,6% a\.a\.\)/);
    expect(a.amountCents!).toBeLessThan(12 * 50_000);
    const projMin = Math.min(rich.startBalanceCents, ...rich.timeline.map((e) => e.balanceAfterCents));
    expect(projMin - a.amountCents!).toBeGreaterThanOrEqual(rich.safetyFloorCents);
    // só a última parcela (20/11/2027): valor presente a 5% a.m.
    const last = { ...loan, installments: loan.installments.map((i) => ({ ...i, paid: i.number < 12 })) };
    const one = buildCashflow({ today: TODAY, bankBalanceCents: 1_000_000, incomeSources: SALARY, loans: [last] });
    const pv = Math.round(50_000 / Math.pow(1.05, diffDays(TODAY, "2027-11-20") / 30));
    expect(one.actions.find((x) => x.id === "antecipar:cx")).toMatchObject({ amountCents: pv });
    expect(one.actions.find((x) => x.id === "antecipar:cx")!.title).toMatch(/^Antecipe a parcela 12\/12 do empréstimo Delta/);
  });

  it("antecipar: nunca antes da reserva mínima nem sem juros informados", () => {
    const loan: CashflowLoan = { id: "cx", name: "Delta", monthlyRate: 0.05, installments: installments("2026-12-20", 12, 50_000) };
    const tight = buildCashflow({ today: TODAY, bankBalanceCents: 20_000, incomeSources: SALARY, loans: [loan] });
    expect(tight.actions.some((x) => x.id.startsWith("antecipar:"))).toBe(false);
    const noRate = buildCashflow({ today: TODAY, bankBalanceCents: 1_000_000, incomeSources: SALARY, loans: [{ ...loan, monthlyRate: null }] });
    expect(noRate.actions.some((x) => x.id.startsWith("antecipar:"))).toBe(false);
    expect(buildCashflow(typicalInput({ loans: [{ ...CARNE, monthlyRate: 0.08 }] })).actions.some((x) => x.id.startsWith("antecipar:"))).toBe(false);
  });
});
