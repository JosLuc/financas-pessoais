import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { formatBRL } from "@/lib/money";
import type { Level } from "@/lib/insights";
import type { LoanInstallmentView, LoanView, MonthPlanData } from "@/lib/plan-data";
import { ActionButton } from "@/components/action-button";
import { StatusPill, dm } from "@/components/cashflow-ui";
import { LEVEL_META } from "@/components/level";
import { ProgressBar } from "@/components/plan-status";
import { CheckCircleIcon, InfoIcon, LockIcon, PlusIcon, ReceiptIcon } from "@/components/icons";
import { PageSkeleton } from "@/components/skeleton";
import { deleteLoan, endLoan, markInstallmentPaid, unmarkInstallmentPaid } from "../loans-actions";
import { getMonthPlan } from "../_lib/plan";
import { centsToInput, formatDateBR, formatMonthYear } from "../_lib/format";
import { EditLoan, LoanForm, type LoanFormValues, type PayAccountOption } from "./loan-forms";

export const metadata: Metadata = { title: "Empréstimos e carnês · Finanças" };

const muted = "text-neutral-600 dark:text-neutral-400";
const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";
const smallBtn =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:hover:bg-white/5";

export default function EmprestimosPage() {
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Empréstimos e carnês</h1>
        <p className={`text-sm ${muted}`}>
          Parcelados que ficam fora da fatura do cartão. Cada parcela sai da conta no vencimento e já entra no plano e no fluxo de caixa.
        </p>
      </header>
      <Suspense fallback={<PageSkeleton rows={3} />}>
        <LoansContent />
      </Suspense>
    </div>
  );
}

async function LoansContent() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
        Não foi possível carregar seus empréstimos. Tente atualizar a página.
      </p>
    );
  }
  const { loans } = data;
  const accounts: PayAccountOption[] = data.accounts
    .filter((a) => a.type === "BANK")
    .map((a) => ({ id: a.id, name: a.display_name, primary: a.is_primary }));
  const accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const summaries = new Map((data.cashflow?.loans ?? []).map((s) => [s.id, s]));

  const totalOutstanding = loans.reduce((s, l) => s + l.outstanding_cents, 0);
  const anyEstimated = loans.some((l) => l.outstanding_estimated && l.remaining_count > 0);
  const monthCommitment = loans.reduce((s, l) => s + (summaries.get(l.id)?.monthlyCommitmentCents ?? 0), 0);
  const overdueCents = loans.reduce((s, l) => s + l.overdue_cents, 0);
  const overdueCount = loans.reduce((s, l) => s + l.overdue_count, 0);

  return (
    <>
      {data.partial && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          Parte dos dados não carregou agora. Atualize a página para conferir.
        </p>
      )}

      {loans.length === 0 ? (
        <EmptyState openFinance={data.openFinanceEnabled} />
      ) : (
        <>
          <section aria-labelledby="resumo-dividas" className="rounded-2xl border border-sky-200 bg-sky-50 p-4 dark:border-sky-900 dark:bg-sky-950/40">
            <h2 id="resumo-dividas" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Falta pagar
            </h2>
            <p className="text-3xl font-semibold tabular-nums">{formatBRL(totalOutstanding)}</p>
            {anyEstimated && <p className={`text-xs ${muted}`}>Inclui saldo devedor estimado (sem o valor informado pelo banco).</p>}
            <dl className="mt-3 flex flex-col gap-1 border-t border-sky-200 pt-2 text-sm dark:border-sky-900">
              <div className="flex justify-between gap-3">
                <dt>Parcelas por mês</dt>
                <dd className="tabular-nums">{formatBRL(monthCommitment)}</dd>
              </div>
              {overdueCount > 0 && (
                <div className={`flex justify-between gap-3 font-semibold ${LEVEL_META.bad.text}`}>
                  <dt className="flex items-center gap-1">
                    <LEVEL_META.bad.Icon width={16} height={16} className="shrink-0" />
                    {overdueCount} {overdueCount === 1 ? "parcela atrasada" : "parcelas atrasadas"}
                  </dt>
                  <dd className="tabular-nums">{formatBRL(overdueCents)}</dd>
                </div>
              )}
            </dl>
          </section>

          {loans.map((l) => (
            <LoanCard key={l.id} loan={l} accounts={accounts} payAccountName={l.pay_account_id ? (accountName.get(l.pay_account_id) ?? null) : null} />
          ))}
        </>
      )}

      <section aria-labelledby="novo-emprestimo" className="card flex flex-col gap-3">
        <h2 id="novo-emprestimo" className="flex items-center gap-2 text-lg font-semibold">
          <PlusIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Adicionar empréstimo ou carnê
        </h2>
        <p className={`text-sm ${muted}`}>
          Pegue os dados no app do banco ou no carnê: valor da parcela, total de parcelas, quantas já pagou e quando vence a próxima.
        </p>
        <LoanForm accounts={accounts} />
      </section>

      <p className={`flex items-start gap-2 text-sm ${muted}`}>
        <InfoIcon className="mt-0.5 shrink-0" />
        <span>
          Se a parcela também estiver em{" "}
          <Link href="/contas-fixas" className={linkCls}>
            Contas fixas
          </Link>
          , encerre-a lá para não contar duas vezes.
        </span>
      </p>
    </>
  );
}

