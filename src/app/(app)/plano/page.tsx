import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { CATEGORIES } from "@/lib/categorize";
import { formatBRL, formatPercent } from "@/lib/money";
import { LOAN_KIND_LABEL } from "@/lib/loans";
import type { Level } from "@/lib/insights";
import type { MonthPlanData } from "@/lib/plan-data";
import type { GoalPlan, PlanAction } from "@/lib/planner";
import { LEVEL_META, LevelBadge } from "@/components/level";
import { ProgressBar, STATUS_TEXT, statusMeta } from "@/components/plan-status";
import { SyncNowButton } from "@/components/sync-now-button";
import { DataHealthBanner } from "@/components/data-health-banner";
import { PaydayAllowance } from "@/components/payday-allowance";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { AlertIcon, BankIcon, CalendarIcon, CardIcon, InfoIcon, PiggyIcon, PlusIcon, RepeatIcon, TargetIcon, WalletIcon } from "@/components/icons";
import { AllowanceLine, LowestBalanceAlert, dm as dmShort } from "@/components/cashflow-ui";
import { DEBT_COMMITMENT_ALERT_SHARE, type CashflowAction, type CashflowEvent, type CashflowPlan } from "@/lib/cashflow";
import { PageSkeleton } from "@/components/skeleton";
import { deleteGoal } from "../planning-actions";
import { getMonthPlan } from "../_lib/plan";
import { centsToInput, formatDateBR, formatMonthYear, pct, timeAgo } from "../_lib/format";
import { AddGoalForm, AddToGoalForm } from "./goal-forms";
import { ApplySuggestedForm, CategoryLimitForm } from "./budget-forms";

export const metadata: Metadata = { title: "Plano · Finanças" };

const muted = "text-neutral-600 dark:text-neutral-400";
const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";

export default function PlanoPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={5} />}>
      <PlanContent />
    </Suspense>
  );
}

