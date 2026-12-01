import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  contiguousPaidCount,
  LOAN_COLUMNS,
  loanDefFromRow,
  mapPluggyLoan,
  matchLoanPayments,
  MATCH_DAYS,
  recategorizeAfterUnlink,
  rejectionKey,
  type LoanDbRow,
  type PluggyLoanRow,
  type TxForLoanMatch,
} from "./loans";
import { todayInAppTimezone } from "./planner";
import { fetchAllRows } from "./supabase/paginate";

/**
 * I/O dos empréstimos: importação do produto Loans do Pluggy e vínculo das parcelas com os lançamentos.
 * Sempre o client do usuário (RLS: user_id = auth.uid()).
 */

type Db = SupabaseClient;

/** Quanto para trás procurar pagamentos de parcela no extrato. */
export const LOAN_MATCH_LOOKBACK_DAYS = 120;

/**
 * Grava os contratos do Open Finance em `loans` (source='open_finance', external_id = id do Pluggy).
 * Contrato que o usuário editou (user_locked) não é tocado. Nunca mexe em match_hint, pay_account_id, active
 * nem kind de linha existente (o usuário pode ter marcado como carnê). Devolve quantos foram gravados.
 */
export async function syncPluggyLoans(
  supabase: Db,
  userId: string,
  raw: ReadonlyArray<{ itemId: string; loan: unknown }>,
  institutionByItem: ReadonlyMap<string, string | null>,
): Promise<number> {
  const mapped = new Map<string, PluggyLoanRow>();
  for (const { itemId, loan } of raw) {
    const row = mapPluggyLoan(loan, institutionByItem.get(itemId.toLowerCase()) ?? null);
    if (row) mapped.set(row.external_id, row);
  }
  if (!mapped.size) return 0;

  const { data: existing, error: readErr } = await supabase
    .from("loans")
    .select("external_id, user_locked")
    .eq("source", "open_finance")
    .in("external_id", [...mapped.keys()]);
  if (readErr) {
    console.error("[loans] falha ao ler empréstimos", { code: readErr.code });
    return 0;
  }
  const prev = new Map((existing ?? []).map((r) => [r.external_id as string, !!r.user_locked]));
  const nowIso = new Date().toISOString();
  let saved = 0;

  const inserts = [...mapped.values()].filter((r) => !prev.has(r.external_id));
  if (inserts.length) {
    const { data, error } = await supabase
      .from("loans")
      .upsert(
        inserts.map((r) => ({ ...r, user_id: userId, source: "open_finance", updated_at: nowIso })),
        { onConflict: "user_id,source,external_id", ignoreDuplicates: true },
      )
      .select("id");
    if (error) console.error("[loans] falha ao inserir empréstimos", { code: error.code });
    saved += data?.length ?? 0;
  }

  for (const r of mapped.values()) {
    if (!prev.has(r.external_id) || prev.get(r.external_id)) continue; // novo (já inserido) ou travado
    // Sem `kind`/`name`: o usuário pode ter reclassificado/renomeado sem travar o resto.
    const { kind: _kind, name: _name, external_id, ...patch } = r;
    void _kind;
    void _name;
    const { data, error } = await supabase
      .from("loans")
      .update({ ...patch, updated_at: nowIso })
      .eq("source", "open_finance")
      .eq("external_id", external_id)
      .eq("user_locked", false) // travado entre a leitura e aqui: não sobrescreve
      .select("id");
    if (error) console.error("[loans] falha ao atualizar empréstimo", { code: error.code });
    saved += data?.length ?? 0;
  }
  return saved;
}

interface TxRow extends TxForLoanMatch {
  category: string | null;
  category_locked: boolean;
}

/**
 * Vincula lançamentos (qualquer origem) às parcelas dos empréstimos ativos (`matchLoanPayments`),
 * grava em loan_payments, atualiza installments_paid (prefixo contínuo de parcelas pagas) e categoriza
 * esses lançamentos como "Dívidas" (sem mexer nos travados). Idempotente. Devolve quantos vinculou.
 */
