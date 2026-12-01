"use client";

import { useActionState, useId, useRef, useState } from "react";
import { addIncomeSource, updateIncomeSource, type TxState } from "../actions";
import { FormFeedback } from "@/components/form-feedback";

export const KIND_LABEL: Record<string, string> = {
  salario: "Salário",
  beneficio: "Benefício",
  extra: "Extra (freela, bônus)",
  outro: "Outro",
};

export interface IncomeFormValues {
  id: string;
  name: string;
  amount: string;
  pay_day: number | null;
  kind: string;
  /** "YYYY-MM" ou "" */
  start_month: string;
  end_month: string;
  active: boolean;
}

/** Cadastro (sem `initial`) ou edição (com `initial`) de uma fonte de renda. `month` = mês atual "YYYY-MM". */
export function IncomeForm({ initial, month, onDone }: { initial?: IncomeFormValues; month: string; onDone?: () => void }) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const editing = !!initial;
  const initialOnce = !!initial && !!initial.start_month && initial.start_month === initial.end_month;
  const [once, setOnce] = useState(initialOnce);
  const [active, setActive] = useState(initial?.active ?? true);

  const [state, formAction, pending] = useActionState<TxState, FormData>(async (prev, fd) => {
    const r = editing ? await updateIncomeSource(prev, fd) : await addIncomeSource(prev, fd);
    if (r.ok) {
      if (!editing) {
        formRef.current?.reset();
        setOnce(false);
      }
      onDone?.();
    }
    return r;
  }, {});

  const vigHelp = `${uid}-vig`;
  const payHelp = `${uid}-dia`;

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      {initial && <input type="hidden" name="id" value={initial.id} />}
      {editing && <input type="hidden" name="active" value={active ? "true" : "false"} />}
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <label className="flex flex-col gap-1 text-sm">
          Nome
          <input
            name="name"
            required
            maxLength={80}
            defaultValue={initial?.name}
            placeholder="Ex.: Salário, Freela, 13º"
            className="input"
            autoComplete="off"
          />
        </label>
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
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Tipo
          <select name="kind" defaultValue={initial?.kind ?? "salario"} className="input">
            {Object.entries(KIND_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={`${uid}-pay`}>Dia em que cai</label>
          <input
            id={`${uid}-pay`}
            name="pay_day"
            type="number"
            min={1}
            max={31}
            inputMode="numeric"
            defaultValue={initial?.pay_day ?? ""}
            placeholder="Ex.: 5"
            aria-describedby={payHelp}
            className="input tabular-nums"
          />
        </div>
      </div>
      <p id={payHelp} className="-mt-2 text-xs text-neutral-600 dark:text-neutral-400">
        Com o dia do salário, o plano mostra quanto dá para gastar por dia até ele cair.
      </p>

      <fieldset className="flex flex-col gap-2 rounded-xl border border-border p-3" aria-describedby={vigHelp}>
        <legend className="px-1 text-sm font-medium">Vigência</legend>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={once}
            onChange={(e) => setOnce(e.target.checked)}
            className="size-5 shrink-0 accent-emerald-600"
          />
          Só em um mês (renda única, ex.: 13º, bônus)
        </label>
        {once ? (
          <label className="flex flex-col gap-1 text-sm">
            Mês em que entra
            <input
              name="once"
              type="month"
              required
              defaultValue={initial?.start_month || month}
              className="input"
            />
          </label>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              A partir de
              <input name="start_month" type="month" defaultValue={initial?.start_month ?? ""} className="input" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Até (opcional)
              <input name="end_month" type="month" defaultValue={initial?.end_month ?? ""} className="input" />
            </label>
          </div>
        )}
        <p id={vigHelp} className="text-xs text-neutral-600 dark:text-neutral-400">
          {once ? "Conta só no mês escolhido." : "Em branco = desde sempre / sem data para acabar."}
        </p>
      </fieldset>

      {editing && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="size-5 shrink-0 accent-emerald-600" />
          Ativa (conta no plano)
        </label>
      )}

      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : editing ? "Salvar alterações" : "Adicionar renda"}
      </button>
    </form>
  );
}

/** <details> com o formulário de edição; fecha ao salvar. */
export function EditIncome({ initial, month }: { initial: IncomeFormValues; month: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details ref={ref} className="group">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Editar</span>
        <span className="hidden group-open:inline">Fechar edição</span>
        <span className="sr-only"> {initial.name}</span>
      </summary>
      <div className="mt-2 rounded-xl border border-border p-3">
        <IncomeForm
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
