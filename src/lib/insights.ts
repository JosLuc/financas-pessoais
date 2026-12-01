import { NON_SPENDING_CATEGORIES, WANT_CATEGORIES, normalizeMerchant, stripAccents } from "./categorize";
import { resolveIncome } from "./income";
import { formatBRL, formatPercent } from "./money";

export interface Tx {
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: "expense" | "income" | "transfer";
  category: string;
}

export type Level = "good" | "warn" | "bad";

export interface Indicator {
  label: string;
  value: string;
  level: Level;
  hint: string;
}

export interface Tip {
  level: Level;
  title: string;
  detail: string;
  monthlySavingCents?: number;
  /**
   * Degrau da "escada" financeira (menor = mais urgente):
   * 1 parar de sangrar · 2 mini-reserva/poupar · 3 dívidas caras · 4 cortes · 5 variações · 6 investir.
   */
  priority?: number;
}

export interface MonthSummary {
  incomeCents: number;
  incomeSource: "transações" | "renda cadastrada" | "nenhuma";
  /** Salário que entrou no mês (categoria Salário). */
  salaryReceivedCents: number;
  /** Outras entradas (Pix recebidos, estornos, reembolsos): não contam como renda. */
  otherInflowCents: number;
  /** Gastos de consumo (exclui aportes em investimentos e transferências). */
  expenseCents: number;
  /** Renda − gastos de consumo (já inclui o que foi aportado em investimentos). */
  balanceCents: number;
  savingsRate: number | null;
  /** Aportes lançados como despesa na categoria Investimentos (contam como poupança, não como gasto). */
  investedCents: number;
  /** Meta de reserva de emergência = RESERVE_MONTHS × gastos do mês. */
  emergencyFundTargetCents: number;
  byCategory: Array<{ category: string; cents: number; share: number }>;
  topMerchants: Array<{ name: string; cents: number; count: number }>;
  indicators: Indicator[];
  tips: Tip[];
}

export interface SummaryOptions {
  /** Quanto já existe guardado em reserva de emergência (se o usuário informar). */
  emergencyFundCents?: number;
  /** Meses de gastos para a reserva completa (padrão 6; emprego estável pode usar 3–6). */
  reserveMonths?: number;
}

/** Valor futuro de aportes mensais: PMT·((1+i)^n − 1)/i */
export function futureValue(monthlyCents: number, monthlyRate: number, months: number): number {
  if (monthlyRate === 0) return monthlyCents * months;
  return Math.round(monthlyCents * ((Math.pow(1 + monthlyRate, months) - 1) / monthlyRate));
}

/**
 * Juro real LÍQUIDO (após IR e inflação) usado nas projeções: 0,4% a.m. ≈ 4,9% a.a.
 * Conservador de propósito: títulos IPCA+ longos pagam ~6–7% real bruto, mas o IR de 15%
 * incide sobre o ganho nominal (inclusive a parte que só repõe a inflação) e há custos.
 * Resultado em "reais de hoje".
 */
export const REAL_MONTHLY_RATE = 0.004;
export const RESERVE_MONTHS = 6;

function sumBy<T>(arr: T[], f: (t: T) => number): number {
  return arr.reduce((s, x) => s + f(x), 0);
}

/** "R$ X/mês = R$ Y/ano; investido por 10 anos ≈ R$ Z (em reais de hoje)". */
export function savingText(monthlyCents: number): string {
  const tenYears = futureValue(monthlyCents, REAL_MONTHLY_RATE, 120);
  return `${formatBRL(monthlyCents)}/mês = ${formatBRL(monthlyCents * 12)}/ano; investido por 10 anos ≈ ${formatBRL(tenYears)} em valores de hoje`;
}

const INTEREST_RE = /rotativo|cheque especial|limite (da conta|especial)|saldo devedor|juros|\biof\b|multa|encargo|\bmora\b|atraso/;
/** Streamings de vídeo (bons para rodízio mês a mês; música fica de fora). */
const STREAMING_RE = /netflix|disney|\bhbo\b|max\.com|prime ?video|amazon prime|globoplay|crunchyroll|paramount|apple ?tv/;
const RIDE_RE = /uber(?!landia|aba| ?eats)|\bl2l\b.*ride|\b99\b|99\*|99 ?(app|pop|tecnologia|taxi)|cabify|indriver/;

