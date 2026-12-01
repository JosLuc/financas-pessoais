"use client";

import { useActionState, useId, useState } from "react";
import { addTransaction, type TxState } from "../actions";
import { CATEGORIES } from "@/lib/categorize";
import { AlertIcon, CheckCircleIcon, XCircleIcon } from "@/components/icons";

type Kind = "expense" | "income" | "transfer";
type Repeat = "none" | "monthly" | "installments";

const REPEATS: Array<{ value: Repeat; label: string }> = [
  { value: "none", label: "Não repete" },
  { value: "monthly", label: "Todo mês (até eu encerrar)" },
  { value: "installments", label: "Parcelado" },
];

const KINDS: Array<{ value: Kind; label: string }> = [
  { value: "expense", label: "Gasto" },
  { value: "income", label: "Receita" },
  { value: "transfer", label: "Transferência" },
];

export function TransactionForm({ today }: { today: string }) {
  // Campos controlados: o formulário não perde o que foi digitado quando aparece o aviso de duplicata.
  const [kind, setKind] = useState<Kind>("expense");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [category, setCategory] = useState("");
  const [repeat, setRepeat] = useState<Repeat>("none");
  const [installments, setInstallments] = useState("2");
  const [onCard, setOnCard] = useState(false);
  const uid = useId();

  const [state, formAction, pending] = useActionState<TxState, FormData>(async (prev, fd) => {
    const result = await addTransaction(prev, fd);
    if (result.ok) {
      setDescription("");
      setAmount("");
      setCategory("");
      setRepeat("none");
      setInstallments("2");
      setOnCard(false);
    }
    return result;
  }, {});

  return (
    <form action={formAction} className="card flex flex-col gap-3" aria-labelledby="novo-lancamento">
      <h2 id="novo-lancamento" className="text-lg font-semibold">
        Novo lançamento
      </h2>

      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm">Tipo</legend>
        <div className="grid grid-cols-3 gap-1 rounded-xl border border-border p-1">
          {KINDS.map((k) => (
            <label
              key={k.value}
              className={`flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-2 text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-500 ${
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
      </fieldset>

      <label className="flex flex-col gap-1 text-sm">
        Descrição
        <input
          name="description"
          required
          maxLength={200}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Ex.: Mercado, Uber, Salário"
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
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0,00"
            className="input tabular-nums"
            autoComplete="off"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Data
          <input name="occurred_on" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="input" />
        </label>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        Categoria
        <select name="category" value={category} onChange={(e) => setCategory(e.target.value)} className="input">
          <option value="">Automática (pela descrição)</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>

      {kind === "expense" && (
        <fieldset className="flex flex-col gap-2 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-medium">Repetir</legend>
          <div className="flex flex-col gap-1">
            {REPEATS.map((r) => (
              <label key={r.value} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <input
                  type="radio"
                  name="repeat"
                  value={r.value}
                  checked={repeat === r.value}
                  onChange={() => setRepeat(r.value)}
                  className="size-5 shrink-0 accent-emerald-600"
                />
                {r.label}
              </label>
            ))}
          </div>
          {repeat === "installments" && (
            <label className="flex flex-col gap-1 text-sm">
              Número de parcelas
              <input
                name="installments"
                type="number"
                required
                min={2}
                max={360}
                inputMode="numeric"
                value={installments}
                onChange={(e) => setInstallments(e.target.value)}
                className="input tabular-nums sm:max-w-40"
              />
            </label>
          )}
          {repeat !== "none" && (
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              {repeat === "monthly"
                ? "Vira uma conta fixa que vence todo dia "
                : "Cada parcela vence todo dia "}
              {Number(date.slice(8, 10)) || "—"}. Este mês já é lançado agora; você encerra em Contas fixas.
            </p>
          )}
          {repeat !== "none" && (
          <div className="flex flex-col gap-1">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
              <input
                type="checkbox"
                name="on_card"
                value="1"
                checked={onCard}
                onChange={(e) => setOnCard(e.target.checked)}
                aria-describedby={`${uid}-cartao`}
                className="size-5 shrink-0 accent-emerald-600"
              />
              É cobrado no cartão (o Open Finance traz)
            </label>
            <p id={`${uid}-cartao`} className="text-xs text-neutral-600 dark:text-neutral-400">
              Marque se paga no cartão de crédito: os próximos meses não são lançados sozinhos, porque a fatura já traz a cobrança — assim
              não duplica.
            </p>
          </div>
          )}
        </fieldset>
      )}

      <div aria-live="polite" className="empty:hidden">
        {state.error && (
          <p className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <XCircleIcon className="mt-0.5 shrink-0" />
            {state.error}
          </p>
        )}
        {state.ok && (
          <p className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
            <CheckCircleIcon className="mt-0.5 shrink-0" />
            {state.ok}
          </p>
        )}
        {state.warning && (
          <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <p className="flex items-start gap-2">
              <AlertIcon className="mt-0.5 shrink-0" />
              <span>
                <strong>Possível duplicata.</strong> {state.warning}
              </span>
            </p>
            <button type="submit" name="force" value="1" disabled={pending} className="btn-secondary">
              Salvar mesmo assim
            </button>
          </div>
        )}
      </div>

      <button type="submit" disabled={pending} className="btn-primary">
        {pending ? "Salvando…" : "Adicionar"}
      </button>
    </form>
  );
}
