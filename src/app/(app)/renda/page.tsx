import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { formatBRL } from "@/lib/money";
import { isIncomeValidInMonth, nextPayday } from "@/lib/income";
import { deleteIncomeSource } from "../actions";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { CalendarIcon, CheckCircleIcon, InfoIcon, PlusIcon } from "@/components/icons";
import { LEVEL_META } from "@/components/level";
import { centsToInput, formatDateBR, formatMonthYear } from "../_lib/format";
import { todayISO } from "../_lib/month";
import { EditIncome, IncomeForm, KIND_LABEL } from "./income-form";

export const metadata: Metadata = { title: "Renda · Finanças" };

const muted = "text-neutral-600 dark:text-neutral-400";

interface IncomeRow {
  id: string;
  name: string;
  amount_cents: number;
  active: boolean;
  pay_day: number | null;
  kind: string | null;
  start_month: string | null;
  end_month: string | null;
}

export default function RendaPage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Renda</h1>
        <p className={`text-sm ${muted}`}>
          O que entra na sua conta: salário, benefícios e extras. O plano usa essa renda (não os Pix que você recebe) para calcular quanto
          dá para gastar.
        </p>
      </header>

      <Suspense fallback={<div className="card h-48 motion-safe:animate-pulse" role="status" aria-label="Carregando renda" />}>
        <IncomeContent />
      </Suspense>
    </div>
  );
}

/** "2026-11-01" → "11/2026" */
const mmYyyy = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function vigencia(r: IncomeRow): string | null {
  const s = r.start_month?.slice(0, 7);
  const e = r.end_month?.slice(0, 7);
  if (s && e && s === e) return `Só em ${formatMonthYear(s)}`;
  if (s && e) return `De ${mmYyyy(s)} até ${mmYyyy(e)}`;
  if (s) return `Desde ${mmYyyy(s)}`;
  if (e) return `Até ${mmYyyy(e)}`;
  return null;
}

async function IncomeContent() {
  const { supabase } = await requireUser();
  const today = todayISO();
  const month = today.slice(0, 7);
  const { data, error } = await supabase
    .from("income_sources")
    .select("id, name, amount_cents, active, pay_day, kind, start_month, end_month")
    .order("name");
  const rows = ((data ?? []) as IncomeRow[]).map((r) => ({
    ...r,
    amount_cents: Number(r.amount_cents),
    pay_day: r.pay_day == null ? null : Number(r.pay_day),
  }));
  const valid = (r: IncomeRow) => isIncomeValidInMonth(r, month);
  const total = rows.filter(valid).reduce((s, r) => s + r.amount_cents, 0);
  const payday = nextPayday(rows, today);

  return (
    <>
      <section aria-labelledby="fontes" className="card flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="fontes" className="text-lg font-semibold">
            Fontes de renda
          </h2>
          <p className={`text-sm ${muted}`}>
            Total em <span className="capitalize">{formatMonthYear(month)}</span>{" "}
            <strong className="text-lg text-foreground tabular-nums">{formatBRL(total)}</strong>
          </p>
        </div>
        {payday && (
          <p className="flex items-start gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
            <CalendarIcon className="mt-0.5 shrink-0" />
            <span>
              Próximo pagamento:{" "}
              <strong>
                {payday.daysUntil === 0 ? "hoje" : `${formatDateBR(payday.date)} (em ${payday.daysUntil} ${payday.daysUntil === 1 ? "dia" : "dias"})`}
              </strong>
              , <span className="tabular-nums">{formatBRL(payday.amountCents)}</span>.
            </span>
          </p>
        )}
        {error ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            Não foi possível carregar sua renda.
          </p>
        ) : rows.length === 0 ? (
          <p className={`text-sm ${muted}`}>Nenhuma renda cadastrada. Adicione seu salário abaixo, com o dia em que cai.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {rows.map((r) => {
              const isValid = valid(r);
              const vig = vigencia(r);
              const status = !r.active
                ? { m: LEVEL_META.warn, text: "Inativa — fora do total" }
                : isValid
                  ? { m: LEVEL_META.good, text: "Vale neste mês" }
                  : { m: null, text: "Fora da vigência neste mês" };
              return (
                <li key={r.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium break-words">{r.name}</p>
                      <p className={`text-sm ${muted}`}>
                        {KIND_LABEL[r.kind ?? "outro"] ?? "Outro"}
                        {" · "}
                        {r.pay_day ? `cai dia ${r.pay_day}` : "dia não informado"}
                        {vig && <> · {vig}</>}
                      </p>
                      <p className={`mt-1 flex items-center gap-1 text-sm font-medium ${status.m ? status.m.text : muted}`}>
                        {status.m ? (
                          <status.m.Icon width={16} height={16} className="shrink-0" />
                        ) : (
                          <InfoIcon width={16} height={16} className="shrink-0" />
                        )}
                        {status.text}
                      </p>
                    </div>
                    <span className={`font-semibold tabular-nums ${isValid ? "" : `${muted} line-through`}`}>
                      {formatBRL(r.amount_cents)}
                      {!isValid && <span className="sr-only"> (não conta neste mês)</span>}
                    </span>
                    <form action={deleteIncomeSource}>
                      <input type="hidden" name="id" value={r.id} />
                      <ConfirmDeleteButton label={`Excluir ${r.name}`} confirmText={`Excluir a renda "${r.name}"?`} />
                    </form>
                  </div>
                  <EditIncome
                    month={month}
                    initial={{
                      id: r.id,
                      name: r.name,
                      amount: centsToInput(r.amount_cents),
                      pay_day: r.pay_day,
                      kind: r.kind ?? "salario",
                      start_month: r.start_month?.slice(0, 7) ?? "",
                      end_month: r.end_month?.slice(0, 7) ?? "",
                      active: r.active,
                    }}
                  />
                </li>
              );
            })}
          </ul>
        )}
        <p className={`flex items-start gap-2 text-xs ${muted}`}>
          <CheckCircleIcon width={14} height={14} className="mt-0.5 shrink-0" />
          Pix, estornos e reembolsos que você recebe aparecem no plano como “outras entradas” e não contam como renda.
        </p>
      </section>

      <section aria-labelledby="nova-renda" className="card flex flex-col gap-3">
        <h2 id="nova-renda" className="flex items-center gap-2 text-lg font-semibold">
          <PlusIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Adicionar renda
        </h2>
        <IncomeForm month={month} />
      </section>
    </>
  );
}
