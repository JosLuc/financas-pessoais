import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { StatementImporter, type ImportAccountOption } from "./statement-importer";

export const metadata: Metadata = { title: "Importar extrato · Finanças" };

const BANKS: Array<{ name: string; steps: string }> = [
  { name: "Internet banking", steps: "Extrato → escolha o período → “Salvar em outros formatos” ou “Exportar” → OFX." },
  { name: "Bancos digitais (app)", steps: "Conta ou cartão → Extrato → exportar → escolha OFX ou CSV. Alguns enviam o arquivo por e-mail." },
  { name: "Mercado Pago", steps: "Site → Relatórios → Dinheiro em conta (ou Liberações) → gerar relatório em CSV." },
  { name: "Outros bancos", steps: "Procure “exportar extrato” e prefira OFX (ou “Money”/“Quicken”). CSV também funciona." },
];

export default function ImportarPage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Importar extrato</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Traga as transações do banco por arquivo OFX ou CSV. O que você já lançou à mão, por nota fiscal ou pelo Open Finance
          não é duplicado, e importar o mesmo arquivo de novo não adiciona nada.
        </p>
      </header>

      <section aria-labelledby="como-exportar" className="card flex flex-col gap-2">
        <h2 id="como-exportar" className="text-lg font-semibold">
          Como exportar o extrato
        </h2>
        <ul className="flex flex-col divide-y divide-border">
          {BANKS.map((b) => (
            <li key={b.name}>
              <details className="group py-1.5">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg font-medium focus-visible:outline-2 focus-visible:outline-emerald-500">
                  {b.name}
                  <span aria-hidden="true" className="text-neutral-500 transition-transform group-open:rotate-90">
                    ›
                  </span>
                </summary>
                <p className="pb-2 text-sm text-neutral-600 dark:text-neutral-400">{b.steps}</p>
              </details>
            </li>
          ))}
        </ul>
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          Arquivo de até 2 MB (.ofx, .csv ou .txt). Ele é lido só para importar e não fica guardado.
        </p>
      </section>

      <Suspense fallback={<div className="card h-48 motion-safe:animate-pulse" role="status" aria-label="Carregando contas" />}>
        <ImporterWithAccounts />
      </Suspense>
    </div>
  );
}

async function ImporterWithAccounts() {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("bank_accounts")
    .select("id, name, type, source, institution")
    .order("is_primary", { ascending: false })
    .order("name");
  const accounts: ImportAccountOption[] = (data ?? [])
    .filter((a) => a.type === "BANK" || a.type === "CREDIT")
    .map((a) => ({
      id: a.id as string,
      name: a.name as string,
      type: a.type as "BANK" | "CREDIT",
      source: a.source === "manual" ? "manual" : "open_finance",
      institution: (a.institution as string | null) ?? null,
    }));
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          Não foi possível carregar suas contas. Você ainda pode importar sem escolher uma conta.
        </p>
      )}
      <StatementImporter accounts={accounts} />
    </>
  );
}