function EmptyState({ openFinance }: { openFinance: boolean }) {
  return (
    <section aria-labelledby="sem-emprestimos" className="card flex flex-col gap-3">
      <h2 id="sem-emprestimos" className="flex items-center gap-2 text-lg font-semibold">
        <ReceiptIcon className="shrink-0 text-sky-700 dark:text-sky-400" />
        Nenhum empréstimo ou carnê
      </h2>
      <p className={`text-sm ${muted}`}>
        {openFinance ? (
          <>
            Com o Open Finance ligado, empréstimos contratados nos bancos conectados podem aparecer aqui sozinhos depois da próxima{" "}
            <Link href="/bancos" className={linkCls}>
              sincronização
            </Link>
            . Carnês de loja e empréstimos de outros lugares você adiciona abaixo.
          </>
        ) : (
          <>Adicione abaixo os parcelados fora do cartão: empréstimo pessoal, carnê de loja (ex.: Renner/Marisa) ou financiamento.</>
        )}
      </p>
      <p className={`text-sm ${muted}`}>Com eles aqui, o plano reserva cada parcela no dia certo e mostra quanto falta para quitar.</p>
    </section>
  );
}

const INSTALLMENT_STATUS: Record<LoanInstallmentView["status"], { level: Level | null; text: string }> = {
  paid: { level: "good", text: "Paga" },
  overdue: { level: "bad", text: "Atrasada" },
  due: { level: "warn", text: "Próxima" },
  future: { level: null, text: "A vencer" },
};

function formValues(l: LoanView): LoanFormValues {
  // Contagem em sequência (1..k pagas); avulsas fora de ordem continuam marcadas em loan_payments.
  let k = 0;
  while (k < l.schedule.length && l.schedule[k].status === "paid") k++;
  return {
    id: l.id,
    name: l.name,
    kind: l.kind,
    institution: l.institution ?? "",
    installment: centsToInput(l.installment_cents),
    installments_total: String(l.installments_total),
    installments_paid: String(k),
    first_due_date: l.first_due_date,
    due_day: String(l.due_day),
    contract_amount: l.contract_amount_cents != null ? centsToInput(l.contract_amount_cents) : "",
    outstanding: !l.outstanding_estimated && l.remaining_count > 0 ? centsToInput(l.outstanding_cents) : "",
    monthly_rate: l.monthly_rate != null ? String(Math.round(l.monthly_rate * 10000) / 100).replace(".", ",") : "",
    match_hint: l.match_hint ?? "",
    pay_account_id: l.pay_account_id ?? "",
  };
}

