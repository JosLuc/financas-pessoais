/**
 * Cenários de dupla contagem (revisão de código): Open Finance x extrato importado, contas recorrentes
 * x pagamentos reais, desmarcar pagamento, meses sem abrir o app e "até o salário".
 * Todos os cenários são de regras puras; o I/O fica em sync.ts e nas server actions.
 */
import { describe, expect, it, vi } from "vitest";
import { planOpenFinanceImport, planPlaceholderReplacements, type PluggyTx, type RecurringPlaceholder } from "./open-finance";
import { buildMonthPlan } from "./planner";
import { assignExistingPayments, deriveMatchHint, paymentWindow, type PaymentCandidateTx } from "./recurring-match";
import { planMaterialize, type RecurringDef } from "./recurring-plan";
import type { ExistingTx } from "./statement/plan";

vi.mock("server-only", () => ({}));

const ptx = (id: string, description: string, amount: number, type: "DEBIT" | "CREDIT", date: string): PluggyTx => ({
  id,
  description,
  amount,
  type,
  date: `${date}T15:00:00.000Z`,
  status: "POSTED",
});

const existing = (p: Partial<ExistingTx> & { id: string }): ExistingTx => ({
  occurred_on: "2026-10-05",
  amount_cents: 1000,
  kind: "expense",
  source: "import",
  direction: "debit",
  description: "x",
  ...p,
});

/* ------------------------------------------------------------------ 1 */

describe("1. Open Finance x extrato importado (OFX/CSV)", () => {
  // Out–Nov importados por OFX enquanto o Open Finance estava fora; o OF volta e traz tudo de novo.
  const imported: ExistingTx[] = [
    existing({ id: "imp-sal-out", occurred_on: "2026-10-05", amount_cents: 500000, kind: "income", direction: "credit", description: "SALARIO EMPRESA" }),
    existing({ id: "imp-sal-nov", occurred_on: "2026-11-05", amount_cents: 500000, kind: "income", direction: "credit", description: "SALARIO EMPRESA" }),
    existing({ id: "imp-merc", occurred_on: "2026-10-12", amount_cents: 23456, description: "SUPERMERCADO" }),
    existing({ id: "imp-pix", occurred_on: "2026-11-02", amount_cents: 15000, kind: "transfer", direction: "credit", description: "PIX RECEBIDO" }),
  ];
  const fromBank = [
    ptx("of-sal-out", "SALARIO EMPRESA", 5000, "CREDIT", "2026-10-05"),
    ptx("of-sal-nov", "SALARIO EMPRESA", 5000, "CREDIT", "2026-11-06"),
    ptx("of-merc", "SUPERMERCADO", 234.56, "DEBIT", "2026-10-13"),
    ptx("of-pix", "PIX RECEBIDO", 150, "CREDIT", "2026-11-02"),
  ];

  it("não reinsere despesas nem créditos (salário) que já vieram do extrato", () => {
    const plan = planOpenFinanceImport(fromBank, imported, new Set());
    expect(plan.rows).toEqual([]);
    expect(plan.skippedDup).toBe(4);
  });

  it("sentido incompatível não casa (débito do banco x crédito importado)", () => {
    const plan = planOpenFinanceImport(
      [ptx("of-debit", "PIX ENVIADO", 150, "DEBIT", "2026-11-02")],
      [existing({ id: "imp-credit", occurred_on: "2026-11-02", amount_cents: 15000, kind: "income", direction: "credit" })],
      new Set(),
    );
    expect(plan.rows.map((r) => r.external_id)).toEqual(["of-debit"]);
  });

  it("1-para-1 também para créditos: dois salários iguais no banco e um importado → entra um", () => {
    const plan = planOpenFinanceImport(
      [ptx("a", "SALARIO", 5000, "CREDIT", "2026-11-05"), ptx("b", "SALARIO", 5000, "CREDIT", "2026-11-05")],
      [imported[1]],
      new Set(),
    );
    expect(plan.skippedDup).toBe(1);
    expect(plan.rows.map((r) => r.external_id)).toEqual(["b"]);
  });

  it("usa a mesma janela (±3 dias) e tolerância (±1 centavo) da regra entre fontes", () => {
    const plan = planOpenFinanceImport(
      [ptx("near", "X", 10.01, "DEBIT", "2026-10-08"), ptx("far", "X", 10, "DEBIT", "2026-10-09")],
      [existing({ id: "e1" }), existing({ id: "e2" })],
      new Set(),
    );
    expect(plan.rows.map((r) => r.external_id)).toEqual(["far"]); // 4 dias: fora da janela
  });
});

