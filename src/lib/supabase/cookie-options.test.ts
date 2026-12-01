import { describe, expect, it } from "vitest";
import { sessionCookieOptions } from "./cookie-options";

describe("sessionCookieOptions", () => {
  it("em produção: HttpOnly, Secure, SameSite=Lax, 30 dias", () => {
    expect(sessionCookieOptions({ NODE_ENV: "production" })).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 2_592_000,
    });
  });
  it("fora de produção não exige Secure (localhost em http)", () => {
    const o = sessionCookieOptions({ NODE_ENV: "development" });
    expect(o.secure).toBe(false);
    expect(o.httpOnly).toBe(true);
  });
});
