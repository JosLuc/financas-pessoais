"use server";

import { collectUserExport } from "@/lib/export-data";
import { requireUser } from "@/lib/supabase/server";

export type ExportResult = { filename: string; json: string } | { error: string };

/**
 * Exporta todos os dados do usuário logado como JSON (string pronta para download no cliente).
 * Para baixar direto pelo navegador, prefira GET /exportar (route handler com Content-Disposition).
 */
export async function exportMyData(): Promise<ExportResult> {
  const { supabase, user } = await requireUser();
  try {
    const { filename, document } = await collectUserExport(supabase, user);
    return { filename, json: JSON.stringify(document, null, 2) };
  } catch {
    console.error("[export] falha ao exportar dados");
    return { error: "Não foi possível exportar seus dados agora. Tente de novo." };
  }
}
