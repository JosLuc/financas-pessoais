"use client";

import { useActionState, useId, useRef, useState, useTransition } from "react";
import {
  addManualAccount,
  addPluggyItem,
  setBalanceBasis,
  setBalanceOverride,
  setOwnNames,
  type AccountsState,
} from "../accounts-actions";
import { recategorizeAll, type TxState } from "../actions";
import { FormFeedback } from "@/components/form-feedback";
import { RefreshIcon } from "@/components/icons";
import { formatBRL } from "@/lib/money";

const muted = "text-neutral-600 dark:text-neutral-400";
const summaryCls =
  "inline-flex min-h-11 cursor-pointer list-none items-center rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden";

/* ------------------------------ Ajustar saldo ------------------------------ */

/**
 * Conta do Open Finance: valor digitado vale até o banco trazer saldo mais novo (vazio = volta ao automático).
 * Conta manual: atualiza o saldo (obrigatório).
 */
export function BalanceForm({
  id,
  name,
  manual,
  credit,
  defaultValue,
  hasOverride,
}: {
  id: string;
  name: string;
  manual: boolean;
  credit: boolean;
  defaultValue: string;
  hasOverride: boolean;
}) {
  const uid = useId();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [state, formAction, pending] = useActionState<AccountsState, FormData>(async (prev, fd) => {
    const r = await setBalanceOverride(prev, fd);
    if (r.ok && detailsRef.current) detailsRef.current.open = false;
    return r;
  }, {});
  const label = credit ? "Fatura em aberto (R$)" : "Saldo atual (R$)";
  const helpId = `${uid}-ajuda`;

  return (
    <div className="flex flex-col gap-1">
      <details ref={detailsRef} className="group">
        <summary className={summaryCls}>
          <span className="group-open:hidden">{manual ? "Atualizar saldo" : "Ajustar saldo"}</span>
          <span className="hidden group-open:inline">Fechar</span>
          <span className="sr-only"> de {name}</span>
        </summary>
        <form action={formAction} className="mt-2 flex flex-col gap-2 rounded-xl border border-border p-3">
          <input type="hidden" name="id" value={id} />
          <label htmlFor={`${uid}-saldo`} className="text-sm">
            {label}
          </label>
          <input
            id={`${uid}-saldo`}
            name="balance"
            inputMode="decimal"
            required={manual}
            defaultValue={defaultValue}
            placeholder={credit ? "0,00" : "Ex.: 1.234,56 ou -50,00"}
            aria-describedby={helpId}
            className="input tabular-nums"
            autoComplete="off"
          />
          <p id={helpId} className={`text-xs ${muted}`}>
            {manual
              ? credit
                ? "Quanto você deve no cartão agora."
                : "Use sinal de menos se estiver no cheque especial."
              : "Vale até o banco mandar um saldo mais novo. Deixe vazio para voltar ao saldo automático."}
          </p>
          <button type="submit" disabled={pending} className="btn-primary">
            {pending ? "Salvando…" : "Salvar saldo"}
          </button>
        </form>
        {!manual && hasOverride && (
          <form action={formAction} className="mt-2">
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="balance" value="" />
            <button type="submit" disabled={pending} className="btn-secondary w-full">
              Voltar ao saldo automático
            </button>
          </form>
        )}
      </details>
      <FormFeedback state={state} />
    </div>
  );
}

/* ------------------------------ Conta manual ------------------------------ */

