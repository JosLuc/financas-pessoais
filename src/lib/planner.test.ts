import { describe, expect, it } from "vitest";
import type { Tx } from "./insights";
import {
  addMonths,
  buildMonthPlan,
  daysInMonth,
  monthsBetween,
  remainingDays,
  todayInAppTimezone,
  type Goal,
  type PlannerInput,
  type RecurringBill,
} from "./planner";

const tx = (occurred_on: string, category: string, amount_cents: number, description = category, kind: Tx["kind"] = "expense"): Tx => ({
  occurred_on,
  category,
  amount_cents,
  description,
  kind,
});

/** Um mês "típico" do histórico: R$ 3.100 variáveis + R$ 400 fixos + salário de R$ 3.500. */
function historyMonth(ym: string): Tx[] {
  return [
    tx(`${ym}-05`, "Salário", 350000, "SALARIO EMPRESA", "income"),
    tx(`${ym}-03`, "Moradia", 6000, "VIVO CELULAR"),
    tx(`${ym}-10`, "Moradia", 10000, "INTERNET FIBRA"),
    tx(`${ym}-10`, "Educação", 24000, "CURSO ALURA"),
    tx(`${ym}-06`, "Mercado", 40000, "ASSAI ATACADISTA"),
    tx(`${ym}-20`, "Mercado", 25000, "SUPERMERCADOS BOM DIA"),
    ...[1, 2, 3, 4].map((i) => tx(`${ym}-${String(i * 6).padStart(2, "0")}`, "Delivery", 15000, "IFD*IFOOD")),
    ...Array.from({ length: 9 }, (_, i) => tx(`${ym}-${String(i * 3 + 1).padStart(2, "0")}`, "Restaurantes", 5000, "LANCHONETE DO ZE")),
    tx(`${ym}-15`, "Jogos", 25000, "STEAMGAMES.COM"),
    tx(`${ym}-08`, "Assinaturas", 4000, "NETFLIX.COM"),
    tx(`${ym}-08`, "Assinaturas", 2000, "SPOTIFY"),
    tx(`${ym}-12`, "Transporte", 35000, "UBER *TRIP"),
    tx(`${ym}-18`, "Lazer", 25000, "CINEMARK"),
    tx(`${ym}-22`, "Compras", 34000, "SHOPEE"),
    tx(`${ym}-25`, "Saúde", 15000, "DROGARIA"),
    tx(`${ym}-07`, "Investimentos", 10000, "APLICACAO CDB"), // não é gasto
  ];
}

const HISTORY = [...historyMonth("2026-08"), ...historyMonth("2026-09"), ...historyMonth("2026-10")];

const RECURRING: RecurringBill[] = [
  { id: "r1", name: "Celular", amount_cents: 6000, category: "Moradia", due_day: 3, paid: true },
  { id: "r2", name: "Internet", amount_cents: 10000, category: "Moradia", due_day: 15, paid: false },
  { id: "r3", name: "Curso", amount_cents: 24000, category: "Educação", due_day: 20, paid: false },
];

const CURRENT: Tx[] = [
  tx("2026-11-05", "Salário", 350000, "SALARIO EMPRESA", "income"),
  tx("2026-11-03", "Moradia", 6000, "VIVO CELULAR"), // = recorrente "Celular" (paid)
  tx("2026-11-02", "Delivery", 5000, "IFD*IFOOD"),
  tx("2026-11-06", "Delivery", 5000, "IFD*IFOOD"),
  tx("2026-11-09", "Delivery", 5000, "IFD*IFOOD"),
  tx("2026-11-04", "Restaurantes", 3000, "LANCHE DA ESQUINA"),
  tx("2026-11-08", "Restaurantes", 3000, "PASTELARIA CENTRAL"),
  tx("2026-11-07", "Jogos", 18000, "STEAMGAMES.COM"),
  tx("2026-11-06", "Mercado", 25000, "ASSAI ATACADISTA"),
  tx("2026-11-09", "Transporte", 8000, "UBER *TRIP"),
  tx("2026-11-09", "Transferências", 50000, "PAGAMENTO FATURA"), // não é gasto
  tx("2026-10-31", "Delivery", 99999, "IFOOD OUTUBRO"), // fora do mês: ignorado
];

const VIAGEM: Goal = { id: "g1", name: "Viagem de férias", target_cents: 120000, saved_cents: 0, target_date: "2027-02-10" };

