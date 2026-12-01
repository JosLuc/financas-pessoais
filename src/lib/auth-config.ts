import { z } from "zod";

/**
 * Regras puras de configuração de autenticação (sem dependências do Next) — testáveis em unidade.
 */

/**
 * E-mails autorizados a usar o app (app pessoal), lidos de `ALLOWED_EMAILS`.
 * FAIL CLOSED: lista vazia/ausente nega todos em produção; só em desenvolvimento libera qualquer usuário.
 */
export function isAllowedEmail(
  email: string | undefined | null,
  env: { ALLOWED_EMAILS?: string; NODE_ENV?: string } = process.env,
): boolean {
  const allowed = (env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return env.NODE_ENV !== "production";
  return !!email && allowed.includes(email.trim().toLowerCase());
}

/**
 * URL base pública do app para links de e-mail (confirmação de cadastro).
 * Usa `SITE_URL`; só cai para a origem da requisição fora de produção (o header Origin/Host é
 * controlado pelo cliente e não deve decidir para onde o link do e-mail aponta em produção).
 * Retorna null se não houver uma URL http(s) válida.
 */
export function resolveSiteUrl(
  env: { SITE_URL?: string; NODE_ENV?: string },
  requestOrigin: string | null,
): string | null {
  const candidate = env.SITE_URL?.trim() || (env.NODE_ENV !== "production" ? requestOrigin : null);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Tipos de link de e-mail aceitos em /auth/confirm (confirmação de cadastro/e-mail e recuperação de senha).
 * Qualquer outro valor (ex.: "invite", "magiclink" ou lixo) é rejeitado: não abrimos fluxos que o app não usa.
 */
export const EMAIL_LINK_TYPES = z.enum(["signup", "email", "recovery", "email_change"]);
export type EmailLinkType = z.infer<typeof EMAIL_LINK_TYPES>;

export function parseEmailLinkType(v: string | null | undefined): EmailLinkType | null {
  const r = EMAIL_LINK_TYPES.safeParse(v);
  return r.success ? r.data : null;
}