export function AddManualAccountForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const [type, setType] = useState<"BANK" | "CREDIT">("BANK");
  const [state, formAction, pending] = useActionState<AccountsState, FormData>(async (prev, fd) => {
    const r = await addManualAccount(prev, fd);
    if (r.ok) {
      formRef.current?.reset();
      setType("BANK");
    }
    return r;
  }, {});

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm">Tipo</legend>
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-border p-1">
          {(
            [
              { value: "BANK", label: "Conta / poupança" },
              { value: "CREDIT", label: "Cartão de crédito" },
            ] as const
          ).map((t) => (
            <label
              key={t.value}
              className={`flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 text-center text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-500 ${
                type === t.value ? "bg-emerald-600 text-white" : "hover:bg-black/5 dark:hover:bg-white/5"
              }`}
            >
              <input
                type="radio"
                name="type"
                value={t.value}
                checked={type === t.value}
                onChange={() => setType(t.value)}
                className="sr-only"
              />
              {t.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Nome
          <input
            name="name"
            required
            maxLength={80}
            placeholder={type === "CREDIT" ? "Ex.: Cartão do banco" : "Ex.: Conta corrente"}
            className="input"
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Banco (opcional)
          <input name="institution" maxLength={80} placeholder="Ex.: Banco Exemplo" className="input" autoComplete="off" />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {type === "CREDIT" ? "Fatura em aberto agora (R$)" : "Saldo agora (R$)"}
        <input name="balance" inputMode="decimal" placeholder="0,00" className="input tabular-nums" autoComplete="off" />
      </label>
      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : "Adicionar conta"}
      </button>
    </form>
  );
}

/* ------------------------------ Meu Pluggy ------------------------------ */

export function AddPluggyItemForm({ disabled }: { disabled: boolean }) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState<AccountsState, FormData>(async (prev, fd) => {
    const r = await addPluggyItem(prev, fd);
    if (r.ok) formRef.current?.reset();
    return r;
  }, {});
  const helpId = `${uid}-ajuda`;

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={`${uid}-item`}>ID do item (banco) no Meu Pluggy</label>
        <input
          id={`${uid}-item`}
          name="item_id"
          required
          disabled={disabled}
          placeholder="Ex.: 1a2b3c4d-5e6f-…"
          aria-describedby={helpId}
          className="input font-mono text-sm"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </div>
      <details id={helpId} className="rounded-xl border border-border bg-black/[0.03] text-sm dark:bg-white/[0.04]">
        <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 [&::-webkit-details-marker]:hidden">
          Onde acho esse ID?
        </summary>
        <ol className="flex list-decimal flex-col gap-1 px-3 pb-3 pl-8">
          <li>
            Abra o{" "}
            <a
              href="https://dashboard.pluggy.ai"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-emerald-700 underline underline-offset-4 dark:text-emerald-400"
            >
              Dashboard Pluggy
              <span className="sr-only"> (abre em nova aba)</span>
            </a>
            .
          </li>
          <li>
            Vá em <strong>Aplicações</strong> → <strong>Pluggy Demo App</strong> → <strong>Iniciar Demo</strong>.
          </li>
          <li>Clique no banco já conectado pelo Meu Pluggy.</li>
          <li>O ID aparece embaixo do nome do banco. Copie e cole aqui.</li>
        </ol>
      </details>
      <label className="flex flex-col gap-1 text-sm">
        Apelido (opcional)
        <input name="label" maxLength={80} disabled={disabled} placeholder="Ex.: Conta principal" className="input" autoComplete="off" />
      </label>
      <FormFeedback state={state} />
      <button type="submit" disabled={pending || disabled} className="btn-primary">
        {pending ? "Verificando no Pluggy…" : "Adicionar banco"}
      </button>
    </form>
  );
}

/* ------------------------------ Nomes do titular ------------------------------ */

export function OwnNamesForm({ names }: { names: string[] }) {
  const uid = useId();
  const [state, formAction, pending] = useActionState<AccountsState, FormData>(setOwnNames, {});
  const helpId = `${uid}-ajuda`;

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <label htmlFor={`${uid}-nomes`} className="text-sm">
        Seu nome (para reconhecer transferências entre suas contas)
      </label>
      <textarea
        id={`${uid}-nomes`}
        name="names"
        rows={3}
        maxLength={2000}
        defaultValue={names.join("\n")}
        placeholder={"Um por linha, como aparece no extrato.\nEx.: MARIA DA SILVA SOUZA"}
        aria-describedby={helpId}
        className="input"
        autoComplete="name"
      />
      <p id={helpId} className={`text-xs ${muted}`}>
        Um nome por linha. Pix e TED para você mesmo viram “transferência” e não contam como gasto nem como renda.
      </p>
      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando e reclassificando…" : "Salvar nomes"}
      </button>
    </form>
  );
}