export async function linkLoanPayments(supabase: Db, today: string = todayInAppTimezone()): Promise<number> {
  const { data: loanRows, error: loansErr } = await supabase.from("loans").select(LOAN_COLUMNS).eq("active", true);
  if (loansErr) throw new Error("Falha ao ler empréstimos");
  if (!loanRows?.length) return 0;
  const loanIds = loanRows.map((l) => l.id as string);

  const from = new Date(Date.parse(`${today}T00:00:00Z`) - LOAN_MATCH_LOOKBACK_DAYS * 86_400_000).toISOString().slice(0, 10);
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + MATCH_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [payments, txs, cardsRes] = await Promise.all([
    fetchAllRows<{ loan_id: string; installment_number: number; transaction_id: string | null }>((a, b) =>
      supabase
        .from("loan_payments")
        .select("loan_id, installment_number, transaction_id")
        .in("loan_id", loanIds)
        .order("id")
        .range(a, b),
    ),
    fetchAllRows<TxRow>((a, b) =>
      supabase
        .from("transactions")
        .select("id, occurred_on, description, amount_cents, kind, account_external_id, category, category_locked")
        .eq("kind", "expense")
        .gte("occurred_on", from)
        .lte("occurred_on", until)
        .order("id")
        .range(a, b),
    ),
    supabase.from("bank_accounts").select("external_id").eq("type", "CREDIT"),
  ]);
  // Sem a lista de cartões, um lançamento de cartão poderia virar "parcela paga": melhor não vincular nada.
  if (cardsRes.error) throw new Error("Falha ao ler cartões");
  // Pares que o usuário desfez nunca voltam (sem a lista, não vincula para não ressuscitar um deles).
  const { data: rejectedRows, error: rejectedErr } = await supabase
    .from("loan_payment_rejections")
    .select("loan_id, transaction_id")
    .in("loan_id", loanIds);
  if (rejectedErr) throw new Error("Falha ao ler vínculos desfeitos");
  const { data: linkedRows, error: linkedErr } = await supabase
    .from("loan_payments")
    .select("transaction_id")
    .not("transaction_id", "is", null)
    .gte("paid_on", from);
  if (linkedErr) throw new Error("Falha ao ler pagamentos de empréstimos");

  const byLoan = new Map<string, number[]>();
  for (const p of payments) {
    const list = byLoan.get(p.loan_id) ?? [];
    list.push(Number(p.installment_number));
    byLoan.set(p.loan_id, list);
  }
  const loans = (loanRows as LoanDbRow[]).map((r) => loanDefFromRow(r, byLoan.get(r.id) ?? []));
  const matches = matchLoanPayments({
    loans,
    txs: txs.map((t) => ({ ...t, amount_cents: Number(t.amount_cents) })),
    today,
    creditAccountIds: new Set((cardsRes.data ?? []).map((c) => c.external_id as string)),
    linkedTxIds: new Set([
      ...payments.map((p) => p.transaction_id).filter((id): id is string => !!id),
      ...(linkedRows ?? []).map((r) => r.transaction_id as string),
    ]),
    rejectedPairs: new Set((rejectedRows ?? []).map((r) => rejectionKey(r.loan_id as string, r.transaction_id as string))),
  });
  // Um por vez: um conflito (parcela/lançamento já vinculado em corrida) não derruba os outros.
  const linked: typeof matches = [];
  for (const m of matches) {
    const { error } = await supabase.from("loan_payments").insert({
      loan_id: m.loan_id,
      installment_number: m.number,
      transaction_id: m.transaction_id,
      paid_on: m.paid_on,
    });
    if (!error) linked.push(m);
    else if (error.code !== "23505") console.error("[loans] falha ao vincular parcela", { code: error.code });
  }

  for (const loan of loans) {
    const added = linked.filter((m) => m.loan_id === loan.id).map((m) => m.number);
    if (!added.length) continue;
    const k = contiguousPaidCount({ ...loan, paidNumbers: [...(loan.paidNumbers ?? []), ...added] });
    if (k > loan.installments_paid) {
      const { error } = await supabase
        .from("loans")
        .update({ installments_paid: k, updated_at: new Date().toISOString() })
        .eq("id", loan.id)
        .lt("installments_paid", k);
      if (error) console.error("[loans] falha ao atualizar parcelas pagas", { code: error.code });
    }
  }

  const txById = new Map(txs.map((t) => [t.id, t]));
  // Inclui vínculos antigos: uma reclassificação pelas regras pode ter tirado o lançamento de "Dívidas".
  const allLinkedIds = new Set([
    ...payments.map((p) => p.transaction_id).filter((id): id is string => !!id),
    ...linked.map((m) => m.transaction_id),
  ]);
  const recat = [...allLinkedIds]
    .map((id) => txById.get(id))
    .filter((t): t is TxRow => !!t && !t.category_locked && t.category !== "Dívidas")
    .map((t) => t.id);
  if (recat.length) {
    const { error } = await supabase
      .from("transactions")
      .update({ category: "Dívidas" })
      .in("id", recat)
      .eq("category_locked", false);
    if (error) console.error("[loans] falha ao categorizar parcelas", { code: error.code });
  }
  return linked.length;
}

