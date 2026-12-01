import { NextResponse, type NextRequest } from "next/server";
import { parseEmailLinkType } from "@/lib/auth-config";
import { createClient } from "@/lib/supabase/server";

// Link de e-mail do Supabase (template com token_hash) ou fluxo PKCE (code).
// Só aceita os tipos que o app usa (confirmação de e-mail e recuperação); o resto vai para o login.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;

  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = parseEmailLinkType(searchParams.get("type"));

  if (code) {
    const supabase = await createClient();
    // No fluxo PKCE o Supabase já confirmou o e-mail antes de redirecionar para cá. A troca do code
    // só falha se o link foi aberto em outro navegador/aparelho (sem o code_verifier): a conta está
    // confirmada, só falta entrar com a senha.
    const ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
    return NextResponse.redirect(new URL(ok ? "/" : "/login?aviso=confirmado", origin));
  }
  if (tokenHash && type) {
    const supabase = await createClient();
    const ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
    return NextResponse.redirect(new URL(ok ? "/" : "/login?erro=link", origin));
  }
  // Tipo não aceito, link incompleto ou ?error=... do Supabase (expirado/já usado).
  return NextResponse.redirect(new URL("/login?erro=link", origin));
}
