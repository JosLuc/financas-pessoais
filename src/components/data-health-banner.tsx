import Link from "next/link";
import type { DataHealth } from "@/lib/accounts";
import { AlertIcon } from "./icons";

/**
 * Aviso quando os dados do Open Finance estão desatualizados (> 48 h) ou algum banco tem problema.
 * Não renderiza nada se o Open Finance está desligado ou tudo está em ordem.
 */
export function DataHealthBanner({
  health,
  enabled,
  showLink = true,
}: {
  health: DataHealth;
  enabled: boolean;
  showLink?: boolean;
}) {
  if (!enabled || (!health.stale && health.errors.length === 0)) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <AlertIcon className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex flex-col gap-1">
        <p className="font-medium">
          {health.stale ? "Dados dos bancos desatualizados (mais de 2 dias sem atualizar)." : "Problema na conexão com algum banco."}
        </p>
        {health.errors.length > 0 && (
          <ul className="flex list-disc flex-col gap-0.5 pl-5">
            {health.errors.slice(0, 4).map((e, i) => (
              <li key={i} className="break-words">
                {e}
              </li>
            ))}
          </ul>
        )}
        <p>
          O saldo e o plano podem estar diferentes da realidade. Você pode ajustar o saldo à mão
          {showLink && (
            <>
              {" "}
              em{" "}
              <Link href="/bancos" className="font-medium underline underline-offset-4">
                Bancos e saldo
              </Link>
            </>
          )}
          .
        </p>
      </div>
    </div>
  );
}
