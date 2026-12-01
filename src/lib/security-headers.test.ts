import { describe, expect, it } from "vitest";
import { buildCsp, securityHeaders } from "./security-headers";

// URL fictícia: na app real vem de NEXT_PUBLIC_SUPABASE_URL (lida no build pelo next.config.ts).
const SUPA = "https://your-project-ref.supabase.co";

describe("buildCsp", () => {
  const prod = buildCsp({ supabaseUrl: SUPA, isDev: false });

  it("produção: diretivas restritivas, sem unsafe-eval", () => {
    expect(prod).toContain("default-src 'self'");
    expect(prod).toContain("script-src 'self' 'unsafe-inline'");
    expect(prod).not.toContain("unsafe-eval");
    expect(prod).toContain(`connect-src 'self' ${SUPA}`);
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("base-uri 'self'");
    expect(prod).toContain("form-action 'self'");
    expect(prod).toContain("img-src 'self' data: blob:");
    expect(prod).toContain("media-src 'self' blob:");
    expect(prod).toContain("worker-src 'self' blob:");
    expect(prod).toContain("upgrade-insecure-requests");
  });

  it("desenvolvimento: libera eval do React e o websocket do HMR, sem upgrade-insecure-requests", () => {
    const dev = buildCsp({ supabaseUrl: SUPA, isDev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toMatch(/connect-src [^;]*ws:/);
    expect(dev).not.toContain("upgrade-insecure-requests");
  });

  it("URL do Supabase inválida não entra na política", () => {
    const csp = buildCsp({ supabaseUrl: "javascript:alert(1)", isDev: false });
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toContain("javascript");
  });
});

describe("securityHeaders", () => {
  it("inclui os cabeçalhos exigidos", () => {
    const h = Object.fromEntries(securityHeaders({ supabaseUrl: SUPA, isDev: false }).map((x) => [x.key, x.value]));
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Permissions-Policy"]).toBe("camera=(self), microphone=(), geolocation=(), payment=(), usb=()");
    expect(h["Content-Security-Policy"]).toContain("default-src 'self'");
  });
});
