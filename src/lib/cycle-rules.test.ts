import { describe, expect, it } from "vitest";
import { categorize } from "./categorize";
import {
  cardCycleWindows,
  defaultPlannedPayDay,
  deriveCardCycle,
  planCardCycleUpdate,
  type StoredCycle,
} from "./card-cycle";
import { classifyImported, matchesIncomeSource, planRecategorize, type StoredTx } from "./classify";
import type { IncomeSource } from "./income";
import { planAccountBackfill, planOpenFinanceImport, planRecurringMovesToCard, type PluggyTx } from "./open-finance";
import { listBills, mapPluggyAccount, type FetchImpl } from "./pluggy-api";
import { detectRecurringCandidates, merchantKey, type DetectTx } from "./recurring-detect";

/* ------------------------------ 1. ciclo do cartão ------------------------------ */

describe("deriveCardCycle", () => {
  it("usa balanceDueDate/balanceCloseDate quando o banco informa", () => {
    const c = deriveCardCycle({ balanceCloseDate: "2026-11-18", balanceDueDate: "2026-11-25", bills: [] });
    expect(c).toEqual({ next_close_date: "2026-11-18", next_due_date: "2026-11-25", closing_day: 18, due_day: 25 });
  });

  it("Open Finance (fechamento sempre null): fechamento vem das faturas fechadas", () => {
    const c = deriveCardCycle({
      balanceCloseDate: null,
      balanceDueDate: "2026-11-25T00:00:00.000Z",
      bills: [
        { id: "b1", dueDate: "2026-09-25T00:00:00.000Z", billClosingDate: "2026-09-18T00:00:00.000Z", totalAmount: 900 },
        { id: "b2", dueDate: "2026-10-25T00:00:00.000Z", billClosingDate: "2026-10-18T00:00:00.000Z", totalAmount: 1000 },
      ],
    });
    expect(c).toEqual({ next_close_date: null, next_due_date: "2026-11-25", closing_day: 18, due_day: 25 });
  });

  it("sem nada do banco: tudo null; data inválida é ignorada", () => {
    expect(deriveCardCycle({ balanceCloseDate: "lixo", balanceDueDate: undefined, bills: [] })).toEqual({
      next_close_date: null,
      next_due_date: null,
      closing_day: null,
      due_day: null,
    });
  });

  it("vencimento só pelas faturas quando balanceDueDate falta", () => {
    const c = deriveCardCycle({
      balanceDueDate: null,
      bills: [{ id: "b", dueDate: "2026-11-10T00:00:00.000Z", billClosingDate: null, totalAmount: 10 }],
    });
    expect(c.due_day).toBe(10);
    expect(c.closing_day).toBeNull();
  });
});

describe("defaultPlannedPayDay", () => {
  const payDays = [5, 20];
  it("vence antes do 1º salário do mês → paga com o último salário do mês anterior", () => {
    expect(defaultPlannedPayDay(1, payDays)).toBe(20);
    expect(defaultPlannedPayDay(4, payDays)).toBe(20);
    // salário no último dia do mês: vencimento dia 1–2 é pago com ele
    expect(defaultPlannedPayDay(2, [10, 31])).toBe(31);
  });
  it("vence no dia do salário ou depois dele no mesmo mês → aquele salário", () => {
    expect(defaultPlannedPayDay(5, payDays)).toBe(5);
    expect(defaultPlannedPayDay(10, payDays)).toBe(5);
    expect(defaultPlannedPayDay(20, payDays)).toBe(20);
    expect(defaultPlannedPayDay(25, payDays)).toBe(20);
  });
  it("sem vencimento ou sem dia de salário → null", () => {
    expect(defaultPlannedPayDay(null, payDays)).toBeNull();
    expect(defaultPlannedPayDay(5, [])).toBeNull();
  });
});

