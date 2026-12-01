"use client";

import { useActionState, useId, useRef, useState } from "react";
import { addRecurringExpense, updateRecurringExpense, type PlanState } from "../planning-actions";
import { CATEGORIES } from "@/lib/categorize";
import { FormFeedback } from "@/components/form-feedback";

export interface RecurringFormValues {
  id: string;
  name: string;
  amount: string;
  category: string;
  due_day: number;
  match_hint: string;
  auto_create: boolean;
  on_card: boolean;
  /** "YYYY-MM" ou "" */
  start_month: string;
  end_month: string;
  /** "" = sem parcelas */
  installments_total: string;
}

/** Cadastro (sem `initial`) ou edição (com `initial`) de conta fixa. */
export function RecurringForm({
  initial,
  onDone,
  month,
}: {
  initial?: RecurringFormValues;
  onDone?: () => void;
  /** Mês atual "YYYY-MM" (padrão do início). */
  month: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const uid = useId();
  const editing = !!initial;
  const [autoCreate, setAutoCreate] = useState(initial?.auto_create ?? false);
  const [onCard, setOnCard] = useState(initial?.on_card ?? false);
  const [state, formAction, pending] = useActionState<PlanState, FormData>(async (prev, fd) => {
    const r = editing ? await updateRecurringExpense(prev, fd) : await addRecurringExpense(prev, fd);
    if (r.ok) {
      if (!editing) {
        formRef.current?.reset();
        setAutoCreate(false);
        setOnCard(false);
      }
      onDone?.();
    }
    return r;
  }, {});
  const hintId = `${uid}-dica`;

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      <label className="flex flex-col gap-1 text-sm">
        Nome
        <input
          name="name"
          required
          maxLength={80}
          defaultValue={initial?.name}
          placeholder="Ex.: Celular, Internet, Curso"
          className="input"
          autoComplete="off"
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Valor (R$)
          <input
            name="amount"
            required
            inputMode="decimal"
            defaultValue={initial?.amount}
            placeholder="0,00"
            className="input tabular-nums"
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Dia do vencimento
          <input
            name="due_day"
            type="number"
            required
            min={1}
            max={31}
            inputMode="numeric"
            defaultValue={initial?.due_day ?? 10}
            className="input tabular-nums"
          />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Categoria
        <select name="category" required defaultValue={initial?.category ?? "Moradia"} className="input">
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={`${uid}-hint`}>Texto no extrato (opcional)</label>
        <input
          id={`${uid}-hint`}
          name="match_hint"
          maxLength={60}
          defaultValue={initial?.match_hint}
          placeholder="Ex.: VIVO"
          aria-describedby={hintId}
          className="input"
          autoComplete="off"
          autoCapitalize="characters"
        />
        <p id={hintId} className="text-xs text-neutral-600 dark:text-neutral-400">
          ex.: VIVO, CLARO, ALURA — ajuda o app a reconhecer o pagamento automaticamente
        </p>
      </div>
      <fieldset className="flex flex-col gap-2 rounded-xl border border-border p-3">
        <legend className="px-1 text-sm font-medium">Repetição</legend>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Começa em
            <input name="start_month" type="month" required defaultValue={initial?.start_month || month} className="input" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Parcelas (opcional)
            <input
              name="installments_total"
              type="number"
              min={1}
              max={360}
              inputMode="numeric"
              defaultValue={initial?.installments_total ?? ""}
              placeholder="Ex.: 10"
              className="input tabular-nums"
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Último mês (opcional)
          <input name="end_month" type="month" defaultValue={initial?.end_month ?? ""} aria-describedby={`${uid}-fim`} className="input" />
        </label>
        <p id={`${uid}-fim`} className="text-xs text-neutral-600 dark:text-neutral-400">
          Sem parcelas e sem último mês = todo mês até você encerrar.
        </p>
        <input type="hidden" name="auto_create" value={autoCreate ? "1" : "0"} />
        <input type="hidden" name="on_card" value={onCard ? "1" : "0"} />
        <label className="flex min-h-11 cursor-pointer items-start gap-3 pt-2 text-sm">
          <input
            type="checkbox"
            checked={autoCreate}
            onChange={(e) => setAutoCreate(e.target.checked)}
            disabled={onCard}
            className="mt-0.5 size-5 shrink-0 accent-emerald-600"
          />
          <span>
            Lançar sozinho no vencimento
            <span className="block text-xs text-neutral-600 dark:text-neutral-400">
              Se o pagamento não aparecer até o dia, o app cria o lançamento por você.
            </span>
          </span>
        </label>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={onCard}
            onChange={(e) => setOnCard(e.target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-emerald-600"
          />
          <span>
            É cobrado no cartão
            <span className="block text-xs text-neutral-600 dark:text-neutral-400">
              Nunca cria lançamento: a cobrança vem pela fatura do cartão (Open Finance ou importação).
            </span>
          </span>
        </label>
      </fieldset>
      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : editing ? "Salvar alterações" : "Adicionar conta fixa"}
      </button>
    </form>
  );
}

/** Linha editável: <details> com o formulário de edição, fecha ao salvar. */
export function EditRecurring({ initial, month }: { initial: RecurringFormValues; month: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details ref={ref} className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Editar</span>
        <span className="hidden group-open:inline">Fechar edição</span>
        <span className="sr-only"> {initial.name}</span>
      </summary>
      <div className="mt-2 rounded-xl border border-border p-3">
        <RecurringForm
          initial={initial}
          month={month}
          onDone={() => {
            if (ref.current) ref.current.open = false;
          }}
        />
      </div>
    </details>
  );
}