/** Igual a `linkLoanPayments`, mas nunca lança (para rodar depois de sync/importação/lançamento). */
export async function linkLoanPaymentsSafe(supabase: Db, today?: string): Promise<number> {
  try {
    return await linkLoanPayments(supabase, today);
  } catch {
    console.error("[loans] falha ao vincular parcelas de empréstimos");
    return 0;
  }
}

/**
 * Lançamento que deixou de ser parcela (o usuário desfez o vínculo): o vínculo o tinha posto em "Dívidas";
 * devolve a categoria pelas regras (só se não travado). Nunca lança: a categoria é secundária ao desvínculo.
 */
export async function restoreUnlinkedTxCategory(supabase: Db, transactionId: string): Promise<void> {
  try {
    const { data: tx, error } = await supabase
      .from("transactions")
      .select("id, description, kind, category, direction, account_external_id, category_locked, occurred_on, amount_cents")
      .eq("id", transactionId)
      .maybeSingle();
    if (error || !tx) return;
    const [settingsRes, accRes] = await Promise.all([
      supabase.from("user_settings").select("own_names").maybeSingle(),
      tx.account_external_id
        ? supabase.from("bank_accounts").select("type").eq("external_id", tx.account_external_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    const ownNames = Array.isArray(settingsRes.data?.own_names) ? (settingsRes.data.own_names as string[]) : [];
    const accType = (accRes.data?.type as "BANK" | "CREDIT" | "OTHER" | undefined) ?? null;
    const upd = recategorizeAfterUnlink(
      {
        id: tx.id as string,
        description: (tx.description as string) ?? "",
        kind: tx.kind,
        category: (tx.category as string) ?? "",
        direction: tx.direction === "credit" || tx.direction === "debit" ? tx.direction : null,
        account_external_id: (tx.account_external_id as string | null) ?? null,
        category_locked: !!tx.category_locked,
        occurred_on: (tx.occurred_on as string | null) ?? null,
        amount_cents: tx.amount_cents == null ? null : Number(tx.amount_cents),
      },
      ownNames,
      accType,
    );
    if (!upd) return;
    const { error: upErr } = await supabase
      .from("transactions")
      .update({ kind: upd.kind, category: upd.category, direction: upd.direction })
      .eq("id", upd.id)
      .eq("category_locked", false)
      .eq("category", "Dívidas");
    if (upErr) console.error("[loans] falha ao recategorizar lançamento desvinculado", { code: upErr.code });
  } catch {
    console.error("[loans] falha ao recategorizar lançamento desvinculado");
  }
}
