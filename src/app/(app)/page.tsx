import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { incomeForMonth } from "@/lib/income";
import { summarizeMonth, type Tx } from "@/lib/insights";
import { formatBRL, formatPercent } from "@/lib/money";
import { MonthNav } from "@/components/month-nav";
import { LEVEL_META, LevelBadge } from "@/components/level";
import { BankIcon, CardIcon, CheckCircleIcon, InfoIcon, ListIcon, QrIcon, WalletIcon, XCircleIcon } from "@/components/icons";
import { SyncNowButton } from "@/components/sync-now-button";
import { PageSkeleton } from "@/components/skeleton";
import { STATUS_TEXT, statusMeta } from "@/components/plan-status";
import { DataHealthBanner } from "@/components/data-health-banner";
import { PaydayAllowance } from "@/components/payday-allowance";
import { AllowanceLine, ClosingReviewCard, LowestBalanceAlert, dayNum, dm, linkCls as cfLinkCls } from "@/components/cashflow-ui";
import type { MonthPlanData } from "@/lib/plan-data";
import { compactAllowances } from "@/lib/allowance-view";
import { currentMonth, monthKey, monthLabel, monthRange, parseMonthParam, shiftMonth } from "./_lib/month";
import { getMonthPlan } from "./_lib/plan";
import { nowMs, timeAgo } from "./_lib/format";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function HomePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton rows={4} />}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}

