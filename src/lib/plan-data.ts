import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeDataHealth,
  displayName,
  effectiveBalance,
  planBalance,
  summarizeBalances,
  type BalanceBasis,
  type DataHealth,
  type ItemHealthRow,
} from "./accounts";
import { cardCycleWindows, type CycleWindows } from "./card-cycle";
import {
  buildCashflow,
  goalContributionsFromGoals,
  type CashflowBill,
  type CashflowCardTx,
  type CashflowInput,
  type CashflowPlan,
} from "./cashflow";
import {
  findRecurringLoanDuplicates,
  LOAN_COLUMNS,
  LOAN_KIND_LABEL,
  loanDefFromRow,
  loansDueUntilCents,
  loanView,
  type InstallmentStatus,
  type LoanDbRow,
  type LoanKind,
} from "./loans";
import { NON_SPENDING_CATEGORIES } from "./categorize";
import { detectRecurringCandidates, type RecurringSuggestion } from "./recurring-detect";
import { incomeForMonth, nextPayday, type IncomeKind, type IncomeSource } from "./income";
import type { Tx } from "./insights";
import {
  addMonths,
  buildMonthPlan,
  daysInMonth,
  MAX_HISTORY_MONTHS,
  todayInAppTimezone,
  type Goal,
  type MonthPlan,
  type RecurringBill,
} from "./planner";
import { addMonthsYm, effectiveEndMonth, installmentNumber, isRecurringValidInMonth, type RecurringDef } from "./recurring-plan";
import { fetchAllRows } from "./supabase/paginate";
import { parseSyncStatus, type SyncStatusKind } from "./sync-policy";

/* ------------------------------ Linhas para a UI ------------------------------ */

export interface RecurringRow extends RecurringBill {
  match_hint: string | null;
  auto_create: boolean;
  on_card: boolean;
  /** "YYYY-MM-01" */
  start_month: string;
  end_month: string | null;
  installments_total: number | null;
  /** Último mês efetivo (end_month ou fim das parcelas), "YYYY-MM"; null = até cancelar. */
  effective_end_month: string | null;
  /** Parcela deste mês (1..N) ou null. */
  installment_number: number | null;
  /** Pagamento do mês corrente, se houver. */
  payment: {
    /** Transação casada (automático ou vinculada); null = marcada à mão. */
    transaction_id: string | null;
    paid_at: string;
  } | null;
}

export interface GoalRow extends Goal {
  created_at: string;
}

export interface BudgetRow {
  category: string;
  limit_cents: number;
  updated_at: string;
}

export interface AccountRow {
  id: string;
  external_id: string;
  /** Nome que veio do banco (ou digitado na conta manual). */
  name: string;
  /** Apelido do usuário (setAccountNickname); null = sem apelido. */
  nickname: string | null;
  /** Nome para exibir: nickname ?? name. */
  display_name: string;
  type: "BANK" | "CREDIT" | "OTHER";
  /** Saldo que vale (override do usuário, se houver; senão o sincronizado/digitado). BANK: saldo. CREDIT: fatura (positivo = devido). */
  balance_cents: number;
  /** Valor vindo do banco (OF) ou digitado (manual), sem override. */
  synced_balance_cents: number;
  /** Saldo digitado pelo usuário para conta OF; vale até a próxima sincronização com dado mais novo. */
  balance_override_cents: number | null;
  override_at: string | null;
  credit_limit_cents: number | null;
  updated_at: string;
  is_primary: boolean;
  include_in_balance: boolean;
  source: "open_finance" | "manual";
  institution: string | null;
  /** Ciclo do cartão (só CREDIT; null quando desconhecido). Dias 1–31 (31 = último dia do mês). */
  closing_day: number | null;
  due_day: number | null;
  /** Dia em que o usuário pretende pagar a fatura (padrão: salário que cai no vencimento ou antes). */
  planned_pay_day: number | null;
  /** Datas do banco (creditData), "YYYY-MM-DD". */
  next_close_date: string | null;
  next_due_date: string | null;
  /** true = o usuário editou o ciclo; a sincronização não mexe nos dias. */
  cycle_locked: boolean;
}

/** Lançamento de um cartão (account_external_id = external_id da conta CREDIT). */
export interface CardTx {
  id: string;
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: Tx["kind"];
  category: string;
  direction: "credit" | "debit" | null;
  account_external_id: string;
}