function scenario(over: Partial<PlannerInput> = {}): PlannerInput {
  return {
    today: "2026-11-10",
    monthlyIncomeCents: 350000,
    recurring: RECURRING,
    currentMonthTxs: CURRENT,
    history: HISTORY,
    goals: [VIAGEM],
    ...over,
  };
}

describe("helpers de data", () => {
  it("daysInMonth", () => {
    expect(daysInMonth("2026-11-10")).toBe(30);
    expect(daysInMonth("2026-02")).toBe(28);
    expect(daysInMonth("2028-02-01")).toBe(29);
    expect(daysInMonth("2026-12-31")).toBe(31);
  });

  it("remainingDays inclui hoje", () => {
    expect(remainingDays("2026-11-10")).toBe(21);
    expect(remainingDays("2026-11-30")).toBe(1);
    expect(remainingDays("2026-11-01")).toBe(30);
  });

  it("monthsBetween conta meses completos", () => {
    expect(monthsBetween("2026-11-26", "2027-02-26")).toBe(3);
    expect(monthsBetween("2026-11-26", "2027-02-25")).toBe(2);
    expect(monthsBetween("2026-01-31", "2026-02-28")).toBe(1);
    expect(monthsBetween("2026-11-10", "2026-11-30")).toBe(0);
    expect(monthsBetween("2026-11-10", "2026-10-01")).toBe(-1);
    expect(monthsBetween("2026-11-10", "2026-08-10")).toBe(-3);
  });

  it("addMonths limita ao fim do mês", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-11-10", 4)).toBe("2027-03-10");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });

  it("todayInAppTimezone usa o fuso do app (padrão America/Sao_Paulo, UTC−3)", () => {
    expect(todayInAppTimezone(new Date("2026-11-27T02:30:00Z"))).toBe("2026-11-26");
    expect(todayInAppTimezone(new Date("2026-11-27T03:30:00Z"))).toBe("2026-11-27");
  });

  it("rejeita data inválida", () => {
    expect(() => buildMonthPlan(scenario({ today: "26/11/2026" }))).toThrow(/Data inválida/);
  });
});

describe("buildMonthPlan — cenário Viagem de férias", () => {
  const plan = buildMonthPlan(scenario());

  it("calcula datas do mês e histórico", () => {
    expect(plan.month).toBe("2026-11");
    expect(plan.daysInMonth).toBe(30);
    expect(plan.remainingDays).toBe(21);
    expect(plan.historyMonths).toBe(3);
  });

  it("previsão: renda, fixos e variáveis sem contar a conta paga duas vezes", () => {
    const f = plan.forecast;
    expect(f.incomeCents).toBe(350000);
    expect(f.incomeSource).toBe("renda cadastrada");
    expect(f.salaryReceivedCents).toBe(350000);
    expect(f.fixedCents).toBe(40000);
    expect(f.fixedPaidCents).toBe(6000);
    expect(f.fixedUnpaidCents).toBe(34000);
    // 150 delivery + 60 lanches + 180 jogos + 250 mercado + 80 uber (celular pago fica nos fixos)
    expect(f.variableSpentCents).toBe(72000);
    expect(f.byCategory.find((c) => c.category === "Moradia")).toBeUndefined();
    expect(f.byCategory.find((c) => c.category === "Educação")).toBeUndefined();
    expect(f.variableProjectedTotalCents).toBe(f.variableSpentCents + f.variableProjectedRestCents);
    expect(f.projectedBalanceCents).toBe(f.incomeCents - f.fixedCents - f.variableProjectedTotalCents);
  });

  it("projeção mistura histórico e ritmo (w = dia/diasDoMês)", () => {
    const delivery = plan.forecast.byCategory.find((c) => c.category === "Delivery")!;
    expect(delivery.historyAvgCents).toBe(60000);
    expect(delivery.spentCents).toBe(15000);
    // (2/3)·600 + (1/3)·(150/10·30) = 400 + 150 = 550
    expect(delivery.projectedTotalCents).toBe(55000);
    const jogos = plan.forecast.byCategory.find((c) => c.category === "Jogos")!;
    // (2/3)·250 + (1/3)·540 = 346,67
    expect(jogos.projectedTotalCents).toBe(34667);
  });

  it("status amarelo: sobra, mas não o suficiente para a meta", () => {
    expect(plan.forecast.goalNeedCents).toBe(40000);
    expect(plan.forecast.projectedBalanceCents).toBeGreaterThanOrEqual(0);
    expect(plan.forecast.projectedBalanceCents).toBeLessThan(40000);
    expect(plan.forecast.status).toBe("amarelo");
  });

  it("limite diário = (renda − fixos − gasto − meta) / dias restantes", () => {
    expect(plan.variableAvailableCents).toBe(350000 - 40000 - 72000 - 40000);
    expect(plan.dailyAllowanceCents).toBe(Math.floor(198000 / 21));
  });

  it("meta: 3 meses, R$ 400/mês e mensagem em pt-BR", () => {
    const g = plan.goals[0];
    expect(g.monthsLeft).toBe(3);
    expect(g.remainingCents).toBe(120000);
    expect(g.monthlyNeededCents).toBe(40000);
    expect(g.completed).toBe(false);
    expect(g.overdue).toBe(false);
    expect(g.onTrack).toBe(false); // saldo projetado < R$ 400
    expect(g.suggestedTargetDate).toBeNull();
    expect(g.message).toMatch(/Viagem de férias faltam R\$\s1\.200 em 3 meses: guarde R\$\s400\/mês/);
  });

  it("orçamento sugerido fecha com margem de segurança de 5%", () => {
    const b = plan.budgetCheck;
    expect(b.safetyMarginCents).toBe(17500);
    expect(b.baselineVariableCents).toBe(310000);
    expect(b.gapCents).toBe(57500);
    expect(b.feasible).toBe(true);
    const sumLimits = plan.suggestedBudgets.reduce((s, x) => s + x.limitCents, 0);
    expect(350000 - 40000 - sumLimits - 40000).toBeGreaterThanOrEqual(17500);
    expect(b.freeCashAfterCents).toBe(350000 - 40000 - sumLimits - 40000);
  });

  it("corta desejos primeiro e quase não mexe em essenciais", () => {
    const by = (c: string) => plan.suggestedBudgets.find((x) => x.category === c)!;
    expect(by("Jogos").limitCents).toBe(0);
    expect(by("Delivery").limitCents).toBeLessThan(60000);
    expect(by("Restaurantes").limitCents).toBeLessThan(45000);
    for (const c of ["Mercado", "Saúde", "Transporte"]) {
      expect(by(c).cutCents).toBe(0);
      expect(by(c).essential).toBe(true);
    }
    for (const x of plan.suggestedBudgets) expect(x.limitCents).toBeLessThanOrEqual(x.baselineCents);
  });

  it("ações concretas de corte cobrem os R$ 400/mês da meta", () => {
    const cuts = plan.actions.filter((a) => a.id.startsWith("cut-"));
    const total = cuts.reduce((s, a) => s + a.monthlySavingCents, 0);
    expect(total).toBeGreaterThanOrEqual(40000);
    expect(total).toBeGreaterThanOrEqual(plan.budgetCheck.gapCents);

    const jogos = cuts.find((a) => a.id === "cut-jogos")!;
    expect(jogos.title).toMatch(/Jogos: pausar compras até concluir Viagem de férias → \+R\$\s250\/mês/);
    expect(jogos.detail).toMatch(/R\$\s180 em jogos este mês/);

    const delivery = cuts.find((a) => a.id === "cut-delivery")!;
    expect(delivery.title).toMatch(/Delivery: você gasta em média R\$\s600\/mês\. Limite de R\$\s\d+ → economiza R\$\s\d+\/mês/);
    expect(delivery.category).toBe("Delivery");
    expect(cuts.find((a) => a.id === "cut-restaurantes")!.title).toMatch(/^Lanches e restaurantes:/);
    expect(cuts.find((a) => a.id === "cut-assinaturas")?.detail).toMatch(/NETFLIX\.COM/);

    // ordenadas por economia dentro da prioridade
    for (let i = 1; i < cuts.length; i++) {
      expect(cuts[i - 1].monthlySavingCents).toBeGreaterThanOrEqual(cuts[i].monthlySavingCents);
    }
  });

  it("inclui 'pague-se primeiro' e dicas de comportamento", () => {
    const ids = plan.actions.map((a) => a.id);
    expect(ids).toContain("pague-se-primeiro");
    expect(ids).toEqual(expect.arrayContaining(["tip-lista-compras", "tip-levar-lanche", "tip-72h-jogos", "tip-wishlist-steam"]));
    expect(ids).not.toContain("meta-inviavel");
    // prioridades em ordem não decrescente
    for (let i = 1; i < plan.actions.length; i++) {
      expect(plan.actions[i - 1].priority).toBeLessThanOrEqual(plan.actions[i].priority);
    }
    for (const a of plan.actions) {
      expect(Number.isInteger(a.monthlySavingCents)).toBe(true);
      expect(a.monthlySavingCents).toBeGreaterThanOrEqual(0);
    }
  });

  it("é determinístico", () => {
    expect(buildMonthPlan(scenario())).toEqual(plan);
  });
});

describe("buildMonthPlan — casos de borda", () => {
  it("conta recorrente paga não é contada duas vezes", () => {
    const paid = buildMonthPlan(scenario());
    const unpaidNoTx = buildMonthPlan(
      scenario({
        recurring: RECURRING.map((r) => (r.id === "r1" ? { ...r, paid: false } : r)),
        currentMonthTxs: CURRENT.filter((t) => t.description !== "VIVO CELULAR"),
      }),
    );
    expect(paid.forecast.fixedCents).toBe(unpaidNoTx.forecast.fixedCents);
    expect(paid.forecast.variableSpentCents).toBe(unpaidNoTx.forecast.variableSpentCents);
    expect(paid.forecast.projectedBalanceCents).toBe(unpaidNoTx.forecast.projectedBalanceCents);
    expect(paid.dailyAllowanceCents).toBe(unpaidNoTx.dailyAllowanceCents);
    expect(unpaidNoTx.forecast.fixedUnpaidCents).toBe(40000);
  });

  it("conta paga por valor maior que o cadastrado: só a diferença vira variável", () => {
    const plan = buildMonthPlan(
      scenario({ currentMonthTxs: CURRENT.map((t) => (t.description === "VIVO CELULAR" ? { ...t, amount_cents: 6500 } : t)) }),
    );
    expect(plan.forecast.byCategory.find((c) => c.category === "Moradia")?.spentCents).toBe(500);
  });

  it("sem histórico: usa só o ritmo do mês e avisa", () => {
    const plan = buildMonthPlan(scenario({ history: [] }));
    expect(plan.historyMonths).toBe(0);
    expect(plan.warnings.join(" ")).toMatch(/Sem histórico/);
    const delivery = plan.forecast.byCategory.find((c) => c.category === "Delivery")!;
    expect(delivery.historyAvgCents).toBe(0);
    expect(delivery.projectedTotalCents).toBe(45000); // 150 em 10 dias → 450 no mês
    // base dos orçamentos = projeção do mês
    expect(plan.suggestedBudgets.find((b) => b.category === "Delivery")!.baselineCents).toBe(45000);
  });

  it("sem histórico e início do mês: ritmo usa no mínimo 7 dias", () => {
    const plan = buildMonthPlan(
      scenario({ today: "2026-11-01", history: [], currentMonthTxs: [tx("2026-11-01", "Mercado", 20000)] }),
    );
    const m = plan.forecast.byCategory.find((c) => c.category === "Mercado")!;
    expect(m.projectedTotalCents).toBe(Math.round((20000 / 7) * 30));
  });

  it("sem metas: verde se sobra, sem 'pague-se primeiro' e sem cortes obrigatórios", () => {
    // Com R$ 3.500 e R$ 3.100 de variáveis, só a margem de 5% já exige R$ 175 de corte.
    const tight = buildMonthPlan(scenario({ goals: [] }));
    expect(tight.budgetCheck.gapCents).toBe(17500);
    expect(tight.budgetCheck.feasible).toBe(true);

    const plan = buildMonthPlan(scenario({ goals: [], monthlyIncomeCents: 400000 }));
    expect(plan.forecast.incomeCents).toBe(400000);
    expect(plan.goals).toEqual([]);
    expect(plan.forecast.goalNeedCents).toBe(0);
    expect(plan.forecast.status).toBe("verde");
    expect(plan.budgetCheck.gapCents).toBe(0);
    expect(plan.budgetCheck.feasible).toBe(true);
    const ids = plan.actions.map((a) => a.id);
    expect(ids).not.toContain("pague-se-primeiro");
    expect(ids.some((id) => id.startsWith("cut-"))).toBe(false);
    // sugestões opcionais para acelerar (desejos ≥ 5% da renda)
    expect(ids).toContain("opcional-delivery");
    expect(plan.actions.find((a) => a.id === "opcional-delivery")!.priority).toBe(4);
  });

  it("sem renda: pede cadastro, limite diário 0 e status vermelho", () => {
    const plan = buildMonthPlan(
      scenario({ monthlyIncomeCents: 0, currentMonthTxs: CURRENT.filter((t) => t.kind !== "income") }),
    );
    expect(plan.forecast.incomeCents).toBe(0);
    expect(plan.forecast.incomeSource).toBe("nenhuma");
    expect(plan.forecast.status).toBe("vermelho");
    expect(plan.dailyAllowanceCents).toBe(0);
    expect(plan.actions[0].id).toBe("cadastrar-renda");
    expect(plan.actions.some((a) => a.id.startsWith("cut-") || a.id === "meta-inviavel")).toBe(false);
    expect(plan.warnings.join(" ")).toMatch(/Renda não informada/);
  });

  it("renda cadastrada quando o salário ainda não entrou; adiantamento não reduz a renda", () => {
    const before = buildMonthPlan(scenario({ currentMonthTxs: CURRENT.filter((t) => t.kind !== "income") }));
    expect(before.forecast.incomeCents).toBe(350000);
    expect(before.forecast.incomeSource).toBe("renda cadastrada");

    const adiant = buildMonthPlan(
      scenario({
        currentMonthTxs: [
          ...CURRENT.filter((t) => t.kind !== "income"),
          tx("2026-11-05", "Salário", 140000, "ADIANTAMENTO SALARIAL", "income"),
          tx("2026-11-08", "Outros", 30000, "PIX FREELA", "income"),
        ],
      }),
    );
    // Renda cadastrada é a base; o Pix de freela é "outra entrada", não renda do plano.
    expect(adiant.forecast.incomeCents).toBe(350000);
    expect(adiant.forecast.otherInflowCents).toBe(30000);
    expect(adiant.forecast.salaryReceivedCents).toBe(140000);

    const noDeclared = buildMonthPlan(
      scenario({ monthlyIncomeCents: 0, currentMonthTxs: [...CURRENT, tx("2026-11-08", "Outros", 30000, "PIX AMIGO", "income")] }),
    );
    expect(noDeclared.forecast.incomeCents).toBe(350000);
    expect(noDeclared.forecast.incomeSource).toBe("transações");
  });

  it("já estourado: vermelho, limite diário 0 e limite do usuário estourado", () => {
    const plan = buildMonthPlan(
      scenario({
        today: "2026-11-20",
        budgets: { Delivery: 20000, Mercado: 70000 },
        currentMonthTxs: [
          ...CURRENT,
          tx("2026-11-15", "Delivery", 45000, "IFD*IFOOD"),
          tx("2026-11-16", "Compras", 150000, "SHOPEE"),
          tx("2026-11-18", "Lazer", 60000, "VIAGEM"),
        ],
      }),
    );
    expect(plan.forecast.status).toBe("vermelho");
    expect(plan.forecast.projectedBalanceCents).toBeLessThan(0);
    expect(plan.dailyAllowanceCents).toBe(0);
    expect(plan.variableAvailableCents).toBeLessThan(0);
    expect(plan.warnings.join(" ")).toMatch(/Sem espaço para gastos variáveis/);
    const ids = plan.actions.map((a) => a.id);
    expect(ids).toContain("mes-no-vermelho");
    expect(ids).toContain("limite-estourado-delivery");
    expect(plan.actions.find((a) => a.id === "limite-estourado-delivery")!.priority).toBe(1);
    expect(plan.forecast.byCategory.find((c) => c.category === "Delivery")!.userLimitCents).toBe(20000);
    expect(plan.suggestedBudgets.find((b) => b.category === "Mercado")!.userLimitCents).toBe(70000);
    expect(plan.goals[0].onTrack).toBe(false);
  });

  it("limite do usuário em risco pelo ritmo (ainda não estourado)", () => {
    const plan = buildMonthPlan(scenario({ budgets: { Mercado: 30000 } }));
    const a = plan.actions.find((x) => x.id === "limite-em-risco-mercado")!;
    expect(a.priority).toBe(2);
    expect(a.detail).toMatch(/21 dias/);
  });

  it("meta com prazo no passado: vencida, 1 mês e mensagem", () => {
    const plan = buildMonthPlan(
      scenario({ goals: [{ id: "g0", name: "Fone", target_cents: 100000, saved_cents: 20000, target_date: "2026-10-01" }] }),
    );
    const g = plan.goals[0];
    expect(g.overdue).toBe(true);
    expect(g.monthsLeft).toBe(1);
    expect(g.monthlyNeededCents).toBe(80000);
    expect(g.onTrack).toBe(false);
    expect(g.message).toMatch(/já passou/);
    expect(plan.actions.find((a) => a.id === "meta-vencida-g0")!.priority).toBe(1);
  });

  it("meta concluída não pede aporte", () => {
    const plan = buildMonthPlan(scenario({ goals: [{ ...VIAGEM, saved_cents: 130000 }] }));
    expect(plan.goals[0].completed).toBe(true);
    expect(plan.goals[0].onTrack).toBe(true);
    expect(plan.goals[0].monthlyNeededCents).toBe(0);
    expect(plan.forecast.goalNeedCents).toBe(0);
    expect(plan.goals[0].message).toMatch(/atingida/);
  });

  it("aporte arredonda para cima em R$ 1 sem passar do que falta", () => {
    const plan = buildMonthPlan(scenario({ goals: [{ ...VIAGEM, target_cents: 100001 }] }));
    expect(plan.goals[0].monthlyNeededCents).toBe(33400);
    const one = buildMonthPlan(scenario({ goals: [{ ...VIAGEM, target_cents: 12345, target_date: "2026-11-30" }] }));
    expect(one.goals[0].monthsLeft).toBe(1);
    expect(one.goals[0].monthlyNeededCents).toBe(12345);
  });

  it("inviável mesmo com cortes máximos: sugere nova data e renda extra", () => {
    const plan = buildMonthPlan(scenario({ monthlyIncomeCents: 260000, currentMonthTxs: CURRENT.filter((t) => t.kind !== "income") }));
    expect(plan.budgetCheck.feasible).toBe(false);
    expect(plan.budgetCheck.goalCapacityCents).toBeGreaterThan(0);
    expect(plan.budgetCheck.goalCapacityCents).toBeLessThan(40000);
    // todas as categorias no corte máximo
    const by = (c: string) => plan.suggestedBudgets.find((x) => x.category === c)!;
    expect(by("Jogos").limitCents).toBe(0);
    expect(by("Delivery").limitCents).toBe(24000);
    expect(by("Mercado").limitCents).toBe(58000);
    expect(by("Saúde").cutCents).toBe(0);
    const g = plan.goals[0];
    const months = Math.ceil(120000 / plan.budgetCheck.goalCapacityCents);
    expect(g.suggestedTargetDate).toBe(addMonths("2026-11-10", months));
    expect(g.message).toMatch(/data viável/);
    const a = plan.actions.find((x) => x.id === "meta-inviavel")!;
    expect(a.title).toMatch(/Mesmo com cortes máximos faltam/);
    expect(a.detail).toMatch(/Viagem de férias para \d{2}\/\d{2}\/\d{4}/);
    expect(a.detail).toMatch(/aumentar a renda/);
  });

  it("inviável sem capacidade nenhuma: sem data sugerida", () => {
    const plan = buildMonthPlan(scenario({ monthlyIncomeCents: 200000, currentMonthTxs: CURRENT.filter((t) => t.kind !== "income") }));
    expect(plan.budgetCheck.feasible).toBe(false);
    expect(plan.budgetCheck.goalCapacityCents).toBeLessThanOrEqual(0);
    expect(plan.goals[0].suggestedTargetDate).toBeNull();
    expect(plan.actions.find((x) => x.id === "meta-inviavel")!.detail).toMatch(/não sobra nada/);
  });

  it("posição de caixa: fatura maior que o saldo gera alerta", () => {
    const plan = buildMonthPlan(scenario({ bankBalanceCents: 80000, creditCardOpenCents: 120000 }));
    expect(plan.cash).toEqual({ bankBalanceCents: 80000, creditCardOpenCents: 120000, netCents: -40000, coversUnpaidFixed: false });
    expect(plan.actions.find((a) => a.id === "fatura-maior-que-saldo")!.priority).toBe(1);
    expect(buildMonthPlan(scenario()).cash).toBeUndefined();
  });

  it("boletos variáveis (Moradia sem recorrente) não são extrapolados pelo ritmo", () => {
    const hist = ["2026-08", "2026-09", "2026-10"].map((m) => tx(`${m}-05`, "Moradia", 120000, "ALUGUEL"));
    const plan = buildMonthPlan(
      scenario({ recurring: [], goals: [], history: hist, currentMonthTxs: [tx("2026-11-05", "Moradia", 120000, "ALUGUEL")] }),
    );
    const m = plan.forecast.byCategory.find((c) => c.category === "Moradia")!;
    expect(m.projectedTotalCents).toBe(120000);
    expect(m.projectedRestCents).toBe(0);
  });
});
