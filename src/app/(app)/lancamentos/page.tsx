import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { displayName } from "@/lib/accounts";
import { formatBRL } from "@/lib/money";
import { NON_SPENDING_CATEGORIES } from "@/lib/categorize";
import { deleteTransaction } from "../actions";
import { MonthNav } from "@/components/month-nav";
import { CategorySelect } from "@/components/category-select";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import Link from "next/link";
import { CardIcon, LockIcon } from "@/components/icons";
import { PageSkeleton } from "@/components/skeleton";
import { TransactionForm } from "./transaction-form";
import { currentMonth, formatDateShort, formatDayLong, monthLabel, monthRange, parseMonthParam, todayISO } from "../_lib/month";

export const metadata: Metadata = { title: "Lançamentos · Finanças" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

interface Row {
  id: string;
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: "expense" | "income" | "transfer";
  category: string | null;
  source: "manual" | "nfce" | "open_finance" | "import" | "recurring";
  category_locked: boolean | null;
}

const SOURCE_BADGE: Record<Row["source"], { label: string; cls: string }> = {
  manual: { label: "Manual", cls: "border-neutral-300 text-neutral-700 dark:border-neutral-700 dark:text-neutral-300" },
  nfce: { label: "Nota", cls: "border-sky-300 text-sky-800 dark:border-sky-800 dark:text-sky-300" },
  open_finance: { label: "Open Finance", cls: "border-violet-300 text-violet-800 dark:border-violet-800 dark:text-violet-300" },
  import: { label: "Importado", cls: "border-neutral-300 text-neutral-700 dark:border-neutral-700 dark:text-neutral-300" },
  recurring: { label: "Automático", cls: "border-amber-300 text-amber-800 dark:border-amber-800 dark:text-amber-300" },
};

/** Mesmo critério do summarizeMonth: aportes, transferências e salário não contam como gasto de consumo. */
const NON_SPENDING = NON_SPENDING_CATEGORIES as readonly string[];
const isSpending = (r: Row) => r.kind === "expense" && !NON_SPENDING.includes(r.category ?? "Outros");

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Janela máxima do filtro por cartão (um ciclo tem ~30 dias; folga para ciclos irregulares). */
const MAX_FILTER_DAYS = 62;

/** ?cartao=<external_id>&de=YYYY-MM-DD&ate=YYYY-MM-DD → filtro válido ou null (ignora o que for inválido). */
function parseCardFilter(sp: Record<string, string | string[] | undefined>): { cartao: string; from: string; to: string } | null {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
  const cartao = one(sp.cartao);
  const from = one(sp.de);
  const to = one(sp.ate);
  if (!cartao || cartao.length > 200 || !ISO_DATE.test(from) || !ISO_DATE.test(to) || from > to) return null;
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (!Number.isFinite(days) || days > MAX_FILTER_DAYS) return null;
  return { cartao, from, to };
}

export default function LancamentosPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton rows={4} />}>
      <Lancamentos searchParams={searchParams} />
    </Suspense>
  );
}