/** Cartão com o ciclo e as compras da fatura anterior (fechada) e da atual (em aberto). */
export interface CardCycleData {
  account_id: string;
  external_id: string;
  /** Nome para exibir (apelido ?? nome do banco). */
  name: string;
  /** Nome que veio do banco. */
  bank_name: string;
  /** Fatura em aberto que vale (com override). */
  balance_cents: number;
  include_in_balance: boolean;
  closing_day: number | null;
  due_day: number | null;
  planned_pay_day: number | null;
  next_close_date: string | null;
  next_due_date: string | null;
  cycle_locked: boolean;
  /** Janelas de compra (sem fechamento conhecido: meses civis). */
  cycles: CycleWindows;
  /** Lançamentos do cartão de previous.start até current.end (crescente por data). */
  transactions: CardTx[];
  /**
   * Todos os lançamentos do cartão na janela de histórico do plano (~3 meses + mês atual), crescente.
   * Base do fluxo de caixa (média dos ciclos) e da lista de compras por ciclo do motor (que pode usar
   * datas assumidas diferentes de `cycles`).
   */
  history: CardTx[];
}

export interface IncomeSourceRow {
  id: string;
  name: string;
  amount_cents: number;
  active: boolean;
  pay_day: number | null;
  kind: IncomeKind;
  start_month: string | null;
  end_month: string | null;
  /** Vale no mês do plano. */
  valid_this_month: boolean;
}

export interface MonthPlanData {
  plan: MonthPlan;
  /** Contas fixas válidas no mês, ordenadas por dia de vencimento, com `paid` do mês corrente. */
  recurring: RecurringRow[];
  /** Metas ativas, por data-alvo. */
  goals: GoalRow[];
  budgets: BudgetRow[];
  accounts: AccountRow[];
  /** Conta principal (ou null). Nome para exibir em `primaryAccount.display_name`. */
  primaryAccount: AccountRow | null;
  /** Base do saldo do plano escolhida pelo usuário (user_settings.balance_basis; padrão "primary"). */
  balanceBasis: BalanceBasis;
  /** Base realmente usada (sem conta principal cai em "included"); null sem contas BANK. */
  balanceBasisUsed: BalanceBasis | null;
  /**
   * Saldo de partida do plano e do fluxo de caixa: saldo efetivo da conta principal (basis "primary") ou a
   * soma das contas BANK no saldo ("included"). null sem contas BANK.
   */
  planBalanceCents: number | null;
  /**
   * Fotografia de hoje. netCents ("livre de verdade") = planBalanceCents − cardsOpenCents − loansDueSoonCents:
   * a dívida toda dos empréstimos NÃO sai do saldo de hoje, só as parcelas até o próximo salário.
   */
  todayBalances: {
    primaryCents: number | null;
    includedBankCents: number | null;
    cardsOpenCents: number;
    /** Dívida total em empréstimos/carnês (saldo devedor somado; informativo). */
    loansOutstandingCents: number;
    /** Parcelas não pagas (vencidas + a vencer) até `loansDueSoonUntil`, pagas pela base do plano. */
    loansDueSoonCents: number;
    /** Próximo salário (renda cadastrada) ou, sem salário, o fim do mês. "YYYY-MM-DD". */
    loansDueSoonUntil: string;
    netCents: number | null;
  };
  /** Empréstimos/carnês/financiamentos ativos (fora das faturas), por próxima parcela. */
  loans: LoanView[];
  /**
   * Avisos sobre empréstimos (pagos por conta fora do saldo do plano; conta fixa que repete um empréstimo).
   * Também entram em plan.warnings.
   */
  loanWarnings: string[];
  /** Soma das contas BANK com include_in_balance (saldo efetivo); null sem contas. */
  bankBalanceCents: number | null;
  /** Soma das faturas CREDIT com include_in_balance; null sem cartões. */
  creditCardOpenCents: number | null;
  /** Fontes de renda (todas, inclusive fora de vigência). */
  incomeSources: IncomeSourceRow[];
  /** Renda cadastrada válida no mês. */
  declaredIncomeCents: number;
  /** Cartões (contas CREDIT) com ciclo e lançamentos do ciclo atual e do anterior. */
  cards: CardCycleData[];
  /** Despesas que se repetem todo mês e ainda não são conta fixa (aceitar: acceptRecurringSuggestion). */
  recurringSuggestions: RecurringSuggestion[];
  /** Items Pluggy (bancos conectados) com saúde. */
  items: ItemHealthRow[];
  dataHealth: DataHealth;
  ownNames: string[];
  openFinanceEnabled: boolean;
  /** "YYYY-MM" do plano (para markRecurringPaid/unmarkRecurringPaid). */
  month: string;
  lastSyncAt: string | null;
  lastSyncStatus: { kind: SyncStatusKind | null; message: string };
  /** Alguma consulta secundária falhou (o plano foi calculado com o que veio). */
  partial: boolean;
  /**
   * Fluxo de caixa datado + ciclos dos cartões (buildCashflow). null se o cálculo falhar (ver
   * `cashflowWarning`). Sem conta no saldo (`bankBalanceCents` null) é calculado com saldo 0: a UI deve
   * esconder valores que dependem do saldo (gasto por dia, ponto mais baixo).
   */
  cashflow: CashflowPlan | null;
  /** Motivo de `cashflow` ser null (texto para a UI), ou null. */
  cashflowWarning: string | null;
}

