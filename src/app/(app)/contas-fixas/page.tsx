import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { getMonthPlan } from "../_lib/plan";
import { RecurringSuggestions, type SuggestionView } from "./suggestions";
import { requireUser } from "@/lib/supabase/server";
import { formatBRL } from "@/lib/money";
import { stripAccents } from "@/lib/categorize";
import { todayInAppTimezone } from "@/lib/planner";
import { effectiveEndMonth, installmentNumber, isRecurringValidInMonth, type RecurringDef } from "@/lib/recurring-plan";
import { LEVEL_META } from "@/components/level";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { CardIcon, CheckCircleIcon, InfoIcon, PlusIcon, RepeatIcon, StarIcon } from "@/components/icons";
import { PageSkeleton } from "@/components/skeleton";
import { deleteRecurringExpense } from "../planning-actions";
import { centsToInput, formatMonthYear } from "../_lib/format";
import { EditRecurring, RecurringForm } from "./recurring-form";
import { EndRecurringForm } from "./end-recurring";
import { PaidToggle } from "./paid-toggle";

export const metadata: Metadata = { title: "Contas fixas · Finanças" };

const muted = "text-neutral-600 dark:text-neutral-400";
const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";

interface DbRow {
  id: string;
  name: string;
  amount_cents: number;
  category: string;
  due_day: number;
  match_hint: string | null;
  auto_create: boolean | null;
  on_card: boolean | null;
  start_month: string | null;
  end_month: string | null;
  installments_total: number | null;
}

type Row = Omit<DbRow, "auto_create" | "on_card"> & RecurringDef & { auto_create: boolean; on_card: boolean };

export default function ContasFixasPage() {
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">Contas fixas</h1>
        <p className={`text-sm ${muted}`}>
          Aluguel, celular, internet, cursos, parcelas… O plano reserva esse dinheiro todo mês e marca como paga quando reconhece o pagamento
          no extrato.
        </p>
        <p className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          <span>
            <strong>Contas fixas</strong> são o que você espera pagar (o plano). <strong>Lançamentos</strong> são o que de fato saiu da conta.
            Ao lançar um gasto com “Repetir” em{" "}
            <Link href="/lancamentos" className={linkCls}>
              Lançamentos
            </Link>
            , ele vira uma conta fixa aqui.
          </span>
        </p>
      </header>
      <Suspense fallback={<PageSkeleton rows={3} />}>
        <RecurringList />
      </Suspense>
      <Suspense fallback={null}>
        <SuggestionsSection />
      </Suspense>
    </div>
  );
}

/** "Sugestões do seu histórico": despesas que se repetem e ainda não são conta fixa. Some sem sugestões. */
async function SuggestionsSection() {
  let suggestions: SuggestionView[];
  try {
    const data = await getMonthPlan();
    suggestions = data.recurringSuggestions.map((s) => ({
      merchant: s.merchant,
      matchHint: s.matchHint,
      avgAmountCents: s.avgAmountCents,
      typicalDay: s.typicalDay,
      category: s.category,
      onCard: s.onCard,
      monthsCount: s.months.length,
    }));
  } catch (err) {
    unstable_rethrow(err);
    return null;
  }
  if (!suggestions.length) return null;
  return (
    <section aria-labelledby="sugestoes-fixas" className="card flex flex-col gap-3">
      <div>
        <h2 id="sugestoes-fixas" className="flex items-center gap-2 text-lg font-semibold">
          <StarIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Sugestões do seu histórico
        </h2>
        <p className={`text-sm ${muted}`}>
          Despesas que apareceram todo mês nos seus lançamentos. Adicione para o plano reservar o dinheiro; o pagamento continua vindo do
          extrato e é reconhecido sozinho.
        </p>
      </div>
      <RecurringSuggestions suggestions={suggestions} />
    </section>
  );
}

const LOAN_LIKE_RE = /emprest|carn[eê]|realize|parcela/;

/** Conta fixa que parece empréstimo/carnê (categoria Dívidas ou nome/texto do extrato). */
function looksLikeLoan(r: Pick<Row, "category" | "name" | "match_hint">): boolean {
  if (r.category === "Dívidas") return true;
  const text = stripAccents(`${r.name} ${r.match_hint ?? ""}`.toLowerCase());
  return LOAN_LIKE_RE.test(text);
}

