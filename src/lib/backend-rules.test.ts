import { describe, expect, it } from "vitest";
import { computeDataHealth, effectiveBalance, pickAutoPrimary, shouldClearOverride, summarizeBalances } from "./accounts";
import { categorize } from "./categorize";
import { classifyImported, cleanOwnNames, inferDirection, isOwnTransfer, planRecategorize, type StoredTx } from "./classify";
import { incomeForMonth, isIncomeValidInMonth, nextPayday, resolveIncome } from "./income";
import { planOpenFinanceImport, planPlaceholderReplacements, type PluggyTx } from "./open-finance";
import { buildMonthPlan } from "./planner";
import { fetchItemsData, getIdentityName, getItem, isValidItemId, mergeItemIdLists, type FetchImpl } from "./pluggy-api";
import {
  effectiveEndMonth,
  installmentNumber,
  isRecurringValidInMonth,
  planMaterialize,
  recurringDescription,
  type RecurringDef,
} from "./recurring-plan";

// Nomes fictícios: nunca usar o nome real do usuário em código/testes.
const OWNER = "Maria Joaquina de Amaral Pereira Góis";
const OWNER_NAMES = [OWNER];

describe("isOwnTransfer", () => {
  it.each([
    "TED RECEBIDA MARIA JOAQUINA DE AMARAL PEREIRA GOIS",
    "PIX RECEBIDO MARIA JOAQUINA DE AMARAL PER", // truncado no meio do token
    "PIX ENVIADO MARIA JOAQUINA DE AMARAL", // truncado após tokens completos
    "Pix enviado - Maria Joaquina", // acentos/caixa; 2 tokens = 13 letras
    "TRANSFERENCIA RECEBIDA MARIA JOAQUINA DE AMARAL PEREIRA GÓIS",
  ])("reconhece %s", (d) => {
    expect(isOwnTransfer(d, OWNER_NAMES)).toBe(true);
  });

  it.each([
    "PIX RECEBIDO MARIA SILVA", // só o primeiro nome em comum
    "PIX RECEBIDO MARIA JOAO", // tokens diferentes
    "PIX ENVIADO MARIA", // só primeiro nome
    "COMPRA DEBITO MARIA JOAQUINA DE AMARAL", // sem termo de transferência
    "PIX RECEBIDO ANA MARIA JOAQUINA", // começa em outro ponto mas "joaquina" ≠ início do nome
  ])("não reconhece %s", (d) => {
    expect(isOwnTransfer(d, OWNER_NAMES)).toBe(false);
  });

  it("nome curto só casa completo", () => {
    expect(isOwnTransfer("PIX RECEBIDO ANA LIMA", ["Ana Lima"])).toBe(true);
    expect(isOwnTransfer("PIX RECEBIDO ANA LI", ["Ana Lima"])).toBe(false);
  });

  it("ignora nome com um único token e lista vazia", () => {
    expect(isOwnTransfer("PIX RECEBIDO MARIA", ["Maria"])).toBe(false);
    expect(isOwnTransfer("PIX RECEBIDO MARIA JOAQUINA", [])).toBe(false);
  });

  it("cleanOwnNames remove vazios e duplicados (acentos/caixa)", () => {
    expect(cleanOwnNames(["  Maria  Góis ", "MARIA GOIS", "", "Ana X"])).toEqual(["Maria Góis", "Ana X"]);
  });
});

describe("categorize — regras novas e nomes colados (cidade+BR)", () => {
  it.each([
    ["DL *UBERRIDESSAO PAULOBR", "Transporte"],
    ["DL*UBERRIDES", "Transporte"],
    ["PG *EXEMPLO L2L 123 RIDESAO PAULO", "Transporte"],
    ["UBER *TRIP", "Transporte"],
    ["UBER EATS", "Delivery"],
    ["LOJA UBERLANDIABR", "Outros"],
    ["PAGAMENTO DE PIX QR CODE TELEFONICA BRAS", "Moradia"],
    ["PAGAMENTO DE PIX QR CODE ZETAFIBRA PROVEDOR", "Moradia"],
    ["COMPRA DÉBITO PIZZARIA LUA AZUL", "Restaurantes"],
    ["COMPRA DÉBITO BOBS", "Restaurantes"],
    ["MP*BARBEARIAEXEMPLO", "Cuidados pessoais"],
    ["BARBER ZETA", "Cuidados pessoais"],
    ["RIOTGAMEMARINGABR", "Jogos"],
    ["PIX ENVIADO IGREJA BATISTA CENTRAL", "Doações"],
    ["PIX QR CODE PAROQUIA SAO JORGE", "Doações"],
    ["DIZIMO IGREJA", "Doações"],
    ["PAGAMENTO DE BOLETO REALIZE SOCIEDADE DE CREDITO FINANCIAMENTO E INVESTIMENTO", "Dívidas"],
    ["PAGAMENTO EFETUADO|REALIZE CFI", "Dívidas"],
    ["PAGAMENTO EFETUADO|REALIZE", "Dívidas"],
    ["PAGAMENTO DE FATURA FATURA PAGA BANCO EXEMPLO", "Transferências"],
    ["POSTO SHELLCURITIBABR", "Transporte"],
  ])("%s → %s", (d, cat) => {
    expect(categorize(d)).toBe(cat);
  });
});

