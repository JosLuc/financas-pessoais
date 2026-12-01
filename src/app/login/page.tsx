"use client";

import { Suspense, useActionState } from "react";
import { useSearchParams } from "next/navigation";
import { authenticate, type LoginState } from "./actions";

/** Avisos vindos de /auth/confirm. Isolado em Suspense para o resto da página ser pré-renderizado. */
function LinkError() {
  const params = useSearchParams();
  if (params.get("aviso") === "confirmado") {
    return (
      <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
        E-mail confirmado! Agora é só entrar com seu e-mail e senha.
      </p>
    );
  }
  if (params.get("erro") !== "link") return null;
  return (
    <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
      Esse link já foi usado ou expirou. Se você já confirmou o e-mail antes, é só entrar com sua senha.
    </p>
  );
}

export default function LoginPage() {
  const [state, action, pending] = useActionState<LoginState, FormData>(authenticate, {});

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-4">
      <div>
        <p className="text-sm font-medium text-emerald-600 dark:text-emerald-400">Finanças pessoais</p>
        <h1 className="text-2xl font-semibold">Entrar</h1>
      </div>
      <Suspense fallback={null}>
        <LinkError />
      </Suspense>
      <form action={action} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          E-mail
          <input name="email" type="email" autoComplete="email" required className="input" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Senha
          <input name="password" type="password" autoComplete="current-password" minLength={8} required className="input" />
        </label>
        <button disabled={pending} className="btn-primary">
          {pending ? "Aguarde..." : "Entrar"}
        </button>
        <p aria-live="polite" className="text-sm">
          {state.error && <span className="text-red-600 dark:text-red-400">{state.error}</span>}
          {state.message && <span className="text-emerald-700 dark:text-emerald-400">{state.message}</span>}
        </p>
      </form>
      <p className="text-xs text-neutral-500 dark:text-neutral-400">Acesso restrito a e-mails autorizados.</p>
    </main>
  );
}
