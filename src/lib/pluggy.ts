import "server-only";
import {
  fetchItemsData,
  mergeItemIdLists,
  verifyItem,
  type ItemsData,
  type PluggyItemInfo,
} from "./pluggy-api";

export type { PluggyTx } from "./open-finance";

/**
 * Cliente da API Pluggy (usada pelo Meu Pluggy — gratuito para acessar os próprios dados).
 * Lógica HTTP e paginação por cursor (GET /v2/transactions) em `pluggy-api.ts`.
 * Usa PLUGGY_CLIENT_SECRET: só pode rodar no servidor (`server-only` quebra o build se importado no cliente).
 *
 * Os item ids vêm SOMENTE da tabela `pluggy_items` do usuário (RLS: cada item pertence ao usuário que o
 * cadastrou). Não há mais lista global em variável de ambiente (PLUGGY_ITEM_IDS foi removida): um item
 * vinculado a ninguém poderia ter os dados importados na conta de qualquer usuário autorizado.
 * GET /items (lista) responde 403 para Meu Pluggy, mas GET /items/{id} funciona.
 */

/** Credenciais da aplicação Pluggy presentes (os items vêm do banco de dados). */
export function isPluggyConfigured(): boolean {
  return !!(process.env.PLUGGY_CLIENT_ID && process.env.PLUGGY_CLIENT_SECRET);
}

/** Item ids do banco, normalizados, válidos e sem duplicatas. */
export function normalizeItemIds(dbIds: readonly string[]): string[] {
  return mergeItemIdLists(dbIds);
}

/** Busca contas, transações, metadados dos items e nome do titular desde `from`, com uma autenticação. */
export async function fetchPluggyData(from: string, itemIds: string[]): Promise<ItemsData> {
  return fetchItemsData({
    clientId: process.env.PLUGGY_CLIENT_ID ?? "",
    clientSecret: process.env.PLUGGY_CLIENT_SECRET ?? "",
    itemIds,
    from,
    includeBills: true,
    includeLoans: true,
  });
}

/** Valida um item (GET /items/{id}) com as credenciais do servidor. */
export async function verifyPluggyItem(itemId: string): Promise<PluggyItemInfo> {
  return verifyItem({
    clientId: process.env.PLUGGY_CLIENT_ID ?? "",
    clientSecret: process.env.PLUGGY_CLIENT_SECRET ?? "",
    itemId,
  });
}