/* ------------------------------------------------------------------ 2a */

describe("2a. antes de criar o lançamento recorrente, vincula um pagamento existente", () => {
  const due = "2026-11-10";
  const planned = [{ recurring_id: "luz", month: "2026-11-01", amount_cents: 12500, occurred_on: due }];
  const t = (p: Partial<PaymentCandidateTx> & { id: string }): PaymentCandidateTx => ({
    occurred_on: "2026-11-08",
    amount_cents: 12500,
    kind: "expense",
    description: "QUALQUER",
    direction: "debit",
    ...p,
  });

  it("janela: do início do mês (ou vencimento − 10) até vencimento + 5", () => {
    expect(paymentWindow("2026-11-10")).toEqual({ from: "2026-11-01", to: "2026-11-15" });
    expect(paymentWindow("2026-11-25")).toEqual({ from: "2026-11-15", to: "2026-11-30" });
  });

  it("casa com despesa de qualquer fonte e categoria, dentro da tolerância (máx(10%, R$ 5))", () => {
    const out = assignExistingPayments({ planned, transactions: [t({ id: "of", amount_cents: 13700 })] });
    expect(out.links).toEqual([{ recurring_id: "luz", month: "2026-11-01", transaction_id: "of" }]);
    expect(out.create).toEqual([]);
  });

  it("prefere o valor mais próximo e depois a data mais próxima; ignora vinculadas, fora da janela e créditos", () => {
    const out = assignExistingPayments({
      planned,
      transactions: [
        t({ id: "linked", amount_cents: 12500 }),
        t({ id: "late", amount_cents: 12500, occurred_on: "2026-11-16" }),
        t({ id: "prev-month", amount_cents: 12500, occurred_on: "2026-10-31" }),
        t({ id: "credit", amount_cents: 12500, direction: "credit", kind: "income" }),
        t({ id: "far-date", amount_cents: 12600, occurred_on: "2026-11-02" }),
        t({ id: "best", amount_cents: 12600, occurred_on: "2026-11-09" }),
        t({ id: "too-different", amount_cents: 14000 }),
      ],
      linkedTransactionIds: new Set(["linked"]),
    });
    expect(out.links.map((l) => l.transaction_id)).toEqual(["best"]);
  });

  it("nada compatível → cria o lançamento; 1-para-1 entre contas", () => {
    const two = [...planned, { recurring_id: "agua", month: "2026-11-01", amount_cents: 12000, occurred_on: due }];
    const out = assignExistingPayments({ planned: two, transactions: [t({ id: "only", amount_cents: 12400 })] });
    expect(out.links).toEqual([{ recurring_id: "luz", month: "2026-11-01", transaction_id: "only" }]);
    expect(out.create.map((c) => c.recurring_id)).toEqual(["agua"]);
  });
});

/* ------------------------------------------------------------------ 2b */

