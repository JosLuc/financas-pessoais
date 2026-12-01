import Link from "next/link";
import type { ReactNode } from "react";
import type { AllowancePeriod, CardBudget, CashflowPlan, ClosingReview, ClosingStatus } from "@/lib/cashflow";
import type { Level } from "@/lib/insights";
import { formatBRL } from "@/lib/money";
import { compactAllowances } from "@/lib/allowance-view";
import { LEVEL_META } from "./level";
import { CalendarIcon, CardIcon, ListIcon } from "./icons";
import { SyncNowButton } from "./sync-now-button";

/** Peças de UI do fluxo de caixa / ciclo dos cartões (Server Components; datas "YYYY-MM-DD"). */

export const muted = "text-neutral-600 dark:text-neutral-400";
export const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";

/** "2026-11-24" → "24/11" */
export const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
/** "2026-11-24" → 24 */
export const dayNum = (d: string) => Number(d.slice(8, 10));

/** Dia anterior ("YYYY-MM-DD"), em calendário UTC. */
export function prevDay(d: string): string {
  const [y, m, dd] = d.split("-").map(Number);
  const x = new Date(Date.UTC(y, m - 1, dd) - 86_400_000);
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`;
}

export const CLOSING_LEVEL: Record<ClosingStatus, Level> = { ok: "good", atencao: "warn", estourado: "bad" };
export const CLOSING_TEXT: Record<ClosingStatus, string> = {
  ok: "Dentro do plano",
  atencao: "Atenção: perto do limite",
  estourado: "Acima do plano",
};
export const BUDGET_LEVEL: Record<CardBudget["level"], Level> = { ok: "good", atencao: "warn", risco: "bad" };
export const BUDGET_TEXT: Record<CardBudget["level"], string> = { ok: "No ritmo", atencao: "Atenção", risco: "Em risco" };

/** Selo acessível (cor + ícone + texto). */
export function StatusPill({ level, children }: { level: Level; children: ReactNode }) {
  const m = LEVEL_META[level];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${m.text} ${m.bg} ${m.border}`}>
      <m.Icon width={14} height={14} aria-hidden="true" />
      {children}
    </span>
  );
}

/** "Faltam 2 dias para fechar o Cartão X (dia 18)" */
export function closingSentence(name: string, daysToClose: number, closeDate: string): string {
  if (daysToClose <= 0) return `O ${name} fecha hoje (dia ${dayNum(closeDate)})`;
  if (daysToClose === 1) return `Falta 1 dia para fechar o ${name} (dia ${dayNum(closeDate)})`;
  return `Faltam ${daysToClose} dias para fechar o ${name} (dia ${dayNum(closeDate)})`;
}

/** Link para Lançamentos filtrado pelo cartão e pelas datas do ciclo. */
export function cycleHref(externalId: string, from: string, to: string): string {
  const q = new URLSearchParams({ cartao: externalId, de: from, ate: to });
  return `/lancamentos?${q.toString()}`;
}

/** "de 01/12 a 04/02" (ou "em 01/12" para um dia só); `untilDate` é exclusivo (dia do salário). */
export function rangeText(fromDate: string, untilDate: string): string {
  const last = prevDay(untilDate);
  return last <= fromDate ? `em ${dm(fromDate)}` : `de ${dm(fromDate)} a ${dm(last)}`;
}

/**
 * "Pode gastar R$ Y/dia de dd/mm a dd/mm" a partir de um período (ou faixa juntada) do fluxo de caixa.
 * `compact` (Início): uma linha, "até dd/mm", sem a explicação.
 */
export function AllowanceLine({
  allowance,
  compact = false,
}: {
  allowance: Pick<AllowancePeriod, "fromDate" | "untilDate" | "perDayCents" | "explanation">;
  compact?: boolean;
}) {
  const when = compact ? `até ${dm(prevDay(allowance.untilDate))}` : rangeText(allowance.fromDate, allowance.untilDate);
  return (
    <div className={`flex items-start gap-2 rounded-xl bg-card ${compact ? "px-3 py-2 text-sm" : "p-4"}`}>
      <CalendarIcon className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
      <div className="min-w-0">
        {allowance.perDayCents > 0 ? (
          <p className={compact ? "" : "leading-snug"}>
            Pode gastar <strong className={`tabular-nums ${compact ? "" : "text-lg"}`}>{formatBRL(allowance.perDayCents)}/dia</strong>{" "}
            {when} <span className={muted}>(cartão + débito/Pix)</span>
          </p>
        ) : (
          <p className={compact ? "" : "leading-snug"}>
            <strong>Segure gastos novos</strong> {when}: os compromissos já usam o dinheiro acima da reserva.
          </p>
        )}
        {!compact && <p className={`mt-1 text-sm ${muted}`}>{allowance.explanation}</p>}
      </div>
    </div>
  );
}

/**
 * Lista "Quanto pode gastar": junta períodos seguidos com o mesmo valor por dia, mostra a explicação
 * uma vez por faixa e no máximo `maxRows` linhas.
 */
