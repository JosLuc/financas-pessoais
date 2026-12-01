"use client";

import { useActionState, useId } from "react";
import { clearCardCycle, setCardCycle, type AccountsState } from "../accounts-actions";
import { FormFeedback } from "@/components/form-feedback";
import { SubmitButton } from "@/components/submit-button";

const muted = "text-neutral-600 dark:text-neutral-400";

/**
 * Editar fechamento, vencimento e "dia em que pago" (setCardCycle, trava o ciclo) e, se travado,
 * "Voltar ao automático" (clearCardCycle).
 */
export function CardCycleForm({
  id,
  name,
  closingDay,
  dueDay,
  plannedPayDay,
  locked,
}: {
  id: string;
  name: string;
  closingDay: number | null;
  dueDay: number | null;
  plannedPayDay: number | null;
  locked: boolean;
}) {
  const uid = useId();
  const [state, formAction] = useActionState<AccountsState, FormData>(setCardCycle, {});
  const [clearState, clearAction] = useActionState<AccountsState, FormData>((_prev, fd) => clearCardCycle(fd), {});
  const payHelp = `${uid}-pay-help`;

  const dayInput = (field: string, label: string, value: number | null, required: boolean, describedBy?: string) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${uid}-${field}`} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={`${uid}-${field}`}
        name={field}
        type="number"
        inputMode="numeric"
        min={1}
        max={31}
        step={1}
        required={required}
        defaultValue={value ?? ""}
        aria-describedby={describedBy}
        className="input tabular-nums"
        autoComplete="off"
      />
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-col gap-3" aria-label={`Ciclo do ${name}`}>
        <input type="hidden" name="id" value={id} />
        <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-3">
          {dayInput("closing_day", "Dia do fechamento", closingDay, true)}
          {dayInput("due_day", "Dia do vencimento", dueDay, true)}
          {dayInput("planned_pay_day", "Dia em que pago", plannedPayDay, false, payHelp)}
        </div>
        <p id={payHelp} className={`text-xs ${muted}`}>
          Dias de 1 a 31 (31 = último dia do mês). Deixe “Dia em que pago” vazio para usar o salário que cai até o vencimento. Salvar
          trava o ciclo: a sincronização não muda mais esses dias.
        </p>
        <SubmitButton pendingText="Salvando…" className="btn-primary self-start">
          Salvar ciclo
        </SubmitButton>
        <FormFeedback state={state} />
      </form>

      {locked && (
        <form action={clearAction} className="flex flex-col gap-2 border-t border-border pt-3">
          <input type="hidden" name="id" value={id} />
          <p className={`text-sm ${muted}`}>Você editou este ciclo à mão. Volte ao automático para o banco atualizar os dias.</p>
          <SubmitButton pendingText="Voltando…" className="btn-secondary self-start">
            Voltar ao automático
          </SubmitButton>
          <FormFeedback state={clearState} />
        </form>
      )}
    </div>
  );
}