export interface LoanInstallmentView {
  number: number;
  dueDate: string;
  amountCents: number;
  status: InstallmentStatus;
  /** Lançamento vinculado ao pagamento (loan_payments), se houver. */
  transaction_id: string | null;
  /** Pago em (loan_payments.paid_on), se registrado. */
  paid_on: string | null;
}

export interface LoanView {
  id: string;
  name: string;
  kind: LoanKind;
  /** "Empréstimo" | "Carnê" | "Financiamento". */
  kind_label: string;
  institution: string | null;
  source: "manual" | "open_finance";
  installment_cents: number;
  installments_total: number;
  /** Parcelas pagas (contagem + marcadas/vinculadas). */
  paid_count: number;
  first_due_date: string;
  due_day: number;
  /** Juros ao mês (fração) ou null. */
  monthly_rate: number | null;
  contract_amount_cents: number | null;
  match_hint: string | null;
  pay_account_id: string | null;
  user_locked: boolean;
  schedule: LoanInstallmentView[];
  remaining_count: number;
  remaining_cents: number;
  overdue_count: number;
  overdue_cents: number;
  next_due: LoanInstallmentView | null;
  /** Vencimento da última parcela em aberto (null = quitado). */
  payoff_date: string | null;
  /** Saldo devedor (informado pelo banco/usuário ou estimado). */
  outstanding_cents: number;
  outstanding_estimated: boolean;
  /** Economia se quitar hoje (nominal restante − saldo devedor). */
  savings_if_payoff_cents: number;
  /** 0–1 */
  progress: number;
}

const INCOME_KIND_SET = new Set<string>(["salario", "extra", "beneficio", "outro"]);

/** Linha de transactions lida pelo plano (Tx + o necessário para cartões e sugestões). */
interface RawTx extends Tx {
  id: string;
  direction: string | null;
  account_external_id: string | null;
  source: string | null;
}

/**
 * Carrega tudo que o plano do mês precisa, em paralelo, e calcula `buildMonthPlan`.
 * `today` (YYYY-MM-DD, fuso do app) é injetável para testes; padrão = hoje no fuso do app.
 * Lança erro só se as transações não puderem ser lidas (sem elas o plano não faz sentido).
 */