export function summarizeMonth(
  txs: Tx[],
  declaredIncomeCents: number,
  previousMonthTxs: Tx[] = [],
  options: SummaryOptions = {},
): MonthSummary {
  const nonSpending = NON_SPENDING_CATEGORIES as readonly string[];
  const isSpending = (t: Tx) => t.kind === "expense" && !nonSpending.includes(t.category);
  const expenses = txs.filter(isSpending);
  const investedCents = sumBy(
    txs.filter((t) => t.kind === "expense" && t.category === "Investimentos"),
    (t) => t.amount_cents,
  );

  // Renda: a cadastrada é a base; só sem ela usa o salário que entrou. Pix de amigos, estornos e
  // reembolsos são "outras entradas" (otherInflowCents), não renda.
  const { incomeCents, incomeSource, salaryReceivedCents, otherInflowCents } = resolveIncome(txs, declaredIncomeCents);

  const expenseCents = sumBy(expenses, (t) => t.amount_cents);
  const balanceCents = incomeCents - expenseCents;
  const savingsRate = incomeCents > 0 ? balanceCents / incomeCents : null;
  const reserveMonths = options.reserveMonths ?? RESERVE_MONTHS;
  const emergencyFundTargetCents = expenseCents * reserveMonths;

  const catMap = new Map<string, number>();
  for (const t of expenses) catMap.set(t.category, (catMap.get(t.category) ?? 0) + t.amount_cents);
  const byCategory = [...catMap.entries()]
    .map(([category, cents]) => ({ category, cents, share: incomeCents > 0 ? cents / incomeCents : 0 }))
    .sort((a, b) => b.cents - a.cents);

  const merchMap = new Map<string, { cents: number; count: number }>();
  for (const t of expenses) {
    const k = normalizeMerchant(t.description) || t.description;
    const cur = merchMap.get(k) ?? { cents: 0, count: 0 };
    merchMap.set(k, { cents: cur.cents + t.amount_cents, count: cur.count + 1 });
  }
  const topMerchants = [...merchMap.entries()]
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 5);

  const cat = (name: string) => catMap.get(name) ?? 0;
  const inCat = (name: string) => expenses.filter((t) => t.category === name);
  const indicators: Indicator[] = [];
  const tips: Tip[] = [];

  /* ------------------------------ Indicadores ------------------------------ */

  if (savingsRate !== null) {
    indicators.push({
      label: "Taxa de poupança",
      value: formatPercent(savingsRate),
      level: savingsRate >= 0.2 ? "good" : savingsRate >= 0.1 ? "warn" : "bad",
      hint: "Meta: guardar 20% ou mais da renda (10–20% é atenção; abaixo de 10% é alerta)",
    });
  }

  // Juros e tarifas separados: juros/encargos indicam rotativo, cheque especial ou atraso.
  const feeTxs = inCat("Tarifas e juros");
  const interestCents = sumBy(feeTxs.filter((t) => INTEREST_RE.test(stripAccents(t.description))), (t) => t.amount_cents);
  const bankFeeCents = cat("Tarifas e juros") - interestCents;

  if (incomeCents > 0) {
    const wants = sumBy(WANT_CATEGORIES, (c) => cat(c));
    const wantsShare = wants / incomeCents;
    indicators.push({
      label: "Desejos (lazer, delivery, compras...)",
      value: formatPercent(wantsShare),
      level: wantsShare <= 0.3 ? "good" : wantsShare <= 0.4 ? "warn" : "bad",
      hint: "Regra 50/30/20: até 30% da renda",
    });

    const housing = cat("Moradia");
    if (housing > 0) {
      const share = housing / incomeCents;
      indicators.push({
        label: "Moradia",
        value: formatPercent(share),
        level: share <= 0.3 ? "good" : share <= 0.4 ? "warn" : "bad",
        hint: "Aluguel + condomínio + contas da casa: ideal até 30% da renda",
      });
    }

    const debt = cat("Dívidas");
    if (debt > 0) {
      const share = debt / incomeCents;
      indicators.push({
        label: "Parcelas de dívidas",
        value: formatPercent(share),
        level: share <= 0.15 ? "good" : share <= 0.3 ? "warn" : "bad",
        hint: "Ideal: até 15% da renda; acima de 30% é alerta",
      });
    }

    if (interestCents > 0) {
      indicators.push({
        label: "Juros e encargos",
        value: formatBRL(interestCents),
        level: "bad",
        hint: "Ideal: zero. Juros de rotativo, cheque especial ou atraso",
      });
    }
  }

  if (options.emergencyFundCents !== undefined && expenseCents > 0) {
    const months = options.emergencyFundCents / expenseCents;
    indicators.push({
      label: "Reserva de emergência",
      value: `${months.toFixed(1).replace(".", ",")} meses`,
      level: months >= reserveMonths ? "good" : months >= 3 ? "warn" : "bad",
      hint: `Meta: ${reserveMonths} meses de gastos (${formatBRL(emergencyFundTargetCents)})`,
    });
  }

  /* ------------------------------ Dicas ------------------------------ */

  if (incomeCents === 0 && expenseCents > 0) {
    tips.push({
      priority: 1,
      level: "warn",
      title: "Cadastre sua renda líquida",
      detail: "Sem a renda não dá para calcular taxa de poupança, peso da moradia e dos desejos. Use o valor que cai na conta (após INSS e IR).",
    });
  }

  // 1) Parar de sangrar
  if (savingsRate !== null && balanceCents < 0) {
    const wants = sumBy(WANT_CATEGORIES, (c) => cat(c));
    tips.push({
      priority: 1,
      level: "bad",
      title: `Você gastou ${formatBRL(-balanceCents)} a mais do que ganhou`,
      detail:
        `Prioridade nº 1: fechar o mês no azul. Os desejos somaram ${formatBRL(wants)} — é onde cortar primeiro. ` +
        "Pague o total das contas em dia e não cubra o buraco com rotativo do cartão ou cheque especial, os juros mais caros do país.",
    });
  }

  if (interestCents > 0) {
    tips.push({
      priority: 1,
      level: "bad",
      title: `${formatBRL(interestCents)} em juros, IOF e encargos`,
      detail:
        `Sinal de rotativo do cartão, cheque especial ou conta paga com atraso. Isso custa ${savingText(interestCents)}. ` +
        "Quite primeiro a dívida de maior taxa (rotativo passa fácil de 10% a.m.; cheque especial pode chegar a 8% a.m.). " +
        "Se não couber à vista, troque por crédito mais barato (consignado, portabilidade) comparando o CET, e consulte o Registrato do Banco Central para ver todas as dívidas no seu CPF.",
      monthlySavingCents: interestCents,
    });
  }

  if (bankFeeCents > 0) {
    tips.push({
      priority: 4,
      level: "warn",
      title: `${formatBRL(bankFeeCents)} em tarifas e anuidade`,
      detail: `Migre para conta e cartão sem tarifa ou peça isenção da anuidade: ${savingText(bankFeeCents)}.`,
      monthlySavingCents: bankFeeCents,
    });
  }

  // 2) Reserva / pagar-se primeiro
  if (incomeCents > 0 && savingsRate !== null && savingsRate >= 0 && savingsRate < 0.2) {
    const target = Math.round(incomeCents * (savingsRate < 0.1 ? 0.1 : 0.2));
    tips.push({
      priority: 2,
      level: savingsRate < 0.1 ? "bad" : "warn",
      title: `Taxa de poupança de ${formatPercent(savingsRate)}: pague-se primeiro`,
      detail:
        `Programe uma transferência automática de ${formatBRL(target)} (${savingsRate < 0.1 ? "10" : "20"}% da renda) para a reserva no dia em que o salário cai — ` +
        "o que sobra depois é livre para gastar.",
    });
  }

  if (expenseCents > 0 && balanceCents >= 0) {
    const fund = options.emergencyFundCents;
    const missing = Math.max(emergencyFundTargetCents - (fund ?? 0), 0);
    if (fund === undefined || missing > 0) {
      const miniMissing = Math.max(expenseCents - (fund ?? 0), 0);
      const monthsToGoal = balanceCents > 0 ? Math.ceil(missing / balanceCents) : null;
      const status =
        fund === undefined
          ? ""
          : ` Você tem ${formatBRL(fund)} (${(fund / expenseCents).toFixed(1).replace(".", ",")} meses).`;
      tips.push({
        priority: 2,
        level: fund !== undefined && fund >= expenseCents ? "warn" : "bad",
        title: `Reserva de emergência: meta de ${formatBRL(emergencyFundTargetCents)}`,
        detail:
          `${reserveMonths} meses dos seus gastos atuais (${formatBRL(expenseCents)}/mês).${status} ` +
          (miniMissing > 0 ? `Primeiro degrau: mini-reserva de 1 mês (${formatBRL(expenseCents)}). ` : "") +
          (monthsToGoal !== null ? `Guardando o saldo deste mês (${formatBRL(balanceCents)}), completa em ~${monthsToGoal} meses. ` : "") +
          "Deixe em algo com liquidez diária e baixo risco (Tesouro Selic, CDB ≥ 100% do CDI coberto pelo FGC ou caixinha que rende CDI).",
      });
    }
  }

  // 3) Dívidas
  const debt = cat("Dívidas");
  if (incomeCents > 0 && debt / incomeCents > 0.15) {
    const share = debt / incomeCents;
    tips.push({
      priority: 3,
      level: share > 0.3 ? "bad" : "warn",
      title: `Parcelas de dívidas comem ${formatPercent(share)} da renda (${formatBRL(debt)})`,
      detail:
        "Liste saldo, taxa e CET de cada dívida (o Registrato do BC mostra todas). Ataque a de maior taxa primeiro (avalanche) " +
        "ou a de menor saldo (bola de neve, se precisar de motivação). Peça portabilidade para um banco com taxa menor — é direito seu — e evite novos parcelamentos até ficar abaixo de 15%.",
    });
  }

  // 4) Cortes (ordenados pelo impacto em R$)
  if (incomeCents > 0) {
    const delivery = cat("Delivery");
    if (delivery / incomeCents > 0.05) {
      const save = Math.round(delivery / 2);
      tips.push({
        priority: 4,
        level: delivery / incomeCents > 0.1 ? "bad" : "warn",
        title: `Delivery levou ${formatPercent(delivery / incomeCents)} da renda (${formatBRL(delivery)})`,
        detail: `Cortar pela metade economiza ${savingText(save)}. Defina dias fixos para pedir e cozinhe em lote no fim de semana.`,
        monthlySavingCents: save,
      });
    }

    const restaurants = cat("Restaurantes");
    if (restaurants / incomeCents > 0.08) {
      const save = Math.round(restaurants * 0.3);
      tips.push({
        priority: 4,
        level: "warn",
        title: `Restaurantes: ${formatBRL(restaurants)} (${formatPercent(restaurants / incomeCents)} da renda)`,
        detail: `Reduzir 30% (marmita em alguns dias de trabalho) economiza ${savingText(save)}.`,
        monthlySavingCents: save,
      });
    }

    const subs = inCat("Assinaturas");
    if (subs.length > 0) {
      const total = sumBy(subs, (t) => t.amount_cents);
      const names = [...new Set(subs.map((t) => normalizeMerchant(t.description)))].slice(0, 6).join(", ");
      const streaming = subs.filter((t) => STREAMING_RE.test(stripAccents(t.description)));
      // Rodízio: manter 1 streaming por vez → economiza todos menos o mais caro.
      const save =
        streaming.length >= 2
          ? sumBy(streaming, (t) => t.amount_cents) - Math.max(...streaming.map((t) => t.amount_cents))
          : 0;
      tips.push({
        priority: 4,
        level: subs.length >= 4 || total / incomeCents > 0.03 ? "warn" : "good",
        title: `${subs.length} assinatura(s): ${formatBRL(total)}/mês (${formatBRL(total * 12)}/ano)`,
        detail:
          `${names}. Cancele o que não usou nos últimos 30 dias.` +
          (save > 0 ? ` Com ${streaming.length} streamings, assinar um por mês em rodízio economiza ${savingText(save)}.` : ""),
        ...(save > 0 ? { monthlySavingCents: save } : {}),
      });
    }

    const shopping = cat("Compras");
    if (shopping / incomeCents > 0.1) {
      const save = Math.round(shopping * 0.3);
      tips.push({
        priority: 4,
        level: "warn",
        title: `Compras: ${formatBRL(shopping)} (${formatPercent(shopping / incomeCents)} da renda)`,
        detail:
          `Regra das 72 horas para compras não planejadas e some o total das parcelas "sem juros" futuras antes de parcelar. ` +
          `Reduzir 30% economiza ${savingText(save)}.`,
        monthlySavingCents: save,
      });
    }

    const leisure = cat("Lazer");
    if (leisure / incomeCents > 0.1) {
      const save = Math.round(leisure * 0.2);
      tips.push({
        priority: 4,
        level: "warn",
        title: `Lazer: ${formatBRL(leisure)} (${formatPercent(leisure / incomeCents)} da renda)`,
        detail: `Lazer é importante — defina um teto mensal em vez de cortar tudo. Reduzir 20% economiza ${savingText(save)}.`,
        monthlySavingCents: save,
      });
    }

    const market = cat("Mercado");
    if (market / incomeCents > 0.15) {
      const save = Math.round(market * 0.1);
      tips.push({
        priority: 4,
        level: "warn",
        title: `Mercado: ${formatBRL(market)} (${formatPercent(market / incomeCents)} da renda)`,
        detail:
          "Acima de ~15% da renda costuma ter desperdício (se a casa tem mais pessoas, é normal ser maior). " +
          `Lista fechada, atacarejo para itens de estoque, marca própria e não ir com fome: 10% a menos = ${savingText(save)}.`,
        monthlySavingCents: save,
      });
    }

    const transport = cat("Transporte");
    const rides = sumBy(inCat("Transporte").filter((t) => RIDE_RE.test(stripAccents(t.description))), (t) => t.amount_cents);
    if (rides / incomeCents > 0.05) {
      const save = Math.round(rides * 0.3);
      tips.push({
        priority: 4,
        level: "warn",
        title: `Corridas por app: ${formatBRL(rides)} (${formatPercent(rides / incomeCents)} da renda)`,
        detail: `Trocar parte dos trajetos fixos por ônibus, carona ou corrida compartilhada (30% a menos) economiza ${savingText(save)}.`,
        monthlySavingCents: save,
      });
    } else if (transport / incomeCents > 0.15) {
      tips.push({
        priority: 4,
        level: "warn",
        title: `Transporte: ${formatBRL(transport)} (${formatPercent(transport / incomeCents)} da renda)`,
        detail:
          "Acima de 15% da renda pesa. Se tem carro, calcule o custo real (combustível + seguro + IPVA + manutenção + depreciação) e compare com app/ônibus; cote o seguro todo ano.",
      });
    }
  }

  // 5) Variações vs. mês anterior
  if (previousMonthTxs.length > 0) {
    const prev = new Map<string, number>();
    for (const t of previousMonthTxs.filter(isSpending)) {
      prev.set(t.category, (prev.get(t.category) ?? 0) + t.amount_cents);
    }
    for (const { category, cents } of byCategory) {
      const before = prev.get(category) ?? 0;
      if (before >= 5000 && cents > before * 1.3 && cents - before >= 10000) {
        tips.push({
          priority: 5,
          level: "warn",
          title: `${category} subiu ${Math.round((cents / before - 1) * 100)}% vs. mês passado`,
          detail: `${formatBRL(before)} → ${formatBRL(cents)} (+${formatBRL(cents - before)}). Vale olhar o que mudou.`,
        });
      }
    }
  }

  // 6) Investir o que sobra
  if (balanceCents > 0) {
    const tenYears = futureValue(balanceCents, REAL_MONTHLY_RATE, 120);
    const reserveDone = options.emergencyFundCents !== undefined && options.emergencyFundCents >= emergencyFundTargetCents;
    tips.push({
      priority: 6,
      level: "good",
      title: `Sobrou ${formatBRL(balanceCents)} este mês${investedCents > 0 ? ` (${formatBRL(investedCents)} já aportados)` : ""}`,
      detail:
        `Investindo isso todo mês, em 10 anos seriam ~${formatBRL(tenYears)} em valores de hoje (juro real líquido de ~5% a.a.). ` +
        (reserveDone
          ? "Reserva completa: direcione para objetivos de longo prazo (títulos atrelados ao IPCA, previdência de taxa baixa, ações/ETFs diversificados conforme seu perfil)."
          : `Ordem: dívidas caras zeradas → reserva de ${formatBRL(emergencyFundTargetCents)} → investimentos de longo prazo.`),
    });
  }

  /* ------------------------------ Ordenação ------------------------------ */

  // Escada financeira primeiro; dentro do mesmo degrau, maior economia primeiro.
  const ordered = tips
    .map((t, i) => ({ t, i }))
    .sort(
      (a, b) =>
        (a.t.priority ?? 9) - (b.t.priority ?? 9) ||
        (b.t.monthlySavingCents ?? 0) - (a.t.monthlySavingCents ?? 0) ||
        a.i - b.i,
    )
    .map(({ t }) => t);

  const totalPotential = sumBy(ordered, (t) => t.monthlySavingCents ?? 0);
  if (totalPotential > 0) {
    const summary: Tip = {
      priority: 0,
      level: "warn",
      title: `Potencial de economia: ${formatBRL(totalPotential)}/mês`,
      detail: `Somando as sugestões abaixo: ${savingText(totalPotential)}.`,
    };
    // Resumo logo após os alertas de "parar de sangrar" (degrau 1).
    const firstAfterUrgent = ordered.findIndex((t) => (t.priority ?? 9) > 1);
    ordered.splice(firstAfterUrgent === -1 ? ordered.length : firstAfterUrgent, 0, summary);
  }

  return {
    incomeCents,
    incomeSource,
    salaryReceivedCents,
    otherInflowCents,
    expenseCents,
    balanceCents,
    savingsRate,
    investedCents,
    emergencyFundTargetCents,
    byCategory,
    topMerchants,
    indicators,
    tips: ordered,
  };
}