async function Dashboard({ searchParams }: { searchParams: SearchParams }) {
  const { mes } = await searchParams;
  const { supabase } = await requireUser();
  const month = parseMonthParam(mes);
  const isCurrentMonth = monthKey(month) === monthKey(currentMonth());
  // Dispara o plano do mês já (memoizado por requisição) para carregar em paralelo com as consultas abaixo;
  // o card <PlanSummary> reaproveita a mesma promessa e trata o erro.
  if (isCurrentMonth) getMonthPlan().catch(() => {});
  const prevMonth = shiftMonth(month, -1);
  const cur = monthRange(month);
  const prev = monthRange(prevMonth);

  const cols = "occurred_on, description, amount_cents, kind, category";
  const [txRes, prevRes, incomeRes] = await Promise.all([
    supabase.from("transactions").select(cols).gte("occurred_on", cur.from).lte("occurred_on", cur.to),
    supabase.from("transactions").select(cols).gte("occurred_on", prev.from).lte("occurred_on", prev.to),
    supabase.from("income_sources").select("amount_cents, active, start_month, end_month"),
  ]);

  const txs = (txRes.data ?? []).map((t) => ({ ...t, category: t.category ?? "Outros" })) as Tx[];
  const prevTxs = (prevRes.data ?? []).map((t) => ({ ...t, category: t.category ?? "Outros" })) as Tx[];
  // Renda cadastrada válida no mês exibido (respeita início/fim de cada fonte).
  const declaredIncome = incomeForMonth(
    (incomeRes.data ?? []).map((r) => ({ ...r, amount_cents: Number(r.amount_cents) })),
    cur.from.slice(0, 7),
  );
  const loadError = txRes.error || prevRes.error || incomeRes.error;

  const s = summarizeMonth(txs, declaredIncome, prevTxs);
  const isEmpty = txs.length === 0 && declaredIncome === 0;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold">Início</h1>
        <MonthNav path="/" month={month} current={currentMonth()} />
      </header>

      <Suspense fallback={<div className="card h-40 motion-safe:animate-pulse" role="status" aria-label="Carregando saldo de hoje" />}>
        <TodayBalanceHero />
      </Suspense>

      {isCurrentMonth && (
        <Suspense fallback={<div className="card h-20 motion-safe:animate-pulse" role="status" aria-label="Carregando fechamento dos cartões" />}>
          <ClosingSection />
        </Suspense>
      )}

      {isCurrentMonth && !isEmpty && (
        <Suspense fallback={<div className="card h-44 motion-safe:animate-pulse" role="status" aria-label="Carregando plano do mês" />}>
          <PlanSummary />
        </Suspense>
      )}

      {loadError && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Não foi possível carregar todos os dados. Tente atualizar a página.
        </p>
      )}

      {isEmpty ? (
        <EmptyState monthName={monthLabel(month)} />
      ) : (
        <>
          <section aria-labelledby="resumo" className="flex flex-col gap-3">
            <h2 id="resumo" className="sr-only">
              Resumo do mês
            </h2>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard
                label="Renda"
                value={formatBRL(s.incomeCents)}
                hint={
                  s.incomeSource === "transações"
                    ? "Receitas lançadas"
                    : s.incomeSource === "renda cadastrada"
                      ? "Renda cadastrada"
                      : "Sem renda cadastrada"
                }
              />
              <StatCard label="Gastos" value={formatBRL(s.expenseCents)} hint={s.investedCents > 0 ? "Consumo (sem investimentos)" : "Consumo do mês"}
              />
              <StatCard
                label="Saldo"
                value={formatBRL(s.balanceCents)}
                tone={s.balanceCents < 0 ? "bad" : s.balanceCents > 0 ? "good" : undefined}
                hint={s.balanceCents < 0 ? "Gastou mais do que ganhou" : "Renda − gastos"}
              />
              <StatCard
                label="Taxa de poupança"
                value={s.savingsRate === null ? "—" : formatPercent(s.savingsRate)}
                tone={s.savingsRate === null ? undefined : s.savingsRate >= 0.2 ? "good" : s.savingsRate >= 0.1 ? "warn" : "bad"}
                hint="Meta: 20% ou mais"
              />
            </div>
            {s.investedCents > 0 && (
              <div className="card flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400">Investido no mês</p>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400">Aportes contam como poupança, não como gasto</p>
                </div>
                <p className="flex items-center gap-1.5 text-xl font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                  <CheckCircleIcon width={18} height={18} className="shrink-0" />
                  {formatBRL(s.investedCents)}
                </p>
              </div>
            )}
            {s.incomeSource === "nenhuma" && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Cadastre sua renda mensal em{" "}
                <Link href="/renda" className="font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400">
                  Renda
                </Link>{" "}
                para ver saldo, taxa de poupança e indicadores.
              </p>
            )}
          </section>

          {s.indicators.length > 0 && (
            <section aria-labelledby="indicadores" className="card flex flex-col gap-3">
              <h2 id="indicadores" className="text-lg font-semibold">
                Indicadores
              </h2>
              <ul className="flex flex-col divide-y divide-border">
                {s.indicators.map((ind) => {
                  const m = LEVEL_META[ind.level];
                  return (
                    <li key={ind.label} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <m.Icon className={`mt-0.5 shrink-0 ${m.text}`} />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{ind.label}</p>
                        <p className="text-sm text-neutral-600 dark:text-neutral-400">{ind.hint}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className={`font-semibold tabular-nums ${m.text}`}>{ind.value}</span>
                        <LevelBadge level={ind.level} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {s.tips.length > 0 && (
            <section aria-labelledby="dicas" className="card flex flex-col gap-3">
              <h2 id="dicas" className="text-lg font-semibold">
                O que cortar / dicas
              </h2>
              <ul className="flex flex-col gap-2">
                {s.tips.map((tip, i) => {
                  const m = LEVEL_META[tip.level];
                  return (
                    <li key={i} className={`flex gap-3 rounded-xl border p-3 ${m.border} ${m.bg}`}>
                      <m.Icon className={`mt-0.5 shrink-0 ${m.text}`} />
                      <div className="min-w-0">
                        <p className="font-medium">
                          <span className="sr-only">{m.label}: </span>
                          {tip.title}
                        </p>
                        <p className="text-sm text-neutral-700 dark:text-neutral-300">{tip.detail}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section aria-labelledby="categorias" className="card flex flex-col gap-3">
            <h2 id="categorias" className="text-lg font-semibold">
              Gastos por categoria
            </h2>
            {s.byCategory.length === 0 ? (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">Nenhum gasto lançado neste mês.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {s.byCategory.map((c) => {
                  const ofExpenses = s.expenseCents > 0 ? c.cents / s.expenseCents : 0;
                  const width = Math.max(2, Math.round((c.cents / s.byCategory[0].cents) * 100));
                  return (
                    <li key={c.category}>
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="font-medium">{c.category}</span>
                        <span className="tabular-nums">
                          {formatBRL(c.cents)}{" "}
                          <span className="text-neutral-600 dark:text-neutral-400">({formatPercent(ofExpenses)} dos gastos)</span>
                        </span>
                      </div>
                      <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" aria-hidden="true">
                        <div className="h-full rounded-full bg-emerald-600 dark:bg-emerald-500" style={{ width: `${width}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {s.topMerchants.length > 0 && (
            <section aria-labelledby="estabelecimentos" className="card flex flex-col gap-3">
              <h2 id="estabelecimentos" className="text-lg font-semibold">
                Onde mais gastou
              </h2>
              <ol className="flex flex-col divide-y divide-border">
                {s.topMerchants.map((m, i) => (
                  <li key={m.name} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-black/5 text-sm font-semibold dark:bg-white/10">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{m.name}</p>
                      <p className="text-sm text-neutral-600 dark:text-neutral-400">
                        {m.count} {m.count === 1 ? "compra" : "compras"}
                      </p>
                    </div>
                    <span className="font-semibold tabular-nums">{formatBRL(m.cents)}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          <p className="text-center text-sm">
            <Link href={`/lancamentos?mes=${monthKey(month)}`} className="font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400">
              Ver lançamentos de {monthLabel(month).toLowerCase()}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

/** Card compacto do plano do mês (status, quanto pode gastar por dia, 2 ações e saldo em conta). */
async function PlanSummary() {
  let data;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return null; // o restante do Início já mostra o aviso de erro de carregamento
  }
  const { plan, planBalanceCents } = data;
  const f = plan.forecast;
  const top = plan.actions.slice(0, 2);
  const m = statusMeta(f.status);
  const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";

  if (f.incomeSource === "nenhuma") {
    return (
      <section aria-labelledby="plano-mes" className="card flex flex-col gap-2">
        <h2 id="plano-mes" className="text-lg font-semibold">
          Plano do mês
        </h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          <Link href="/renda" className={linkCls}>
            Cadastre sua renda
          </Link>{" "}
          para saber quanto pode gastar por dia e se o mês fecha no verde.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="plano-mes" className={`flex flex-col gap-3 rounded-2xl border p-4 ${m.border} ${m.bg}`}>
      <div className="flex items-start gap-3">
        <m.Icon width={28} height={28} className={`shrink-0 ${m.text}`} />
        <div className="min-w-0 flex-1">
          <h2 id="plano-mes" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
            Plano do mês
          </h2>
          <p className={`text-lg font-semibold ${m.text}`}>{STATUS_TEXT[f.status]}</p>
          <p className="text-sm">
            {plan.dailyAllowanceCents > 0 ? (
              <>
                Pode gastar <strong className="tabular-nums">{formatBRL(plan.dailyAllowanceCents)}/dia</strong> até o dia {plan.daysInMonth}
              </>
            ) : (
              <>Segure os gastos variáveis até o dia {plan.daysInMonth}</>
            )}
          </p>
        </div>
      </div>
      {data.cashflow && planBalanceCents != null ? (
        <>
          <AllowanceLine allowance={compactAllowances(data.cashflow.allowances, 1).ranges[0] ?? data.cashflow.allowance} compact />
          <LowestBalanceAlert cashflow={data.cashflow} />
        </>
      ) : (
        <PaydayAllowance plan={plan} compact />
      )}
      {planBalanceCents == null && (
        <p className="rounded-xl bg-card px-3 py-2 text-sm">
          <Link href="/bancos" className={linkCls}>
            Informe o saldo da sua conta
          </Link>{" "}
          para saber quanto pode gastar até o salário.
        </p>
      )}
      {f.otherInflowCents > 0 && (
        <p className="flex items-baseline justify-between gap-2 px-1 text-sm">
          <span>
            Outras entradas <span className="text-neutral-600 dark:text-neutral-400">(não contam como renda)</span>
          </span>
          <span className="shrink-0 tabular-nums">{formatBRL(f.otherInflowCents)}</span>
        </p>
      )}
      <DataHealthBanner health={data.dataHealth} enabled={data.openFinanceEnabled} />
      {top.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-sm" aria-label="Principais ações do plano">
          {top.map((a) => (
            <li key={a.id} className="flex items-baseline justify-between gap-3 rounded-xl bg-card px-3 py-2">
              <span className="min-w-0">{a.title}</span>
              {a.monthlySavingCents > 0 && (
                <span className="shrink-0 font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                  +{formatBRL(a.monthlySavingCents)}/mês
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <Link href="/plano" className="btn-secondary text-center">
        Ver plano completo
      </Link>
    </section>
  );
}

/**
 * "Saldo hoje": o dinheiro que existe agora na conta principal (base do plano), com o que já está
 * comprometido (faturas abertas, empréstimos/carnês) e o "livre de verdade". Sempre o retrato de hoje.
 */
async function TodayBalanceHero() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return null; // o restante do Início já mostra o aviso de erro de carregamento
  }
  const now = nowMs(); // depois de ler dados da requisição (Cache Components)
  const { todayBalances: tb, primaryAccount, balanceBasisUsed, accounts } = data;
  const banks = accounts.filter((a) => a.type === "BANK");
  const muted = "text-neutral-600 dark:text-neutral-400";
  const red = "text-red-700 dark:text-red-400";

  if (!banks.length) {
    return (
      <section aria-labelledby="saldo-hoje" className="card flex flex-col gap-2">
        <h2 id="saldo-hoje" className="flex items-center gap-2 text-sm font-medium text-neutral-700 dark:text-neutral-300">
          <BankIcon width={18} height={18} className="shrink-0" />
          Saldo hoje
        </h2>
        <p className="text-sm">
          <Link href="/bancos" className={cfLinkCls}>
            Informe o saldo da sua conta
          </Link>{" "}
          (à mão ou pelo Open Finance) para ver quanto você tem hoje e quanto está livre de verdade.
        </p>
      </section>
    );
  }

  const usesPrimary = balanceBasisUsed === "primary" && primaryAccount != null && tb.primaryCents != null;
  const heroCents = usesPrimary ? tb.primaryCents! : (data.planBalanceCents ?? 0);
  const heroLabel = usesPrimary ? primaryAccount!.display_name : "Soma das contas no saldo";
  // Outras contas: só informativo quando o plano usa a principal e há mais contas somando no saldo.
  const otherIncluded = banks.filter((a) => a.include_in_balance && a.id !== primaryAccount?.id);
  const othersCents =
    usesPrimary && otherIncluded.length > 0 && tb.includedBankCents != null
      ? tb.includedBankCents - (primaryAccount!.include_in_balance ? tb.primaryCents! : 0)
      : null;

  const hasOf = accounts.some((a) => a.source === "open_finance") || data.items.length > 0;
  const showSync = data.openFinanceEnabled && hasOf;
  const primaryManual = usesPrimary && primaryAccount!.source === "manual";
  const updatedIso = showSync && !primaryManual ? data.lastSyncAt : usesPrimary ? (primaryAccount!.override_at ?? primaryAccount!.updated_at) : null;

  return (
    <section
      aria-labelledby="saldo-hoje"
      className="flex flex-col gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="saldo-hoje" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
            Saldo hoje
          </h2>
          <p className="flex items-center gap-1.5 text-sm font-medium break-words">
            <BankIcon width={16} height={16} className="shrink-0 text-emerald-700 dark:text-emerald-400" />
            {heroLabel}
          </p>
        </div>
        <Link href="/bancos" className={`inline-flex min-h-11 shrink-0 items-center text-sm ${cfLinkCls}`}>
          Contas
        </Link>
      </div>
      <p className={`text-4xl font-semibold tracking-tight tabular-nums ${heroCents < 0 ? red : ""}`}>{formatBRL(heroCents)}</p>

      <dl className="flex flex-col gap-1 border-t border-emerald-200 pt-2 text-sm dark:border-emerald-900">
        {othersCents != null && (
          <div className="flex items-baseline justify-between gap-3">
            <dt className={muted}>
              Outras contas <span className="text-xs">(não entram no plano)</span>
            </dt>
            <dd className={`tabular-nums ${muted}`}>{formatBRL(othersCents)}</dd>
          </div>
        )}
        {tb.cardsOpenCents > 0 && (
          <div className="flex items-baseline justify-between gap-3">
            <dt>
              −{" "}
              <Link href="/cartoes" className={cfLinkCls}>
                Faturas abertas
              </Link>
            </dt>
            <dd className="tabular-nums">{formatBRL(tb.cardsOpenCents)}</dd>
          </div>
        )}
        {tb.loansDueSoonCents > 0 && (
          <div className="flex items-baseline justify-between gap-3">
            <dt>
              −{" "}
              <Link href="/emprestimos" className={cfLinkCls}>
                Parcelas até o próximo salário
              </Link>{" "}
              ({dm(tb.loansDueSoonUntil)})
            </dt>
            <dd className="tabular-nums">{formatBRL(tb.loansDueSoonCents)}</dd>
          </div>
        )}
        {tb.netCents != null && (
          <div className="flex items-baseline justify-between gap-3 border-t border-emerald-200 pt-1 font-semibold dark:border-emerald-900">
            <dt>= Livre de verdade</dt>
            <dd className={`flex items-center gap-1 tabular-nums ${tb.netCents < 0 ? red : ""}`}>
              {tb.netCents < 0 && <XCircleIcon width={16} height={16} className="shrink-0" />}
              {formatBRL(tb.netCents)}
              {tb.netCents < 0 && <span className="sr-only"> (negativo)</span>}
            </dd>
          </div>
        )}
      </dl>
      {tb.loansOutstandingCents > 0 && (
        <p className={`flex items-baseline justify-between gap-3 text-sm ${muted}`}>
          <span>
            Dívida total em{" "}
            <Link href="/emprestimos" className="underline underline-offset-4">
              empréstimos/carnês
            </Link>
            :
          </span>
          <span className="tabular-nums">{formatBRL(tb.loansOutstandingCents)}</span>
        </p>
      )}
      <details className="group text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-xl text-neutral-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-neutral-300 [&::-webkit-details-marker]:hidden">
          <InfoIcon width={16} height={16} className="shrink-0" />
          O que é “livre de verdade”?
        </summary>
        <p className={`pb-1 ${muted}`}>
          É o saldo {usesPrimary ? "da conta principal" : "das contas no saldo"} menos o que esse dinheiro já tem que pagar: as faturas
          abertas dos cartões e as parcelas de empréstimos e carnês que vencem até o próximo salário (as atrasadas também). A dívida
          total dos empréstimos aparece à parte: ela é paga aos poucos, com os próximos salários. Se ficar negativo, o dinheiro de hoje
          ainda não cobre o que já está comprometido.
        </p>
      </details>

      {(updatedIso || showSync) && (
        <div className="flex flex-col gap-2">
          {updatedIso && (
            <p className={`text-xs ${muted}`}>
              Atualizado <time dateTime={updatedIso}>{timeAgo(updatedIso, now)}</time>
              {showSync && data.lastSyncStatus.kind === "error" && <span className={red}> · a última sincronização falhou</span>}
            </p>
          )}
          {showSync && <SyncNowButton />}
        </div>
      )}
    </section>
  );
}

/**
 * "Próximo fechamento": na janela de revisão (checkpoint ≤ hoje ≤ fechamento) um card de revisão por cartão;
 * fora dela, uma linha compacta com o próximo checkpoint. Não renderiza sem cartões.
 */
async function ClosingSection() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return null;
  }
  const cf = data.cashflow;
  if (!cf) {
    if (!data.cards.length || !data.cashflowWarning) return null;
    return (
      <p role="status" className="card text-sm text-neutral-600 dark:text-neutral-400">
        {data.cashflowWarning}
      </p>
    );
  }
  if (!cf.cards.length) return null;
  const extById = new Map(data.cards.map((c) => [c.account_id, c.external_id]));
  const hasOf = data.accounts.some((a) => a.source === "open_finance") || data.items.length > 0;
  const showSync = data.openFinanceEnabled && hasOf;
  const reviews = cf.closingReviews.filter((r) => r.inWindow);

  if (reviews.length) {
    return (
      <section aria-labelledby="proximo-fechamento" className="flex flex-col gap-3">
        <h2 id="proximo-fechamento" className="sr-only">
          Próximo fechamento
        </h2>
        {reviews.map((r) => (
          <ClosingReviewCard key={r.cardId} review={r} externalId={extById.get(r.cardId) ?? null} showSync={showSync} />
        ))}
      </section>
    );
  }

  const next = cf.nextCheckpoint;
  if (!next) return null;
  const n = next.daysToCheckpoint;
  return (
    <section aria-labelledby="proximo-fechamento" className="card flex items-center gap-3">
      <CardIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
      <div className="min-w-0 flex-1">
        <h2 id="proximo-fechamento" className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
          Próximo fechamento
        </h2>
        <p className="text-sm">
          Próximo checkpoint: <strong>{next.name}</strong> em {n} {n === 1 ? "dia" : "dias"} (dia {dayNum(next.checkpointDate)})
          <span className="text-neutral-600 dark:text-neutral-400"> · fecha dia {dayNum(next.closeDate)}</span>
        </p>
      </div>
      <Link href="/cartoes" className={`shrink-0 text-sm ${cfLinkCls} inline-flex min-h-11 items-center`}>
        Cartões
      </Link>
    </section>
  );
}

function StatCard({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "good" | "warn" | "bad" }) {
  const m = tone ? LEVEL_META[tone] : null;
  return (
    <div className="card flex flex-col gap-1">
      <p className="text-sm text-neutral-600 dark:text-neutral-400">{label}</p>
      <p className={`flex items-center gap-1.5 text-xl font-semibold tabular-nums ${m?.text ?? ""}`}>
        {m && <m.Icon width={18} height={18} className="shrink-0" />}
        <span className="truncate">{value}</span>
      </p>
      {hint && <p className="text-xs text-neutral-600 dark:text-neutral-400">{hint}</p>}
      {m && <span className="sr-only">Situação: {m.label}</span>}
    </div>
  );
}

function EmptyState({ monthName }: { monthName: string }) {
  const steps = [
    { href: "/renda", Icon: WalletIcon, title: "Cadastre sua renda", text: "Salário e outras entradas fixas, para calcular saldo e poupança." },
    { href: "/nota", Icon: QrIcon, title: "Leia uma nota fiscal", text: "Aponte a câmera para o QR Code da NFC-e e a compra entra com os itens." },
    { href: "/bancos", Icon: BankIcon, title: "Informe seu saldo", text: "Cadastre suas contas à mão ou conecte o Open Finance (opcional)." },
    { href: "/lancamentos", Icon: ListIcon, title: "Ou lance manualmente", text: "Registre um gasto ou receita em segundos." },
  ];
  return (
    <section aria-labelledby="comecar" className="card flex flex-col gap-4">
      <div>
        <h2 id="comecar" className="text-lg font-semibold">
          Nada por aqui em {monthName.toLowerCase()}
        </h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Comece por um destes passos para ver seu resumo, indicadores e dicas do que cortar.
        </p>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {steps.map(({ href, Icon, title, text }) => (
          <li key={href}>
            <Link
              href={href}
              className="flex h-full min-h-11 gap-3 rounded-xl border border-border p-3 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5"
            >
              <Icon className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
              <span>
                <span className="block font-medium">{title}</span>
                <span className="block text-sm text-neutral-600 dark:text-neutral-400">{text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
