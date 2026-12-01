import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/supabase/server";
import { formatBRL } from "@/lib/money";
import { NotaScanner } from "./nota-scanner";
import { formatDateShort } from "../_lib/month";

export const metadata: Metadata = { title: "Nota fiscal (QR) · Finanças" };

interface ReceiptRow {
  id: string;
  issuer_name: string | null;
  issued_on: string | null;
  total_cents: number | null;
  receipt_items: Array<{ count: number }> | null;
}

export default function NotaPage() {
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Nota fiscal (QR)</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Leia o QR Code da NFC-e: a compra entra com data, valor e itens. Se ela já veio do banco, eu só vinculo — sem duplicar.
        </p>
      </header>

      <NotaScanner />

      <Suspense fallback={<div className="card h-40 motion-safe:animate-pulse" aria-label="Carregando notas" role="status" />}>
        <RecentReceipts />
      </Suspense>
    </div>
  );
}

async function RecentReceipts() {
  const { supabase } = await requireUser();
  const { data, error } = await supabase
    .from("receipts")
    .select("id, issuer_name, issued_on, total_cents, receipt_items(count)")
    .order("issued_on", { ascending: false })
    .limit(10);
  const rows = (data ?? []) as ReceiptRow[];

  return (
    <section aria-labelledby="ultimas-notas" className="card flex flex-col gap-3">
      <h2 id="ultimas-notas" className="text-lg font-semibold">
        Últimas notas
      </h2>
      {error ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          Não foi possível carregar as notas.
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">Nenhuma nota lida ainda.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {rows.map((r) => {
            const items = r.receipt_items?.[0]?.count ?? 0;
            return (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="truncate font-medium">{r.issuer_name ?? "Estabelecimento não informado"}</p>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400">
                    {r.issued_on ? formatDateShort(r.issued_on) : "Sem data"} · {items} {items === 1 ? "item" : "itens"}
                  </p>
                </div>
                <span className="shrink-0 font-semibold tabular-nums">{r.total_cents ? formatBRL(Number(r.total_cents)) : "—"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
