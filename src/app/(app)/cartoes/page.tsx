import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import type { CardBudget, CardCycleInfo, CardStatus, ClosedBill, ClosingReview } from "@/lib/cashflow";
import type { Level } from "@/lib/insights";
import { formatBRL } from "@/lib/money";
import type { CardCycleData, MonthPlanData } from "@/lib/plan-data";
import {
  BUDGET_LEVEL,
  BUDGET_TEXT,
  ClosingReviewCard,
  StatusPill,
  closingSentence,
  cycleHref,
  dm,
  linkCls,
  muted,
} from "@/components/cashflow-ui";
import { LEVEL_META } from "@/components/level";
import { ProgressBar } from "@/components/plan-status";
import { AlertIcon, CardIcon, InfoIcon } from "@/components/icons";
import { PageSkeleton } from "@/components/skeleton";
import { getMonthPlan } from "../_lib/plan";
import { pct } from "../_lib/format";
import { CardCycleForm } from "./card-cycle-form";
import { RenameAccountForm } from "@/components/rename-account-form";

export const metadata: Metadata = { title: "Cartões · Finanças" };

export default function CartoesPage() {
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Cartões e faturas</h1>
        <p className={`text-sm ${muted}`}>
          Ciclo de cada cartão, quanto ainda cabe até o fechamento e quando a fatura sai da conta. Revise 2 dias antes de cada fechamento.
        </p>
      </header>
      <Suspense fallback={<PageSkeleton rows={3} />}>
        <CardsContent />
      </Suspense>
    </div>
  );
}

const CARD_STATUS: Record<CardStatus, { level: Level; text: string }> = {
  vencida: { level: "bad", text: "Fatura vencida" },
  a_pagar: { level: "warn", text: "Fatura a pagar" },
  fecha_hoje: { level: "warn", text: "Fecha hoje" },
  aberta: { level: "good", text: "Em dia" },
};

const SOURCE_TEXT: Record<ClosedBill["source"], string> = {
  informado: "valor informado por você",
  banco: "saldo do banco",
  transações: "soma dos lançamentos",
};

async function CardsContent() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
        Não foi possível carregar seus cartões. Tente atualizar a página.
      </p>
    );
  }

  if (!data.cards.length) {
    return (
      <section aria-labelledby="sem-cartoes" className="card flex flex-col gap-3">
        <h2 id="sem-cartoes" className="flex items-center gap-2 text-lg font-semibold">
          <CardIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Nenhum cartão cadastrado
        </h2>
        <p className={`text-sm ${muted}`}>
          Conecte o Open Finance ou cadastre o cartão à mão em Bancos e saldo. Com o cartão aqui, o app avisa quanto ainda cabe até cada
          fechamento e quando a fatura sai da conta.
        </p>
        <Link href="/bancos" className="btn-primary text-center">
          Ir para Bancos e saldo
        </Link>
      </section>
    );
  }

  const cf = data.cashflow;
  const hasOf = data.accounts.some((a) => a.source === "open_finance") || data.items.length > 0;
  const showSync = data.openFinanceEnabled && hasOf;
  const inWindow = cf?.closingReviews.filter((r) => r.inWindow) ?? [];

  return (
    <>
      {data.partial && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          Parte dos dados não carregou agora. Os valores foram calculados com o que veio — atualize a página para conferir.
        </p>
      )}
      {!cf && data.cashflowWarning && (
        <p role="alert" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <AlertIcon className="mt-0.5 shrink-0" />
          {data.cashflowWarning} Você ainda pode ajustar o ciclo de cada cartão abaixo.
        </p>
      )}
      {cf && data.planBalanceCents == null && (
        <p className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          <span>
            Sem saldo em conta, o limite sugerido por cartão considera saldo zero.{" "}
            <Link href="/bancos" className={linkCls}>
              Informe o saldo
            </Link>{" "}
            para valores certos.
          </span>
        </p>
      )}

      {inWindow.length > 0 && (
        <section aria-labelledby="revisao" className="flex flex-col gap-3">
          <h2 id="revisao" className="text-lg font-semibold">
            Revisão do fechamento
          </h2>
          {inWindow.map((r) => (
            <ClosingReviewCard
              key={r.cardId}
              review={r}
              externalId={data.cards.find((c) => c.account_id === r.cardId)?.external_id ?? null}
              showSync={showSync}
            />
          ))}
        </section>
      )}

      {data.cards.map((card) => (
        <CardSection
          key={card.account_id}
          card={card}
          info={cf?.cards.find((c) => c.cardId === card.account_id) ?? null}
          budget={cf?.cardBudgets.find((b) => b.cardId === card.account_id) ?? null}
          review={cf?.closingReviews.find((r) => r.cardId === card.account_id) ?? null}
        />
      ))}
    </>
  );
}

