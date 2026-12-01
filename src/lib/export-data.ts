import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildExportDocument, EXPORT_TABLES, exportFileName, type ExportDocument } from "./export";
import { fetchAllRows } from "./supabase/paginate";

/**
 * Lê todas as tabelas do usuário (RLS + filtro explícito por user_id) e monta o documento de exportação.
 * Só chame depois de `requireUser()`.
 */
export async function collectUserExport(
  supabase: SupabaseClient,
  user: { id: string; email?: string | null },
  now: Date = new Date(),
): Promise<{ filename: string; document: ExportDocument }> {
  const tables: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) {
    tables[t.name] = await fetchAllRows<unknown>((from, to) =>
      supabase.from(t.name).select("*").eq("user_id", user.id).order(t.orderBy).range(from, to),
    );
  }
  return { filename: exportFileName(now), document: buildExportDocument({ userId: user.id, email: user.email, now, tables }) };
}
