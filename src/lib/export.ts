/**
 * Exportação dos dados do usuário (LGPD: portabilidade/transparência). Regras puras aqui; a leitura
 * do banco fica em `export-data.ts` (server-only).
 */
import { todayInAppTimezone } from "./planner";

/** Tabelas do usuário e a ordem estável usada na paginação (.range exige ORDER BY determinístico). */
export const EXPORT_TABLES = [
  { name: "transactions", orderBy: "id" },
  { name: "receipts", orderBy: "id" },
  { name: "receipt_items", orderBy: "id" },
  { name: "income_sources", orderBy: "id" },
  { name: "recurring_expenses", orderBy: "id" },
  { name: "recurring_payments", orderBy: "id" },
  { name: "goals", orderBy: "id" },
  { name: "category_budgets", orderBy: "category" },
  { name: "bank_accounts", orderBy: "id" },
  { name: "pluggy_items", orderBy: "id" },
  { name: "user_settings", orderBy: "user_id" },
] as const satisfies ReadonlyArray<{ name: string; orderBy: string }>;

export type ExportTableName = (typeof EXPORT_TABLES)[number]["name"];

export interface ExportDocument {
  format: "financas-pessoais-export";
  version: 1;
  exported_at: string;
  user: { id: string; email: string | null };
  counts: Record<string, number>;
  tables: Record<string, unknown[]>;
}

/** `financas-export-YYYY-MM-DD.json`, com a data local (fuso do app). */
export function exportFileName(now: Date = new Date()): string {
  return `financas-export-${todayInAppTimezone(now)}.json`;
}

export function buildExportDocument(input: {
  userId: string;
  email: string | null | undefined;
  now: Date;
  tables: Record<string, unknown[]>;
}): ExportDocument {
  const counts: Record<string, number> = {};
  for (const [name, rows] of Object.entries(input.tables)) counts[name] = rows.length;
  return {
    format: "financas-pessoais-export",
    version: 1,
    exported_at: input.now.toISOString(),
    user: { id: input.userId, email: input.email ?? null },
    counts,
    tables: input.tables,
  };
}