async function Lancamentos({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const { supabase } = await requireUser();
  const month = parseMonthParam(sp.mes);
  const cardFilter = parseCardFilter(sp);
  const { from, to } = cardFilter ?? monthRange(month);

  let query = supabase
    .from("transactions")
    .select("id, occurred_on, description, amount_cents, kind, category, source, category_locked")
    .gte("occurred_on", from)
    .lte("occurred_on", to);
  if (cardFilter) query = query.eq("account_external_id", cardFilter.cartao);
  const [{ data, error }, cardRes] = await Promise.all([
    query.order("occurred_on", { ascending: false }).order("created_at", { ascending: false }),
    cardFilter
      ? supabase.from("bank_accounts").select("name, nickname").eq("external_id", cardFilter.cartao).eq("type", "CREDIT").limit(1)
      : Promise.resolve(null),
  ]);
  const cardRow = cardRes?.data?.[0] as { name: string; nickname: string | null } | undefined;
  const cardName = cardRow ? displayName(cardRow) : "cartão";

  const rows = (data ?? []) as Row[];
  const byDay = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byDay.get(r.occurred_on) ?? [];
    list.push(r);
    byDay.set(r.occurred_on, list);
  }
  const totalExpense = rows.filter(isSpending).reduce((s, r) => s + Number(r.amount_cents), 0);
  const totalIncome = rows.filter((r) => r.kind === "income").reduce((s, r) => s + Number(r.amount_cents), 0);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-2xl font-semibold">Lançamentos</h1>
        {!cardFilter && <MonthNav path="/lancamentos" month={month} current={currentMonth()} />}
      </header>

      {cardFilter ? (
        <p
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-300 bg-violet-50 p-3 text-sm text-violet-900 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200"
        >
          <span className="flex items-center gap-2">
            <CardIcon className="shrink-0" />
            <span>
              Mostrando só o <strong>{cardName}</strong> de {formatDateShort(from)} a {formatDateShort(to)} (ciclo da fatura).
            </span>
          </span>
          <Link
            href="/lancamentos"
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
          >
            Limpar filtro
          </Link>
        </p>
      ) : (
        <TransactionForm today={todayISO()} />
      )}

      <section aria-labelledby="lista" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="lista" className="text-lg font-semibold">
            {cardFilter ? `Fatura ${cardName}: ${formatDateShort(from).slice(0, 5)} a ${formatDateShort(to).slice(0, 5)}` : monthLabel(month)}
          </h2>
          {rows.length > 0 && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Gastos <strong className="tabular-nums text-foreground">{formatBRL(totalExpense)}</strong>
              {totalIncome > 0 && (
                <>
                  {" · "}Receitas <strong className="tabular-nums text-foreground">{formatBRL(totalIncome)}</strong>
                </>
              )}
            </p>
          )}
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            Não foi possível carregar os lançamentos.
          </p>
        )}

        {!error && rows.length === 0 && (
          <p className="card text-sm text-neutral-600 dark:text-neutral-400">
            {cardFilter
              ? "Nenhum lançamento deste cartão no ciclo. Se você usou o cartão, sincronize o Open Finance ou importe o extrato."
              : "Nenhum lançamento neste mês. Use o formulário acima, leia uma nota fiscal ou importe o extrato."}
          </p>
        )}

        {[...byDay.entries()].map(([day, list]) => {
          const dayExpense = list.filter(isSpending).reduce((s, r) => s + Number(r.amount_cents), 0);
          const headingId = `dia-${day}`;
          return (
            <section key={day} aria-labelledby={headingId} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2 px-1">
                <h3 id={headingId} className="text-sm font-semibold text-neutral-700 dark:text-neutral-300">
                  {formatDayLong(day)}
                </h3>
                {dayExpense > 0 && (
                  <span className="text-sm text-neutral-600 tabular-nums dark:text-neutral-400">−{formatBRL(dayExpense)}</span>
                )}
              </div>
              <ul className="card flex flex-col divide-y divide-border p-0">
                {list.map((r) => {
                  const badge = SOURCE_BADGE[r.source] ?? SOURCE_BADGE.manual;
                  const sign = r.kind === "expense" ? "−" : r.kind === "income" ? "+" : "";
                  const kindLabel = r.kind === "expense" ? "Gasto" : r.kind === "income" ? "Receita" : "Transferência";
                  return (
                    <li key={r.id} className="flex flex-col gap-2 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-medium break-words">{r.description}</p>
                          <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                            <span className={`rounded-full border px-2 py-0.5 font-medium ${badge.cls}`}>
                              <span className="sr-only">Origem: </span>
                              {badge.label}
                            </span>
                            {r.kind !== "expense" && <span className="text-neutral-600 dark:text-neutral-400">{kindLabel}</span>}
                          </p>
                        </div>
                        <p
                          className={`shrink-0 font-semibold tabular-nums ${
                            r.kind === "income" ? "text-emerald-700 dark:text-emerald-400" : r.kind === "transfer" ? "text-neutral-600 dark:text-neutral-400" : ""
                          }`}
                        >
                          <span className="sr-only">{kindLabel} de </span>
                          {sign}
                          {formatBRL(Number(r.amount_cents))}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <CategorySelect id={r.id} category={r.category} description={r.description} />
                          {r.category_locked && (
                            <span
                              className="inline-flex shrink-0 items-center text-neutral-600 dark:text-neutral-400"
                              title="Categoria escolhida por você: a recategorização automática não muda"
                            >
                              <LockIcon width={16} height={16} />
                              <span className="sr-only">Categoria escolhida por você (travada)</span>
                            </span>
                          )}
                        </div>
                        <form action={deleteTransaction}>
                          <input type="hidden" name="id" value={r.id} />
                          <ConfirmDeleteButton
                            label={`Excluir ${r.description}`}
                            confirmText={`Excluir "${r.description}" de ${formatBRL(Number(r.amount_cents))}? Isso não pode ser desfeito.`}
                          />
                        </form>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </section>
    </div>
  );
}