function LoanCard({ loan: l, accounts, payAccountName }: { loan: LoanView; accounts: PayAccountOption[]; payAccountName: string | null }) {
  const headingId = `emprestimo-${l.id}`;
  const of = l.source === "open_finance";
  const done = l.remaining_count === 0;
  const pctPaid = Math.round(l.progress * 100);
  const next = l.next_due;

  return (
    <section aria-labelledby={headingId} className={`card flex flex-col gap-4 ${l.overdue_count > 0 ? "border-red-300 dark:border-red-900" : ""}`}>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 id={headingId} className="flex min-w-0 items-center gap-2 text-lg font-semibold">
            <ReceiptIcon className="shrink-0 text-sky-700 dark:text-sky-400" />
            <span className="break-words">{l.name}</span>
          </h2>
          {l.overdue_count > 0 ? (
            <StatusPill level="bad">Em atraso</StatusPill>
          ) : done ? (
            <StatusPill level="good">Quitado</StatusPill>
          ) : null}
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full border border-sky-300 px-2 py-0.5 font-semibold text-sky-800 dark:border-sky-800 dark:text-sky-300">{l.kind_label}</span>
          <span className="rounded-full border border-border px-2 py-0.5 font-medium">{of ? "Open Finance" : "Manual"}</span>
          {l.institution && <span className={muted}>{l.institution}</span>}
          {of && l.user_locked && (
            <span className={`inline-flex items-center gap-1 ${muted}`}>
              <LockIcon width={12} height={12} />
              editado por você
            </span>
          )}
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span>
            <strong className="tabular-nums">{l.paid_count}</strong> de <span className="tabular-nums">{l.installments_total}</span> parcelas pagas
          </span>
          <span className={`tabular-nums ${muted}`}>{pctPaid}%</span>
        </div>
        <ProgressBar value={pctPaid} level={l.overdue_count > 0 ? "bad" : undefined} />
      </div>

      {l.overdue_count > 0 && (
        <p className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <LEVEL_META.bad.Icon className="mt-0.5 shrink-0" />
          <span>
            <strong>
              {l.overdue_count} {l.overdue_count === 1 ? "parcela atrasada" : "parcelas atrasadas"}
            </strong>{" "}
            ({formatBRL(l.overdue_cents)}). Se já pagou, marque abaixo na lista de parcelas.
          </span>
        </p>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
        <div>
          <dt className={muted}>Próxima parcela</dt>
          <dd className="font-semibold tabular-nums">
            {next ? (
              <>
                {formatBRL(next.amountCents)}
                <span className="block text-xs font-normal">
                  {next.status === "overdue" ? "venceu " : "vence "}
                  <time dateTime={next.dueDate}>{formatDateBR(next.dueDate)}</time>
                </span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
        <div>
          <dt className={muted}>Faltam</dt>
          <dd className="font-semibold tabular-nums">
            {l.remaining_count} {l.remaining_count === 1 ? "parcela" : "parcelas"}
            <span className="block text-xs font-normal">{formatBRL(l.remaining_cents)} no total</span>
          </dd>
        </div>
        <div>
          <dt className={muted}>Saldo devedor</dt>
          <dd className="font-semibold tabular-nums">
            {formatBRL(l.outstanding_cents)}
            {l.outstanding_estimated && !done && <span className="block text-xs font-normal">estimado{l.monthly_rate == null ? " (sem juros informados)" : ""}</span>}
          </dd>
        </div>
        <div>
          <dt className={muted}>Quitação</dt>
          <dd className="font-semibold">{l.payoff_date ? <span className="capitalize">{formatMonthYear(l.payoff_date)}</span> : "Quitado"}</dd>
        </div>
      </dl>

      {l.savings_if_payoff_cents > 0 && (
        <p className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${LEVEL_META.good.border} ${LEVEL_META.good.bg}`}>
          <CheckCircleIcon className={`mt-0.5 shrink-0 ${LEVEL_META.good.text}`} />
          <span>
            Economia se quitar hoje: <strong className={`tabular-nums ${LEVEL_META.good.text}`}>{formatBRL(l.savings_if_payoff_cents)}</strong>
            <span className={`block text-xs ${muted}`}>
              Diferença entre as parcelas que faltam e o saldo devedor{l.outstanding_estimated ? " estimado" : ""}. Confirme o valor de quitação no
              app do credor.
            </span>
          </span>
        </p>
      )}

      {(l.match_hint || payAccountName) && (
        <p className={`text-xs ${muted}`}>
          {l.match_hint && (
            <>
              Reconhece no extrato: <strong className="font-mono">{l.match_hint}</strong>
            </>
          )}
          {l.match_hint && payAccountName && " · "}
          {payAccountName && <>Paga com: {payAccountName}</>}
        </p>
      )}

      <details className="group rounded-xl border border-border" open={l.overdue_count > 0}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
          <span>
            Parcelas ({l.installments_total})<span className="sr-only"> de {l.name}</span>
          </span>
          <span aria-hidden="true" className="transition-transform group-open:rotate-180 motion-reduce:transition-none">
            ▾
          </span>
        </summary>
        <ol className="flex flex-col divide-y divide-border border-t border-border">
          {l.schedule.map((i) => (
            <InstallmentRow key={i.number} loan={l} i={i} />
          ))}
        </ol>
      </details>

      <EditLoan initial={formValues(l)} accounts={accounts} openFinance={of} />

      <div className="flex flex-wrap items-start gap-2">
        <ActionButton
          action={endLoan}
          fields={{ id: l.id }}
          confirmText={`Encerrar "${l.name}"? Ele sai do plano e do fluxo de caixa; o histórico de parcelas fica guardado.`}
          pendingText="Encerrando…"
          className={smallBtn}
          ariaLabel={`Encerrar ${l.name} (quitado ou cancelado)`}
        >
          {done ? "Encerrar (quitado)" : "Encerrar"}
        </ActionButton>
        <ActionButton
          action={deleteLoan}
          fields={{ id: l.id }}
          confirmText={
            of
              ? `"${l.name}" veio do Open Finance e voltaria na próxima sincronização. Ele será encerrado (não apagado) e não volta mais. Continuar?`
              : `Apagar "${l.name}" e as marcações das parcelas? Os lançamentos do extrato continuam. Isso não pode ser desfeito.`
          }
          pendingText={of ? "Removendo…" : "Apagando…"}
          className={`${smallBtn} text-red-700 dark:text-red-400`}
          ariaLabel={`${of ? "Remover" : "Apagar"} ${l.name}`}
        >
          {of ? "Remover" : "Apagar"}
        </ActionButton>
      </div>
      {of && (
        <p className={`-mt-2 text-xs ${muted}`}>
          Empréstimos do Open Finance são encerrados em vez de apagados, para não voltarem na sincronização.
        </p>
      )}
    </section>
  );
}

function InstallmentRow({ loan, i }: { loan: LoanView; i: LoanInstallmentView }) {
  const st = INSTALLMENT_STATUS[i.status];
  const paid = i.status === "paid";
  const label = `parcela ${i.number} de ${loan.installments_total} de ${loan.name}`;
  return (
    <li className={`flex items-start gap-3 p-3 ${i.status === "overdue" ? LEVEL_META.bad.bg : ""}`}>
      <span className="w-12 shrink-0 pt-0.5 text-sm font-semibold tabular-nums">
        {i.number}/{loan.installments_total}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <time dateTime={i.dueDate} className="tabular-nums">
            {dm(i.dueDate)}/{i.dueDate.slice(0, 4)}
          </time>
          <span className="font-semibold tabular-nums">{formatBRL(i.amountCents)}</span>
          {st.level ? (
            <StatusPill level={st.level}>{st.text}</StatusPill>
          ) : (
            <span className="rounded-full border border-border px-2 py-0.5 text-xs font-medium">{st.text}</span>
          )}
        </p>
        {paid && i.transaction_id && (
          <p className={`mt-0.5 flex items-center gap-1 text-xs ${muted}`}>
            <CheckCircleIcon width={12} height={12} className="shrink-0" />
            Reconhecida no extrato
            {i.paid_on && <> em {formatDateBR(i.paid_on)}</>}
          </p>
        )}
        {paid && !i.transaction_id && i.paid_on && <p className={`mt-0.5 text-xs ${muted}`}>Marcada por você em {formatDateBR(i.paid_on)}</p>}
      </div>
      {(
        <ActionButton
          action={paid ? unmarkInstallmentPaid : markInstallmentPaid}
          fields={{ loan_id: loan.id, number: String(i.number) }}
          pendingText="…"
          showOk={false}
          className={`${smallBtn} shrink-0`}
          ariaLabel={paid ? `Desmarcar ${label}` : `Marcar como paga a ${label}`}
          confirmText={paid && i.transaction_id ? "Esta parcela foi reconhecida no extrato. Desmarcar mesmo assim?" : undefined}
        >
          {paid ? "Desmarcar" : "Marcar paga"}
        </ActionButton>
      )}
    </li>
  );
}
