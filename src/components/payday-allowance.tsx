import type { MonthPlan } from "@/lib/planner";
import { formatBRL } from "@/lib/money";
import { CalendarIcon } from "./icons";

/** "Até o salário (dia X, em N dias): pode gastar R$ Y/dia". Não renderiza sem dado suficiente. */
export function PaydayAllowance({ plan, compact = false }: { plan: MonthPlan; compact?: boolean }) {
  if (plan.untilPaydayAllowanceCents == null || !plan.nextPayday || plan.daysUntilPayday == null) return null;
  const day = Number(plan.nextPayday.slice(8, 10));
  const n = plan.daysUntilPayday;
  const unpaid = plan.unpaidFixedBeforePaydayCents ?? 0;
  return (
    <div className={`flex items-start gap-2 rounded-xl bg-card ${compact ? "px-3 py-2 text-sm" : "p-4"}`}>
      <CalendarIcon className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
      <div className="min-w-0">
        <p className={compact ? "" : "leading-snug"}>
          Até o salário (dia {day}, em {n} {n === 1 ? "dia" : "dias"}): pode gastar{" "}
          <strong className={`tabular-nums ${compact ? "" : "text-lg"}`}>{formatBRL(plan.untilPaydayAllowanceCents)}/dia</strong>
        </p>
        {!compact && (
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Com o saldo em conta{unpaid > 0 ? `, já separando ${formatBRL(unpaid)} de contas fixas que vencem antes` : ""}.
          </p>
        )}
      </div>
    </div>
  );
}
