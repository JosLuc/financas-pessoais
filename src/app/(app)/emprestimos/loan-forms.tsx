"use client";

import { useActionState, useId, useRef, useState } from "react";
import { addLoan, updateLoan, type LoansState } from "../loans-actions";
import { FormFeedback } from "@/components/form-feedback";

const muted = "text-neutral-600 dark:text-neutral-400";

type Kind = "emprestimo" | "carne" | "financiamento";

const KINDS: { value: Kind; label: string }[] = [
  { value: "emprestimo", label: "Empréstimo" },
  { value: "carne", label: "Carnê de loja" },
  { value: "financiamento", label: "Financiamento" },
];

const NAME_PLACEHOLDER: Record<Kind, string> = {
  emprestimo: "Ex.: Empréstimo pessoal",
  carne: "Ex.: Carnê da loja",
  financiamento: "Ex.: Financiamento do carro",
};

const INSTITUTION_PLACEHOLDER: Record<Kind, string> = {
  emprestimo: "Ex.: Banco Exemplo",
  carne: "Ex.: Financeira da loja",
  financiamento: "Ex.: Financeira Exemplo",
};

const HINT_PLACEHOLDER: Record<Kind, string> = {
  emprestimo: "Ex.: EMPRESTIMO",
  carne: "Ex.: CREDIARIO LOJA",
  financiamento: "Ex.: FINANC",
};

export interface LoanFormValues {
  id: string;
  name: string;
  kind: Kind;
  institution: string;
  installment: string;
  installments_total: string;
  installments_paid: string;
  first_due_date: string;
  due_day: string;
  contract_amount: string;
  outstanding: string;
  monthly_rate: string;
  match_hint: string;
  pay_account_id: string;
}

export interface PayAccountOption {
  id: string;
  name: string;
  primary: boolean;
}

/**
 * Formulário de empréstimo/carnê. Sem `initial`: cadastro (addLoan) com o vencimento da PRÓXIMA parcela
 * e quantas já foram pagas. Com `initial`: edição (updateLoan) com o vencimento da 1ª parcela.
 */