describe("classifyImported", () => {
  it("transferência própria vira transfer em Transferências (crédito e débito)", () => {
    expect(classifyImported({ description: "TED RECEBIDA MARIA JOAQUINA DE AMARAL", direction: "credit", ownNames: OWNER_NAMES })).toEqual({
      kind: "transfer",
      category: "Transferências",
    });
    expect(classifyImported({ description: "PIX ENVIADO MARIA JOAQUINA DE AMARAL", direction: "debit", ownNames: OWNER_NAMES }).kind).toBe(
      "transfer",
    );
  });

  it("PAGAMENTO COM SALDO no cartão = fatura paga → transfer; na conta corrente não", () => {
    expect(classifyImported({ description: "PAGAMENTO COM SALDO", direction: "credit", accountType: "CREDIT" }).kind).toBe("transfer");
    expect(classifyImported({ description: "PAGAMENTO COM SALDO", direction: "credit", accountType: null }).kind).toBe("transfer");
    expect(classifyImported({ description: "PAGAMENTO COM SALDO", direction: "credit", accountType: "BANK" }).kind).toBe("income");
  });

  it("crédito desconhecido é income em Outros; resgate é transfer", () => {
    expect(classifyImported({ description: "PIX RECEBIDO FULANO", direction: "credit" })).toEqual({ kind: "income", category: "Outros" });
    expect(classifyImported({ description: "RESGATE CDB", direction: "credit" }).kind).toBe("transfer");
    expect(classifyImported({ description: "APLICACAO CDB", direction: "debit" })).toEqual({ kind: "expense", category: "Investimentos" });
  });
});

describe("planRecategorize", () => {
  const row = (over: Partial<StoredTx>): StoredTx => ({
    id: "t",
    description: "X",
    kind: "expense",
    category: "Outros",
    direction: null,
    account_external_id: null,
    ...over,
  });

  it("devolve só o que mudou e infere o sentido de linhas antigas", () => {
    const rows = [
      row({ id: "a", description: "DL*UBERRIDES", kind: "expense", category: "Outros", direction: "debit" }),
      row({ id: "b", description: "TED RECEBIDA MARIA JOAQUINA DE AMARAL", kind: "income", category: "Outros" }),
      row({ id: "c", description: "IFOOD", kind: "expense", category: "Delivery", direction: "debit" }),
      row({ id: "d", description: "PAGAMENTO COM SALDO", kind: "income", category: "Outros", account_external_id: "cc" }),
      row({ id: "e", description: "ALGO SEM PISTA", kind: "transfer", category: "Transferências" }),
    ];
    const ups = planRecategorize(rows, OWNER_NAMES, new Map([["cc", "CREDIT"]]));
    expect(ups).toEqual([
      { id: "a", kind: "expense", category: "Transporte", direction: "debit" },
      { id: "b", kind: "transfer", category: "Transferências", direction: "credit" },
      { id: "d", kind: "transfer", category: "Transferências", direction: "credit" },
    ]);
  });

  it("inferDirection usa kind e, em transfers, a descrição", () => {
    expect(inferDirection({ kind: "transfer", description: "PIX RECEBIDO X", direction: null })).toBe("credit");
    expect(inferDirection({ kind: "transfer", description: "PIX ENVIADO X", direction: null })).toBe("debit");
    expect(inferDirection({ kind: "transfer", description: "MOVIMENTACAO", direction: null })).toBeNull();
    expect(inferDirection({ kind: "transfer", description: "MOVIMENTACAO", direction: "debit" })).toBe("debit");
  });
});