describe("planCardCycleUpdate", () => {
  const empty: StoredCycle = {
    closing_day: null,
    due_day: null,
    planned_pay_day: null,
    next_close_date: null,
    next_due_date: null,
    cycle_locked: false,
  };
  const derived = { next_close_date: null, next_due_date: "2026-11-25", closing_day: 18, due_day: 25 };

  it("automático: grava datas, dias e o dia de pagamento padrão", () => {
    expect(planCardCycleUpdate(empty, derived, [5, 20])).toEqual({
      next_due_date: "2026-11-25",
      closing_day: 18,
      due_day: 25,
      planned_pay_day: 20,
    });
  });

  it("travado pelo usuário: só as datas do banco, nunca os dias", () => {
    const locked = { ...empty, closing_day: 3, due_day: 10, planned_pay_day: 5, cycle_locked: true };
    expect(planCardCycleUpdate(locked, derived, [5, 20])).toEqual({ next_due_date: "2026-11-25" });
  });

  it("não apaga dias conhecidos quando o banco não manda nada e mantém o dia de pagamento existente", () => {
    const prev = { ...empty, closing_day: 18, due_day: 25, planned_pay_day: 5 };
    const none = { next_close_date: null, next_due_date: null, closing_day: null, due_day: null };
    expect(planCardCycleUpdate(prev, none, [5, 20])).toBeNull();
  });

  it("dia de pagamento nulo com vencimento já gravado: preenche", () => {
    const prev = { ...empty, closing_day: 18, due_day: 25, next_due_date: "2026-11-25" };
    expect(planCardCycleUpdate(prev, derived, [5, 20])).toEqual({ planned_pay_day: 20 });
  });
});

describe("cardCycleWindows", () => {
  it("fecha 18: ciclo de novembro (19/out..18/nov) já fechado em 26/nov → atual 19/nov..18/dez", () => {
    expect(cardCycleWindows(18, "2026-11-26")).toEqual({
      previous: { start: "2026-10-19", end: "2026-11-18" },
      current: { start: "2026-11-19", end: "2026-12-18" },
    });
  });
  it("antes do fechamento do mês", () => {
    expect(cardCycleWindows(18, "2026-11-10")).toEqual({
      previous: { start: "2026-09-19", end: "2026-10-18" },
      current: { start: "2026-10-19", end: "2026-11-18" },
    });
  });
  it("fechamento 31 em mês curto vira o último dia", () => {
    expect(cardCycleWindows(31, "2027-02-10")).toEqual({
      previous: { start: "2027-01-01", end: "2027-01-31" },
      current: { start: "2027-02-01", end: "2027-02-28" },
    });
    expect(cardCycleWindows(31, "2027-03-01").current).toEqual({ start: "2027-03-01", end: "2027-03-31" });
  });
  it("sem fechamento: meses civis (anterior e atual)", () => {
    expect(cardCycleWindows(null, "2026-11-26")).toEqual({
      previous: { start: "2026-10-01", end: "2026-10-31" },
      current: { start: "2026-11-01", end: "2026-11-30" },
    });
  });
});

describe("Pluggy: creditData e faturas", () => {
  it("mapPluggyAccount não muda; datas do ciclo ficam em creditData", () => {
    const row = mapPluggyAccount({
      id: "card-1",
      type: "CREDIT",
      balance: 1000,
      creditData: { creditLimit: 5000, balanceCloseDate: null, balanceDueDate: "2026-11-25" },
    });
    expect(row?.type).toBe("CREDIT");
  });

  it("listBills: GET /bills?accountId=…, ignora itens malformados", async () => {
    const calls: string[] = [];
    const impl: FetchImpl = async (url) => {
      calls.push(url);
      return new Response(
        JSON.stringify({
          results: [
            { id: "b1", dueDate: "2026-11-25T00:00:00.000Z", billClosingDate: "2026-11-18T00:00:00.000Z", totalAmount: 1234.5 },
            { dueDate: "x" },
            "lixo",
          ],
        }),
        { status: 200 },
      );
    };
    const bills = await listBills({ fetchImpl: impl, baseUrl: "https://api.test" }, "k", "acc-1");
    expect(bills).toEqual([
      { id: "b1", dueDate: "2026-11-25T00:00:00.000Z", billClosingDate: "2026-11-18T00:00:00.000Z", totalAmount: 1234.5 },
    ]);
    const u = new URL(calls[0]);
    expect(u.pathname).toBe("/bills");
    expect(u.searchParams.get("accountId")).toBe("acc-1");
  });
});

