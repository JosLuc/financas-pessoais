/**
 * Cabeçalhos de segurança aplicados a todas as rotas (via `headers()` do next.config.ts).
 *
 * CSP com 'unsafe-inline' em script-src (e não nonce): no Next 16 o nonce exige renderização dinâmica
 * em toda página (docs: guides/content-security-policy), o que desligaria o prerender parcial
 * (cacheComponents/PPR). Os scripts inline do Next (hidratação/RSC) precisam então de 'unsafe-inline'.
 * Mesmo assim a política bloqueia scripts de outras origens, eval, plugins, iframes e exfiltração
 * via fetch para hosts fora do Supabase.
 */
export interface SecurityHeaderOptions {
  supabaseUrl: string | undefined;
  isDev: boolean;
}

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function buildCsp({ supabaseUrl, isDev }: SecurityHeaderOptions): string {
  const supabase = origin(supabaseUrl);
  const connect = ["'self'", ...(supabase ? [supabase] : []), ...(isDev ? ["ws:", "wss:"] : [])];
  const directives = [
    "default-src 'self'",
    // React usa eval só em desenvolvimento (stacks de erro do servidor no navegador).
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    // Câmera do leitor de QR Code (getUserMedia → srcObject) e foto via URL.createObjectURL.
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    // Em `next dev` (http://localhost) não força https.
    ...(isDev ? [] : ["upgrade-insecure-requests"]),
  ];
  return directives.join("; ");
}

export function securityHeaders(opts: SecurityHeaderOptions): Array<{ key: string; value: string }> {
  return [
    { key: "Content-Security-Policy", value: buildCsp(opts) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" },
  ];
}