describe("2b. débito do banco/extrato que casa com o lançamento recorrente o substitui", () => {
  const ph = (p: Partial<RecurringPlaceholder> & { id: string }): RecurringPlaceholder => ({
    occurred_on: "2026-11-10",
    amount_cents: 12500,
    match_hint: null,
    ...p,
  });
  const bank = (id: string, amount_cents: number, occurred_on = "2026-11-12", description = "DEB AUT ENERGIA") => ({
    id,
    occurred_on,
    amount_cents,
    description,
  });

  it("valor real diferente (até máx(10%, R$ 5)) e sem match_hint: substitui (não só ±2%)", () => {
    expect(planPlaceholderReplacements([ph({ id: "rec" })], [bank("of", 13250)])).toEqual([
      { placeholder_id: "rec", transaction_id: "of" },
    ]);
  });

  it("janela: vencimento − 10 (sem sair do mês) até vencimento + 5", () => {
    expect(planPlaceholderReplacements([ph({ id: "rec" })], [bank("of", 12500, "2026-11-16")])).toEqual([]);
    expect(planPlaceholderReplacements([ph({ id: "rec" })], [bank("of", 12500, "2026-10-31")])).toEqual([]);
    expect(planPlaceholderReplacements([ph({ id: "rec", occurred_on: "2026-11-25" })], [bank("of", 12500, "2026-11-15")])).toHaveLength(1);
  });

  it("valor exato a até 3 dias também substitui, mesmo antes do início do mês (regra entre fontes)", () => {
    expect(planPlaceholderReplacements([ph({ id: "rec", occurred_on: "2026-11-02" })], [bank("of", 12500, "2026-10-31")])).toEqual([
      { placeholder_id: "rec", transaction_id: "of" },
    ]);
    expect(planPlaceholderReplacements([ph({ id: "rec", occurred_on: "2026-11-02" })], [bank("of", 12600, "2026-10-31")])).toEqual([]);
  });

  it("com match_hint exige o texto; 1-para-1 e já vinculadas ficam de fora", () => {
    expect(planPlaceholderReplacements([ph({ id: "rec", match_hint: "energia" })], [bank("x", 12500, "2026-11-12", "MERCADO")])).toEqual([]);
    const pairs = planPlaceholderReplacements(
      [ph({ id: "r1", match_hint: "energia" }), ph({ id: "r2", amount_cents: 9000 })],
      [bank("a", 12500), bank("b", 12400), bank("linked", 9000)],
      new Set(["linked"]),
    );
    expect(pairs).toEqual([{ placeholder_id: "r1", transaction_id: "a" }]);
  });

  it("cenário completo: o débito do banco entra e o recorrente sai — a despesa conta uma vez", () => {
    const plan = planOpenFinanceImport([ptx("of-luz", "DEB AUT ENERGIA", 132.5, "DEBIT", "2026-11-12")], [], new Set());
    expect(plan.rows.map((r) => r.external_id)).toEqual(["of-luz"]);
    const pairs = planPlaceholderReplacements([ph({ id: "rec-luz" })], [{ ...plan.rows[0], id: "new-id" }]);
    expect(pairs).toEqual([{ placeholder_id: "rec-luz", transaction_id: "new-id" }]);
  });
});

/* ------------------------------------------------------------------ 2c */

describe("2c. match_hint derivado da descrição", () => {
  // O hint é comparado como trecho contínuo da descrição do banco: uma palavra significativa casa mais.
  it("normaliza e usa a 1ª palavra significativa (sem palavras vazias, números ou genéricas), até 60 caracteres", () => {
    expect(deriveMatchHint("Curso de Inglês")).toBe("curso");
    expect(deriveMatchHint("  NETFLIX.COM  ")).toBe("netflix");
    expect(deriveMatchHint("Parcela 3 do notebook Dell")).toBe("notebook");
    expect(deriveMatchHint("Mensalidade Escola Ábaco")).toBe("escola");
    expect(deriveMatchHint("de da do 12")).toBeNull();
    expect(deriveMatchHint("a".repeat(100))?.length).toBeLessThanOrEqual(60);
  });
});

/* ------------------------------------------------------------------ 3 e 4 */