/* ------------------------------ 3. conta da transação ------------------------------ */

describe("planAccountBackfill", () => {
  it("só linhas OF já gravadas sem conta, agrupadas pela conta do Pluggy", () => {
    const txs = [
      { id: "t1", accountId: "card-1" },
      { id: "t2", accountId: "card-1" },
      { id: "t3", accountId: "bank-1" },
      { id: "t4", accountId: null },
      { id: "t5", accountId: "bank-1" },
    ] as unknown as PluggyTx[];
    const known = [
      { external_id: "t1", account_external_id: null },
      { external_id: "t2", account_external_id: null },
      { external_id: "t3", account_external_id: "bank-1" },
      { external_id: "t4", account_external_id: null },
    ];
    expect(planAccountBackfill(known, txs)).toEqual(new Map([["card-1", ["t1", "t2"]]]));
  });

  it("toda linha OF nova leva account_external_id", () => {
    const plan = planOpenFinanceImport(
      [{ id: "n1", description: "IFOOD", amount: -10, date: "2026-11-10T15:00:00Z", type: "DEBIT", accountId: "card-1" }],
      [],
      new Set(),
    );
    expect(plan.rows[0].account_external_id).toBe("card-1");
  });
});

/* ------------------------------ 4. salário ------------------------------ */

const SOURCES: IncomeSource[] = [
  { amount_cents: 220000, pay_day: 5, kind: "salario", active: true },
  { amount_cents: 270000, pay_day: 20, kind: "salario", active: true },
];
/** Fonte no último dia do mês: testa a virada de mês. */
const END_OF_MONTH: IncomeSource[] = [{ amount_cents: 150000, pay_day: 31, kind: "salario", active: true }];

