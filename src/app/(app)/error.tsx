"use client";

import Link from "next/link";
import { useEffect } from "react";
import { RefreshIcon, XCircleIcon } from "@/components/icons";

/** Erro inesperado numa página do app (ex.: falha ao apagar algo): mensagem amigável e "Tentar de novo". */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error && "digest" in error ? String((error as Error & { digest?: string }).digest ?? "") : "";

  return (
    <section role="alert" aria-labelledby="erro-titulo" className="card flex flex-col gap-3">
      <h1 id="erro-titulo" className="flex items-center gap-2 text-xl font-semibold text-red-700 dark:text-red-400">
        <XCircleIcon width={24} height={24} className="shrink-0" />
        Algo deu errado
      </h1>
      <p className="text-sm text-neutral-700 dark:text-neutral-300">
        Não foi possível concluir essa ação ou carregar a página. Seus dados estão salvos — tente de novo em instantes.
      </p>
      {digest && <p className="text-xs text-neutral-600 dark:text-neutral-400">Código do erro: {digest}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" onClick={() => retry()} className="btn-primary inline-flex items-center justify-center gap-2">
          <RefreshIcon />
          Tentar de novo
        </button>
        <Link href="/" className="btn-secondary text-center">
          Ir para o Início
        </Link>
      </div>
    </section>
  );
}