describe("planOpenFinanceImport — titular, cartão e recorrentes", () => {
  const ptx = (id: string, description: string, amount: number, type: "DEBIT" | "CREDIT", over: Partial<PluggyTx> = {}): PluggyTx => ({
    id,
    description,
    amount,
    type,
    date: "2026-11-10T15:00:00.000Z",
    status: "POSTED",
    ...over,
  });

  it("classifica transferências próprias, fatura paga e guarda direção/conta", () => {
    const plan = planOpenFinanceImport(
      [
        ptx("1", "PIX RECEBIDO MARIA JOAQUINA DE AMARAL PEREIRA", 5000, "CREDIT", { accountId: "acc" }),
        ptx("2", "PAGAMENTO COM SALDO", 1200, "CREDIT", { accountId: "cc" }),
        ptx("3", "PIX RECEBIDO AMIGO QUALQUER", 50, "CREDIT", { accountId: "acc" }),
      ],
      [],
      new Set(),
      { ownNames: OWNER_NAMES, accountTypes: new Map([["acc", "BANK"], ["cc", "CREDIT"]]) },
    );
    expect(plan.rows.map((r) => [r.external_id, r.kind, r.category, r.direction, r.account_external_id])).toEqual([
      ["1", "transfer", "Transferências", "credit", "acc"],
      ["2", "transfer", "Transferências", "credit", "cc"],
      ["3", "income", "Outros", "credit", "acc"],
    ]);
  });

  it("débito do banco que paga um lançamento recorrente entra e o substitui (1-para-1)", () => {
    const plan = planOpenFinanceImport(
      [
        ptx("a", "PAGAMENTO BOLETO CURSO X", 299.9, "DEBIT", { date: "2026-11-12T15:00:00.000Z" }),
        ptx("b", "PAGAMENTO BOLETO CURSO X", 299.9, "DEBIT", { date: "2026-11-12T16:00:00.000Z" }),
        ptx("c", "MERCADO", 280, "DEBIT"),
      ],
      [],
      new Set(),
    );
    // Os débitos entram (nenhum é pulado por causa do recorrente)...
    expect(plan.rows.map((r) => r.external_id)).toEqual(["a", "b", "c"]);
    // ...e só UM deles substitui o lançamento recorrente (a despesa conta uma vez).
    const pairs = planPlaceholderReplacements(
      [{ id: "rec-tx", occurred_on: "2026-11-10", amount_cents: 29990, match_hint: null }],
      plan.rows.map((r) => ({ ...r, id: r.external_id })),
    );
    expect(pairs).toEqual([{ placeholder_id: "rec-tx", transaction_id: "a" }]);
  });

  it("com match_hint aceita valor ±10% se o texto bater", () => {
    const pairs = planPlaceholderReplacements(
      [{ id: "r", occurred_on: "2026-11-08", amount_cents: 30000, match_hint: "escola abc" }],
      [
        { id: "a", occurred_on: "2026-11-10", amount_cents: 32000, description: "PIX ENVIADO ESCOLA ABC" },
        { id: "b", occurred_on: "2026-11-10", amount_cents: 30000, description: "PIX ENVIADO OUTRA" },
      ],
    );
    expect(pairs).toEqual([{ placeholder_id: "r", transaction_id: "a" }]);
  });
});

