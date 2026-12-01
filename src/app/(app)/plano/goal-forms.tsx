"use client";

import { useActionState, useRef } from "react";
import { addGoal, updateGoalSaved, type PlanState } from "../planning-actions";
import { FormFeedback } from "@/components/form-feedback";

/** Formulário de nova meta: nome, valor, data alvo e quanto já foi guardado. */
export function AddGoalForm({ today }: { today: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState<PlanState, FormData>(async (prev, fd) => {
    const r = await addGoal(prev, fd);
    if (r.ok) formRef.current?.reset();
    return r;
  }, {});

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        Nome da meta
        <input name="name" required maxLength={80} placeholder="Ex.: Viagem de férias" className="input" autoComplete="off" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Valor da meta (R$)
          <input name="target" required inputMode="decimal" placeholder="0,00" className="input tabular-nums" autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Data alvo
          <input name="target_date" type="date" required min={today} className="input" />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        Já guardado (R$, opcional)
        <input name="saved" inputMode="decimal" placeholder="0,00" className="input tabular-nums" autoComplete="off" />
      </label>
      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : "Criar meta"}
      </button>
    </form>
  );
}

/** "Guardei R$ ___": soma ao valor guardado da meta (negativo retira). */
export function AddToGoalForm({ id, name }: { id: string; name: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState<PlanState, FormData>(async (prev, fd) => {
    const r = await updateGoalSaved(prev, fd);
    if (r.ok) formRef.current?.reset();
    return r;
  }, {});
  const inputId = `guardei-${id}`;
  const hintId = `${inputId}-dica`;

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <label htmlFor={inputId} className="text-sm">
        Guardei (R$) <span className="sr-only">na meta {name}</span>
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          name="add"
          required
          inputMode="decimal"
          placeholder="0,00"
          aria-describedby={hintId}
          className="input min-w-0 flex-1 tabular-nums"
          autoComplete="off"
        />
        <button type="submit" disabled={pending} className="btn-secondary shrink-0">
          {pending ? "Salvando…" : "Somar"}
        </button>
      </div>
      <p id={hintId} className="text-xs text-neutral-600 dark:text-neutral-400">
        Use um valor negativo (ex.: -50) para retirar.
      </p>
      <FormFeedback state={state} />
    </form>
  );
}