export function AllowanceList({ allowances, maxRows = 3 }: { allowances: readonly AllowancePeriod[]; maxRows?: number }) {
  const view = compactAllowances(allowances, maxRows);
  if (view.ranges.length === 0) return null;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {view.ranges.map((r) => (
          <li key={r.fromDate}>
            <AllowanceLine allowance={r} />
          </li>
        ))}
      </ul>
      {view.hiddenCount > 0 && view.lastUntilDate && (
        <p className={`text-sm ${muted}`}>
          E mais {view.hiddenCount} {view.hiddenCount === 1 ? "faixa" : "faixas"} até {dm(prevDay(view.lastUntilDate))}: o valor por dia é
          recalculado a cada salário.
        </p>
      )}
    </>
  );
}

/** Alerta do ponto mais baixo do saldo (só quando fica abaixo da reserva ou negativo). */
export function LowestBalanceAlert({ cashflow }: { cashflow: CashflowPlan }) {
  if (!cashflow.belowFloor && !cashflow.goesNegative) return null;
  const level: Level = cashflow.goesNegative ? "bad" : "warn";
  const m = LEVEL_META[level];
  const low = cashflow.lowest;
  return (
    <p role="status" className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${m.border} ${m.bg}`}>
      <m.Icon className={`mt-0.5 shrink-0 ${m.text}`} aria-hidden="true" />
      <span>
        <span className="sr-only">{m.label}: </span>
        Seu saldo chega a{" "}
        <strong className={`tabular-nums ${low.balanceCents < 0 ? m.text : ""}`}>{formatBRL(low.balanceCents)}</strong> no dia{" "}
        {dayNum(low.date)} ({dm(low.date)}) por causa de <strong>{low.label}</strong>
        {cashflow.goesNegative ? "." : `, abaixo da reserva de ${formatBRL(cashflow.safetyFloorCents)}.`}
      </span>
    </p>
  );
}

/** Card de revisão do fechamento (janela checkpoint ≤ hoje ≤ fechamento). */
export function ClosingReviewCard({
  review,
  externalId,
  showSync,
  headingLevel = "h3",
}: {
  review: ClosingReview;
  externalId: string | null;
  showSync: boolean;
  headingLevel?: "h2" | "h3";
}) {
  const level = CLOSING_LEVEL[review.status];
  const m = LEVEL_META[level];
  const H = headingLevel;
  const actions = review.actions.slice(0, 3);
  return (
    <article className={`flex flex-col gap-3 rounded-2xl border p-4 ${m.border} ${m.bg}`}>
      <div className="flex items-start gap-3">
        <CardIcon width={26} height={26} className={`mt-0.5 shrink-0 ${m.text}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold tracking-wide uppercase">Revisão do fechamento</p>
          <H className="text-lg leading-snug font-semibold">{closingSentence(review.name, review.daysToClose, review.closeDate)}</H>
          <p className={`text-sm ${muted}`}>
            Ciclo de {dm(review.start)} a {dm(review.closeDate)} · pagamento em {dm(review.payDate)}
          </p>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-xl bg-card p-3">
          <dt className={muted}>Gasto no ciclo</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatBRL(review.spentCents)}</dd>
          <dd className={`text-xs ${muted}`}>
            {review.purchaseCount} {review.purchaseCount === 1 ? "compra" : "compras"}
          </dd>
        </div>
        <div className="rounded-xl bg-card p-3">
          <dt className={muted}>Fatura projetada</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatBRL(review.projectedBillCents)}</dd>
          {review.committedCents > review.spentCents && (
            <dd className={`text-xs ${muted}`}>{formatBRL(review.committedCents - review.spentCents)} já agendado</dd>
          )}
        </div>
        <div className="col-span-2 rounded-xl bg-card p-3">
          <dt className={muted}>Ainda cabe até o fechamento</dt>
          <dd className="flex flex-wrap items-center justify-between gap-2">
            <span className={`text-2xl font-semibold tabular-nums ${m.text}`}>{formatBRL(Math.max(0, review.roomCents))}</span>
            <StatusPill level={level}>{CLOSING_TEXT[review.status]}</StatusPill>
          </dd>
          {review.hardLimitCents > review.roomCents && (
            <dd className={`mt-1 text-xs ${muted}`}>Teto absoluto (sem ficar abaixo da reserva): {formatBRL(Math.max(0, review.hardLimitCents))}</dd>
          )}
        </div>
      </dl>

      {actions.length > 0 && (
        <ol className="flex flex-col gap-2" aria-label={`O que fazer antes de o ${review.name} fechar`}>
          {actions.map((a, i) => (
            <li key={a.id} className="flex gap-3 rounded-xl bg-card p-3 text-sm">
              <span
                className="flex size-6 shrink-0 items-center justify-center rounded-full bg-black/5 text-xs font-semibold dark:bg-white/10"
                aria-hidden="true"
              >
                {i + 1}
              </span>
              <div className="min-w-0">
                <p className="font-medium">{a.title}</p>
                {a.detail && <p className="text-neutral-700 dark:text-neutral-300">{a.detail}</p>}
              </div>
            </li>
          ))}
        </ol>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        {externalId && (
          <Link href={cycleHref(externalId, review.start, review.closeDate)} className="btn-secondary inline-flex items-center justify-center gap-2">
            <ListIcon aria-hidden="true" />
            Revisar lançamentos deste ciclo
          </Link>
        )}
        {showSync && <SyncNowButton />}
      </div>
    </article>
  );
}