function LoanHint() {
  return (
    <p className="mt-1 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 p-2 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
      <InfoIcon width={14} height={14} className="mt-0.5 shrink-0" />
      <span>
        Isso parece um parcelamento —{" "}
        <Link href="/emprestimos" className="font-medium underline underline-offset-4">
          cadastre em Empréstimos e carnês
        </Link>{" "}
        para não contar duas vezes (depois encerre esta conta fixa).
      </span>
    </p>
  );
}

/** "2026-11" → "11/2026" */
const mmYyyy = (ym: string) => `${ym.slice(5, 7)}/${ym.slice(0, 4)}`;

function repetitionText(r: Row, month: string): string {
  const end = effectiveEndMonth(r);
  if (r.installments_total) {
    const k = installmentNumber(r, month);
    return k ? `Parcela ${k} de ${r.installments_total}` : `${r.installments_total} parcelas${end ? ` (até ${mmYyyy(end)})` : ""}`;
  }
  return end ? `Todo mês até ${mmYyyy(end)}` : "Todo mês (até você encerrar)";
}

async function RecurringList() {
  const { supabase } = await requireUser();
  const today = todayInAppTimezone();
  const month = today.slice(0, 7);
  const dayOfMonth = Number(today.slice(8, 10));

  const [recRes, payRes] = await Promise.all([
    supabase
      .from("recurring_expenses")
      .select("id, name, amount_cents, category, due_day, match_hint, auto_create, on_card, start_month, end_month, installments_total")
      .eq("active", true)
      .order("due_day")
      .order("name"),
    // Mês desmarcado pelo usuário (dismissed) não conta como pago.
    supabase
      .from("recurring_payments")
      .select("recurring_id, transaction_id")
      .eq("month", `${month}-01`)
      .eq("dismissed", false),
  ]);

  const all: Row[] = ((recRes.data ?? []) as DbRow[]).map((r) => ({
    ...r,
    amount_cents: Number(r.amount_cents),
    due_day: Number(r.due_day),
    auto_create: !!r.auto_create,
    on_card: !!r.on_card,
    installments_total: r.installments_total == null ? null : Number(r.installments_total),
  }));
  const rows = all.filter((r) => isRecurringValidInMonth(r, month));
  const others = all.filter((r) => !isRecurringValidInMonth(r, month));
  const payments = new Map((payRes.data ?? []).map((p) => [p.recurring_id as string, { transaction_id: p.transaction_id as string | null }]));
  const total = rows.reduce((s, r) => s + r.amount_cents, 0);
  const paidTotal = rows.filter((r) => payments.has(r.id)).reduce((s, r) => s + r.amount_cents, 0);
  const pending = total - paidTotal;

  const formValues = (r: Row) => ({
    id: r.id,
    name: r.name,
    amount: centsToInput(r.amount_cents),
    category: r.category,
    due_day: r.due_day,
    match_hint: r.match_hint ?? "",
    auto_create: r.auto_create,
    on_card: r.on_card,
    start_month: r.start_month?.slice(0, 7) ?? "",
    end_month: r.end_month?.slice(0, 7) ?? "",
    installments_total: r.installments_total ? String(r.installments_total) : "",
  });

  return (
    <>
      {(recRes.error || payRes.error) && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          Não foi possível carregar todas as contas fixas. Tente atualizar a página.
        </p>
      )}

      <section aria-labelledby="lista-fixas" className="card flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="lista-fixas" className="text-lg font-semibold">
            <span className="capitalize">{formatMonthYear(month)}</span>
          </h2>
          <p className={`text-sm ${muted}`}>
            Total no mês <strong className="text-lg text-foreground tabular-nums">{formatBRL(total)}</strong>
          </p>
        </div>
        {rows.length > 0 && (
          <p className="text-sm">
            <span className="tabular-nums">{formatBRL(paidTotal)}</span> pagas ·{" "}
            <strong className="tabular-nums">{formatBRL(pending)}</strong> a pagar
          </p>
        )}

        {rows.length === 0 ? (
          <p className={`text-sm ${muted}`}>Nenhuma conta fixa neste mês. Adicione a primeira abaixo — ex.: Celular, Internet, Curso.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {rows.map((r) => {
              const payment = payments.get(r.id);
              const paid = !!payment;
              const late = !paid && r.due_day < dayOfMonth;
              const status = paid ? LEVEL_META.good : late ? LEVEL_META.bad : LEVEL_META.warn;
              return (
                <li key={r.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium break-words">{r.name}</p>
                      <p className={`text-sm ${muted}`}>
                        {r.category} · vence dia {r.due_day}
                      </p>
                      <p className="mt-1 font-semibold tabular-nums">{formatBRL(r.amount_cents)}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 font-medium">
                          <RepeatIcon width={12} height={12} />
                          {repetitionText(r, month)}
                        </span>
                        {r.on_card ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-violet-300 px-2 py-0.5 font-medium text-violet-800 dark:border-violet-800 dark:text-violet-300">
                            <CardIcon width={12} height={12} />
                            No cartão
                          </span>
                        ) : (
                          r.auto_create && (
                            <span className="rounded-full border border-amber-300 px-2 py-0.5 font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300">
                              Lança sozinho
                            </span>
                          )
                        )}
                      </p>
                      <p className={`mt-1 flex items-center gap-1 text-sm font-medium ${status.text}`}>
                        <status.Icon width={16} height={16} className="shrink-0" />
                        {paid ? "Paga" : late ? "Pendente (vencida)" : "Pendente"}
                      </p>
                      {looksLikeLoan(r) && <LoanHint />}
                      {payment?.transaction_id && (
                        <p className={`flex items-center gap-1 text-xs ${muted}`}>
                          <CheckCircleIcon width={14} height={14} className="shrink-0" />
                          Reconhecida no extrato (ou lançada automaticamente)
                        </p>
                      )}
                    </div>
                    <PaidToggle recurringId={r.id} month={month} paid={paid} name={r.name} />
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap gap-x-2">
                      <EditRecurring initial={formValues(r)} month={month} />
                      <EndRecurringForm id={r.id} name={r.name} month={month} />
                    </div>
                    <form action={deleteRecurringExpense}>
                      <input type="hidden" name="id" value={r.id} />
                      <ConfirmDeleteButton
                        label={`Excluir ${r.name}`}
                        confirmText={`Excluir a conta fixa "${r.name}"? Os pagamentos marcados dela também serão apagados. Para só parar daqui em diante, use "Encerrar".`}
                      />
                    </form>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {others.length > 0 && (
        <section aria-labelledby="fora-mes" className="card flex flex-col gap-3">
          <h2 id="fora-mes" className="text-lg font-semibold">
            Fora deste mês
          </h2>
          <p className={`text-sm ${muted}`}>Contas que ainda vão começar ou que já terminaram. Não entram no plano deste mês.</p>
          <ul className="flex flex-col divide-y divide-border">
            {others.map((r) => {
              const end = effectiveEndMonth(r);
              const future = !!r.start_month && r.start_month.slice(0, 7) > month;
              return (
                <li key={r.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium break-words">{r.name}</p>
                      <p className={`text-sm ${muted}`}>
                        {formatBRL(r.amount_cents)} ·{" "}
                        {future ? `começa em ${mmYyyy(r.start_month!.slice(0, 7))}` : end ? `terminou em ${mmYyyy(end)}` : "sem vigência"}
                      </p>
                    </div>
                    <form action={deleteRecurringExpense}>
                      <input type="hidden" name="id" value={r.id} />
                      <ConfirmDeleteButton label={`Excluir ${r.name}`} confirmText={`Excluir a conta fixa "${r.name}"?`} />
                    </form>
                  </div>
                  <EditRecurring initial={formValues(r)} month={month} />
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-labelledby="nova-fixa" className="card flex flex-col gap-3">
        <h2 id="nova-fixa" className="flex items-center gap-2 text-lg font-semibold">
          <PlusIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Nova conta fixa
        </h2>
        <RecurringForm month={month} />
      </section>
    </>
  );
}