export function LoanForm({
  initial,
  accounts,
  openFinance = false,
  onDone,
}: {
  initial?: LoanFormValues;
  accounts: PayAccountOption[];
  openFinance?: boolean;
  onDone?: () => void;
}) {
  const uid = useId();
  const editing = !!initial;
  const formRef = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState<Kind>(initial?.kind ?? "emprestimo");
  const [state, formAction, pending] = useActionState<LoansState, FormData>(async (prev, fd) => {
    const r = editing ? await updateLoan(prev, fd) : await addLoan(prev, fd);
    if (r.ok) {
      if (!editing) {
        formRef.current?.reset();
        setKind("emprestimo");
      }
      onDone?.();
    }
    return r;
  }, {});
  const id = (s: string) => `${uid}-${s}`;
  const primary = accounts.find((a) => a.primary);

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-3">
      {editing && <input type="hidden" name="id" value={initial.id} />}

      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm">Tipo</legend>
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-border p-1">
          {KINDS.map((k) => (
            <label
              key={k.value}
              className={`flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-1 text-center text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-500 ${
                kind === k.value ? "bg-emerald-600 text-white" : "hover:bg-black/5 dark:hover:bg-white/5"
              }`}
            >
              <input
                type="radio"
                name="kind"
                value={k.value}
                checked={kind === k.value}
                onChange={() => setKind(k.value)}
                className="sr-only"
              />
              {k.label}
            </label>
          ))}
        </div>
        {kind === "carne" && (
          <p className={`text-xs ${muted}`}>Carnê de loja (ex.: Renner, Marisa, Pernambucanas): parcelas fixas pagas por boleto ou Pix, fora da fatura do cartão.</p>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={id("nome")}>Nome</label>
          <input id={id("nome")} name="name" required maxLength={80} defaultValue={initial?.name} placeholder={NAME_PLACEHOLDER[kind]} className="input" autoComplete="off" />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={id("inst")}>Instituição (opcional)</label>
          <input
            id={id("inst")}
            name="institution"
            maxLength={80}
            defaultValue={initial?.institution}
            placeholder={INSTITUTION_PLACEHOLDER[kind]}
            className="input"
            autoComplete="off"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={id("parcela")}>Valor da parcela (R$)</label>
          <input
            id={id("parcela")}
            name="installment"
            required
            inputMode="decimal"
            defaultValue={initial?.installment}
            placeholder="0,00"
            className="input tabular-nums"
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={id("total")}>Total de parcelas</label>
          <input
            id={id("total")}
            name="installments_total"
            required
            type="number"
            inputMode="numeric"
            min={1}
            max={600}
            defaultValue={initial?.installments_total}
            placeholder="Ex.: 12"
            className="input tabular-nums"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor={id("pagas")}>Já pagas</label>
          <input
            id={id("pagas")}
            name="installments_paid"
            type="number"
            inputMode="numeric"
            min={0}
            max={600}
            defaultValue={initial?.installments_paid ?? "0"}
            aria-describedby={id("pagas-ajuda")}
            className="input tabular-nums"
          />
          <p id={id("pagas-ajuda")} className={`text-xs ${muted}`}>
            Quantas parcelas, em sequência, você já pagou.
          </p>
        </div>
        {editing ? (
          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor={id("primeira")}>Vencimento da 1ª parcela</label>
            <input id={id("primeira")} name="first_due_date" type="date" required defaultValue={initial.first_due_date} className="input" />
          </div>
        ) : (
          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor={id("proxima")}>Vencimento da próxima parcela</label>
            <input id={id("proxima")} name="next_due_date" type="date" required aria-describedby={id("proxima-ajuda")} className="input" />
            <p id={id("proxima-ajuda")} className={`text-xs ${muted}`}>
              A primeira que ainda não foi paga.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={id("hint")}>Texto no extrato (opcional)</label>
        <input
          id={id("hint")}
          name="match_hint"
          minLength={3}
          maxLength={60}
          defaultValue={initial?.match_hint}
          placeholder={HINT_PLACEHOLDER[kind]}
          aria-describedby={id("hint-ajuda")}
          className="input"
          autoComplete="off"
          autoCapitalize="characters"
        />
        <p id={id("hint-ajuda")} className={`text-xs ${muted}`}>
          Como o pagamento aparece no extrato (ex.: CREDIARIO LOJA). O app usa para marcar a parcela como paga sozinho e não contar duas vezes.
        </p>
      </div>

      <details className="group rounded-xl border border-border" open={editing && !!(initial.monthly_rate || initial.outstanding || initial.contract_amount)}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 text-sm font-medium hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
          <span className="group-open:hidden">Mais detalhes (juros, saldo devedor, conta)</span>
          <span className="hidden group-open:inline">Menos detalhes</span>
        </summary>
        <div className="flex flex-col gap-3 px-3 pb-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor={id("taxa")}>Juros ao mês (%)</label>
              <input
                id={id("taxa")}
                name="monthly_rate"
                inputMode="decimal"
                defaultValue={initial?.monthly_rate}
                placeholder="Ex.: 1,99"
                aria-describedby={id("taxa-ajuda")}
                className="input tabular-nums"
                autoComplete="off"
              />
              <p id={id("taxa-ajuda")} className={`text-xs ${muted}`}>
                Opcional. Com a taxa, o app estima quanto você economiza quitando antes.
              </p>
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor={id("dia")}>Dia do vencimento</label>
              <input
                id={id("dia")}
                name="due_day"
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                defaultValue={initial?.due_day}
                placeholder="Da data"
                aria-describedby={id("dia-ajuda")}
                className="input tabular-nums"
              />
              <p id={id("dia-ajuda")} className={`text-xs ${muted}`}>
                Vazio = o dia da data acima. 31 = último dia do mês.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor={id("saldo")}>Saldo devedor hoje (R$)</label>
              <input
                id={id("saldo")}
                name="outstanding"
                inputMode="decimal"
                defaultValue={initial?.outstanding}
                placeholder="Ex.: 1.850,00"
                aria-describedby={id("saldo-ajuda")}
                className="input tabular-nums"
                autoComplete="off"
              />
              <p id={id("saldo-ajuda")} className={`text-xs ${muted}`}>
                Valor para quitar hoje, do app do banco. Vazio = o app estima.
              </p>
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor={id("contrato")}>Valor contratado (R$)</label>
              <input
                id={id("contrato")}
                name="contract_amount"
                inputMode="decimal"
                defaultValue={initial?.contract_amount}
                placeholder="Opcional"
                className="input tabular-nums"
                autoComplete="off"
              />
            </div>
          </div>
          {accounts.length > 0 && (
            <div className="flex flex-col gap-1 text-sm">
              <label htmlFor={id("conta")}>Paga com a conta</label>
              <select id={id("conta")} name="pay_account_id" defaultValue={initial?.pay_account_id ?? ""} className="input">
                <option value="">Conta principal{primary ? ` (${primary.name})` : ""}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </details>

      {editing && openFinance && (
        <p className={`text-xs ${muted}`}>Este veio do Open Finance. Ao salvar, a sincronização deixa de mudar estes dados.</p>
      )}
      <FormFeedback state={state} />
      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : editing ? "Salvar alterações" : "Adicionar"}
      </button>
    </form>
  );
}

/** Edição recolhível (details); fica aberta depois de salvar para mostrar o resultado. */
export function EditLoan({
  initial,
  accounts,
  openFinance,
}: {
  initial: LoanFormValues;
  accounts: PayAccountOption[];
  openFinance: boolean;
}) {
  return (
    <details className="group rounded-xl border border-border">
      <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 text-sm font-medium text-emerald-700 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Editar</span>
        <span className="hidden group-open:inline">Fechar edição</span>
        <span className="sr-only"> {initial.name}</span>
      </summary>
      <div className="px-3 pb-3">
        <LoanForm initial={initial} accounts={accounts} openFinance={openFinance} />
      </div>
    </details>
  );
}
