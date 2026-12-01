export interface TxLike {
  id: string;
  occurred_on: string; // YYYY-MM-DD
  amount_cents: number;
  kind: string;
  source: string;
  description: string;
}

const DAY = 86_400_000;

function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
}

/**
 * Procura um lançamento que provavelmente é a mesma compra vinda de outra fonte
 * (ex.: nota fiscal lida por QR vs. transação do cartão via Open Finance).
 * Critério: mesmo valor (±1 centavo) e data até `maxDays` de distância (cartão pode lançar dias depois),
 * fonte diferente, tipo despesa. Retorna o mais próximo na data.
 */
export function findLikelyDuplicate<T extends TxLike>(
  candidates: T[],
  target: { occurred_on: string; amount_cents: number; source: string },
  maxDays = 3,
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    if (c.kind !== "expense") continue;
    if (c.source === target.source) continue;
    if (Math.abs(c.amount_cents - target.amount_cents) > 1) continue;
    const dist = daysBetween(c.occurred_on, target.occurred_on);
    if (dist > maxDays) continue;
    if (dist < bestDist) {
      best = c;
      bestDist = dist;
    }
  }
  return best;
}

export function dateWindow(isoDate: string, days = 3): { from: string; to: string } {
  const t = Date.parse(`${isoDate}T00:00:00Z`);
  const f = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: f(t - days * DAY), to: f(t + days * DAY) };
}
