"use client";

import { useFormStatus } from "react-dom";
import { TrashIcon } from "./icons";

/** Botão de excluir (dentro de um <form action={serverAction}>) que pede confirmação. */
export function ConfirmDeleteButton({ label, confirmText }: { label: string; confirmText: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-label={label}
      title={label}
      onClick={(e) => {
        if (!window.confirm(confirmText)) e.preventDefault();
      }}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-neutral-500 hover:bg-red-50 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
    >
      <TrashIcon />
    </button>
  );
}
