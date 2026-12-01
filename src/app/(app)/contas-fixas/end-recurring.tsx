"use client";

import { useActionState, useId } from "react";
import { endRecurring, type PlanState } from "../planning-actions";
import { FormFeedback } from "@/components/form-feedback";

/** "Encerrar": escolhe o último mês que ainda vale (padrão: o mês atual). Lançamentos já criados ficam. */
export function EndRecurringForm({ id, name, month }: { id: string; name: string; month: string }) {
  const uid = useId();
  const [state, formAction, pending] = useActionState<PlanState, FormData>(async (_prev, fd) => {
    try {
      return await endRecurring(fd);
    } catch {
      return { error: "Não foi possível encerrar agora." };
    }
  }, {});

  return (
    <details className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Encerrar</span>
        <span className="hidden group-open:inline">Fechar</span>
        <span className="sr-only"> {name}</span>
      </summary>
      <form
        action={formAction}
        onSubmit={(e) => {
          if (!window.confirm(`Encerrar "${name}"? Os lançamentos já feitos continuam.`)) e.preventDefault();
        }}
        className="mt-2 flex flex-col gap-2 rounded-xl border border-border p-3"
      >
        <input type="hidden" name="id" value={id} />
        <label htmlFor={`${uid}-mes`} className="text-sm">
          Último mês que ainda vale
        </label>
        <input
          id={`${uid}-mes`}
          name="month"
          type="month"
          required
          defaultValue={month}
          aria-describedby={`${uid}-ajuda`}
          className="input"
        />
        <p id={`${uid}-ajuda`} className="text-xs text-neutral-600 dark:text-neutral-400">
          A partir do mês seguinte, a conta sai do plano e não é mais lançada. Escolha um mês anterior para encerrar já neste mês.
        </p>
        <FormFeedback state={state} />
        <button type="submit" disabled={pending} className="btn-secondary">
          {pending ? "Encerrando…" : "Encerrar conta"}
        </button>
      </form>
    </details>
  );
}