describe("3/4. materialização: meses dispensados e meses sem abrir o app", () => {
  const conta: RecurringDef = {
    id: "r1",
    name: "Aluguel",
    amount_cents: 100000,
    category: "Moradia",
    due_day: 10,
    auto_create: true,
    on_card: false,
    start_month: "2026-07-01",
    end_month: null,
    installments_total: null,
  };

  it("cria também os meses anteriores vencidos (até 3 meses), idempotente por rec:<id>:<YYYY-MM>", () => {
    const out = planMaterialize({ today: "2026-11-05", recurring: [conta], paidIds: new Set(), monthsBack: 3 });
    expect(out.map((o) => [o.month, o.occurred_on, o.external_id])).toEqual([
      ["2026-08-01", "2026-08-10", "rec:r1:2026-08"],
      ["2026-09-01", "2026-09-10", "rec:r1:2026-09"],
      ["2026-10-01", "2026-10-10", "rec:r1:2026-10"],
    ]); // novembro ainda não venceu
  });

  it("respeita início da vigência e meses já pagos ou dispensados (desmarcados pelo usuário)", () => {
    const out = planMaterialize({
      today: "2026-11-20",
      recurring: [{ ...conta, start_month: "2026-09-01" }],
      paidIds: new Set(),
      paidKeys: new Set(["r1:2026-10"]), // pagamento desmarcado em outubro (dismissed) conta como resolvido
      monthsBack: 3,
    });
    expect(out.map((o) => o.month)).toEqual(["2026-09-01", "2026-11-01"]);
  });
});

/* ------------------------------------------------------------------ 5 */

describe("5. até o salário: contas do mês que vem usam a vigência do mês que vem", () => {
  it("parcelada que termina este mês não conta; conta que começa mês que vem conta", () => {
    const plan = buildMonthPlan({
      today: "2026-11-26",
      monthlyIncomeCents: 400000,
      currentMonthTxs: [],
      recurring: [
        { id: "ultima-parcela", name: "Notebook 10/10", amount_cents: 30000, category: "Compras", due_day: 2, paid: true },
      ],
      recurringNextMonth: [{ id: "academia", name: "Academia", amount_cents: 9000, category: "Saúde", due_day: 1, paid: false }],
      bankBalanceCents: 200000,
      nextPayday: { date: "2026-12-05", amountCents: 400000 },
    });
    expect(plan.unpaidFixedBeforePaydayCents).toBe(9000);
  });
});

/* ------------------------------------------------------------------ 6 */

describe("6. recategorizeImported conta as linhas realmente alteradas", () => {
  it("usa o retorno do UPDATE (linha travada no meio do caminho não conta)", async () => {
    const { recategorizeImported } = await import("./sync");
    const rows = [
      { id: "1", description: "UBER *TRIP", kind: "expense", category: "Outros", direction: "debit", account_external_id: null },
      { id: "2", description: "UBER *TRIP", kind: "expense", category: "Outros", direction: "debit", account_external_id: null },
    ];
    const fake = fakeSupabase((table, op) => {
      if (table === "bank_accounts") return { data: [], error: null };
      if (op === "select") return { data: rows, error: null };
      return { data: [{ id: "1" }], error: null }; // só uma linha casou (a outra foi travada pelo usuário)
    });
    expect(await recategorizeImported(fake as never, [])).toBe(1);
  });
});

/** Client mínimo: encadeia qualquer filtro e resolve com `handler(tabela, operação)`; select paginado devolve só a 1ª página. */
function fakeSupabase(handler: (table: string, op: "select" | "update") => { data: unknown[]; error: null }) {
  return {
    from(table: string) {
      let op: "select" | "update" = "select";
      let rangeStart = 0;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      for (const m of ["select", "in", "eq", "order", "neq", "gte", "lte", "not", "or"]) builder[m] = chain;
      builder.update = () => {
        op = "update";
        return builder;
      };
      builder.range = (a: number) => {
        rangeStart = a;
        return builder;
      };
      builder.then = (resolve: (v: unknown) => void) => {
        const res = handler(table, op);
        resolve(op === "select" && rangeStart > 0 ? { data: [], error: null } : res);
      };
      return builder;
    },
  };
}