describe("renda cadastrada: vigência, dia de pagamento e regra do plano", () => {
  const salary = { amount_cents: 400000, pay_day: 5, kind: "salario", start_month: null, end_month: null };
  const thirteenth = { amount_cents: 200000, pay_day: 20, kind: "extra", start_month: "2026-12-01", end_month: "2026-12-01" };
  const temp = { amount_cents: 100000, pay_day: null, kind: "extra", start_month: "2026-10-01", end_month: "2026-11-01" };

  it("incomeForMonth respeita início/fim (renda única com start = end)", () => {
    expect(incomeForMonth([salary, thirteenth, temp], "2026-11")).toBe(500000);
    expect(incomeForMonth([salary, thirteenth, temp], "2026-12")).toBe(600000);
    expect(incomeForMonth([salary, thirteenth, temp], "2027-01")).toBe(400000);
    expect(isIncomeValidInMonth({ ...salary, active: false }, "2026-11")).toBe(false);
  });

  it("nextPayday: este mês ou o próximo; só salário/benefício", () => {
    expect(nextPayday([salary, thirteenth], "2026-11-03")).toEqual({ date: "2026-11-05", amountCents: 400000, daysUntil: 2 });
    expect(nextPayday([salary], "2026-11-05")).toEqual({ date: "2026-11-05", amountCents: 400000, daysUntil: 0 });
    expect(nextPayday([salary], "2026-11-26")).toEqual({ date: "2026-12-05", amountCents: 400000, daysUntil: 9 });
    expect(nextPayday([{ ...salary, pay_day: 31 }], "2026-11-26")?.date).toBe("2026-11-30");
    expect(nextPayday([thirteenth], "2026-11-26")).toBeNull();
  });

  it("resolveIncome: cadastrada > salário lançado; outras entradas separadas", () => {
    const txs = [
      { occurred_on: "2026-11-05", description: "SALARIO", amount_cents: 390000, kind: "income" as const, category: "Salário" },
      { occurred_on: "2026-11-06", description: "PIX AMIGO", amount_cents: 5000, kind: "income" as const, category: "Outros" },
    ];
    expect(resolveIncome(txs, 400000)).toEqual({
      incomeCents: 400000,
      incomeSource: "renda cadastrada",
      salaryReceivedCents: 390000,
      otherInflowCents: 5000,
    });
    expect(resolveIncome(txs, 0).incomeCents).toBe(390000);
  });

  it("planner: limite diário até o salário com o saldo em conta", () => {
    const plan = buildMonthPlan({
      today: "2026-11-26",
      monthlyIncomeCents: 400000,
      currentMonthTxs: [],
      recurring: [
        { id: "a", name: "Internet", amount_cents: 10000, category: "Moradia", due_day: 28, paid: false },
        { id: "b", name: "Streaming", amount_cents: 5000, category: "Assinaturas", due_day: 27, paid: false, on_card: true },
        { id: "c", name: "Aluguel", amount_cents: 100000, category: "Moradia", due_day: 2, paid: false },
        { id: "d", name: "Luz", amount_cents: 20000, category: "Moradia", due_day: 10, paid: true },
      ],
      bankBalanceCents: 200000,
      nextPayday: { date: "2026-12-05", amountCents: 400000 },
    });
    expect(plan.nextPayday).toBe("2026-12-05");
    expect(plan.daysUntilPayday).toBe(9);
    // Este mês: internet (10000) + aluguel ainda não pago (100000); mês que vem antes do dia 5: aluguel (100000).
    expect(plan.unpaidFixedBeforePaydayCents).toBe(210000);
    expect(plan.untilPaydayAllowanceCents).toBe(0);

    const plan2 = buildMonthPlan({
      today: "2026-11-03",
      monthlyIncomeCents: 400000,
      currentMonthTxs: [],
      recurring: [{ id: "a", name: "Internet", amount_cents: 10000, category: "Moradia", due_day: 4, paid: false }],
      bankBalanceCents: 50000,
      nextPayday: { date: "2026-11-05", amountCents: 400000 },
    });
    expect(plan2.untilPaydayAllowanceCents).toBe(20000); // (500 − 100) / 2 dias
    const noBank = buildMonthPlan({ today: "2026-11-03", monthlyIncomeCents: 1, currentMonthTxs: [], nextPayday: { date: "2026-11-05", amountCents: 1 } });
    expect(noBank.untilPaydayAllowanceCents).toBeNull();
    expect(buildMonthPlan({ today: "2026-11-03", monthlyIncomeCents: 1, currentMonthTxs: [] }).nextPayday).toBeNull();
  });

  it("Doações não é cortada pelo planner", () => {
    const tx = (d: string, c: string, v: number) => ({ occurred_on: d, description: c, amount_cents: v, kind: "expense" as const, category: c });
    const plan = buildMonthPlan({
      today: "2026-11-10",
      monthlyIncomeCents: 100000,
      currentMonthTxs: [tx("2026-11-02", "Doações", 30000), tx("2026-11-03", "Delivery", 90000)],
    });
    expect(plan.suggestedBudgets.find((b) => b.category === "Doações")!.cutCents).toBe(0);
  });
});

