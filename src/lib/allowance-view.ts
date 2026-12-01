import type { AllowancePeriod } from "./cashflow";

/** Faixa de dias com o mesmo valor por dia (vários períodos consecutivos do fluxo de caixa juntados). */
export interface AllowanceRange {
  fromDate: string;
  /** Exclusivo (dia do salário que encerra a faixa), como em AllowancePeriod. */
  untilDate: string;
  perDayCents: number;
  /** Explicação do primeiro período da faixa (o que define o limite agora). */
  explanation: string;
  /** Quantos períodos foram juntados nesta faixa. */
  periods: number;
}

export interface AllowanceView {
  ranges: AllowanceRange[];
  /** Faixas que ficaram de fora por causa do limite de linhas. */
  hiddenCount: number;
  /** Fim (exclusivo) da última faixa, inclusive as ocultas; null sem períodos. */
  lastUntilDate: string | null;
}

/**
 * Junta períodos consecutivos (contíguos) com o mesmo valor por dia e limita a quantidade de linhas.
 * Pura: só reorganiza o que o fluxo de caixa calculou.
 */
/** Texto de uma faixa que junta vários períodos: sem datas do 1º período, mantendo o "ponto mais apertado". */
export function mergedExplanation(periods: number, firstExplanation: string): string {
  const tight = firstExplanation.match(/Ponto mais apertado:[^]*$/)?.[0]?.trim();
  const base = `Mesmo valor por dia nas ${periods} faixas entre salários: dá para gastar isso sem o saldo ficar abaixo da reserva em nenhum compromisso e com as metas em dia (o app recalcula a cada salário).`;
  return tight ? `${base} ${tight}` : base;
}

export function compactAllowances(periods: readonly AllowancePeriod[], maxRows = 3): AllowanceView {
  const ranges: (AllowanceRange & { firstExplanation: string })[] = [];
  for (const p of periods) {
    const last = ranges[ranges.length - 1];
    if (last && last.perDayCents === p.perDayCents && last.untilDate === p.fromDate) {
      last.untilDate = p.untilDate;
      last.periods++;
      // A explicação original cita as datas do 1º período; numa faixa juntada isso confundiria.
      last.explanation = mergedExplanation(last.periods, last.firstExplanation);
    } else {
      ranges.push({
        fromDate: p.fromDate,
        untilDate: p.untilDate,
        perDayCents: p.perDayCents,
        explanation: p.explanation,
        firstExplanation: p.explanation,
        periods: 1,
      });
    }
  }
  const limit = Math.max(1, maxRows);
  return {
    ranges: ranges.slice(0, limit).map((r) => ({
      fromDate: r.fromDate,
      untilDate: r.untilDate,
      perDayCents: r.perDayCents,
      explanation: r.explanation,
      periods: r.periods,
    })),
    hiddenCount: Math.max(0, ranges.length - limit),
    lastUntilDate: ranges.length ? ranges[ranges.length - 1].untilDate : null,
  };
}