describe("salário reconhecido pela renda cadastrada", () => {
  const credit = (description: string, amountCents: number, date: string, extra: object = {}) =>
    classifyImported({ description, direction: "credit", accountType: "BANK", amountCents, date, incomeSources: SOURCES, ...extra });

  it("TRANSFERÊNCIA RECEBIDA de R$ 2.699,99 no dia 19 (salário do dia 20)", () => {
    expect(credit("TRANSFERÊNCIA RECEBIDA", 269999, "2026-11-19")).toEqual({ kind: "income", category: "Salário" });
  });
  it("salário no último dia do mês: cai no dia 30 ou no dia 1º do mês seguinte", () => {
    expect(matchesIncomeSource(150000, "2026-11-30", END_OF_MONTH)).toBe(true);
    expect(matchesIncomeSource(150000, "2026-12-01", END_OF_MONTH)).toBe(true);
    expect(matchesIncomeSource(150000, "2026-12-05", END_OF_MONTH)).toBe(false);
  });
  it("CRÉDITO EM CONTA de R$ 2.200,00 no dia 4", () => {
    expect(credit("CRÉDITO EM CONTA", 220000, "2026-11-04")).toEqual({ kind: "income", category: "Salário" });
  });
  it("tolerância de valor: ±1% ou ±R$ 5 (o maior)", () => {
    expect(matchesIncomeSource(220000 + 500, "2026-11-05", SOURCES)).toBe(true);
    expect(matchesIncomeSource(220000 + 2600, "2026-11-05", SOURCES)).toBe(false);
    expect(matchesIncomeSource(270000 - 2699, "2026-11-20", SOURCES)).toBe(true);
  });
  it("fora de ±4 dias não é salário", () => {
    expect(credit("CRÉDITO EM CONTA", 220000, "2026-11-10")).toEqual({ kind: "income", category: "Outros" });
    expect(matchesIncomeSource(220000, "2026-11-09", SOURCES)).toBe(true);
  });
  it("valor diferente não é salário", () => {
    expect(credit("TRANSFERÊNCIA RECEBIDA", 120000, "2026-11-20").category).not.toBe("Salário");
  });
  it("transferência própria vence o salário", () => {
    expect(
      credit("PIX RECEBIDO CARLOS EDUARDO MENDES", 270000, "2026-11-20", { ownNames: ["Carlos Eduardo Mendes"] }),
    ).toEqual({ kind: "transfer", category: "Transferências" });
  });
  it("débito, conta de cartão e fonte inativa não viram salário", () => {
    expect(
      classifyImported({ description: "PIX ENVIADO", direction: "debit", accountType: "BANK", amountCents: 220000, date: "2026-11-05", incomeSources: SOURCES }).kind,
    ).toBe("expense");
    expect(credit("ESTORNO", 220000, "2026-11-05", { accountType: "CREDIT" }).category).not.toBe("Salário");
    expect(matchesIncomeSource(220000, "2026-11-05", [{ ...SOURCES[0], active: false }])).toBe(false);
  });
  it("fonte fora da vigência ou sem dia de pagamento não casa", () => {
    expect(matchesIncomeSource(220000, "2026-11-05", [{ ...SOURCES[0], end_month: "2026-10-01" }])).toBe(false);
    expect(matchesIncomeSource(220000, "2026-11-05", [{ ...SOURCES[0], pay_day: null }])).toBe(false);
  });

  it("planRecategorize reclassifica crédito antigo como salário", () => {
    const rows: StoredTx[] = [
      {
        id: "r1",
        description: "TRANSFERÊNCIA RECEBIDA",
        kind: "income",
        category: "Outros",
        direction: "credit",
        account_external_id: "bank-1",
        occurred_on: "2026-10-21",
        amount_cents: 269999,
      },
    ];
    expect(planRecategorize(rows, [], new Map([["bank-1", "BANK"]]), SOURCES)).toEqual([
      { id: "r1", kind: "income", category: "Salário", direction: "credit" },
    ]);
  });

  it("importação OF usa a renda cadastrada", () => {
    const plan = planOpenFinanceImport(
      [{ id: "s1", description: "CRÉDITO EM CONTA", amount: 2200, date: "2026-11-04T15:00:00Z", type: "CREDIT", accountId: "bank-1" }],
      [],
      new Set(),
      { accountTypes: new Map([["bank-1", "BANK"]]), incomeSources: SOURCES },
    );
    expect(plan.rows[0]).toMatchObject({ kind: "income", category: "Salário" });
  });
});

/* ------------------------------ 5. pagamento de fatura no cartão ------------------------------ */

describe("pagamento de fatura visto no cartão", () => {
  const card = (description: string, accountType: "BANK" | "CREDIT" | null = "CREDIT") =>
    classifyImported({ description, direction: "credit", accountType });
  it.each(["PAGAMENTO ON LINE", "PAGAMENTO ONLINE", "PAGAMENTO RECEBIDO", "PAGAMENTO EFETUADO", "PAGTO", "PAGTO DEBITO AUTOMATICO"])(
    "%s em conta CREDIT → transfer",
    (d) => expect(card(d)).toEqual({ kind: "transfer", category: "Transferências" }),
  );
  it("PAGAMENTO ON LINE com conta desconhecida também é fatura", () => {
    expect(card("PAGAMENTO ON LINE", null)).toEqual({ kind: "transfer", category: "Transferências" });
  });
  it("estorno no cartão continua crédito (income), não transferência", () => {
    expect(card("ESTORNO COMPRA LOJA").kind).toBe("income");
  });
});

/* ------------------------------ 6. categorias ------------------------------ */

