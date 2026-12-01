"use client";

import { useActionState, useId, useRef } from "react";
import { setAccountNickname, type AccountsState } from "@/app/(app)/accounts-actions";
import { FormFeedback } from "./form-feedback";
import { EditIcon } from "./icons";

const summaryCls =
  "inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-emerald-700 underline underline-offset-4 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-emerald-400 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden";

/**
 * "Renomear" conta/cartão (apelido). Vazio = volta ao nome do banco. A sincronização nunca sobrescreve.
 * `displayName` = nome que aparece hoje; `bankName` = nome que veio do banco.
 */
export function RenameAccountForm({
  id,
  displayName,
  bankName,
  nickname,
  kind = "conta",
}: {
  id: string;
  displayName: string;
  bankName: string;
  nickname: string | null;
  kind?: "conta" | "cartão";
}) {
  const uid = useId();
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [state, formAction, pending] = useActionState<AccountsState, FormData>(async (prev, fd) => {
    const r = await setAccountNickname(prev, fd);
    if (r.ok && detailsRef.current) detailsRef.current.open = false;
    return r;
  }, {});
  const helpId = `${uid}-ajuda`;

  return (
    <div className="flex flex-col gap-1">
      <details ref={detailsRef} className="group">
        <summary className={summaryCls}>
          <EditIcon width={14} height={14} className="shrink-0 group-open:hidden" aria-hidden="true" />
          <span className="group-open:hidden">Renomear</span>
          <span className="hidden group-open:inline">Fechar</span>
          <span className="sr-only">
            {" "}
            {kind === "cartão" ? "o cartão" : "a conta"} {displayName}
          </span>
        </summary>
        <form action={formAction} className="mt-2 flex flex-col gap-2 rounded-xl border border-border p-3">
          <input type="hidden" name="id" value={id} />
          <label htmlFor={`${uid}-apelido`} className="text-sm">
            Como você quer chamar {kind === "cartão" ? "este cartão" : "esta conta"}
          </label>
          <input
            id={`${uid}-apelido`}
            name="nickname"
            maxLength={60}
            defaultValue={nickname ?? ""}
            placeholder={kind === "cartão" ? "Ex.: Cartão do dia a dia" : "Ex.: Conta salário"}
            aria-describedby={helpId}
            className="input"
            autoComplete="off"
          />
          <p id={helpId} className="text-xs text-neutral-600 dark:text-neutral-400">
            Nome do banco: <strong>{bankName}</strong>. Deixe vazio para voltar a ele. A sincronização não muda o apelido.
          </p>
          <button type="submit" disabled={pending} className="btn-primary">
            {pending ? "Salvando…" : "Salvar nome"}
          </button>
        </form>
      </details>
      <FormFeedback state={state} />
    </div>
  );
}