function CardSection({
  card,
  info,
  budget,
  review,
}: {
  card: CardCycleData;
  info: CardCycleInfo | null;
  budget: CardBudget | null;
  review: ClosingReview | null;
}) {
  const headingId = `cartao-${card.account_id}`;
  const st = info ? CARD_STATUS[info.status] : null;
  const cur = info?.current;
  const purchases = cur
    ? card.history
        // Pagamento da fatura (transfer, ou crédito em "Transferências") não é compra nem estorno.
        .filter(
          (t) =>
            t.occurred_on >= cur.start &&
            t.occurred_on <= cur.closeDate &&
            t.kind !== "transfer" &&
            !(t.kind === "income" && t.category === "Transferências"),
        )
        .sort((a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.id.localeCompare(a.id))
    : [];

  return (
    <section aria-labelledby={headingId} className="card flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 id={headingId} className="flex min-w-0 items-center gap-2 text-lg font-semibold">
            <CardIcon className="shrink-0 text-violet-700 dark:text-violet-400" />
            <span className="break-words">{card.name}</span>
          </h2>
          {st && <StatusPill level={st.level}>{st.text}</StatusPill>}
        </div>
        {card.name !== card.bank_name && <p className={`text-xs break-words ${muted}`}>Nome no banco: {card.bank_name}</p>}
        <RenameAccountForm
          id={card.account_id}
          displayName={card.name}
          bankName={card.bank_name}
          nickname={card.name !== card.bank_name ? card.name : null}
          kind="cartão"
        />
      </div>

      {!info ? (
        <p className={`flex items-start gap-2 text-sm ${muted}`}>
          <InfoIcon className="mt-0.5 shrink-0" />
          {card.include_in_balance
            ? "Não foi possível calcular o ciclo deste cartão agora."
            : "Este cartão está fora do saldo (você escolheu não somar), então não entra no fluxo de caixa."}
        </p>
      ) : (
        <>
          {info.assumed && (
            <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
              <AlertIcon className="mt-0.5 shrink-0" />
              <span>
                <strong>Datas estimadas:</strong> não sabemos o fechamento e o vencimento deste cartão, então usamos fecha dia{" "}
                {info.closingDay} e vence dia {info.dueDay}. Confira na fatura e ajuste em “Editar ciclo” abaixo.
              </span>
            </p>
          )}
          {info.warnings.filter((w) => !info.assumed || !w.startsWith("Sem fechamento")).length > 0 && (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-amber-900 dark:text-amber-100">
              {info.warnings
                .filter((w) => !info.assumed || !w.startsWith("Sem fechamento"))
                .map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
            </ul>
          )}

          {cur && <CurrentCycleBlock info={info} budget={budget} review={review} externalId={card.external_id} />}

          <ClosedBillBlock info={info} />

          <div className="flex flex-col gap-1 rounded-xl border border-border p-3 text-sm">
            <h3 className="font-semibold">Próximo ciclo</h3>
            <p>
              De {dm(info.nextCycle.start)} a {dm(info.nextCycle.closeDate)} · vence {dm(info.nextCycle.dueDate)} · você paga em{" "}
              <strong>{dm(info.nextCycle.payDate)}</strong>
            </p>
            <p className={muted}>
              Fatura estimada: <span className="tabular-nums">{formatBRL(info.nextCycle.projectedCents)}</span>
            </p>
          </div>

          {cur && (
            <details className="group rounded-xl border border-border">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
                <span>
                  Compras deste ciclo <span className={`font-normal ${muted}`}>({purchases.length})</span>
                </span>
                <span aria-hidden="true" className="transition-transform group-open:rotate-90 motion-reduce:transition-none">
                  ›
                </span>
              </summary>
              <div className="px-3 pb-3">
                {purchases.length === 0 ? (
                  <p className={`text-sm ${muted}`}>Nenhuma compra lançada neste ciclo ainda.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-border">
                    {purchases.map((t) => {
                      const refund = t.kind === "income";
                      return (
                        <li key={t.id} className="flex items-start justify-between gap-3 py-2 text-sm">
                          <div className="min-w-0">
                            <p className="font-medium break-words">{t.description}</p>
                            <p className={`text-xs ${muted}`}>
                              {dm(t.occurred_on)} · {t.category}
                              {refund && " · estorno/crédito"}
                            </p>
                          </div>
                          <p className={`shrink-0 font-semibold tabular-nums ${refund ? "text-emerald-700 dark:text-emerald-400" : ""}`}>
                            <span className="sr-only">{refund ? "Crédito de " : "Compra de "}</span>
                            {refund ? "+" : "−"}
                            {formatBRL(Math.abs(t.amount_cents))}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="mt-2 text-sm">
                  <Link href={cycleHref(card.external_id, cur.start, cur.closeDate)} className={linkCls}>
                    Abrir em Lançamentos para corrigir categorias
                  </Link>
                </p>
              </div>
            </details>
          )}
        </>
      )}

      <details className="group rounded-xl border border-border" open={info?.assumed || undefined}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
          Editar ciclo
          {card.cycle_locked && <span className={`text-xs font-normal ${muted}`}>(editado por você)</span>}
          <span className="sr-only"> do {card.name}</span>
        </summary>
        <div className="px-3 pb-3">
          <CardCycleForm
            id={card.account_id}
            name={card.name}
            closingDay={card.closing_day ?? info?.closingDay ?? null}
            dueDay={card.due_day ?? info?.dueDay ?? null}
            plannedPayDay={card.planned_pay_day}
            locked={card.cycle_locked}
          />
        </div>
      </details>
    </section>
  );
}

function CurrentCycleBlock({
  info,
  budget,
  review,
  externalId,
}: {
  info: CardCycleInfo;
  budget: CardBudget | null;
  review: ClosingReview | null;
  externalId: string;
}) {
  const cur = info.current;
  const level = budget ? BUDGET_LEVEL[budget.level] : null;
  const m = level ? LEVEL_META[level] : null;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
      <div>
        <h3 className="font-semibold">Ciclo atual</h3>
        <p className="text-sm">
          {closingSentence(info.name, cur.daysToClose, cur.closeDate)} · de {dm(cur.start)} a {dm(cur.closeDate)}
        </p>
        <p className={`text-sm ${muted}`}>
          Vence {dm(cur.dueDate)} · você paga em <strong className="text-foreground">{dm(cur.payDate)}</strong>
          {cur.payDateAdjusted && " (ajustado para o vencimento)"}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className={muted}>Gasto no ciclo</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatBRL(cur.spentCents)}</dd>
          {cur.spentSource === "banco" && <dd className={`text-xs ${muted}`}>pelo saldo do banco</dd>}
        </div>
        <div>
          <dt className={muted}>Fatura projetada</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatBRL(cur.projectedCloseCents)}</dd>
          {cur.committedExtraCents > 0 && <dd className={`text-xs ${muted}`}>{formatBRL(cur.committedExtraCents)} já agendado</dd>}
        </div>
      </dl>
      {budget && m && level && (
        <div className={`flex flex-col gap-2 rounded-xl border p-3 ${m.border} ${m.bg}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm">
              Máximo sugerido até o fechamento:{" "}
              <strong className={`text-lg tabular-nums ${m.text}`}>{formatBRL(budget.suggestedMaxCents)}</strong>
            </p>
            <StatusPill level={level}>{BUDGET_TEXT[budget.level]}</StatusPill>
          </div>
          {budget.suggestedMaxCents > 0 && (
            <>
              <ProgressBar value={pct(budget.expectedRemainingCents, budget.suggestedMaxCents)} level={level} />
              <p className={`text-xs ${muted}`}>
                Pelo seu ritmo ainda entrariam {formatBRL(budget.expectedRemainingCents)} até o fechamento.
              </p>
            </>
          )}
          <p className="text-sm">{budget.message}</p>
          {review && !review.inWindow && (
            <p className={`text-xs ${muted}`}>Revisão sugerida em {dm(review.checkpointDate)} (2 dias antes do fechamento).</p>
          )}
        </div>
      )}
      <Link href={cycleHref(externalId, cur.start, cur.closeDate)} className={`text-sm ${linkCls}`}>
        Revisar lançamentos deste ciclo
      </Link>
    </div>
  );
}

function ClosedBillBlock({ info }: { info: CardCycleInfo }) {
  const cb = info.closedBill;
  if (!cb) {
    return (
      <div className="flex items-start gap-2 rounded-xl border border-border p-3 text-sm">
        <LEVEL_META.good.Icon className={`mt-0.5 shrink-0 ${LEVEL_META.good.text}`} />
        <div>
          <h3 className="font-semibold">Fatura fechada</h3>
          <p className={muted}>Paga (ou sem valor a pagar).</p>
        </div>
      </div>
    );
  }
  const level: Level = cb.overdue ? "bad" : "warn";
  return (
    <div className={`flex flex-col gap-1 rounded-xl border p-3 text-sm ${LEVEL_META[level].border} ${LEVEL_META[level].bg}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Fatura fechada em {dm(cb.closeDate)}</h3>
        <StatusPill level={level}>{cb.overdue ? "Vencida" : "A pagar"}</StatusPill>
      </div>
      <p className="text-2xl font-semibold tabular-nums">{formatBRL(cb.amountCents)}</p>
      <p>
        Vence {dm(cb.dueDate)} · pagamento planejado em <strong>{dm(cb.payDate)}</strong>
        {cb.paidCents > 0 && <> · já pago {formatBRL(cb.paidCents)}</>}
      </p>
      <p className={`text-xs ${muted}`}>Fonte: {SOURCE_TEXT[cb.source]}.</p>
      {cb.overdue && <p className={`font-medium ${LEVEL_META.bad.text}`}>Pague hoje o valor total para parar os juros.</p>}
    </div>
  );
}
