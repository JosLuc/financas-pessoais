"use client";

import { useState, useTransition, type ReactNode } from "react";
import { CheckCircleIcon, XCircleIcon } from "./icons";

type Result = { ok?: string; error?: string } | void;

/**
 * Botão que chama uma Server Action com campos fixos (sem formulário visível), mostra "Salvando…"
 * e o resultado numa região aria-live. `confirmText` pede confirmação antes (ações destrutivas).
 */
export function ActionButton({
  action,
  fields,
  children,
  pendingText = "Salvando…",
  confirmText,
  className = "btn-secondary",
  ariaLabel,
  showOk = true,
  role,
  ariaChecked,
}: {
  action: (fd: FormData) => Promise<Result>;
  fields: Record<string, string>;
  children: ReactNode;
  pendingText?: string;
  confirmText?: string;
  className?: string;
  ariaLabel?: string;
  /** false: só mostra erros (o resultado já aparece na própria página). */
  showOk?: boolean;
  role?: "switch";
  ariaChecked?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<{ ok?: string; error?: string }>({});

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        role={role}
        aria-checked={role === "switch" ? ariaChecked : undefined}
        aria-label={ariaLabel}
        disabled={pending}
        aria-busy={pending}
        className={className}
        onClick={() => {
          if (confirmText && !window.confirm(confirmText)) return;
          startTransition(async () => {
            setState({});
            const fd = new FormData();
            for (const [k, v] of Object.entries(fields)) fd.set(k, v);
            try {
              const r = await action(fd);
              setState(r ?? {});
            } catch {
              setState({ error: "Não foi possível concluir agora. Tente de novo." });
            }
          });
        }}
      >
        {pending ? pendingText : children}
      </button>
      <p aria-live="polite" className="text-sm empty:hidden">
        {state.error && (
          <span className="flex items-start gap-1.5 text-red-700 dark:text-red-400">
            <XCircleIcon width={16} height={16} className="mt-0.5 shrink-0" />
            {state.error}
          </span>
        )}
        {showOk && state.ok && (
          <span className="flex items-start gap-1.5 text-emerald-700 dark:text-emerald-400">
            <CheckCircleIcon width={16} height={16} className="mt-0.5 shrink-0" />
            {state.ok}
          </span>
        )}
      </p>
    </div>
  );
}
