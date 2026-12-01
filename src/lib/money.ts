const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function formatBRL(cents: number): string {
  return brl.format(cents / 100);
}

/** Converte "1.234,56", "1234.56", "R$ 9,90" ou "12" em centavos. Retorna null se inválido. */
export function parseBRLToCents(input: string): number | null {
  if (!input) return null;
  let s = input.replace(/[^\d,.-]/g, "").trim();
  if (!s) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (lastDot > lastComma && lastComma !== -1) {
    s = s.replace(/,/g, "");
  } else if (lastComma === -1 && lastDot !== -1) {
    // "1.234" (milhar) vs "12.34" (decimal): 3 dígitos após o ponto = milhar
    const decimals = s.length - lastDot - 1;
    if (decimals === 3 && (s.match(/\./g) ?? []).length >= 1) s = s.replace(/\./g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1).replace(".", ",")}%`;
}
