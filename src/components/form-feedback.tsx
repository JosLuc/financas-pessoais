import { CheckCircleIcon, XCircleIcon } from "./icons";

/** Mensagem de resultado de formulário (dentro de uma região aria-live). Cor + ícone + texto. */
export function FormFeedback({ state }: { state: { ok?: string; error?: string } }) {
  return (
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
    </div>
  );
}