async function PlanContent() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-2xl font-semibold">Plano</h1>
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Não foi possível carregar seus lançamentos para montar o plano. Tente atualizar a página.
        </p>
      </div>
    );
  }
  const { plan } = data;
  const noIncome = plan.forecast.incomeSource === "nenhuma";

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Plano</h1>
        <p className={`text-sm ${muted}`}>
          Seu plano para <span className="capitalize">{formatMonthYear(plan.month)}</span>: quanto dá para gastar, como chegar às metas e onde
          cortar.
        </p>
      </header>

      {data.partial && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          Parte dos dados não carregou agora. O plano foi calculado com o que veio — atualize a página para conferir.
        </p>
      )}

      <CashflowSection data={data} />

      {plan.warnings.length > 0 && (
        <section aria-labelledby="avisos" className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
          <h2 id="avisos" className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
            <AlertIcon className="shrink-0" />
            Atenção
          </h2>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-amber-900 dark:text-amber-100">
            {plan.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      <DataHealthBanner health={data.dataHealth} enabled={data.openFinanceEnabled} />

      {noIncome ? <NoIncome /> : <StatusCard data={data} />}

      <BalanceCard data={data} />
      <LoansSection data={data} />
      <GoalsSection goals={plan.goals} today={plan.today} />
      <ActionsSection actions={plan.actions} cashflowActions={data.cashflow?.actions ?? []} />
      <BudgetsSection data={data} />
    </div>
  );
}

/* ------------------------------ Fluxo de caixa ------------------------------ */

const EVENT_KIND_TEXT: Record<CashflowEvent["kind"], string> = { renda: "Entrada", conta: "Conta", fatura: "Fatura", meta: "Meta", emprestimo: "Parcela" };

function CashflowSection({ data }: { data: MonthPlanData }) {
  const cf = data.cashflow;
  if (!cf) {
    if (!data.cashflowWarning) return null;
    return (
      <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
        <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
        {data.cashflowWarning}
      </p>
    );
  }
  const hasBalance = data.planBalanceCents != null;
  const noEvents = cf.timeline.length === 0;

  return (
    <section aria-labelledby="fluxo" className="card flex flex-col gap-4">
      <div>
        <h2 id="fluxo" className="flex items-center gap-2 text-lg font-semibold">
          <CalendarIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Fluxo de caixa até {dmShort(cf.horizonEnd)}
        </h2>
        <p className={`text-sm ${muted}`}>
          Entradas, contas, faturas dos cartões (no dia em que você paga) e metas, com o saldo em conta depois de cada uma.
        </p>
      </div>

      {!hasBalance && (
        <p className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          <span>
            <Link href="/bancos" className={linkCls}>
              Informe o saldo da conta
            </Link>{" "}
            para ver o saldo dia a dia e quanto pode gastar até cada salário.
          </span>
        </p>
      )}

      {hasBalance && (
        <>
          <LowestBalanceAlert cashflow={cf} />
          {cf.allowances.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold tracking-wide uppercase">Quanto pode gastar</h3>
              <ul className="flex flex-col gap-2">
                {cf.allowances.map((al) => (
                  <li key={al.fromDate}>
                    <AllowanceLine allowance={al} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {cf.warnings.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 rounded-xl border border-amber-200 bg-amber-50 p-3 pl-8 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          {cf.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}

      {noEvents ? (
        <p className={`text-sm ${muted}`}>
          Nada agendado até {dmShort(cf.horizonEnd)}. Cadastre o dia do salário em{" "}
          <Link href="/renda" className={linkCls}>
            Renda
          </Link>{" "}
          e o ciclo dos cartões em{" "}
          <Link href="/cartoes" className={linkCls}>
            Cartões
          </Link>
          .
        </p>
      ) : (
        <Timeline cf={cf} showBalance={hasBalance} />
      )}
    </section>
  );
}

function Timeline({ cf, showBalance }: { cf: CashflowPlan; showBalance: boolean }) {
  // Ponto mais baixo: o primeiro evento com a data e o saldo do `lowest` (pode ser o saldo de hoje, sem evento).
  const lowestIdx = showBalance ? cf.timeline.findIndex((e) => e.date === cf.lowest.date && e.balanceAfterCents === cf.lowest.balanceCents) : -1;
  const lowLevel: Level = cf.goesNegative ? "bad" : cf.belowFloor ? "warn" : "good";
  const lm = LEVEL_META[lowLevel];
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold tracking-wide uppercase">Linha do tempo</h3>
      {showBalance && (
        <p className="flex justify-between gap-2 px-1 text-sm">
          <span>Saldo hoje</span>
          <strong className={`tabular-nums ${cf.startBalanceCents < 0 ? LEVEL_META.bad.text : ""}`}>{formatBRL(cf.startBalanceCents)}</strong>
        </p>
      )}
      <ol className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {cf.timeline.map((e, i) => {
          const isLow = i === lowestIdx;
          const income = e.amountCents > 0;
          return (
            <li key={e.id} className={`flex items-start gap-3 p-3 ${isLow ? `${lm.bg}` : ""}`}>
              <time dateTime={e.date} className="w-11 shrink-0 pt-0.5 text-sm font-semibold tabular-nums">
                {dmShort(e.date)}
              </time>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium break-words">
                  <span className="sr-only">{EVENT_KIND_TEXT[e.kind]}: </span>
                  {e.label}
                </p>
                <p className="mt-0.5 flex flex-wrap gap-1 text-xs">
                  {e.overdue && (
                    <span className={`rounded-full border px-2 py-0.5 font-semibold ${LEVEL_META.bad.text} ${LEVEL_META.bad.border}`}>Atrasada</span>
                  )}
                  {e.estimated && <span className="rounded-full border border-border px-2 py-0.5 font-medium">Estimada</span>}
                  {isLow && (
                    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${lm.text} ${lm.border}`}>
                      <lm.Icon width={12} height={12} />
                      Ponto mais baixo
                    </span>
                  )}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className={`text-sm font-semibold tabular-nums ${income ? "text-emerald-700 dark:text-emerald-400" : ""}`}>
                  <span className="sr-only">{income ? "Entrada de " : "Saída de "}</span>
                  {income ? "+" : "−"}
                  {formatBRL(Math.abs(e.amountCents))}
                </p>
                {showBalance && (
                  <p className={`text-xs tabular-nums ${e.balanceAfterCents < 0 ? LEVEL_META.bad.text : muted}`}>
                    <span className="sr-only">Saldo depois: </span>
                    {formatBRL(e.balanceAfterCents)}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {showBalance && (
        <p className="flex justify-between gap-2 px-1 text-sm">
          <span>Saldo em {dmShort(cf.horizonEnd)}</span>
          <strong className={`tabular-nums ${cf.endBalanceCents < 0 ? LEVEL_META.bad.text : ""}`}>{formatBRL(cf.endBalanceCents)}</strong>
        </p>
      )}
      <p className={`text-xs ${muted}`}>
        Reserva mínima considerada: {formatBRL(cf.safetyFloorCents)}. O gasto livre foi planejado até {dmShort(cf.allowanceEnd)}, véspera do salário
        seguinte.
      </p>
    </div>
  );
}

/* ------------------------------ Status do mês ------------------------------ */

function NoIncome() {
  return (
    <section aria-labelledby="sem-renda" className="card flex flex-col gap-3">
      <h2 id="sem-renda" className="flex items-center gap-2 text-lg font-semibold">
        <WalletIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
        Cadastre sua renda para montar o plano
      </h2>
      <p className={`text-sm ${muted}`}>
        Sem saber quanto entra por mês, não dá para calcular quanto você pode gastar por dia nem se o mês fecha no verde.
      </p>
      <Link href="/renda" className="btn-primary text-center">
        Cadastrar renda
      </Link>
    </section>
  );
}

function StatusCard({ data }: { data: MonthPlanData }) {
  const { plan } = data;
  const f = plan.forecast;
  const m = statusMeta(f.status);
  const afterGoals = f.projectedBalanceCents - f.goalNeedCents;

  return (
    <section aria-labelledby="status-mes" className={`flex flex-col gap-4 rounded-2xl border p-4 ${m.border} ${m.bg}`}>
      <div className="flex items-start gap-3">
        <m.Icon width={32} height={32} className={`shrink-0 ${m.text}`} />
        <div className="min-w-0">
          <h2 id="status-mes" className={`text-xl font-semibold ${m.text}`}>
            {STATUS_TEXT[f.status]}
          </h2>
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            Saldo previsto no fim do mês:{" "}
            <strong className={`tabular-nums ${f.projectedBalanceCents < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
              {formatBRL(f.projectedBalanceCents)}
            </strong>
          </p>
        </div>
      </div>

      <div className="rounded-xl bg-card p-4">
        {plan.dailyAllowanceCents > 0 ? (
          <p className="text-lg leading-snug">
            Você pode gastar <strong className="text-2xl font-semibold tabular-nums">{formatBRL(plan.dailyAllowanceCents)}</strong> por dia
            até o dia {plan.daysInMonth}.
          </p>
        ) : (
          <p className="text-lg leading-snug">
            <strong>Segure os gastos variáveis</strong> até o dia {plan.daysInMonth}: o orçamento livre do mês já foi usado.
          </p>
        )}
        <p className={`mt-1 text-sm ${muted}`}>
          {plan.remainingDays} {plan.remainingDays === 1 ? "dia restante" : "dias restantes"}, contando hoje.
          {f.goalNeedCents > 0 && " Já descontando o que vai para as metas."}
        </p>
      </div>

      {/* Com o fluxo de caixa (seção do topo), o "até o salário" vem dele; o antigo só sem saldo/fluxo. */}
      {!(data.cashflow && data.planBalanceCents != null) && <PaydayAllowance plan={plan} />}

      <dl className="flex flex-col gap-1.5 text-sm">
        <Row label={f.incomeSource === "transações" ? "Renda (receitas lançadas)" : "Renda cadastrada"} value={formatBRL(f.incomeCents)} />
        <Row
          label={
            <>
              − Contas fixas{" "}
              {f.fixedUnpaidCents > 0 && <span className={muted}>({formatBRL(f.fixedUnpaidCents)} a pagar)</span>}
            </>
          }
          value={formatBRL(f.fixedCents)}
        />
        <Row
          label={
            <>
              − Gastos variáveis previstos <span className={muted}>({formatBRL(f.variableSpentCents)} já gastos)</span>
            </>
          }
          value={formatBRL(f.variableProjectedTotalCents)}
        />
        <Row label="= Saldo previsto" value={formatBRL(f.projectedBalanceCents)} strong />
        {f.goalNeedCents > 0 && (
          <>
            <Row label="− Guardar para metas" value={formatBRL(f.goalNeedCents)} />
            <Row
              label="= Sobra depois das metas"
              value={formatBRL(afterGoals)}
              strong
              tone={afterGoals < 0 ? "bad" : undefined}
            />
          </>
        )}
      </dl>
      {(f.otherInflowCents > 0 || (f.incomeSource === "renda cadastrada" && f.salaryReceivedCents > 0)) && (
        <dl className="flex flex-col gap-1 border-t border-black/10 pt-2 text-sm dark:border-white/10">
          {f.incomeSource === "renda cadastrada" && f.salaryReceivedCents > 0 && (
            <Row label="Salário que já entrou" value={formatBRL(f.salaryReceivedCents)} />
          )}
          {f.otherInflowCents > 0 && (
            <Row
              label={
                <>
                  Outras entradas <span className={muted}>(não contam como renda: Pix recebidos, estornos)</span>
                </>
              }
              value={formatBRL(f.otherInflowCents)}
            />
          )}
        </dl>
      )}
      {f.fixedCents === 0 && (
        <p className={`text-sm ${muted}`}>
          Nenhuma conta fixa cadastrada.{" "}
          <Link href="/contas-fixas" className={linkCls}>
            Cadastre aluguel, celular, internet…
          </Link>{" "}
          para uma previsão mais certeira.
        </p>
      )}
    </section>
  );
}

function Row({ label, value, strong, tone }: { label: ReactNode; value: string; strong?: boolean; tone?: Level }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-black/10 pt-1.5 font-semibold dark:border-white/10" : ""}`}>
      <dt className="min-w-0">{label}</dt>
      <dd className={`shrink-0 tabular-nums ${tone ? LEVEL_META[tone].text : ""}`}>{value}</dd>
    </div>
  );
}

/* ------------------------------ Saldo ------------------------------ */

function BalanceCard({ data }: { data: MonthPlanData }) {
  const { plan, accounts, lastSyncAt, lastSyncStatus, planBalanceCents, primaryAccount, openFinanceEnabled } = data;
  const basisPrimary = data.balanceBasisUsed === "primary";
  const banks = accounts.filter((a) => a.type === "BANK" && a.include_in_balance);
  const cards = accounts.filter((a) => a.type === "CREDIT" && a.include_in_balance);
  const excluded = accounts.filter((a) => !a.include_in_balance).length;
  const cash = plan.cash;
  const hasOf = accounts.some((a) => a.source === "open_finance") || data.items.length > 0;

  if (!accounts.length) {
    return (
      <section aria-labelledby="saldo" className="card flex flex-col gap-2">
        <h2 id="saldo" className="flex items-center gap-2 text-lg font-semibold">
          <BankIcon className="shrink-0" />
          Saldo
        </h2>
        <p className={`text-sm ${muted}`}>
          Informe o saldo da sua conta em{" "}
          <Link href="/bancos" className={linkCls}>
            Bancos e saldo
          </Link>{" "}
          (à mão ou pelo Open Finance) para ver quanto pode gastar até o salário.
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="saldo" className="card flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="saldo" className="flex items-center gap-2 text-lg font-semibold">
          <BankIcon className="shrink-0" />
          Saldo
        </h2>
        <Link href="/bancos" className={`text-sm ${linkCls}`}>
          Ajustar saldos
        </Link>
      </div>
      {planBalanceCents != null && (
        <div>
          <p className={`text-sm ${muted}`}>Saldo de hoje que o plano usa</p>
          <p className={`text-2xl font-semibold tabular-nums ${planBalanceCents < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
            {formatBRL(planBalanceCents)}
          </p>
          <p className={`text-sm ${muted}`}>
            {basisPrimary && primaryAccount ? (
              <>
                Só a conta principal: <strong className="text-foreground">{primaryAccount.display_name}</strong>
              </>
            ) : (
              "Soma das contas marcadas no saldo"
            )}{" "}
            ·{" "}
            <Link href="/bancos#base-plano" className={linkCls}>
              mudar
            </Link>
          </p>
        </div>
      )}
      <dl className="flex flex-col gap-1.5 text-sm">
        {!basisPrimary &&
          banks.length > 1 &&
          banks.map((a) => (
            <Row
              key={a.id}
              label={
                <>
                  Conta: {a.display_name}
                  {a.balance_override_cents != null && <span className={muted}> (editado à mão)</span>}
                </>
              }
              value={formatBRL(a.balance_cents)}
            />
          ))}
        {cards.map((a) => (
          <Row
            key={a.id}
            label={
              <>
                − Fatura: {a.display_name}
                {a.credit_limit_cents != null && <span className={muted}> (limite {formatBRL(a.credit_limit_cents)})</span>}
              </>
            }
            value={formatBRL(Math.max(0, a.balance_cents))}
          />
        ))}
        {cash && cards.length > 0 && (
          <Row label="= Livre de verdade" value={formatBRL(cash.netCents)} strong tone={cash.netCents < 0 ? "bad" : undefined} />
        )}
      </dl>
      {excluded > 0 && (
        <p className={`text-xs ${muted}`}>
          {excluded} {excluded === 1 ? "conta fora" : "contas fora"} do saldo (você escolheu não somar).
        </p>
      )}
      {cash && plan.forecast.fixedUnpaidCents > 0 && (
        <p className={`flex items-start gap-2 text-sm ${cash.coversUnpaidFixed ? LEVEL_META.good.text : LEVEL_META.bad.text}`}>
          {cash.coversUnpaidFixed ? <LEVEL_META.good.Icon className="mt-0.5 shrink-0" /> : <LEVEL_META.bad.Icon className="mt-0.5 shrink-0" />}
          {cash.coversUnpaidFixed
            ? `Dá para pagar as contas fixas que faltam (${formatBRL(plan.forecast.fixedUnpaidCents)}).`
            : `O saldo livre não cobre as contas fixas que faltam (${formatBRL(plan.forecast.fixedUnpaidCents)}).`}
        </p>
      )}
      {openFinanceEnabled && hasOf && (
        <>
          <p className={`text-sm ${muted}`}>
            {lastSyncAt ? (
              <>
                Última sincronização <time dateTime={lastSyncAt}>{timeAgo(lastSyncAt)}</time>
                {lastSyncStatus.kind === "error" && <span className="text-red-700 dark:text-red-400"> — falhou: {lastSyncStatus.message}</span>}
                {lastSyncStatus.kind === "running" && " — sincronizando agora…"}.
              </>
            ) : (
              "Ainda não sincronizado."
            )}
          </p>
          <SyncNowButton />
        </>
      )}
    </section>
  );
}

/* ------------------------------ Empréstimos e carnês ------------------------------ */

/** Ações do fluxo de caixa ligadas a empréstimos/carnês (ganham link para /emprestimos). */
function isLoanAction(id: string): boolean {
  return id.startsWith("parcela-vencida:") || id.startsWith("parcela-proxima:") || id.startsWith("antecipar:") || id === "dividas-comprometimento";
}

/** Resumo das parcelas (fora das faturas dos cartões). Some sem empréstimos ativos. */
function LoansSection({ data }: { data: MonthPlanData }) {
  const loans = data.cashflow?.loans ?? [];
  if (!loans.length) return null;
  const monthTotal = loans.reduce((s, l) => s + l.monthlyCommitmentCents, 0);
  const overdue = loans.reduce((s, l) => s + l.overdueCents, 0);
  const share = data.cashflow?.debtCommitmentShare ?? 0;
  const shareLevel: Level | null = share > DEBT_COMMITMENT_ALERT_SHARE ? "warn" : null;

  return (
    <section aria-labelledby="parcelas" className="card flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="parcelas" className="flex items-center gap-2 text-lg font-semibold">
          <RepeatIcon className="shrink-0 text-sky-700 dark:text-sky-400" />
          Parcelas (empréstimos e carnês)
        </h2>
        <Link href="/emprestimos" className={`inline-flex min-h-11 items-center text-sm ${linkCls}`}>
          Gerenciar
        </Link>
      </div>
      <p className={`text-sm ${muted}`}>
        Ficam fora das faturas dos cartões. Cada parcela sai da conta no vencimento e já está na linha do tempo acima.
      </p>
      <dl className="flex flex-col gap-1.5 text-sm">
        <Row label="Compromisso por mês" value={formatBRL(monthTotal)} />
        {data.plan.forecast.incomeCents > 0 && (
          <Row
            label={
              <>
                Comprometimento da renda{" "}
                {shareLevel && <span className={LEVEL_META.warn.text}>(acima de {formatPercent(DEBT_COMMITMENT_ALERT_SHARE)})</span>}
              </>
            }
            value={formatPercent(share)}
            tone={shareLevel ?? undefined}
          />
        )}
        {overdue > 0 && <Row label="Em atraso" value={formatBRL(overdue)} tone="bad" />}
      </dl>
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
        {loans.map((l) => (
          <li key={l.id} className="flex items-start justify-between gap-3 p-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium break-words">
                {l.name}
                {l.kind && <span className={`font-normal ${muted}`}> · {LOAN_KIND_LABEL[l.kind]}</span>}
              </p>
              <p className={`text-xs ${muted}`}>
                {l.remainingCount} de {l.totalInstallments} {l.remainingCount === 1 ? "parcela falta" : "parcelas faltam"}
                {l.payoffDate && <> · quita em {formatMonthYear(l.payoffDate)}</>}
              </p>
              {l.overdueCount > 0 && (
                <p className={`mt-0.5 flex items-center gap-1 text-xs font-semibold ${LEVEL_META.bad.text}`}>
                  <LEVEL_META.bad.Icon width={14} height={14} className="shrink-0" />
                  {l.overdueCount} {l.overdueCount === 1 ? "parcela atrasada" : "parcelas atrasadas"} ({formatBRL(l.overdueCents)})
                </p>
              )}
            </div>
            <div className="shrink-0 text-right">
              {l.nextAmountCents != null && l.nextDueDate ? (
                <>
                  <p className="font-semibold tabular-nums">{formatBRL(l.nextAmountCents)}</p>
                  <p className={`text-xs ${muted}`}>
                    próxima <time dateTime={l.nextDueDate}>{dmShort(l.nextDueDate)}</time>
                  </p>
                </>
              ) : (
                <p className={`text-xs font-semibold ${LEVEL_META.good.text}`}>Quitado</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------ Metas ------------------------------ */

function goalBadge(g: GoalPlan): { level: Level; text: string } {
  if (g.completed) return { level: "good", text: "Concluída" };
  if (g.overdue) return { level: "bad", text: "Prazo vencido" };
  if (g.onTrack) return { level: "good", text: "No ritmo" };
  return { level: "warn", text: "Fora do ritmo" };
}

function GoalsSection({ goals, today }: { goals: GoalPlan[]; today: string }) {
  return (
    <section aria-labelledby="metas" className="card flex flex-col gap-4">
      <h2 id="metas" className="flex items-center gap-2 text-lg font-semibold">
        <TargetIcon className="shrink-0" />
        Metas
      </h2>

      {goals.length === 0 ? (
        <div className="flex flex-col gap-1">
          <p className="font-medium">Você ainda não tem metas.</p>
          <p className={`text-sm ${muted}`}>
            Uma meta (viagem, reserva de emergência, curso) diz ao plano quanto guardar por mês e onde cortar para chegar lá.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {goals.map((g) => {
            const b = goalBadge(g);
            const m = LEVEL_META[b.level];
            const progress = pct(g.savedCents, g.targetCents);
            return (
              <li key={g.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold">{g.name}</h3>
                    <p className={`text-sm ${muted}`}>Até {formatDateBR(g.targetDate)}</p>
                  </div>
                  <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${m.text} ${m.bg} ${m.border}`}>
                    <m.Icon width={14} height={14} />
                    {b.text}
                  </span>
                  <form action={deleteGoal}>
                    <input type="hidden" name="id" value={g.id} />
                    <ConfirmDeleteButton label={`Excluir meta ${g.name}`} confirmText={`Excluir a meta "${g.name}"? Isso não pode ser desfeito.`} />
                  </form>
                </div>

                <div className="flex flex-col gap-1">
                  <ProgressBar value={progress} level={g.completed ? "good" : b.level} />
                  <p className="flex flex-wrap justify-between gap-x-3 text-sm">
                    <span className="tabular-nums">
                      <strong>{formatBRL(g.savedCents)}</strong> de {formatBRL(g.targetCents)} ({progress}%)
                    </span>
                    {!g.completed && <span className={`tabular-nums ${muted}`}>Faltam {formatBRL(g.remainingCents)}</span>}
                  </p>
                </div>

                {!g.completed && (
                  <p className="text-sm">
                    Guarde <strong className="tabular-nums">{formatBRL(g.monthlyNeededCents)}</strong> por mês
                    {g.monthsLeft > 1 ? ` (${g.monthsLeft} meses)` : ""}.
                  </p>
                )}
                {g.message && <p className={`text-sm ${muted}`}>{g.message}</p>}
                {g.suggestedTargetDate && (
                  <p className={`flex items-start gap-2 text-sm ${LEVEL_META.warn.text}`}>
                    <InfoIcon className="mt-0.5 shrink-0" />
                    <span>
                      Data viável com seu orçamento atual: <strong>{formatDateBR(g.suggestedTargetDate)}</strong>.
                    </span>
                  </p>
                )}
                {!g.completed && <AddToGoalForm id={g.id} name={g.name} />}
              </li>
            );
          })}
        </ul>
      )}

      <details open={goals.length === 0} className="group rounded-xl border border-border">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
          <PlusIcon className="shrink-0 text-emerald-700 transition-transform group-open:rotate-45 motion-reduce:transition-none dark:text-emerald-400" />
          {goals.length === 0 ? "Criar minha primeira meta" : "Nova meta"}
        </summary>
        <div className="px-3 pb-3">
          <AddGoalForm today={today} />
        </div>
      </details>
    </section>
  );
}

/* ------------------------------ Plano de ação ------------------------------ */

const PRIORITY_GROUPS: Array<{ priority: number; title: string; level: Level | null }> = [
  { priority: 1, title: "Urgente", level: "bad" },
  { priority: 2, title: "Para sua meta", level: "warn" },
  { priority: 3, title: "Hábitos", level: "good" },
  { priority: 4, title: "Opcional", level: null },
];

interface ActionItem {
  id: string;
  title: string;
  detail: string;
  priority: number;
  monthlySavingCents: number;
}

/** Ações do planner que o fluxo de caixa já cobre com datas (evita duplicar). */
const PLAN_ACTIONS_COVERED_BY_CASHFLOW = new Set(["fatura-maior-que-saldo"]);

function ActionsSection({ actions: planActions, cashflowActions }: { actions: PlanAction[]; cashflowActions: CashflowAction[] }) {
  // Ordem: fechamento dos cartões (já vem por data de fechamento) → fluxo de caixa geral (por prioridade) → planner.
  const closing = cashflowActions.filter((a) => a.group === "fechamento");
  const cfGeneral = cashflowActions.filter((a) => a.group !== "fechamento");
  const seenTitles = new Set(cashflowActions.map((a) => a.title));
  const actions: ActionItem[] = planActions.filter(
    (a) => !seenTitles.has(a.title) && !(cashflowActions.length && PLAN_ACTIONS_COVERED_BY_CASHFLOW.has(a.id)),
  );
  const total = actions.reduce((s, a) => s + a.monthlySavingCents, 0);
  const cfGroups = [
    { id: "acoes-fechamento", title: "Fechamento dos cartões", items: closing, Icon: CardIcon },
    { id: "acoes-fluxo", title: "Fluxo de caixa", items: cfGeneral, Icon: CalendarIcon },
  ];

  return (
    <section aria-labelledby="acoes" className="card flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="acoes" className="flex items-center gap-2 text-lg font-semibold">
          <PiggyIcon className="shrink-0" />
          Plano de ação
        </h2>
        {total > 0 && (
          <p className="text-sm">
            Economia possível: <strong className="text-emerald-700 tabular-nums dark:text-emerald-400">{formatBRL(total)}/mês</strong>
          </p>
        )}
      </div>

      {cfGroups.map(
        (g) =>
          g.items.length > 0 && (
            <div key={g.id} className="flex flex-col gap-2">
              <h3 id={g.id} className="flex items-center gap-2 text-sm font-semibold tracking-wide uppercase">
                <g.Icon width={16} height={16} className="shrink-0 text-violet-700 dark:text-violet-400" />
                {g.title}
              </h3>
              <ul aria-labelledby={g.id} className="flex flex-col gap-2">
                {g.items.map((a) => {
                  const lvl: Level | null = a.priority === 1 ? "bad" : a.priority === 2 ? "warn" : null;
                  return (
                    <li key={a.id} className="flex flex-col gap-1 rounded-xl border border-border p-3">
                      <div className="flex items-start gap-2">
                        <p className="min-w-0 flex-1 font-medium">{a.title}</p>
                        {lvl && <LevelBadge level={lvl} />}
                      </div>
                      <p className="text-sm text-neutral-700 dark:text-neutral-300">{a.detail}</p>
                      {a.date && <p className={`text-xs ${muted}`}>Data: {dmShort(a.date)}</p>}
                      {isLoanAction(a.id) && (
                        <Link href="/emprestimos" className={`inline-flex min-h-11 items-center self-start text-sm ${linkCls}`}>
                          Ver empréstimos e carnês
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ),
      )}

      {actions.length === 0 ? (
        cashflowActions.length === 0 && (
          <p className={`text-sm ${muted}`}>Nada a ajustar por enquanto. Continue lançando seus gastos para o plano ficar mais preciso.</p>
        )
      ) : (
        PRIORITY_GROUPS.map((group) => {
          const items = actions.filter((a) => (group.priority === 4 ? a.priority >= 4 : a.priority === group.priority));
          if (!items.length) return null;
          const headingId = `acoes-p${group.priority}`;
          return (
            <div key={group.priority} className="flex flex-col gap-2">
              <h3 id={headingId} className="flex items-center gap-2 text-sm font-semibold tracking-wide uppercase">
                {group.level && <LevelBadge level={group.level} />}
                {group.title}
              </h3>
              <ul aria-labelledby={headingId} className="flex flex-col gap-2">
                {items.map((a) => (
                  <li key={a.id} className="flex flex-col gap-1 rounded-xl border border-border p-3 sm:flex-row sm:items-start sm:gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{a.title}</p>
                      <p className="text-sm text-neutral-700 dark:text-neutral-300">{a.detail}</p>
                    </div>
                    {a.monthlySavingCents > 0 && (
                      <p className="shrink-0 text-sm font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                        +{formatBRL(a.monthlySavingCents)}/mês
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}

/* ------------------------------ Limites por categoria ------------------------------ */

interface BudgetLine {
  category: string;
  spentCents: number;
  projectedCents: number;
  suggestedCents?: number;
  cutCents: number;
  essential: boolean;
  userLimitCents?: number;
}

function budgetState(line: BudgetLine): { level: Level; text: string } | null {
  const limit = line.userLimitCents ?? line.suggestedCents;
  if (limit == null) return null;
  if (line.spentCents > limit || (limit === 0 && line.spentCents > 0)) return { level: "bad", text: "Estourou" };
  if (line.projectedCents > limit) return { level: "warn", text: "Em risco" };
  return { level: "good", text: "Dentro do limite" };
}

const LEVEL_ORDER: Record<Level, number> = { bad: 0, warn: 1, good: 2 };

function BudgetsSection({ data }: { data: MonthPlanData }) {
  const { plan, budgets } = data;
  const lines = new Map<string, BudgetLine>();
  const get = (category: string) => {
    let l = lines.get(category);
    if (!l) {
      l = { category, spentCents: 0, projectedCents: 0, cutCents: 0, essential: false };
      lines.set(category, l);
    }
    return l;
  };
  for (const c of plan.forecast.byCategory) {
    const l = get(c.category);
    l.spentCents = c.spentCents;
    l.projectedCents = c.projectedTotalCents;
    if (c.userLimitCents != null) l.userLimitCents = c.userLimitCents;
  }
  for (const s of plan.suggestedBudgets) {
    const l = get(s.category);
    l.suggestedCents = s.limitCents;
    l.cutCents = s.cutCents;
    l.essential = s.essential;
    if (s.userLimitCents != null) l.userLimitCents = s.userLimitCents;
  }
  for (const b of budgets) get(b.category).userLimitCents = b.limit_cents;

  const sorted = [...lines.values()]
    .filter((l) => l.spentCents > 0 || l.projectedCents > 0 || l.suggestedCents != null || l.userLimitCents != null)
    .map((l) => ({ line: l, state: budgetState(l) }))
    .sort(
      (a, b) =>
        (a.state ? LEVEL_ORDER[a.state.level] : 3) - (b.state ? LEVEL_ORDER[b.state.level] : 3) ||
        b.line.spentCents - a.line.spentCents,
    );

  const valid = CATEGORIES as readonly string[];
  const toApply = plan.suggestedBudgets
    .filter((s) => valid.includes(s.category))
    .map((s) => ({ category: s.category, limitCents: s.limitCents }));
  const bc = plan.budgetCheck;

  return (
    <section aria-labelledby="limites" className="card flex flex-col gap-4">
      <div>
        <h2 id="limites" className="text-lg font-semibold">
          Limites por categoria
        </h2>
        <p className={`text-sm ${muted}`}>Gasto deste mês comparado ao limite. Sem limite seu, usamos o sugerido pelo plano.</p>
      </div>

      {toApply.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <p>
            Os limites sugeridos cortam <strong className="tabular-nums">{formatBRL(bc.totalCutCents)}/mês</strong> e deixam{" "}
            <strong className="tabular-nums">{formatBRL(Math.max(0, bc.goalCapacityCents))}/mês</strong> livres para metas.
          </p>
          {!bc.feasible && (
            <p className={`flex items-start gap-2 ${LEVEL_META.warn.text}`}>
              <AlertIcon className="mt-0.5 shrink-0" />
              Mesmo com os cortes, o orçamento ainda fica apertado ({formatBRL(bc.gapCents)} acima do ideal).
            </p>
          )}
          <ApplySuggestedForm budgetsJson={JSON.stringify(toApply)} count={toApply.length} />
        </div>
      )}

      {sorted.length === 0 ? (
        <p className={`text-sm ${muted}`}>Ainda não há gastos variáveis suficientes para sugerir limites.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {sorted.map(({ line, state }) => {
            const limit = line.userLimitCents ?? line.suggestedCents;
            const m = state ? LEVEL_META[state.level] : null;
            return (
              <li key={line.category} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex min-w-0 items-center gap-2 font-medium">
                    <span className="truncate">{line.category}</span>
                    {line.essential && <span className={`text-xs font-normal ${muted}`}>essencial</span>}
                  </p>
                  {state && m && (
                    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${m.text} ${m.bg} ${m.border}`}>
                      <m.Icon width={14} height={14} />
                      {state.text}
                    </span>
                  )}
                </div>
                {limit != null && <ProgressBar value={pct(line.spentCents, limit)} level={state?.level} />}
                <p className="text-sm tabular-nums">
                  <strong>{formatBRL(line.spentCents)}</strong>
                  {limit != null ? (
                    <>
                      {" "}
                      de {formatBRL(limit)}{" "}
                      <span className={muted}>({line.userLimitCents != null ? "seu limite" : "sugerido"})</span>
                    </>
                  ) : (
                    <span className={muted}> gastos, sem limite</span>
                  )}
                </p>
                <p className={`text-xs ${muted}`}>
                  Previsão no fim do mês: {formatBRL(line.projectedCents)}
                  {line.userLimitCents != null && line.suggestedCents != null && line.suggestedCents !== line.userLimitCents && (
                    <> · sugerido {formatBRL(line.suggestedCents)}</>
                  )}
                  {line.cutCents > 0 && <> · corte sugerido {formatBRL(line.cutCents)}</>}
                </p>
                {valid.includes(line.category) && (
                  <CategoryLimitForm
                    category={line.category}
                    defaultValue={limit != null ? centsToInput(line.userLimitCents ?? line.suggestedCents ?? 0) : ""}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