describe("contas recorrentes / parceladas", () => {
  const curso: RecurringDef = {
    id: "r1",
    name: "Curso de inglês",
    amount_cents: 30000,
    category: "Educação",
    due_day: 10,
    auto_create: true,
    on_card: false,
    start_month: "2026-10-01",
    end_month: null,
    installments_total: 3,
  };

  it("vigência e parcelas", () => {
    expect(effectiveEndMonth(curso)).toBe("2026-12");
    expect(isRecurringValidInMonth(curso, "2026-09")).toBe(false);
    expect(isRecurringValidInMonth(curso, "2026-12")).toBe(true);
    expect(isRecurringValidInMonth(curso, "2027-01")).toBe(false);
    expect(effectiveEndMonth({ ...curso, end_month: "2026-11-01" })).toBe("2026-11");
    expect(installmentNumber(curso, "2026-11")).toBe(2);
    expect(recurringDescription(curso, "2026-11")).toBe("Curso de inglês (parcela 2/3)");
    expect(recurringDescription({ ...curso, installments_total: null }, "2026-11")).toBe("Curso de inglês");
  });

  it("planMaterialize: só vencidas, sem pagamento, auto_create e fora do cartão", () => {
    const list: RecurringDef[] = [
      curso,
      { ...curso, id: "r2", due_day: 20 }, // ainda não venceu
      { ...curso, id: "r3", on_card: true },
      { ...curso, id: "r4", auto_create: false },
      { ...curso, id: "r5" }, // já paga
      { ...curso, id: "r6", due_day: 31, installments_total: null, start_month: "2026-01-01" },
    ];
    const out = planMaterialize({ today: "2026-11-30", recurring: list, paidIds: new Set(["r5"]) });
    expect(out.map((o) => o.recurring_id)).toEqual(["r1", "r2", "r6"]);
    expect(out[0]).toEqual({
      recurring_id: "r1",
      month: "2026-11-01",
      description: "Curso de inglês (parcela 2/3)",
      amount_cents: 30000,
      occurred_on: "2026-11-10",
      kind: "expense",
      category: "Educação",
      source: "recurring",
      external_id: "rec:r1:2026-11",
    });
    expect(out[2].occurred_on).toBe("2026-11-30"); // dia 31 em mês de 30 dias
    expect(planMaterialize({ today: "2026-11-09", recurring: [curso], paidIds: new Set() })).toEqual([]);
  });
});

describe("contas e saldo", () => {
  const accs = [
    { id: "1", type: "BANK" as const, balance_cents: 100000, balance_override_cents: 80000, include_in_balance: true, name: "B" },
    { id: "2", type: "BANK" as const, balance_cents: 50000, include_in_balance: false, name: "A" },
    { id: "3", type: "BANK" as const, balance_cents: -2000, include_in_balance: true, name: "C" },
    { id: "4", type: "CREDIT" as const, balance_cents: 30000, include_in_balance: true },
    { id: "5", type: "CREDIT" as const, balance_cents: -1000, include_in_balance: true },
  ];

  it("saldo = BANK no saldo com override; fatura negativa não abate", () => {
    expect(effectiveBalance(accs[0])).toBe(80000);
    expect(summarizeBalances(accs)).toEqual({ bankBalanceCents: 78000, creditCardOpenCents: 30000 });
    expect(summarizeBalances([])).toEqual({ bankBalanceCents: undefined, creditCardOpenCents: undefined });
  });

  it("override some quando o banco traz dado mais novo", () => {
    const base = { overrideAt: "2026-11-20T10:00:00Z", previousSyncedCents: 100, newSyncedCents: 100 };
    expect(shouldClearOverride({ ...base, itemUpdatedAt: "2026-11-21T00:00:00Z" })).toBe(true);
    expect(shouldClearOverride({ ...base, itemUpdatedAt: "2026-11-19T00:00:00Z" })).toBe(false);
    expect(shouldClearOverride({ ...base, itemUpdatedAt: null })).toBe(false);
    expect(shouldClearOverride({ ...base, itemUpdatedAt: null, newSyncedCents: 200 })).toBe(true);
    expect(shouldClearOverride({ ...base, overrideAt: null, itemUpdatedAt: "2026-11-21T00:00:00Z" })).toBe(false);
  });

  it("conta principal automática: 1ª BANK por nome, só se nenhuma for principal", () => {
    expect(pickAutoPrimary(accs)).toBe("2");
    expect(pickAutoPrimary([{ ...accs[0], is_primary: true }, accs[1]])).toBeNull();
    expect(pickAutoPrimary([accs[3]])).toBeNull();
  });

  it("dataHealth: desatualizado, erros e conexões", () => {
    const now = new Date("2026-11-26T12:00:00Z");
    const item = (over: object) => ({
      id: "i",
      item_id: "x",
      label: "Banco X",
      institution: null,
      status: "UPDATED",
      execution_status: "SUCCESS",
      last_updated_at: "2026-11-26T00:00:00Z",
      consent_expires_at: null,
      last_error: null,
      checked_at: null,
      ...over,
    });
    const ok = computeDataHealth([item({})], now);
    expect(ok).toMatchObject({ stale: false, errors: [], connectionsUsed: 1, connectionsLimit: 5 });
    const bad = computeDataHealth(
      [item({ last_updated_at: "2026-11-20T00:00:00Z", status: "LOGIN_ERROR" }), item({ last_updated_at: null, last_error: "falhou", consent_expires_at: "2026-11-01T00:00:00Z" })],
      now,
    );
    expect(bad.stale).toBe(true);
    expect(bad.errors).toHaveLength(3);
    expect(computeDataHealth([], now).stale).toBe(false);
  });
});

