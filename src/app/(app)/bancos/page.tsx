import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { isPluggyConfigured } from "@/lib/pluggy";
import { formatBRL } from "@/lib/money";
import type { ItemHealthRow } from "@/lib/accounts";
import type { AccountRow, MonthPlanData } from "@/lib/plan-data";
import { ActionButton } from "@/components/action-button";
import { DataHealthBanner } from "@/components/data-health-banner";
import { SyncNowButton } from "@/components/sync-now-button";
import { BankIcon, CardIcon, CheckCircleIcon, EditIcon, InfoIcon, PlusIcon, StarIcon, UploadIcon } from "@/components/icons";
import { LEVEL_META } from "@/components/level";
import { PageSkeleton } from "@/components/skeleton";
import {
  deleteManualAccount,
  removePluggyItem,
  setIncludeInBalance,
  setOpenFinanceEnabled,
  setPrimaryAccount,
} from "../accounts-actions";
import { getMonthPlan } from "../_lib/plan";
import { centsToInput, formatDateBR, nowMs, timeAgo } from "../_lib/format";
import { AddManualAccountForm, AddPluggyItemForm, BalanceBasisForm, BalanceForm, OwnNamesForm, RecategorizeButton } from "./bank-forms";
import { RenameAccountForm } from "@/components/rename-account-form";

export const metadata: Metadata = { title: "Bancos e saldo · Finanças" };

const muted = "text-neutral-600 dark:text-neutral-400";
const linkCls = "font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400";
const smallBtn =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:hover:bg-white/5";

export default function BancosPage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Bancos e saldo</h1>
        <p className={`text-sm ${muted}`}>
          Quanto você tem nas contas e deve nos cartões. Funciona só com contas manuais; o Open Finance é opcional.
        </p>
      </header>
      <Suspense fallback={<PageSkeleton rows={4} />}>
        <BancosContent />
      </Suspense>
    </div>
  );
}

