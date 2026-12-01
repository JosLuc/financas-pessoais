import { describe, expect, it } from "vitest";
import { capitalizeFirst, formatMonthYear, formatMonthYearTitle } from "./format";
import { monthLabel } from "./month";

describe("rótulos de mês", () => {
  it("formatMonthYear fica em minúsculas (meio de frase)", () => {
    expect(formatMonthYear("2026-12")).toBe("dezembro de 2026");
  });

  it("formatMonthYearTitle capitaliza só a primeira letra", () => {
    expect(formatMonthYearTitle("2026-12")).toBe("Dezembro de 2026");
    expect(formatMonthYearTitle("2027-07-15")).toBe("Julho de 2027");
    expect(formatMonthYearTitle("2027-03-31")).toBe("Março de 2027");
  });

  it("monthLabel segue o mesmo padrão", () => {
    expect(monthLabel({ year: 2026, month: 12 })).toBe("Dezembro de 2026");
  });

  it("capitalizeFirst não mexe no resto", () => {
    expect(capitalizeFirst("dezembro de 2026")).toBe("Dezembro de 2026");
    expect(capitalizeFirst("")).toBe("");
  });
});