describe("Pluggy items e identidade", () => {
  const ID = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
  const ID2 = "11111111-2222-4333-8444-555555555555";
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("valida e une item ids (UUID, sem duplicatas, case-insensitive)", () => {
    expect(isValidItemId(ID)).toBe(true);
    expect(isValidItemId("item-1")).toBe(false);
    expect(mergeItemIdLists([ID.toUpperCase(), "lixo"], [ID, ID2])).toEqual([ID, ID2]);
  });

  it("getItem lê connector.name, status e datas; getIdentityName lê fullName", async () => {
    const calls: string[] = [];
    const impl: FetchImpl = async (url) => {
      calls.push(url);
      if (url.includes("/items/")) {
        return json({
          id: ID,
          status: "UPDATED",
          executionStatus: "SUCCESS",
          lastUpdatedAt: "2026-11-25T10:00:00.000Z",
          connector: { name: "Banco Exemplo" },
        });
      }
      return json({ fullName: "Fulano  de Tal" });
    };
    const ctx = { fetchImpl: impl, baseUrl: "https://api.test" };
    await expect(getItem(ctx, "k", ID)).resolves.toMatchObject({
      institution: "Banco Exemplo",
      status: "UPDATED",
      lastUpdatedAt: "2026-11-25T10:00:00.000Z",
      consentExpiresAt: null,
      error: null,
    });
    await expect(getIdentityName(ctx, "k", ID)).resolves.toBe("Fulano de Tal");
    expect(calls).toEqual([`https://api.test/items/${ID}`, `https://api.test/identity?itemId=${ID}`]);
  });

  it("fetchItemsData: identidade/item opcionais e um banco com erro não derruba o outro", async () => {
    const impl: FetchImpl = async (url) => {
      if (url.endsWith("/auth")) return json({ apiKey: "k" });
      if (url.includes("/identity")) return json({ message: "not found" }, 404);
      if (url.includes(`/items/${ID2}`)) return json({ message: "forbidden" }, 403);
      if (url.includes("/items/")) return json({ status: "UPDATED", connector: { name: "Banco A" } });
      if (url.includes(`itemId=${ID2}`)) return json({ message: "forbidden" }, 403);
      if (url.includes("/accounts")) return json({ results: [{ id: "acc", type: "BANK", balance: 1 }] });
      return json({ results: [{ id: "t1", description: "X", amount: 1, date: "2026-11-01T00:00:00Z", type: "DEBIT" }], next: null });
    };
    const out = await fetchItemsData({ clientId: "c", clientSecret: "s", itemIds: [ID, ID2], from: "2026-11-01", fetchImpl: impl, baseUrl: "https://api.test" });
    expect(out.accounts.map((a) => [a.id, a.itemId])).toEqual([["acc", ID]]);
    expect(out.transactions[0].accountId).toBe("acc");
    expect(out.identityNames).toEqual([]);
    expect(out.items.find((i) => i.id === ID)?.institution).toBe("Banco A");
    expect(out.items.find((i) => i.id === ID2)?.error).toMatch(/HTTP 403/);
  });
});
