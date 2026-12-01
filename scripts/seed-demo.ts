/**
 * Popula uma conta de DEMONSTRAÇÃO com ~3 meses de dados fictícios, usando o cliente normal do Supabase
 * (chave publishable + login do usuário demo). Tudo passa pela RLS: o script só enxerga e grava as linhas
 * do próprio usuário. Não usa `service_role`.
 *
 * Pré-requisitos:
 *   1. Migrations aplicadas (supabase/migrations, em ordem).
 *   2. Um usuário demo criado em Supabase → Authentication → Users (e-mail confirmado).
 *
 * Uso:
 *   SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... DEMO_EMAIL=... DEMO_PASSWORD=... npx tsx scripts/seed-demo.ts
 *   npx tsx --env-file=.env.local scripts/seed-demo.ts            # lê NEXT_PUBLIC_SUPABASE_* do .env.local
 *   npx tsx --env-file=.env.local scripts/seed-demo.ts --reset    # APAGA os dados da conta demo antes
 *
 * Sem --reset, o script recusa rodar se a conta já tiver lançamentos (proteção contra semear uma conta real).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { categorize } from "../src/lib/categorize";

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const email = process.env.DEMO_EMAIL;
const password = process.env.DEMO_PASSWORD;
const reset = process.argv.includes("--reset");

/* ------------------------------ datas (calendário, sem fuso) ------------------------------ */

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(Math.min(d, new Date(Date.UTC(y, m, 0)).getUTCDate()))}`;
const todayStr = new Date().toISOString().slice(0, 10);
const [ty, tm] = todayStr.split("-").map(Number);
/** Meses (ano, mês 1-12) de `offset` meses atrás até o atual. */
function monthAt(offset: number): { y: number; m: number } {
  const total = ty * 12 + (tm - 1) - offset;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
}
const MONTHS = [2, 1, 0].map(monthAt);
const firstOfMonth = ({ y, m }: { y: number; m: number }) => ymd(y, m, 1);
const addMonthsDate = (offset: number, day: number) => {
  const { y, m } = monthAt(-offset);
  return ymd(y, m, day);
};

/* ------------------------------ aleatório determinístico ------------------------------ */

let seed = 20261201;
function rand(): number {
  // mulberry32
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => Math.round(min + rand() * (max - min));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];

/* ------------------------------ catálogo fictício ------------------------------ */

/** [descrição como viria no extrato, faixa de valor em centavos, vezes por mês] */
const CARD_SPENDING: Array<[readonly string[], number, number, number]> = [
  [["ZAFFARI", "GUANABARA SUPERMERCADOS", "OXXO", "ASSAI ATACADISTA"], 4_500, 32_000, 6],
  [["IFD*IFOOD", "RAPPI*RESTAURANTE"], 3_500, 9_000, 4],
  [["RESTAURANTE SABOR CASEIRO", "SPOLETO", "STARBUCKS", "PIZZARIA BELLA NAPOLI"], 2_500, 12_000, 4],
  [["UBER *TRIP", "99 APP", "POSTO SHELL"], 1_800, 22_000, 5],
  [["AMAZON MARKETPLACE", "MAGALU", "MERCADO LIVRE", "RENNER"], 6_000, 35_000, 2],
  [["DROGASIL", "DROGA RAIA"], 2_000, 9_000, 1],
  [["CINEMARK", "SYMPLA INGRESSOS"], 4_000, 15_000, 1],
  [["PETZ"], 8_000, 18_000, 1],
];
const SUBSCRIPTIONS: Array<[string, number, number]> = [
  ["NETFLIX.COM", 4_490, 12],
  ["DL*SPOTIFY", 2_190, 18],
  ["SMART FIT", 11_990, 7],
];

type Row = Record<string, unknown>;

async function must<T>(label: string, p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
}

async function wipe(db: SupabaseClient, userId: string) {
  // Ordem respeita as FKs. A RLS limita cada DELETE às linhas do usuário logado.
  const tables = [
    "loan_payment_rejections",
    "loan_payments",
    "loans",
    "recurring_payments",
    "recurring_expenses",
    "receipt_items",
    "receipts",
    "transactions",
    "goals",
    "category_budgets",
    "income_sources",
    "bank_accounts",
  ];
  for (const t of tables) await must(`limpar ${t}`, db.from(t).delete().eq("user_id", userId));
}

async function main() {
  if (!url || !key || !email || !password) {
    console.error("Defina SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, DEMO_EMAIL e DEMO_PASSWORD (ou use --env-file=.env.local).");
    process.exit(1);
  }
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: auth, error: authError } = await db.auth.signInWithPassword({ email, password });
  if (authError || !auth.user) {
    console.error(`Login falhou: ${authError?.message ?? "sem usuário"}`);
    process.exit(1);
  }
  const userId = auth.user.id;

  const { count } = await db.from("transactions").select("id", { count: "exact", head: true });
  if ((count ?? 0) > 0) {
    if (!reset) {
      console.error(`A conta já tem ${count} lançamentos. Rode com --reset para apagar os dados DESTA conta e semear de novo.`);
      process.exit(1);
    }
    console.log("--reset: apagando os dados da conta demo...");
  }
  if (reset) await wipe(db, userId);

  /* ---------- contas e cartões ---------- */
  const bankExt = `manual:${randomUUID()}`;
  const cardA = `manual:${randomUUID()}`;
  const cardB = `manual:${randomUUID()}`;
  await must(
    "contas",
    db.from("bank_accounts").insert([
      { external_id: bankExt, name: "Conta corrente", institution: "Banco Exemplo", type: "BANK", balance_cents: 325_000, source: "manual", is_primary: true },
      {
        external_id: cardA,
        name: "Cartão Azul",
        institution: "Banco Exemplo",
        type: "CREDIT",
        balance_cents: 0,
        credit_limit_cents: 800_000,
        source: "manual",
        closing_day: 28,
        due_day: 5,
        planned_pay_day: 5,
        cycle_locked: true,
      },
      {
        external_id: cardB,
        name: "Cartão Verde",
        institution: "Fintech Exemplo",
        type: "CREDIT",
        balance_cents: 0,
        credit_limit_cents: 400_000,
        source: "manual",
        closing_day: 12,
        due_day: 20,
        planned_pay_day: 20,
        cycle_locked: true,
      },
    ], { defaultToNull: false }),
  );

  /* ---------- renda ---------- */
  await must(
    "renda",
    db.from("income_sources").insert([
      { name: "Salário", amount_cents: 380_000, pay_day: 5, kind: "salario" },
      { name: "Freela de design", amount_cents: 60_000, pay_day: 20, kind: "extra" },
    ], { defaultToNull: false }),
  );

  /* ---------- contas fixas ---------- */
  const start = firstOfMonth(MONTHS[0]);
  await must(
    "contas fixas",
    db.from("recurring_expenses").insert([
      { name: "Aluguel", amount_cents: 140_000, category: "Moradia", due_day: 8, match_hint: "aluguel", auto_create: false, start_month: start },
      { name: "Energia", amount_cents: 17_800, category: "Moradia", due_day: 12, match_hint: "enel", auto_create: false, start_month: start },
      { name: "Internet", amount_cents: 9_990, category: "Moradia", due_day: 15, match_hint: "fibranet", auto_create: false, start_month: start },
      { name: "Academia", amount_cents: 11_990, category: "Assinaturas", due_day: 7, match_hint: "smart fit", on_card: true, auto_create: false, start_month: start },
    ], { defaultToNull: false }),
  );

  /* ---------- lançamentos (3 meses) ---------- */
  const txs: Row[] = [];
  const add = (occurred_on: string, description: string, amount_cents: number, extra: Row = {}) => {
    if (occurred_on > todayStr) return;
    txs.push({ occurred_on, description, amount_cents, kind: "expense", category: categorize(description), source: "manual", direction: "debit", ...extra });
  };
  for (const { y, m } of MONTHS) {
    add(ymd(y, m, 5), "SALARIO EMPRESA EXEMPLO LTDA", 380_000, { kind: "income", category: "Salário", direction: "credit", account_external_id: bankExt });
    add(ymd(y, m, 20), "PIX RECEBIDO CLIENTE FREELA", 60_000 + between(-5_000, 15_000), { kind: "income", category: "Outros", direction: "credit", account_external_id: bankExt });
    add(ymd(y, m, 8), "PAGAMENTO DE BOLETO ALUGUEL IMOBILIARIA X", 140_000, { account_external_id: bankExt });
    add(ymd(y, m, 12), "DEB AUT ENEL DISTRIBUICAO", between(15_500, 21_000), { account_external_id: bankExt });
    add(ymd(y, m, 15), "FIBRANET INTERNET", 9_990, { account_external_id: bankExt });
    add(ymd(y, m, 5), "PAGAMENTO FATURA CARTAO AZUL", between(150_000, 210_000), { kind: "transfer", category: "Transferências", account_external_id: bankExt });
    add(ymd(y, m, 20), "PAGAMENTO FATURA CARTAO VERDE", between(40_000, 80_000), { kind: "transfer", category: "Transferências", account_external_id: bankExt });
    add(ymd(y, m, 10), "APLICACAO CDB", 50_000, { kind: "transfer", category: "Investimentos", account_external_id: bankExt });

    for (const [desc, amount, day] of SUBSCRIPTIONS) add(ymd(y, m, day), desc, amount, { account_external_id: cardA });
    for (const [names, min, max, times] of CARD_SPENDING) {
      for (let i = 0; i < times; i++) {
        const card = rand() < 0.7 ? cardA : cardB;
        add(ymd(y, m, between(1, 28)), pick(names), between(min, max), { account_external_id: card });
      }
    }
  }
  for (let i = 0; i < txs.length; i += 200) await must("lançamentos", db.from("transactions").insert(txs.slice(i, i + 200), { defaultToNull: false }));

  /* ---------- empréstimo e carnê ---------- */
  await must(
    "empréstimos",
    db.from("loans").insert([
      {
        name: "Empréstimo pessoal",
        institution: "Banco Exemplo",
        kind: "emprestimo",
        source: "manual",
        contract_amount_cents: 450_000,
        installment_cents: 45_000,
        installments_total: 12,
        installments_paid: 4,
        first_due_date: addMonthsDate(-4, 15),
        due_day: 15,
        monthly_rate: 0.029,
        match_hint: "EMPRESTIMO PESSOAL",
        user_locked: true,
      },
      {
        name: "Carnê Lojas Aurora",
        institution: "Lojas Aurora",
        kind: "carne",
        source: "manual",
        installment_cents: 18_900,
        installments_total: 10,
        installments_paid: 2,
        first_due_date: addMonthsDate(-2, 10),
        due_day: 10,
        match_hint: "LOJAS AURORA",
        user_locked: true,
      },
    ], { defaultToNull: false }),
  );

  /* ---------- metas e orçamento ---------- */
  await must(
    "metas",
    db.from("goals").insert([
      { name: "Reserva de emergência", target_cents: 1_500_000, saved_cents: 420_000, target_date: addMonthsDate(18, 1) },
      { name: "Viagem de férias", target_cents: 600_000, saved_cents: 150_000, target_date: addMonthsDate(8, 1) },
    ], { defaultToNull: false }),
  );
  await must(
    "orçamento",
    db.from("category_budgets").upsert(
      [
        { category: "Mercado", limit_cents: 120_000 },
        { category: "Restaurantes", limit_cents: 40_000 },
        { category: "Delivery", limit_cents: 25_000 },
        { category: "Transporte", limit_cents: 30_000 },
        { category: "Compras", limit_cents: 50_000 },
      ].map((b) => ({ ...b, user_id: userId })),
      { onConflict: "user_id,category" },
    ),
  );
  await must(
    "configurações",
    db.from("user_settings").upsert({ user_id: userId, open_finance_enabled: false }, { onConflict: "user_id" }),
  );

  await db.auth.signOut();
  console.log(`Pronto: ${txs.length} lançamentos, 3 contas, 2 fontes de renda, 4 contas fixas, 2 parcelamentos, 2 metas.`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