export function RecategorizeButton() {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<TxState>({});
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={pending}
        aria-busy={pending}
        onClick={() =>
          startTransition(async () => {
            setState({});
            try {
              setState(await recategorizeAll());
            } catch {
              setState({ error: "Não foi possível reclassificar agora." });
            }
          })
        }
        className="btn-secondary inline-flex items-center justify-center gap-2"
      >
        <RefreshIcon className={pending ? "motion-safe:animate-spin" : undefined} />
        {pending ? "Recategorizando…" : "Recategorizar lançamentos"}
      </button>
      <FormFeedback state={state} />
    </div>
  );
}

/* ------------------------------ Base do plano ------------------------------ */

/**
 * Base do saldo do plano: só a conta principal (padrão) ou a soma das contas marcadas "Somar no saldo".
 * Grupo de rádio que salva ao escolher (setBalanceBasis); resultado em região aria-live.
 */
export function BalanceBasisForm({
  basis,
  primaryName,
  primaryCents,
  includedCents,
}: {
  basis: "primary" | "included";
  primaryName: string | null;
  primaryCents: number | null;
  includedCents: number | null;
}) {
  const uid = useId();
  const [value, setValue] = useState(basis);
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<AccountsState>({});
  const fmt = (c: number | null) => (c == null ? "—" : formatBRL(c));

  const options = [
    {
      value: "primary" as const,
      label: primaryName ? `Só a conta principal (${primaryName})` : "Só a conta principal",
      hint: primaryName
        ? `Usa o saldo de hoje da principal: ${fmt(primaryCents)}. Recomendado quando o salário e as faturas passam por ela.`
        : "Escolha uma conta como principal na lista acima.",
      disabled: !primaryName,
    },
    {
      value: "included" as const,
      label: "Soma das contas marcadas",
      hint: `Soma as contas com “Somar no saldo” ligado: ${fmt(includedCents)}.`,
      disabled: false,
    },
  ];

  function choose(next: "primary" | "included") {
    if (next === value) return;
    const prev = value;
    setValue(next);
    startTransition(async () => {
      setState({});
      const fd = new FormData();
      fd.set("basis", next);
      try {
        const r = await setBalanceBasis(fd);
        if (r.error) setValue(prev);
        setState(r);
      } catch {
        setValue(prev);
        setState({ error: "Não foi possível salvar agora. Tente de novo." });
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-col gap-2" aria-busy={pending} disabled={pending}>
        <legend className="sr-only">Base do saldo do plano</legend>
        {options.map((o) => {
          const id = `${uid}-${o.value}`;
          const checked = value === o.value;
          return (
            <label
              key={o.value}
              htmlFor={id}
              className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-500 ${
                checked ? "border-emerald-500 bg-emerald-50 dark:border-emerald-700 dark:bg-emerald-950/40" : "border-border hover:bg-black/5 dark:hover:bg-white/5"
              } ${o.disabled ? "cursor-not-allowed opacity-60" : ""}`}
            >
              <input
                id={id}
                type="radio"
                name="basis"
                value={o.value}
                checked={checked}
                disabled={o.disabled}
                onChange={() => choose(o.value)}
                aria-describedby={`${id}-hint`}
                className="mt-0.5 size-5 shrink-0 accent-emerald-600"
              />
              <span className="min-w-0">
                <span className="block font-medium">{o.label}</span>
                <span id={`${id}-hint`} className={`block ${muted}`}>
                  {o.hint}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {pending && (
        <p className={`text-sm ${muted}`} aria-live="polite">
          Salvando…
        </p>
      )}
      <FormFeedback state={state} />
    </div>
  );
}
