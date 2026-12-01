import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * Opções dos cookies de sessão do Supabase, usadas em TODO createServerClient (server.ts e proxy.ts).
 *
 * - httpOnly: o app não tem client Supabase no navegador (tudo roda no servidor), então o JS da página
 *   nunca precisa ler o token; isso tira o refresh token do alcance de um XSS.
 * - secure só em produção (em `next dev` via http://localhost o cookie Secure não seria gravado).
 * - maxAge de 30 dias (o padrão do @supabase/ssr é 400 dias).
 */
export function sessionCookieOptions(env: { NODE_ENV?: string } = process.env): CookieOptionsWithName {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  };
}
