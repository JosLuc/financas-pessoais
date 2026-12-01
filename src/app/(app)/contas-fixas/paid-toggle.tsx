"use client";

import { useState, useTransition } from "react";
import { markRecurringPaid, unmarkRecurringPaid } from "../planning-actions";

/** Marca/desmarca a conta como paga no mês (o rótulo do botão diz a ação; o status aparece em texto ao lado). */
export function PaidToggle({ recurringId, month, paid, name }: { recurringId: string; month: string; paid: boolean; name: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const fd = new FormData();
            fd.set("recurring_id", recurringId);
            fd.set("month", month);
            try {
              await (paid ? unmarkRecurringPaid(fd) : markRecurringPaid(fd));
            } catch {
              setError(paid ? "Não foi possível desmarcar." : "Não foi possível marcar como paga.");
            }
          })
        }
        className={`min-h-11 rounded-xl border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 ${
          paid
            ? "border-border bg-card hover:bg-black/5 dark:hover:bg-white/5"
            : "border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700"
        }`}
      >
        {pending ? "Salvando…" : paid ? "Desmarcar" : "Marcar paga"}
        <span className="sr-only"> {name}</span>
      </button>
      <p aria-live="polite" className="text-xs text-red-700 empty:hidden dark:text-red-400">
        {error}
      </p>
    </div>
  );
}
