import { describe, expect, it } from "vitest";
import type { AllowancePeriod } from "./cashflow";
import { compactAllowances, mergedExplanation } from "./allowance-view";

const period = (fromDate: string, untilDate: string, perDayCents: number, explanation = `exp ${fromDate}`): AllowancePeriod => ({
  fromDate,
  untilDate,
  days: 1,
  totalCents: perDayCents,
  perDayCents,
  bindingDate: null,
  bindingLabel: null,
  explanation,
});

describe("compactAllowances", () => {
  it("vazio", () => {
    expect(compactAllowances([])).toEqual({ ranges: [], hiddenCount: 0, lastUntilDate: null });
  });

  it("faixa juntada não repete as datas do 1º período e mantém o ponto mais apertado", () => {
    const v = compactAllowances([
      period("2026-12-01", "2026-12-05", 26_907, "De 01/12 a 04/12 (4 dias) dá para gastar R$ 1.076. Ponto mais apertado: 20/01 (antes do salário)."),
      period("2026-12-05", "2026-12-20", 26_907, "De 05/12 a 19/12 ..."),
    ]);
    expect(v.ranges[0].explanation).not.toContain("01/12 a 04/12");
    expect(v.ranges[0].explanation).toContain("Mesmo valor por dia nas 2 faixas");
    expect(v.ranges[0].explanation).toContain("Ponto mais apertado: 20/01 (antes do salário).");
  });

  it("período sozinho mantém a explicação original", () => {
    const v = compactAllowances([period("2026-12-01", "2026-12-05", 10_000, "original")]);
    expect(v.ranges[0].explanation).toBe("original");
  });

  it("junta períodos consecutivos com o mesmo valor por dia", () => {
    const v = compactAllowances([
      period("2026-12-01", "2026-12-05", 26_907),
      period("2026-12-05", "2026-12-20", 26_907),
      period("2026-12-20", "2027-01-05", 26_907),
      period("2027-01-05", "2027-01-20", 26_907),
      period("2027-01-20", "2027-02-05", 26_907),
    ]);
    expect(v.ranges).toEqual([
      { fromDate: "2026-12-01", untilDate: "2027-02-05", perDayCents: 26_907, explanation: mergedExplanation(5, "exp 2026-12-01"), periods: 5 },
    ]);
    expect(v.hiddenCount).toBe(0);
    expect(v.lastUntilDate).toBe("2027-02-05");
  });

  it("não junta valores diferentes nem períodos não contíguos", () => {
    const v = compactAllowances([
      period("2026-12-01", "2026-12-05", 10_000),
      period("2026-12-05", "2026-12-20", 12_000),
      period("2026-12-21", "2027-01-05", 12_000),
      period("2027-01-05", "2027-01-20", 12_000),
    ]);
    expect(v.ranges.map((r) => [r.fromDate, r.untilDate, r.perDayCents, r.periods])).toEqual([
      ["2026-12-01", "2026-12-05", 10_000, 1],
      ["2026-12-05", "2026-12-20", 12_000, 1],
      ["2026-12-21", "2027-01-20", 12_000, 2],
    ]);
  });

  it("limita as linhas e informa quantas ficaram de fora", () => {
    const v = compactAllowances(
      [
        period("2026-12-01", "2026-12-05", 1),
        period("2026-12-05", "2026-12-20", 2),
        period("2026-12-20", "2027-01-05", 3),
        period("2027-01-05", "2027-01-20", 4),
        period("2027-01-20", "2027-02-05", 4),
        period("2027-02-05", "2027-02-20", 5),
      ],
      3,
    );
    expect(v.ranges.map((r) => r.perDayCents)).toEqual([1, 2, 3]);
    expect(v.hiddenCount).toBe(2);
    expect(v.lastUntilDate).toBe("2027-02-20");
  });

  it("junta também períodos sem sobra (0/dia)", () => {
    const v = compactAllowances([period("2026-12-01", "2026-12-05", 0), period("2026-12-05", "2026-12-20", 0)]);
    expect(v.ranges).toHaveLength(1);
    expect(v.ranges[0].untilDate).toBe("2026-12-20");
  });
});