describe("categorize — descrições como chegam do banco/cartão", () => {
  it.each([
    ["WELLHUB", "Assinaturas"],
    ["SMART FITSAO PAULO BRA", "Assinaturas"],
    ["MELIMAIS", "Assinaturas"],
    ["MP *MELIMAIS", "Assinaturas"],
    ["MELI+ ASSINATURA", "Assinaturas"],
    ["CRUNCHYRO", "Assinaturas"],
    ["DL*CRUNCHYROSAO PAULO BR", "Assinaturas"],
    ["NUUVEM", "Jogos"],
    ["NUUVEMSAO PAULOBR", "Jogos"],
    ["NUPAY|99", "Transporte"],
    ["VIA NUPAY|99", "Transporte"],
    ["MARISA", "Compras"],
    ["MARISA1/12", "Compras"],
    ["MOBLY 03/10", "Compras"],
    ["MOBLYSAO PAULOBR", "Compras"],
    ["PERNAMBUCANAS", "Compras"],
    ["PERNAMBUCANAS2/5", "Compras"],
    ["DECATHLON", "Compras"],
    ["DECATHLON CURITIBA BRA", "Compras"],
    ["CAMICADO", "Compras"],
    ["CAMICADO1/3", "Compras"],
    ["FIBRANET", "Moradia"],
    ["FIBRANETCURITIBABR", "Moradia"],
  ])("%s → %s", (d, cat) => expect(categorize(d)).toBe(cat));

  it.each([
    ["EMPORIO BOA SAFRA", "Mercado"],
    ["EMPORIO BOA SAFRACURITIBABR", "Mercado"],
    ["COMPRA NO DÉBITO|EMPORIO BOA SAFRA", "Mercado"],
    ["OXXO", "Mercado"],
    ["OXXOSAO PAULOBR", "Mercado"],
    ["COMPRA NO DÉBITO|OXXO", "Mercado"],
    ["FAST SHOP", "Compras"],
    ["PG  FAST SHOP EXPRE SAO PAULO BRA", "Compras"],
    ["PAYPAL  UDEMY CURSOS ONLINE", "Educação"],
    ["PAYPAL *ALURA", "Educação"],
  ])("lojas e serviços: %s → %s", (d, cat) => expect(categorize(d)).toBe(cat));
});

/* ------------------------------ conta fixa que passou para o cartão ------------------------------ */

describe("planRecurringMovesToCard", () => {
  const credit = new Set(["card-1"]);
  const refs = new Map([
    ["ph-1", "rec-1"],
    ["ph-2", "rec-2"],
    ["ph-3", "rec-3"],
  ]);
  const bank = [
    { id: "b1", description: "NETFLIX.COM", account_external_id: "card-1" },
    { id: "b2", description: "ENEL DISTRIBUICAO", account_external_id: "bank-1" },
    { id: "b3", description: "DL*SPOTIFY", account_external_id: "card-1" },
  ];
  const hints = new Map<string, string | null>([
    ["rec-1", null],
    ["rec-2", null],
    ["rec-3", "spot"],
  ]);

  it("débito do cartão que substitui o recorrente: on_card, sem auto_create, hint do banco se faltava", () => {
    const out = planRecurringMovesToCard(
      [
        { placeholder_id: "ph-1", transaction_id: "b1" },
        { placeholder_id: "ph-2", transaction_id: "b2" },
        { placeholder_id: "ph-3", transaction_id: "b3" },
      ],
      bank,
      refs,
      hints,
      credit,
    );
    expect(out).toEqual([
      { recurring_id: "rec-1", patch: { on_card: true, auto_create: false, match_hint: "netflix" } },
      { recurring_id: "rec-3", patch: { on_card: true, auto_create: false } },
    ]);
  });

  it("sem referência da conta fixa ou débito desconhecido: nada", () => {
    expect(planRecurringMovesToCard([{ placeholder_id: "x", transaction_id: "b1" }], bank, refs, hints, credit)).toEqual([]);
    expect(planRecurringMovesToCard([{ placeholder_id: "ph-1", transaction_id: "zz" }], bank, refs, hints, credit)).toEqual([]);
  });
});

/* ------------------------------ 7. sugestões de contas fixas ------------------------------ */

