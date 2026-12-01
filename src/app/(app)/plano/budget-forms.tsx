"use client";

import { useActionState, useRef } from "react";
import { applySuggestedBudgets, setCategoryBudget, type PlanState } from "../planning-actions";
import { FormFeedback } from "@/components/form-feedback";

/** Aplica todos os limites sugeridos de uma vez. `budgetsJson` = `{ category, limitCents }[]`. */
export function ApplySuggestedForm({ budgetsJson, count }: { budgetsJson: string; count: number }) {
  const [state, formAction, pending] = useActionState<PlanState, FormData>(applySuggestedBudgets, {});
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="budgets" value={budgetsJson} />
      <button type="submit" disabled={pending || count === 0} className="btn-primary">
        {pending ? "Aplicando…" : "Usar limites sugeridos"}
      </button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Edita (ou remove, com vazio/0) o limite mensal de uma categoria. */
export function CategoryLimitForm({ category, defaultValue }: { category: string; defaultValue: string }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [state, formAction, pending] = useActionState<PlanState, FormData>(setCategoryBudget, {});
  const inputId = `limite-${category.replace(/\W+/g, "-")}`;

  return (
    <details ref={detailsRef} className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Editar limite</span>
        <span className="hidden group-open:inline">Fechar</span>
        <span className="sr-only"> de {category}</span>
      </summary>
      <form action={formAction} className="mt-2 flex flex-col gap-2">
        <input type="hidden" name="category" value={category} />
        <label htmlFor={inputId} className="text-sm">
          Limite mensal de {category} (R$)
        </label>
        <div className="flex gap-2">
          <input
            id={inputId}
            name="limit"
            inputMode="decimal"
            placeholder="0,00"
            defaultValue={defaultValue}
            aria-describedby={`${inputId}-dica`}
            className="input min-w-0 flex-1 tabular-nums"
            autoComplete="off"
          />
          <button type="submit" disabled={pending} className="btn-primary shrink-0">
            {pending ? "Salvando…" : "Salvar"}
          </button>
        </div>
        <p id={`${inputId}-dica`} className="text-xs text-neutral-600 dark:text-neutral-400">
          Deixe vazio para remover o limite.
        </p>
        <FormFeedback state={state} />
      </form>
    </details>
  );
}
