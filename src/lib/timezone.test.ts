import { describe, expect, it } from "vitest";
import { APP_TIMEZONE, DEFAULT_APP_TIMEZONE, resolveTimezone, todayInAppTimezone } from "./timezone";

describe("resolveTimezone", () => {
  it("sem valor usa o padrão America/Sao_Paulo", () => {
    expect(resolveTimezone(undefined)).toBe(DEFAULT_APP_TIMEZONE);
    expect(resolveTimezone("  ")).toBe("America/Sao_Paulo");
  });
  it("aceita nome IANA válido", () => {
    expect(resolveTimezone("America/Recife")).toBe("America/Recife");
    expect(resolveTimezone(" Europe/Lisbon ")).toBe("Europe/Lisbon");
  });
  it("valor inválido cai no padrão em vez de quebrar", () => {
    expect(resolveTimezone("Marte/Olympus")).toBe(DEFAULT_APP_TIMEZONE);
  });
});

describe("todayInAppTimezone", () => {
  it("nos testes (sem NEXT_PUBLIC_APP_TIMEZONE) usa UTC−3", () => {
    expect(APP_TIMEZONE).toBe(DEFAULT_APP_TIMEZONE);
    expect(todayInAppTimezone(new Date("2026-01-01T02:59:00Z"))).toBe("2025-12-31");
    expect(todayInAppTimezone(new Date("2026-01-01T03:00:00Z"))).toBe("2026-01-01");
  });
});