describe("detectRecurringCandidates", () => {
  const today = "2026-11-26";
  const t = (occurred_on: string, description: string, amount_cents: number, extra: Partial<DetectTx> = {}): DetectTx => ({
    occurred_on,
    description,
    amount_cents,
    kind: "expense",
    category: categorize(description),
    account_external_id: "bank-1",
    source: "open_finance",
    ...extra,
  });

  it("acha despesa mensal (2 de 3 meses, valor ±15%, dia parecido)", () => {
    const out = detectRecurringCandidates({
      today,
      transactions: [t("2026-09-10", "FIBRANET", 9990), t("2026-10-11", "FIBRANETCURITIBABR", 9990), t("2026-11-09", "FIBRANET", 10490)],
    });
    expect(out).toEqual([
      { merchant: "FIBRANET", matchHint: "fibranet", avgAmountCents: 10157, typicalDay: 10, category: "Moradia", onCard: false, months: ["2026-09", "2026-10", "2026-11"] },
    ]);
  });

  it("no cartão: onCard true", () => {
    const out = detectRecurringCandidates({
      today,
      creditAccountIds: new Set(["card-1"]),
      transactions: [
        t("2026-10-05", "NETFLIX.COM", 4490, { account_external_id: "card-1" }),
        t("2026-11-05", "NETFLIX.COM", 4490, { account_external_id: "card-1" }),
      ],
    });
    expect(out).toHaveLength(1);
    // "netflix com" não aparece em "netflix.com": o hint é a palavra que aparece em todas.
    expect(out[0]).toMatchObject({ onCard: true, category: "Assinaturas", typicalDay: 5, matchHint: "netflix" });
  });

  it("ignora: um mês só, valor muito diferente, dia muito diferente, várias por mês", () => {
    const out = detectRecurringCandidates({
      today,
      transactions: [
        t("2026-11-02", "ACADEMIA X", 10000),
        t("2026-10-03", "LOJA A", 10000),
        t("2026-11-03", "LOJA A", 20000),
        t("2026-10-03", "LOJA B", 5000),
        t("2026-11-20", "LOJA B", 5000),
        t("2026-10-03", "IFOOD", 3000),
        t("2026-10-04", "IFOOD", 3000),
        t("2026-11-03", "IFOOD", 3000),
      ],
    });
    expect(out).toEqual([]);
  });

  it("dia perto da virada do mês (30 e 1) conta como parecido", () => {
    const out = detectRecurringCandidates({
      today,
      transactions: [t("2026-09-30", "ALUGUEL", 100000), t("2026-11-01", "ALUGUEL", 100000)],
    });
    expect(out).toHaveLength(1);
  });

  it("não sugere o que já é conta fixa (match_hint ou nome), parcelas, transferências, créditos ou gerados", () => {
    const out = detectRecurringCandidates({
      today,
      existing: [{ name: "Internet", match_hint: "fibranet" }, { name: "Netflix", match_hint: null }],
      transactions: [
        t("2026-10-10", "FIBRANET", 9990),
        t("2026-11-10", "FIBRANET", 9990),
        t("2026-10-05", "NETFLIX", 4490),
        t("2026-11-05", "NETFLIX", 4490),
        t("2026-10-05", "MARISA1/12", 9000),
        t("2026-11-05", "MARISA2/12", 9000),
        t("2026-10-05", "PIX ENVIADO MARIA", 9000, { kind: "transfer", category: "Transferências" }),
        t("2026-11-05", "PIX ENVIADO MARIA", 9000, { kind: "transfer", category: "Transferências" }),
        t("2026-10-06", "LUZ", 9000, { source: "recurring" }),
        t("2026-11-06", "LUZ", 9000, { source: "recurring" }),
      ],
    });
    expect(out).toEqual([]);
  });

  it("merchantKey tira cidade/país colados sem estragar nomes que terminam em 'bra'", () => {
    expect(merchantKey("FIBRANETCURITIBABR")).toBe("fibranet");
    expect(merchantKey("SMART FITSAO PAULO BRA")).toBe("smart fit");
    expect(merchantKey("ZEBRA")).toBe("zebra");
    expect(merchantKey("MP *MELIMAIS")).toBe("melimais");
  });

  it("só olha os últimos 3 meses (inclui o atual)", () => {
    const out = detectRecurringCandidates({
      today,
      transactions: [t("2026-07-10", "SPOTIFY", 2190), t("2026-08-10", "SPOTIFY", 2190), t("2026-11-10", "SPOTIFY", 2190)],
    });
    expect(out).toEqual([]);
  });
});