async function BancosContent() {
  let data: MonthPlanData;
  try {
    data = await getMonthPlan();
  } catch (err) {
    unstable_rethrow(err);
    return (
      <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
        Não foi possível carregar suas contas. Tente atualizar a página.
      </p>
    );
  }
  const now = nowMs(); // depois de ler dados da requisição (Cache Components)
  const { accounts } = data;
  const banks = accounts.filter((a) => a.type !== "CREDIT");
  const cards = accounts.filter((a) => a.type === "CREDIT");
  const configured = isPluggyConfigured();

  return (
    <>
      {data.partial && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          <InfoIcon className={`mt-0.5 shrink-0 ${muted}`} />
          Parte dos dados não carregou agora. Atualize a página para conferir.
        </p>
      )}

      <TotalCard data={data} />
      <DataHealthBanner health={data.dataHealth} enabled={data.openFinanceEnabled} showLink={false} />

      <section aria-labelledby="contas" className="card flex flex-col gap-3">
        <h2 id="contas" className="flex items-center gap-2 text-lg font-semibold">
          <BankIcon className="shrink-0" />
          Contas
        </h2>
        {banks.length === 0 ? (
          <p className={`text-sm ${muted}`}>Nenhuma conta ainda. Adicione sua conta abaixo com o saldo de hoje — leva 10 segundos.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {banks.map((a) => (
              <AccountItem key={a.id} a={a} now={now} />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="cartoes" className="card flex flex-col gap-3">
        <h2 id="cartoes" className="flex items-center gap-2 text-lg font-semibold">
          <CardIcon className="shrink-0" />
          Cartões
        </h2>
        {cards.length === 0 ? (
          <p className={`text-sm ${muted}`}>Nenhum cartão. Adicione para o plano descontar a fatura do saldo.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {cards.map((a) => (
              <AccountItem key={a.id} a={a} now={now} />
            ))}
          </ul>
        )}
      </section>

      <BasisSection data={data} />

      <section aria-labelledby="nova-conta" className="card flex flex-col gap-3">
        <h2 id="nova-conta" className="flex items-center gap-2 text-lg font-semibold">
          <PlusIcon className="shrink-0 text-emerald-700 dark:text-emerald-400" />
          Adicionar conta manual
        </h2>
        <p className={`text-sm ${muted}`}>Para bancos sem Open Finance, dinheiro em espécie ou se preferir controlar tudo à mão.</p>
        <AddManualAccountForm />
      </section>

      <p className="flex items-start gap-2 text-sm">
        <UploadIcon className={`mt-0.5 shrink-0 ${muted}`} />
        <span>
          Tem o extrato em arquivo?{" "}
          <Link href="/importar" className={linkCls}>
            Importar extrato
          </Link>
        </span>
      </p>

      <OpenFinanceSection data={data} configured={configured} now={now} />

      <section aria-labelledby="titular" className="card flex flex-col gap-3">
        <h2 id="titular" className="text-lg font-semibold">
          Transferências entre suas contas
        </h2>
        <OwnNamesForm names={data.ownNames} />
        <div className="flex flex-col gap-1 border-t border-border pt-3">
          <p className={`text-sm ${muted}`}>
            Reaplica as regras de categoria aos lançamentos importados. Categorias que você trocou à mão não mudam.
          </p>
          <RecategorizeButton />
        </div>
      </section>
    </>
  );
}

/* ------------------------------ Total ------------------------------ */

function TotalCard({ data }: { data: MonthPlanData }) {
  const { planBalanceCents, primaryAccount, balanceBasisUsed, todayBalances: tb } = data;
  const basisText =
    balanceBasisUsed === "primary" && primaryAccount
      ? `Base do plano: só a conta principal (${primaryAccount.display_name})`
      : "Base do plano: soma das contas marcadas";
  return (
    <section aria-labelledby="total" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950/40">
      <h2 id="total" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
        Saldo que o plano usa
      </h2>
      {planBalanceCents == null ? (
        <p className="mt-1 text-sm">Nenhuma conta corrente ainda. Adicione uma conta abaixo.</p>
      ) : (
        <>
          <p className={`text-3xl font-semibold tabular-nums ${planBalanceCents < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
            {formatBRL(planBalanceCents)}
          </p>
          <p className="mt-1 flex items-center gap-1.5 text-sm">
            <StarIcon width={16} height={16} className="shrink-0 text-emerald-700 dark:text-emerald-400" />
            {basisText}
          </p>
        </>
      )}
      {planBalanceCents != null && (tb.cardsOpenCents > 0 || tb.loansDueSoonCents > 0 || tb.loansOutstandingCents > 0) && (
        <dl className="mt-3 flex flex-col gap-1 border-t border-emerald-200 pt-2 text-sm dark:border-emerald-900">
          {tb.cardsOpenCents > 0 && (
            <div className="flex justify-between gap-3">
              <dt>− Faturas em aberto</dt>
              <dd className="tabular-nums">{formatBRL(tb.cardsOpenCents)}</dd>
            </div>
          )}
          {tb.loansDueSoonCents > 0 && (
            <div className="flex justify-between gap-3">
              <dt>
                −{" "}
                <Link href="/emprestimos" className={linkCls}>
                  Parcelas até o próximo salário
                </Link>{" "}
                ({tb.loansDueSoonUntil.slice(8, 10)}/{tb.loansDueSoonUntil.slice(5, 7)})
              </dt>
              <dd className="tabular-nums">{formatBRL(tb.loansDueSoonCents)}</dd>
            </div>
          )}
          {tb.netCents != null && (
            <div className="flex justify-between gap-3 font-semibold">
              <dt>= Livre de verdade</dt>
              <dd className={`tabular-nums ${tb.netCents < 0 ? "text-red-700 dark:text-red-400" : ""}`}>{formatBRL(tb.netCents)}</dd>
            </div>
          )}
          {tb.loansOutstandingCents > 0 && (
            <div className="flex justify-between gap-3 text-neutral-600 dark:text-neutral-400">
              <dt>Dívida total em empréstimos/carnês</dt>
              <dd className="tabular-nums">{formatBRL(tb.loansOutstandingCents)}</dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

/* ------------------------------ Base do plano ------------------------------ */

function BasisSection({ data }: { data: MonthPlanData }) {
  const banks = data.accounts.filter((a) => a.type === "BANK");
  if (!banks.length) return null;
  return (
    <section aria-labelledby="base-plano" className="card flex flex-col gap-3">
      <div>
        <h2 id="base-plano" className="text-lg font-semibold">
          Base do plano
        </h2>
        <p className={`text-sm ${muted}`}>
          O plano, o fluxo de caixa e o “quanto pode gastar” partem deste saldo de hoje. As faturas dos cartões e as parcelas dos empréstimos
          saem dele nas datas de pagamento.
        </p>
      </div>
      <BalanceBasisForm
        basis={data.balanceBasis}
        primaryName={data.primaryAccount?.type === "BANK" ? data.primaryAccount.display_name : null}
        primaryCents={data.todayBalances.primaryCents}
        includedCents={data.todayBalances.includedBankCents}
      />
      {data.balanceBasis === "primary" && data.balanceBasisUsed === "included" && (
        <p className={`flex items-start gap-2 text-sm ${LEVEL_META.warn.text}`}>
          <LEVEL_META.warn.Icon width={16} height={16} className="mt-0.5 shrink-0" />
          Sem conta principal, o plano está usando a soma das contas marcadas. Toque em “Tornar principal” na conta certa.
        </p>
      )}
    </section>
  );
}

/* ------------------------------ Conta ------------------------------ */

function AccountItem({ a, now }: { a: AccountRow; now: number }) {
  const credit = a.type === "CREDIT";
  const manual = a.source === "manual";
  const hasOverride = a.balance_override_cents != null;
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 font-medium">
            <span className="break-words">{a.display_name}</span>
            {a.is_primary && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                <StarIcon width={12} height={12} />
                Principal
              </span>
            )}
          </p>
          {a.nickname && <p className={`text-xs break-words ${muted}`}>Nome no banco: {a.name}</p>}
          <p className={`text-sm ${muted}`}>
            {[a.institution, manual ? "Manual" : "Open Finance"].filter(Boolean).join(" · ")}
            {!a.include_in_balance && " · fora do saldo"}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`font-semibold tabular-nums ${!credit && a.balance_cents < 0 ? "text-red-700 dark:text-red-400" : ""}`}>
            {formatBRL(a.balance_cents)}
          </p>
          <p className={`text-xs ${muted}`}>{credit ? "fatura" : "saldo"}</p>
        </div>
      </div>

      {hasOverride && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
          <EditIcon width={14} height={14} className="mt-0.5 shrink-0" />
          <span>
            <strong>Editado à mão</strong>
            {a.override_at && <> {timeAgo(a.override_at, now)}</>}. O banco informou {formatBRL(a.synced_balance_cents)}; volta ao automático
            na próxima atualização do banco.
          </span>
        </p>
      )}
      {credit && a.credit_limit_cents != null && <p className={`text-xs ${muted}`}>Limite {formatBRL(a.credit_limit_cents)}</p>}

      <div className="flex flex-wrap items-start gap-2">
        {a.type === "BANK" && !a.is_primary && (
          <ActionButton action={setPrimaryAccount} fields={{ id: a.id }} className={smallBtn} showOk={false} ariaLabel={`Tornar principal: ${a.display_name}`}>
            <StarIcon width={16} height={16} />
            Tornar principal
          </ActionButton>
        )}
        <ActionButton
          action={setIncludeInBalance}
          fields={{ id: a.id, include: a.include_in_balance ? "false" : "true" }}
          role="switch"
          ariaChecked={a.include_in_balance}
          ariaLabel={`Somar no saldo: ${a.display_name}`}
          showOk={false}
          className={smallBtn}
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none ${
              a.include_in_balance ? "bg-emerald-600" : "bg-neutral-400 dark:bg-neutral-600"
            }`}
          >
            <span className={`absolute size-4 rounded-full bg-white shadow ${a.include_in_balance ? "left-[1.125rem]" : "left-0.5"}`} />
          </span>
          Somar no saldo
        </ActionButton>
        {manual && (
          <ActionButton
            action={deleteManualAccount}
            fields={{ id: a.id }}
            confirmText={`Apagar a conta "${a.display_name}"? Os lançamentos continuam no app.`}
            pendingText="Apagando…"
            showOk={false}
            className={`${smallBtn} text-red-700 dark:text-red-400`}
            ariaLabel={`Apagar a conta ${a.display_name}`}
          >
            Apagar
          </ActionButton>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-x-2">
        <BalanceForm
          id={a.id}
          name={a.display_name}
          manual={manual}
          credit={credit}
          hasOverride={hasOverride}
          defaultValue={centsToInput(a.balance_cents)}
        />
        <RenameAccountForm id={a.id} displayName={a.display_name} bankName={a.name} nickname={a.nickname} kind={credit ? "cartão" : "conta"} />
      </div>
    </li>
  );
}

/* ------------------------------ Open Finance ------------------------------ */

const ITEM_STATUS: Record<string, string> = {
  UPDATED: "Atualizado",
  UPDATING: "Atualizando",
  LOGIN_ERROR: "Erro de login",
  OUTDATED: "Desatualizado",
  WAITING_USER_INPUT: "Aguardando você",
  WAITING_USER_ACTION: "Aguardando você",
};

function OpenFinanceSection({ data, configured, now }: { data: MonthPlanData; configured: boolean; now: number }) {
  const enabled = data.openFinanceEnabled;
  const h = data.dataHealth;
  const full = h.connectionsUsed >= h.connectionsLimit;

  return (
    <section aria-labelledby="open-finance" className="card flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="open-finance" className="text-lg font-semibold">
            Open Finance <span className={`font-normal ${muted}`}>(opcional)</span>
          </h2>
          <p className={`text-sm ${muted}`}>
            Traz saldos e transações dos bancos sozinho, pelo Meu Pluggy (grátis). O app funciona por completo sem ele: lançamentos,
            notas, contas fixas e saldo manual.
          </p>
        </div>
        <ActionButton
          action={setOpenFinanceEnabled}
          fields={{ enabled: enabled ? "false" : "true" }}
          role="switch"
          ariaChecked={enabled}
          showOk={false}
          className={smallBtn}
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none ${
              enabled ? "bg-emerald-600" : "bg-neutral-400 dark:bg-neutral-600"
            }`}
          >
            <span className={`absolute size-4 rounded-full bg-white shadow ${enabled ? "left-[1.125rem]" : "left-0.5"}`} />
          </span>
          Usar Open Finance
        </ActionButton>
      </div>

      {!enabled ? (
        <p className="rounded-xl border border-border bg-black/[0.03] p-3 text-sm dark:bg-white/[0.04]">
          Desligado: nada é sincronizado. O que já foi importado continua no app.
        </p>
      ) : (
        <>
          {!configured && (
            <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
              <InfoIcon className="mt-0.5 shrink-0" />
              O servidor ainda não tem as credenciais do Pluggy (PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET). Peça para quem administra o app
              cadastrá-las na Vercel.
            </p>
          )}

          <DataHealthBanner health={h} enabled={enabled} showLink={false} />

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">Bancos conectados</h3>
              <p className={`text-sm tabular-nums ${full ? LEVEL_META.warn.text : muted}`}>
                {h.connectionsUsed} de {h.connectionsLimit} conexões grátis usadas
              </p>
            </div>
            {h.items.length === 0 ? (
              <p className={`text-sm ${muted}`}>Nenhum banco conectado ainda.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
                {h.items.map((it) => (
                  <ItemRow key={it.id} it={it} now={now} />
                ))}
              </ul>
            )}
          </div>

          {configured && h.items.length > 0 && (
            <div className="flex flex-col gap-1">
              <p className={`text-sm ${muted}`}>
                {data.lastSyncAt ? (
                  <>
                    Última sincronização <time dateTime={data.lastSyncAt}>{timeAgo(data.lastSyncAt, now)}</time>
                    {data.lastSyncStatus.kind === "error" && (
                      <span className="text-red-700 dark:text-red-400"> — falhou: {data.lastSyncStatus.message}</span>
                    )}
                    .
                  </>
                ) : (
                  "Ainda não sincronizado."
                )}
              </p>
              <SyncNowButton />
            </div>
          )}

          <details open={h.items.length === 0 && configured} className="group rounded-xl border border-border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-3 font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
              <PlusIcon className="shrink-0 text-emerald-700 transition-transform group-open:rotate-45 motion-reduce:transition-none dark:text-emerald-400" />
              Adicionar banco do Meu Pluggy
            </summary>
            <div className="flex flex-col gap-2 px-3 pb-3">
              <p className={`text-sm ${muted}`}>
                Antes, conecte o banco em{" "}
                <a href="https://meu.pluggy.ai" target="_blank" rel="noopener noreferrer" className={linkCls}>
                  meu.pluggy.ai
                  <span className="sr-only"> (abre em nova aba)</span>
                </a>{" "}
                (o consentimento é dado no app do próprio banco).
              </p>
              {full && <p className={`text-sm ${LEVEL_META.warn.text}`}>Limite de conexões grátis atingido. Remova um banco antes.</p>}
              <AddPluggyItemForm disabled={full || !configured} />
            </div>
          </details>
        </>
      )}
    </section>
  );
}

function ItemRow({ it, now }: { it: ItemHealthRow; now: number }) {
  const name = it.label || it.institution || "Banco";
  const ok = !it.last_error && (!it.status || it.status === "UPDATED" || it.status === "UPDATING");
  const m = ok ? LEVEL_META.good : LEVEL_META.bad;
  const expMs = it.consent_expires_at ? Date.parse(it.consent_expires_at) : NaN;
  const expSoon = Number.isFinite(expMs) && expMs - now < 7 * 86_400_000;
  return (
    <li className="flex flex-col gap-1 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium break-words">{name}</p>
          {it.label && it.institution && it.label !== it.institution && <p className={`text-xs ${muted}`}>{it.institution}</p>}
        </div>
        <ActionButton
          action={removePluggyItem}
          fields={{ id: it.id }}
          confirmText={`Remover "${name}"? O app para de sincronizar esse banco; o que já foi importado continua.`}
          pendingText="Removendo…"
          className={`${smallBtn} text-red-700 dark:text-red-400`}
          ariaLabel={`Remover ${name}`}
        >
          Remover
        </ActionButton>
      </div>
      <p className={`flex items-center gap-1 text-sm font-medium ${m.text}`}>
        {ok ? <CheckCircleIcon width={16} height={16} className="shrink-0" /> : <m.Icon width={16} height={16} className="shrink-0" />}
        {it.status ? (ITEM_STATUS[it.status] ?? it.status) : "Status desconhecido"}
      </p>
      {it.last_error && <p className="text-sm break-words text-red-700 dark:text-red-400">{it.last_error}</p>}
      <p className={`text-xs ${muted}`}>
        {it.last_updated_at ? (
          <>
            Atualizado pelo banco <time dateTime={it.last_updated_at}>{timeAgo(it.last_updated_at, now)}</time>
          </>
        ) : (
          "Ainda sem atualização do banco"
        )}
        {it.consent_expires_at && Number.isFinite(expMs) && (
          <span className={expSoon ? `font-medium ${LEVEL_META.warn.text}` : undefined}>
            {" · "}
            {expMs < now ? "consentimento venceu em " : "consentimento até "}
            {formatDateBR(it.consent_expires_at)}
          </span>
        )}
      </p>
    </li>
  );
}
