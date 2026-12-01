import { describe, expect, it } from "vitest";
import { parseEmailLinkType } from "./auth-config";

describe("parseEmailLinkType", () => {
  it.each(["signup", "email", "recovery", "email_change"])("aceita %s", (t) => {
    expect(parseEmailLinkType(t)).toBe(t);
  });
  it.each([null, undefined, "", "invite", "magiclink", "SIGNUP", "recovery "])("rejeita %j", (t) => {
    expect(parseEmailLinkType(t as string | null)).toBeNull();
  });
});
