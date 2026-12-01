import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { isAllowedEmail } from "@/lib/auth-config";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

export async function createClient() {
  // Cache Components + partialPrefetching: cookies() resolve durante o prerender do App Shell (dados de
  // sessão entram no shell), mas o auth-js chama Date.now() ao ler a sessão (validade do token) e o Next
  // acusa "blocking-prerender-current-time" no `next dev`. connection() adia tudo daqui para a requisição
  // real; nada se perde, porque getUser() já faz uma chamada de rede ao Supabase.
  await connection();
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookieOptions: sessionCookieOptions(),
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Chamado de Server Component: o proxy já renova a sessão.
          }
        },
      },
    },
  );
}

/**
 * E-mails autorizados a usar o app (app pessoal), via `ALLOWED_EMAILS`.
 * Fail closed: vazio/ausente => ninguém entra em produção (só em desenvolvimento libera).
 */
export { isAllowedEmail };

/** Garante usuário logado e autorizado; redireciona para /login caso contrário. */
export async function requireUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAllowedEmail(user.email)) redirect("/login");
  return { supabase, user };
}
