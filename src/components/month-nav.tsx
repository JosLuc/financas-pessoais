import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";
import { monthKey, monthLabel, shiftMonth, type YearMonth } from "@/app/(app)/_lib/month";

/** Seletor de mês via ?mes=YYYY-MM (funciona sem JS). */
export function MonthNav({ path, month, current }: { path: string; month: YearMonth; current: YearMonth }) {
  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const isCurrent = monthKey(month) === monthKey(current);
  const linkCls =
    "inline-flex size-11 items-center justify-center rounded-xl border border-border bg-card hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5";

  return (
    <nav aria-label="Escolher mês" className="flex items-center gap-2">
      <Link href={`${path}?mes=${monthKey(prev)}`} className={linkCls} aria-label={`Mês anterior: ${monthLabel(prev)}`}>
        <ChevronLeftIcon />
      </Link>
      <p className="min-w-36 text-center font-medium" aria-live="polite">
        {monthLabel(month)}
      </p>
      {isCurrent ? (
        <span className={`${linkCls} opacity-40`} aria-hidden="true">
          <ChevronRightIcon />
        </span>
      ) : (
        <Link href={`${path}?mes=${monthKey(next)}`} className={linkCls} aria-label={`Próximo mês: ${monthLabel(next)}`}>
          <ChevronRightIcon />
        </Link>
      )}
      {!isCurrent && (
        <Link href={path} className="ml-1 text-sm font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400">
          Hoje
        </Link>
      )}
    </nav>
  );
}