export async function loadMonthPlan(supabase: SupabaseClient, today: string = todayInAppTimezone()): Promise<MonthPlanData> {
  const month = today.slice(0, 7);
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(daysInMonth(today)).padStart(2, "0")}`;
  const historyStart = addMonths(monthStart, -MAX_HISTORY_MONTHS);

  const [txs, incomeRes, recRes, payRes, goalsRes, budgetsRes, accountsRes, settingsRes, itemsRes, loansRes, loanPayRes] = await Promise.all([
    fetchAllRows<RawTx>((a, b) =>
      supabase
        .from("transactions")
        .select("id, occurred_on, description, amount_cents, kind, category, direction, account_external_id, source")
        .gte("occurred_on", historyStart)
        .lte("occurred_on", monthEnd)
        .order("id")
        .range(a, b),
    ),
    supabase
      .from("income_sources")
      .select("id, name, amount_cents, active, pay_day, kind, start_month, end_month")
      .order("name"),
    supabase
      .from("recurring_expenses")
      .select(
        "id, name, amount_cents, category, due_day, match_hint, auto_create, on_card, start_month, end_month, installments_total",
      )
      .eq("active", true)
      .order("due_day")
      .order("name"),
    // Mês desmarcado pelo usuário (dismissed) não conta como pago.
    supabase
      .from("recurring_payments")
      .select("recurring_id, transaction_id, paid_at")
      .eq("month", monthStart)
      .eq("dismissed", false),
    supabase
      .from("goals")
      .select("id, name, target_cents, saved_cents, target_date, created_at")
      .eq("active", true)
      .order("target_date"),
    supabase.from("category_budgets").select("category, limit_cents, updated_at").order("category"),
    supabase
      .from("bank_accounts")
      .select(
        "id, external_id, name, nickname, type, balance_cents, balance_override_cents, override_at, credit_limit_cents, updated_at, is_primary, include_in_balance, source, institution, closing_day, due_day, planned_pay_day, next_close_date, next_due_date, cycle_locked",
      )
      .order("type")
      .order("name"),
    supabase
      .from("user_settings")
      .select("last_sync_at, last_sync_status, own_names, open_finance_enabled, balance_basis")
      .maybeSingle(),
    supabase
      .from("pluggy_items")
      .select(
        "id, item_id, label, institution, status, execution_status, last_updated_at, consent_expires_at, last_error, checked_at",
      )
      .order("created_at"),
    supabase.from("loans").select(LOAN_COLUMNS).eq("active", true).order("created_at"),
    supabase.from("loan_payments").select("loan_id, installment_number, transaction_id, paid_on"),
  ]);

  const partial = !!(
    incomeRes.error ||
    recRes.error ||
    payRes.error ||
    goalsRes.error ||
    budgetsRes.error ||
    accountsRes.error ||
    settingsRes.error ||
    itemsRes.error ||
    loansRes.error ||
    loanPayRes.error
  );

  const rawTxs = txs.map((t) => ({ ...t, amount_cents: Number(t.amount_cents), category: t.category ?? "Outros" }));
  const allTxs: Tx[] = rawTxs.map(({ occurred_on, description, amount_cents, kind, category }) => ({
    occurred_on,
    description,
    amount_cents,
    kind,
    category,
  }));
  const currentMonthTxs = allTxs.filter((t) => t.occurred_on >= monthStart);
  const history = allTxs.filter((t) => t.occurred_on < monthStart);

  const incomeSources: IncomeSourceRow[] = (incomeRes.data ?? []).map((r) => {
    const src: IncomeSource = {
      amount_cents: Number(r.amount_cents),
      active: r.active,
      pay_day: r.pay_day == null ? null : Number(r.pay_day),
      kind: r.kind,
      start_month: r.start_month,
      end_month: r.end_month,
    };
    return {
      id: r.id,
      name: r.name,
      amount_cents: src.amount_cents,
      active: !!r.active,
      pay_day: src.pay_day ?? null,
      kind: (INCOME_KIND_SET.has(r.kind) ? r.kind : "outro") as IncomeKind,
      start_month: r.start_month,
      end_month: r.end_month,
      valid_this_month: incomeForMonth([src], month) > 0,
    };
  });
  const monthlyIncomeCents = incomeForMonth(incomeSources, month);
  const payday = nextPayday(incomeSources, today);

  const payments = new Map(
    (payRes.data ?? []).map((p) => [p.recurring_id as string, { transaction_id: p.transaction_id as string | null, paid_at: p.paid_at as string }]),
  );
  const nextMonth = addMonthsYm(month, 1);
  const allRecurring = (recRes.data ?? [])
    .map((r) => {
      const payment = payments.get(r.id) ?? null;
      const def = {
        id: r.id as string,
        name: r.name as string,
        amount_cents: Number(r.amount_cents),
        category: r.category as string,
        due_day: Number(r.due_day),
        start_month: r.start_month as string,
        end_month: r.end_month as string | null,
        installments_total: r.installments_total == null ? null : Number(r.installments_total),
      };
      return {
        ...def,
        match_hint: r.match_hint,
        auto_create: !!r.auto_create,
        on_card: !!r.on_card,
        effective_end_month: effectiveEndMonth(def),
        installment_number: installmentNumber(def, month),
        paid: payment != null,
        payment,
      };
    });
  const recurring: RecurringRow[] = allRecurring.filter((r) => isRecurringValidInMonth(r, month));
  // "Até o salário" com salário só no mês que vem: contas com a vigência/parcelas do mês que vem.
  const recurringNextMonth = allRecurring
    .filter((r) => isRecurringValidInMonth(r, nextMonth))
    .map(({ id, name, amount_cents, category, due_day, on_card }) => ({
      id,
      name,
      amount_cents,
      category,
      due_day,
      paid: false,
      on_card,
    }));

  const goals: GoalRow[] = (goalsRes.data ?? []).map((g) => ({
    id: g.id,
    name: g.name,
    target_cents: Number(g.target_cents),
    saved_cents: Number(g.saved_cents),
    target_date: g.target_date,
    created_at: g.created_at,
  }));

  const budgets: BudgetRow[] = (budgetsRes.data ?? []).map((b) => ({
    category: b.category,
    limit_cents: Number(b.limit_cents),
    updated_at: b.updated_at,
  }));

  const accounts: AccountRow[] = (accountsRes.data ?? []).map((a) => {
    const synced = Number(a.balance_cents);
    const override = a.balance_override_cents == null ? null : Number(a.balance_override_cents);
    return {
      id: a.id,
      external_id: a.external_id,
      name: a.name,
      nickname: (a.nickname as string | null) ?? null,
      display_name: displayName({ name: a.name as string, nickname: a.nickname as string | null }),
      type: a.type,
      balance_cents: effectiveBalance({ balance_cents: synced, balance_override_cents: override }),
      synced_balance_cents: synced,
      balance_override_cents: override,
      override_at: a.override_at ?? null,
      credit_limit_cents: a.credit_limit_cents == null ? null : Number(a.credit_limit_cents),
      updated_at: a.updated_at,
      is_primary: !!a.is_primary,
      include_in_balance: a.include_in_balance !== false,
      source: a.source === "manual" ? "manual" : "open_finance",
      institution: a.institution ?? null,
      closing_day: a.closing_day == null ? null : Number(a.closing_day),
      due_day: a.due_day == null ? null : Number(a.due_day),
      planned_pay_day: a.planned_pay_day == null ? null : Number(a.planned_pay_day),
      next_close_date: a.next_close_date ?? null,
      next_due_date: a.next_due_date ?? null,
      cycle_locked: !!a.cycle_locked,
    };
  });

  // Cartões: ciclo + lançamentos da fatura anterior e da atual (a janela de histórico, 3 meses, cobre os dois).
  const cards: CardCycleData[] = accounts
    .filter((a) => a.type === "CREDIT")
    .map((a) => {
      const cycles = cardCycleWindows(a.closing_day, today);
      const history: CardTx[] = rawTxs
        .filter((t) => t.account_external_id === a.external_id)
        .map((t) => ({
          id: t.id,
          occurred_on: t.occurred_on,
          description: t.description,
          amount_cents: t.amount_cents,
          kind: t.kind,
          category: t.category,
          direction: (t.direction === "credit" || t.direction === "debit" ? t.direction : null) as CardTx["direction"],
          account_external_id: a.external_id,
        }))
        .sort((x, y) => x.occurred_on.localeCompare(y.occurred_on) || x.id.localeCompare(y.id));
      const transactions = history.filter((t) => t.occurred_on >= cycles.previous.start && t.occurred_on <= cycles.current.end);
      return {
        account_id: a.id,
        external_id: a.external_id,
        name: a.display_name,
        bank_name: a.name,
        balance_cents: a.balance_cents,
        include_in_balance: a.include_in_balance,
        closing_day: a.closing_day,
        due_day: a.due_day,
        planned_pay_day: a.planned_pay_day,
        next_close_date: a.next_close_date,
        next_due_date: a.next_due_date,
        cycle_locked: a.cycle_locked,
        cycles,
        transactions,
        history,
      };
    });

  const recurringSuggestions = detectRecurringCandidates({
    today,
    transactions: rawTxs,
    creditAccountIds: new Set(cards.map((c) => c.external_id)),
    existing: (recRes.data ?? []).map((r) => ({ name: r.name as string, match_hint: (r.match_hint as string | null) ?? null })),
  });
  // balance_cents já é o efetivo; sem override aqui para não aplicar duas vezes.
  const balances = summarizeBalances(accounts.map((a) => ({ ...a, balance_override_cents: null })));
  // Base do plano: saldo ATUAL da conta principal (padrão) ou soma das contas no saldo.
  const balanceBasis: BalanceBasis = settingsRes.data?.balance_basis === "included" ? "included" : "primary";
  const pb = planBalance(
    accounts.map((a) => ({ ...a, balance_override_cents: null })),
    balanceBasis,
  );
  const planBalanceCents = pb.cents ?? null;

  const loans = buildLoanViews((loansRes.data ?? []) as LoanDbRow[], loanPayRes.data ?? [], today);
  // Empréstimo pago por uma conta fora da base do saldo: o dinheiro sai de fora do plano.
  const { inPlan: planLoans, warnings: loanWarnings } = splitLoansByPayAccount(loans, accounts, pb.basisUsed);
  // Conta fixa que repete um empréstimo: conta só o empréstimo (a conta fixa continua listada para encerrar).
  const duplicates = findRecurringLoanDuplicates(
    allRecurring,
    loans.filter((l) => l.remaining_count > 0),
  );
  const dupIds = new Set(duplicates.map((d) => d.recurringId));
  for (const d of duplicates) {
    loanWarnings.push(
      `Conta fixa ${d.recurringName} parece o empréstimo ${d.loanName} — contei só uma vez; encerre a conta fixa.`,
    );
  }
  // Parcelas de empréstimo entram no plano como contas fixas da categoria Dívidas (o lançamento pago
  // também é Dívidas, então o planner abate um do outro e não conta duas vezes).
  const loanBills = loanBillsForMonth(planLoans, month, today);
  const loanBillsNextMonth = loanBillsForMonth(planLoans, nextMonth, today).filter((b) => !b.paid);
  const primary = accounts.find((a) => a.is_primary && a.type === "BANK") ?? accounts.find((a) => a.is_primary) ?? null;
  const cardsOpenCents = balances.creditCardOpenCents ?? 0;
  const loansOutstandingCents = loans.reduce((s, l) => s + l.outstanding_cents, 0);
  // "Livre de verdade" tira só as parcelas que vencem até o próximo salário (sem salário: fim do mês).
  const loansDueSoonUntil = payday?.date ?? monthEnd;
  const loansDueSoonCents = loansDueUntilCents(
    planLoans.map((l) => l.schedule),
    loansDueSoonUntil,
  );

  const items: ItemHealthRow[] = (itemsRes.data ?? []) as ItemHealthRow[];

  const plan = buildMonthPlan({
    today,
    monthlyIncomeCents,
    recurring: recurring.filter((r) => !dupIds.has(r.id)).map(({ id, name, amount_cents, category, due_day, paid, on_card }) => ({
      id,
      name,
      amount_cents,
      category,
      due_day,
      paid,
      on_card,
    })).concat(loanBills),
    recurringNextMonth: recurringNextMonth.filter((r) => !dupIds.has(r.id)).concat(loanBillsNextMonth),
    currentMonthTxs,
    history,
    goals: goals.map(({ id, name, target_cents, saved_cents, target_date }) => ({
      id,
      name,
      target_cents,
      saved_cents,
      target_date,
    })),
    budgets: Object.fromEntries(budgets.map((b) => [b.category, b.limit_cents])),
    // Sem contas BANK, não inventa saldo: o planner omite a posição de caixa.
    bankBalanceCents: pb.cents,
    creditCardOpenCents: balances.creditCardOpenCents,
    nextPayday: payday ? { date: payday.date, amountCents: payday.amountCents } : null,
  });
  plan.warnings.push(...loanWarnings);

  const { cashflow, cashflowWarning } = computeCashflow({
    today,
    month,
    bankBalanceCents: planBalanceCents,
    incomeSources,
    accounts,
    loans: planLoans,
    cards,
    rawTxs,
    allRecurring: allRecurring.filter((r) => !dupIds.has(r.id)),
    goals,
  });

  return {
    plan,
    cashflow,
    cashflowWarning,
    recurring,
    goals,
    budgets,
    accounts,
    primaryAccount: primary,
    balanceBasis,
    balanceBasisUsed: pb.basisUsed,
    planBalanceCents,
    todayBalances: {
      primaryCents: primary ? primary.balance_cents : null,
      includedBankCents: balances.bankBalanceCents ?? null,
      cardsOpenCents,
      loansOutstandingCents,
      loansDueSoonCents,
      loansDueSoonUntil,
      netCents: planBalanceCents == null ? null : planBalanceCents - cardsOpenCents - loansDueSoonCents,
    },
    loans,
    loanWarnings,
    bankBalanceCents: balances.bankBalanceCents ?? null,
    creditCardOpenCents: balances.creditCardOpenCents ?? null,
    incomeSources,
    declaredIncomeCents: monthlyIncomeCents,
    cards,
    recurringSuggestions,
    items,
    dataHealth: computeDataHealth(items),
    ownNames: Array.isArray(settingsRes.data?.own_names) ? (settingsRes.data.own_names as string[]) : [],
    openFinanceEnabled: settingsRes.data?.open_finance_enabled !== false,
    month,
    lastSyncAt: settingsRes.data?.last_sync_at ?? null,
    lastSyncStatus: parseSyncStatus(settingsRes.data?.last_sync_status),
    partial,
  };
}
/* ------------------------------ Fluxo de caixa ------------------------------ */

const NON_SPENDING_SET = new Set<string>(NON_SPENDING_CATEGORIES);

/**
 * Fração do gasto variável feita no cartão nos meses fechados da janela (antes do mês atual; se não houver,
 * usa o que tiver). Variável = despesa fora de Investimentos/Transferências/Salário. 0..1; 1 sem dados.
 */
export function computeCardSpendShare(
  txs: readonly { occurred_on: string; kind: string; category: string; amount_cents: number; account_external_id: string | null }[],
  creditExternalIds: ReadonlySet<string>,
  monthStart: string,
): number {
  const variable = txs.filter((t) => t.kind === "expense" && !NON_SPENDING_SET.has(t.category) && t.amount_cents > 0);
  const closed = variable.filter((t) => t.occurred_on < monthStart);
  const base = closed.length ? closed : variable;
  let total = 0;
  let card = 0;
  for (const t of base) {
    total += t.amount_cents;
    if (t.account_external_id && creditExternalIds.has(t.account_external_id)) card += t.amount_cents;
  }
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, card / total));
}

interface CashflowWiring {
  today: string;
  month: string;
  bankBalanceCents: number | null;
  incomeSources: IncomeSourceRow[];
  accounts: AccountRow[];
  loans: LoanView[];
  cards: CardCycleData[];
  rawTxs: readonly (Tx & { account_external_id: string | null })[];
  allRecurring: readonly (RecurringDef & { paid: boolean; on_card: boolean })[];
  goals: GoalRow[];
}

function computeCashflow(w: CashflowWiring): { cashflow: CashflowPlan | null; cashflowWarning: string | null } {
  try {
    const nextMonth = addMonthsYm(w.month, 1);
    const creditIds = new Set(w.cards.map((c) => c.external_id));
    const bills: CashflowBill[] = w.allRecurring
      .filter((r) => isRecurringValidInMonth(r, w.month) || isRecurringValidInMonth(r, nextMonth))
      .map((r) => ({
        id: r.id,
        name: r.name,
        amount_cents: r.amount_cents,
        due_day: r.due_day,
        category: r.category,
        on_card: r.on_card,
        // A conta fixa não guarda em qual cartão é cobrada: sem card_id ela só não sai da conta corrente.
        card_id: null,
        active: true,
        start_month: r.start_month ?? null,
        end_month: r.end_month ?? null,
        installments_total: r.installments_total ?? null,
        paid: r.paid,
      }));
    const cardTxs: CashflowCardTx[] = w.cards.flatMap((c) =>
      c.history.map((t) => ({
        occurred_on: t.occurred_on,
        amount_cents: t.amount_cents,
        kind: t.kind,
        category: t.category,
        description: t.description,
        account_external_id: t.account_external_id,
      })),
    );
    const cashflow = buildCashflow({
      today: w.today,
      bankBalanceCents: w.bankBalanceCents ?? 0,
      incomeSources: w.incomeSources.map((s) => ({
        id: s.id,
        name: s.name,
        amount_cents: s.amount_cents,
        pay_day: s.pay_day,
        kind: s.kind,
        start_month: s.start_month,
        end_month: s.end_month,
        active: s.active,
      })),
      cards: w.accounts
        .filter((a) => a.type === "CREDIT")
        .map((a) => ({
          id: a.id,
          name: a.display_name,
          external_id: a.external_id,
          closing_day: a.closing_day,
          due_day: a.due_day,
          planned_pay_day: a.planned_pay_day,
          next_close_date: a.next_close_date,
          next_due_date: a.next_due_date,
          balance_cents: a.balance_cents,
          include_in_balance: a.include_in_balance,
        })),
      cardTxs,
      bills,
      goals: goalContributionsFromGoals(w.goals, w.today),
      cardSpendShare: computeCardSpendShare(w.rawTxs, creditIds, `${w.month}-01`),
      // Parcelas futuras de empréstimos/carnês vêm SÓ daqui (nunca de recurring_expenses).
      loans: cashflowLoans(w.loans),
    });
    return { cashflow, cashflowWarning: null };
  } catch (err) {
    console.error("[plan-data] buildCashflow falhou:", err instanceof Error ? err.message : err);
    return { cashflow: null, cashflowWarning: "Não foi possível calcular o fluxo de caixa dos cartões agora." };
  }
}

/* ------------------------------ Empréstimos ------------------------------ */

interface LoanPaymentRow {
  loan_id: string;
  installment_number: number | string;
  transaction_id: string | null;
  paid_on: string | null;
}

/** Linhas de loans + loan_payments → LoanView (cronograma, restante, saldo devedor), por próxima parcela. */
export function buildLoanViews(rows: readonly LoanDbRow[], payments: readonly LoanPaymentRow[], today: string): LoanView[] {
  const byLoan = new Map<string, LoanPaymentRow[]>();
  for (const p of payments) {
    const list = byLoan.get(p.loan_id) ?? [];
    list.push(p);
    byLoan.set(p.loan_id, list);
  }
  return rows
    .map((r): LoanView => {
      const pays = byLoan.get(r.id) ?? [];
      const payByNumber = new Map(pays.map((p) => [Number(p.installment_number), p]));
      const def = loanDefFromRow(r, [...payByNumber.keys()]);
      const v = loanView(def, today);
      const schedule: LoanInstallmentView[] = v.schedule.map((i) => ({
        ...i,
        transaction_id: payByNumber.get(i.number)?.transaction_id ?? null,
        paid_on: payByNumber.get(i.number)?.paid_on ?? null,
      }));
      const next = v.nextDue ? (schedule[v.nextDue.number - 1] ?? null) : null;
      return {
        id: r.id,
        name: r.name,
        kind: def.kind,
        kind_label: LOAN_KIND_LABEL[def.kind],
        institution: r.institution ?? null,
        source: r.source === "open_finance" ? "open_finance" : "manual",
        installment_cents: def.installment_cents,
        installments_total: def.installments_total,
        paid_count: v.paidCount,
        first_due_date: def.first_due_date,
        due_day: def.due_day,
        monthly_rate: def.monthly_rate ?? null,
        contract_amount_cents: def.contract_amount_cents ?? null,
        match_hint: r.match_hint ?? null,
        pay_account_id: r.pay_account_id ?? null,
        user_locked: !!r.user_locked,
        schedule,
        remaining_count: v.remainingCount,
        remaining_cents: v.remainingCents,
        overdue_count: v.overdueCount,
        overdue_cents: v.overdueCents,
        next_due: next,
        payoff_date: v.payoffDate,
        outstanding_cents: v.outstandingCents,
        outstanding_estimated: v.outstandingEstimated,
        savings_if_payoff_cents: v.savingsIfPayoffCents,
        progress: v.progress,
      };
    })
    .sort(
      (a, b) =>
        (a.next_due?.dueDate ?? "9999").localeCompare(b.next_due?.dueDate ?? "9999") || a.name.localeCompare(b.name),
    );
}

export interface LoanPlannerBill {
  id: string;
  name: string;
  amount_cents: number;
  category: string;
  due_day: number;
  paid: boolean;
  on_card: boolean;
}

/**
 * Parcelas do mês `ym` ("YYYY-MM") como contas fixas do planner (categoria Dívidas, fora do cartão).
 * No mês de hoje, as vencidas de meses anteriores ainda não pagas entram como a pagar hoje.
 */
export function loanBillsForMonth(loans: readonly LoanView[], ym: string, today: string): LoanPlannerBill[] {
  const out: LoanPlannerBill[] = [];
  const isCurrent = ym === today.slice(0, 7);
  for (const l of loans) {
    for (const i of l.schedule) {
      const inMonth = i.dueDate.slice(0, 7) === ym;
      const carried = isCurrent && i.status === "overdue" && i.dueDate.slice(0, 7) < ym;
      if (!inMonth && !carried) continue;
      out.push({
        id: `loan:${l.id}:${i.number}`,
        name: `${l.name} (${i.number}/${l.installments_total})`,
        amount_cents: i.amountCents,
        category: "Dívidas",
        due_day: carried ? Number(today.slice(8, 10)) : Number(i.dueDate.slice(8, 10)),
        paid: i.status === "paid",
        on_card: false,
      });
    }
  }
  return out;
}

/**
 * Separa os empréstimos pagos por uma conta FORA da base do saldo do plano (basis "primary": conta que não
 * é a principal; "included": conta fora do saldo). As parcelas desses saem do dinheiro de outra conta, então
 * não entram no fluxo de caixa, no planner nem no "livre de verdade" — com um aviso. Sem conta de pagamento
 * (ou conta que não existe mais) = conta principal: fica no plano.
 */
export function splitLoansByPayAccount(
  loans: readonly LoanView[],
  accounts: readonly Pick<AccountRow, "id" | "type" | "is_primary" | "include_in_balance" | "display_name">[],
  basisUsed: BalanceBasis | null,
): { inPlan: LoanView[]; warnings: string[] } {
  const inPlan: LoanView[] = [];
  const warnings: string[] = [];
  for (const l of loans) {
    const acc = l.pay_account_id ? accounts.find((a) => a.id === l.pay_account_id && a.type === "BANK") : undefined;
    const outside =
      !!acc && ((basisUsed === "primary" && !acc.is_primary) || (basisUsed === "included" && !acc.include_in_balance));
    if (!outside) {
      inPlan.push(l);
      continue;
    }
    if (l.remaining_count > 0) {
      warnings.push(
        `${l.name}: as parcelas saem da conta ${acc.display_name}, que não entra no saldo do plano — ficaram fora do fluxo de caixa.`,
      );
    }
  }
  return { inPlan, warnings };
}

/** LoanView → entrada do fluxo de caixa (CashflowInput.loans). */
export function cashflowLoans(loans: readonly LoanView[]): NonNullable<CashflowInput["loans"]> {
  return loans.map((l) => ({
    id: l.id,
    name: l.name,
    kind: l.kind,
    installments: l.schedule.map((i) => ({
      number: i.number,
      dueDate: i.dueDate,
      amountCents: i.amountCents,
      paid: i.status === "paid",
    })),
    outstandingCents: l.outstanding_estimated ? null : l.outstanding_cents,
    monthlyRate: l.monthly_rate,
  }));
}
