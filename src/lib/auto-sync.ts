import "server-only";
import { after } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import type { User } from "@supabase/supabase-js";
import { isPluggyConfigured } from "./pluggy";
import { claimAutoSync, materializeRecurring, runOpenFinanceSync, type Db } from "./sync";

/**
 * Sincronização automática ao abrir o app (sem cron, sem service_role).
 *
 * Chame de um Server Component já autenticado (ex.: AuthGate do layout (app)). Durante o render só lê o
 * access token da sessão (local, sem rede); todo o trabalho roda em `after()`, depois que a resposta foi
 * enviada — a página nunca espera o Pluggy. Os dados novos aparecem na próxima navegação/atualização.
 *
 * Por que um client novo dentro do `after`: em Server Components, `cookies()` não pode ser usado dentro do
 * `after` (docs do Next 16), e o client de cookies poderia tentar renovar a sessão sem conseguir gravar os
 * cookies novos (o refresh token rotacionado invalidaria a sessão do navegador). Aqui usamos o access token
 * já validado, sem refresh, e o RLS continua valendo (auth.uid() vem do JWT).
 *
 * Também gera os lançamentos de contas recorrentes vencidos (`materializeRecurring`), mesmo com o Open
 * Finance desligado ou não configurado.
 *
 * Concorrência: `claimAutoSync` faz UPDATE ... WHERE last_sync_at IS NULL OR last_sync_at < now()-6h;
 * só uma requisição ganha a linha, as outras não fazem nada.
 */
export async function maybeAutoSync({ supabase, user }: { supabase: Db; user: Pick<User, "id"> }): Promise<void> {
  let accessToken: string | undefined;
  try {
    // O proxy já renovou a sessão nesta requisição; aqui só lemos o token dos cookies.
    const { data } = await supabase.auth.getSession();
    accessToken = data.session?.access_token;
  } catch {
    return;
  }
  if (!accessToken) return;
  const token = accessToken;
  const userId = user.id;

  after(async () => {
    try {
      const db = createSupabaseClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        { accessToken: async () => token },
      );
      // claimAutoSync só ganha com Open Finance ligado e última sincronização há mais de 6 h.
      if (isPluggyConfigured() && (await claimAutoSync(db, userId))) {
        // A sincronização já gera/casa as contas recorrentes no fim.
        const result = await runOpenFinanceSync(db, userId);
        if (!result.ok) console.error("[auto-sync] falhou", { message: result.message.slice(0, 200) });
        return;
      }
      // Sem sincronizar (manual-first): ainda gera os lançamentos recorrentes vencidos. Idempotente.
      await materializeRecurring(db);
    } catch (e) {
      console.error("[auto-sync] erro inesperado", { name: e instanceof Error ? e.name : typeof e });
    }
  });
}
