"use client";

import type { ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { pendingText?: string };

/** Botão de envio que se desabilita enquanto a Server Action roda. */
export function SubmitButton({ children, pendingText, className = "btn-primary", disabled, ...rest }: Props) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" {...rest} disabled={pending || disabled} aria-disabled={pending || disabled} className={className}>
      {pending && pendingText ? pendingText : children}
    </button>
  );
}
