"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { linkLoanPaymentsSafe, restoreUnlinkedTxCategory } from "@/lib/loan-sync";
import {
  contiguousPaidCount,
  LOAN_KIND_LABEL,
  LOAN_KINDS,
  matchHintSchema,
  paidSet,
  parseMonthlyRatePercent,
  planUnmarkInstallment,
  resolveLoanDates,
  type LoanKind,
} from "@/lib/loans";
import { parseBRLToCents } from "@/lib/money";
import { todayInAppTimezone } from "@/lib/planner";
import { requireUser } from "@/lib/supabase/server";

/**
 * Empréstimos, carnês e financiamentos parcelados (fora das faturas dos cartões). Todas as escritas usam
 * o client do usuário: o RLS (user_id = auth.uid()) impede ler/alterar linhas de outro usuário (BOLA).
 */

export type LoansState = { ok?: string; error?: string };

/** Teto de sanidade para valores (R$ 100 milhões). */
const MAX_CENTS = 10_000_000_000;
const uuid = z.uuid("Registro inválido");
const isoDate = z.iso.date("Data inválida");

function refresh() {
  revalidatePath("/", "layout");
}

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

const optText = (max: number, msg: string) =>
  z
    .string()
    .trim()
    .max(max, msg)
    .transform((s) => (s ? s.replace(/\s+/g, " ") : null));

const loanSchema = z
  .object({
    name: z.string().trim().min(1, "Dê um nome ao empréstimo").max(80, "Nome muito longo"),
    kind: z.enum(LOAN_KINDS, { error: "Tipo inválido" }),
    institution: optText(80, "Nome da instituição muito longo"),
    match_hint: matchHintSchema,
    installments_total: z.coerce
      .number({ error: "Número de parcelas inválido" })
      .int("Número de parcelas inválido")
      .min(1, "Número de parcelas inválido (1 a 600)")
      .max(600, "Número de parcelas inválido (1 a 600)"),
    installments_paid: z.coerce
      .number({ error: "Parcelas pagas inválido" })
      .int("Parcelas pagas inválido")
      .min(0, "Parcelas pagas inválido"),
    first_due_date: z.union([z.literal(""), isoDate]),
    next_due_date: z.union([z.literal(""), isoDate]),
    due_day: z.union([
      z.literal(""),
      z.coerce.number({ error: "Dia de vencimento inválido" }).int("Dia de vencimento inválido").min(1, "Dia de vencimento de 1 a 31").max(31, "Dia de vencimento de 1 a 31"),
    ]),
    pay_account_id: z.union([z.literal(""), uuid]),
  })
  .refine((d) => d.installments_paid <= d.installments_total, { error: "Parcelas pagas maior que o total." });

/** Valor em R$ → centavos; vazio → null; inválido → undefined. */
function money(raw: string, allowZero = false): number | null | undefined {
  if (!raw.trim()) return null;
  const c = parseBRLToCents(raw.trim());
  if (c == null || c < 0 || (!allowZero && c === 0) || c > MAX_CENTS) return undefined;
  return c;
}

type LoanFields = {
  name: string;
  kind: LoanKind;
  institution: string | null;
  match_hint: string | null;
  installment_cents: number;
  installments_total: number;
  installments_paid: number;
  first_due_date: string;
  due_day: number;
  contract_amount_cents: number | null;
  outstanding_cents: number | null;
  /** Parcelas pagas quando o saldo devedor foi informado (o saldo só vale nessa contagem). */
  outstanding_paid_count: number | null;
  monthly_rate: number | null;
  pay_account_id: string | null;
};

type Supabase = Awaited<ReturnType<typeof requireUser>>["supabase"];

/**
 * Valida o FormData do empréstimo (campos em LoanFields). `registeredNumbers`: parcelas já registradas em
 * loan_payments (edição), para gravar a contagem de pagas junto com o saldo devedor informado.
 */
async function parseLoan(
  supabase: Supabase,
  fd: FormData,
  registeredNumbers: readonly number[] = [],
): Promise<{ data: LoanFields } | { error: string }> {
  const parsed = loanSchema.safeParse({
    name: field(fd, "name"),
    kind: field(fd, "kind") || "emprestimo",
    institution: field(fd, "institution"),
    match_hint: field(fd, "match_hint"),
    installments_total: field(fd, "installments_total"),
    installments_paid: field(fd, "installments_paid") || "0",
    first_due_date: field(fd, "first_due_date").trim(),
    next_due_date: field(fd, "next_due_date").trim(),
    due_day: field(fd, "due_day").trim(),
    pay_account_id: field(fd, "pay_account_id").trim(),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const d = parsed.data;

  const installment = money(field(fd, "installment"));
  if (installment == null) return { error: "Valor da parcela inválido" };
  const contract = money(field(fd, "contract_amount"));
  if (contract === undefined) return { error: "Valor contratado inválido" };
  const outstanding = money(field(fd, "outstanding"), true);
  if (outstanding === undefined) return { error: "Saldo devedor inválido" };
  const rate = parseMonthlyRatePercent(field(fd, "monthly_rate"));
  if (rate === undefined) return { error: "Juros ao mês inválidos (ex.: 1,99)" };

  const dates = resolveLoanDates({
    first_due_date: d.first_due_date || null,
    next_due_date: d.next_due_date || null,
    due_day: d.due_day === "" ? null : d.due_day,
    installments_paid: d.installments_paid,
  });
  if (!dates) return { error: "Informe o vencimento da 1ª parcela ou o da próxima." };

  let payAccount: string | null = null;
  if (d.pay_account_id) {
    // Sem FK no banco: confere que a conta é do usuário (o RLS esconde as dos outros) e é conta corrente.
    const { data: acc } = await supabase.from("bank_accounts").select("id, type").eq("id", d.pay_account_id).maybeSingle();
    if (!acc || acc.type !== "BANK") return { error: "Conta de pagamento inválida." };
    payAccount = acc.id as string;
  }

  return {
    data: {
      name: d.name,
      kind: d.kind,
      institution: d.institution,
      match_hint: d.match_hint,
      installment_cents: installment,
      installments_total: d.installments_total,
      installments_paid: d.installments_paid,
      first_due_date: dates.first_due_date,
      due_day: dates.due_day,
      contract_amount_cents: contract,
      outstanding_cents: outstanding,
      outstanding_paid_count:
        outstanding == null
          ? null
          : paidSet({
              installments_paid: d.installments_paid,
              installments_total: d.installments_total,
              paidNumbers: registeredNumbers,
            }).size,
      monthly_rate: rate,
      pay_account_id: payAccount,
    },
  };
}

/**
 * FormData: name, kind? ("emprestimo" | "carne" | "financiamento"; padrão emprestimo), institution?,
 * installment (R$ da parcela), installments_total (1–600), installments_paid? (padrão 0),
 * first_due_date (YYYY-MM-DD) OU next_due_date (YYYY-MM-DD, vencimento da próxima parcela) + due_day? (1–31),
 * contract_amount? (R$), outstanding? (R$ saldo devedor), monthly_rate? (% a.m., ex.: "1,99"),
 * match_hint? (texto do extrato, ex.: "CREDIARIO LOJA"), pay_account_id? (conta corrente; vazio = principal).
 */
export async function addLoan(_prev: LoansState, fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const r = await parseLoan(supabase, fd);
  if ("error" in r) return { error: r.error };
  const { error } = await supabase.from("loans").insert({ ...r.data, source: "manual" });
  if (error) return { error: "Não foi possível salvar o empréstimo." };
  const linked = await linkLoanPaymentsSafe(supabase);
  refresh();
  return {
    ok:
      `${LOAN_KIND_LABEL[r.data.kind]} "${r.data.name}" salvo.` +
      (linked ? ` ${linked} parcela${linked > 1 ? "s" : ""} encontrada${linked > 1 ? "s" : ""} no extrato.` : ""),
  };
}

/**
 * FormData: id + os mesmos campos de addLoan. Em empréstimo do Open Finance, trava (user_locked): a
 * sincronização não sobrescreve mais os dados.
 */
export async function updateLoan(_prev: LoansState, fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return { error: "Empréstimo inválido" };
  const { data: loan } = await supabase.from("loans").select("id, source").eq("id", id.data).maybeSingle();
  if (!loan) return { error: "Empréstimo não encontrado." };
  const { data: pays, error: paysErr } = await supabase.from("loan_payments").select("installment_number").eq("loan_id", loan.id);
  if (paysErr) return { error: "Não foi possível salvar o empréstimo." };
  const r = await parseLoan(
    supabase,
    fd,
    (pays ?? []).map((p) => Number(p.installment_number)),
  );
  if ("error" in r) return { error: r.error };
  const { data, error } = await supabase
    .from("loans")
    .update({
      ...r.data,
      ...(loan.source === "open_finance" ? { user_locked: true } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id.data)
    .select("id");
  if (error) return { error: "Não foi possível salvar o empréstimo." };
  if (!data?.length) return { error: "Empréstimo não encontrado." };
  await linkLoanPaymentsSafe(supabase);
  refresh();
  return {
    ok:
      loan.source === "open_finance"
        ? "Empréstimo atualizado. A sincronização não muda mais esses dados."
        : "Empréstimo atualizado.",
  };
}

const installmentSchema = z.object({
  loan_id: uuid,
  number: z.coerce.number({ error: "Parcela inválida" }).int("Parcela inválida").min(1, "Parcela inválida").max(600, "Parcela inválida"),
});

async function readLoanForInstallment(supabase: Supabase, fd: FormData) {
  const parsed = installmentSchema.safeParse({ loan_id: fd.get("loan_id"), number: fd.get("number") });
  if (!parsed.success) return { error: parsed.error.issues[0].message } as const;
  const { data: loan } = await supabase
    .from("loans")
    .select("id, source, installments_total, installments_paid")
    .eq("id", parsed.data.loan_id)
    .maybeSingle();
  if (!loan) return { error: "Empréstimo não encontrado." } as const;
  if (parsed.data.number > Number(loan.installments_total)) return { error: "Parcela inválida" } as const;
  return { loan, number: parsed.data.number } as const;
}

/** FormData: loan_id, number. Marca a parcela como paga à mão (sem lançamento vinculado). */
export async function markInstallmentPaid(fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const r = await readLoanForInstallment(supabase, fd);
  if ("error" in r) return { error: r.error };
  const { loan, number } = r;
  const { error } = await supabase
    .from("loan_payments")
    .insert({ loan_id: loan.id, installment_number: number, paid_on: todayInAppTimezone() });
  if (error && error.code !== "23505") return { error: "Não foi possível marcar a parcela." };

  const { data: pays } = await supabase.from("loan_payments").select("installment_number").eq("loan_id", loan.id);
  const k = contiguousPaidCount({
    installments_paid: Number(loan.installments_paid),
    installments_total: Number(loan.installments_total),
    paidNumbers: (pays ?? []).map((p) => Number(p.installment_number)),
  });
  if (k > Number(loan.installments_paid)) {
    await supabase.from("loans").update({ installments_paid: k, updated_at: new Date().toISOString() }).eq("id", loan.id);
  }
  refresh();
  return { ok: `Parcela ${number} marcada como paga.` };
}

/**
 * FormData: loan_id, number. Desfaz o pagamento SÓ desta parcela:
 *  - se ela estava na contagem de pagas (1..installments_paid), a contagem volta para number−1 e as
 *    seguintes (number+1..installments_paid) viram registros avulsos para continuarem pagas; em empréstimo
 *    do Open Finance, trava contra a sincronização;
 *  - se estava vinculada a um lançamento, o par (empréstimo, lançamento) fica rejeitado (o vínculo
 *    automático não o recria) e o lançamento volta à categoria das regras.
 */
export async function unmarkInstallmentPaid(fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const r = await readLoanForInstallment(supabase, fd);
  if ("error" in r) return { error: r.error };
  const { loan, number } = r;
  const fail = { error: "Não foi possível desmarcar a parcela." } as const;

  const { data: pays, error: paysErr } = await supabase
    .from("loan_payments")
    .select("installment_number, transaction_id")
    .eq("loan_id", loan.id);
  if (paysErr) return fail;
  const target = (pays ?? []).find((p) => Number(p.installment_number) === number) ?? null;
  const linkedTx = (target?.transaction_id as string | null | undefined) ?? null;
  const oldPaid = Number(loan.installments_paid);
  const plan = planUnmarkInstallment({
    installments_paid: oldPaid,
    number,
    paidNumbers: (pays ?? []).map((p) => Number(p.installment_number)),
  });

  // 1) Antes de baixar a contagem: as seguintes continuam pagas como registros avulsos.
  if (plan.preserve.length) {
    const { error } = await supabase.from("loan_payments").upsert(
      plan.preserve.map((n) => ({ loan_id: loan.id, installment_number: n, transaction_id: null, paid_on: null })),
      { onConflict: "loan_id,installment_number", ignoreDuplicates: true },
    );
    if (error) return fail;
  }
  // 2) Vínculo com lançamento desfeito: não volta no próximo casamento automático.
  if (linkedTx) {
    const { error } = await supabase.from("loan_payment_rejections").insert({ loan_id: loan.id, transaction_id: linkedTx });
    if (error && error.code !== "23505") return fail;
  }
  // 3) Apaga o registro da parcela.
  const { error } = await supabase.from("loan_payments").delete().eq("loan_id", loan.id).eq("installment_number", number);
  if (error) return fail;
  // 4) Contagem sequencial (só se a parcela estava nela). Trava otimista na contagem lida.
  if (plan.installments_paid !== oldPaid) {
    const { data: upd, error: upErr } = await supabase
      .from("loans")
      .update({
        installments_paid: plan.installments_paid,
        ...(loan.source === "open_finance" ? { user_locked: true } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", loan.id)
      .eq("installments_paid", oldPaid)
      .select("id");
    if (upErr) return fail;
    if (!upd?.length) {
      refresh();
      return { error: "O empréstimo mudou enquanto você desmarcava. Confira e tente de novo." };
    }
  }
  // 5) O lançamento deixa de ser parcela: volta à categoria das regras (se não travado).
  if (linkedTx) await restoreUnlinkedTxCategory(supabase, linkedTx);
  refresh();
  return { ok: `Parcela ${number} voltou a ficar em aberto.` };
}

/** FormData: id. Encerra (quitado/cancelado): sai do plano e do fluxo de caixa; o histórico fica. */
export async function endLoan(fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return { error: "Empréstimo inválido" };
  const { data, error } = await supabase
    .from("loans")
    .update({ active: false, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .select("id");
  if (error) return { error: "Não foi possível encerrar." };
  if (!data?.length) return { error: "Empréstimo não encontrado." };
  refresh();
  return { ok: "Empréstimo encerrado." };
}

/**
 * FormData: id. Apaga um empréstimo manual (e os vínculos das parcelas; os lançamentos ficam). Empréstimo
 * do Open Finance voltaria na próxima sincronização: é encerrado e travado em vez de apagado.
 */
export async function deleteLoan(fd: FormData): Promise<LoansState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return { error: "Empréstimo inválido" };
  const { data: loan } = await supabase.from("loans").select("id, source").eq("id", id.data).maybeSingle();
  if (!loan) return { error: "Empréstimo não encontrado." };
  if (loan.source === "open_finance") {
    const { error } = await supabase
      .from("loans")
      .update({ active: false, user_locked: true, updated_at: new Date().toISOString() })
      .eq("id", loan.id);
    if (error) return { error: "Não foi possível remover." };
    refresh();
    return { ok: "Empréstimo do Open Finance encerrado (não volta na sincronização)." };
  }
  const { error } = await supabase.from("loans").delete().eq("id", loan.id);
  if (error) return { error: "Não foi possível apagar." };
  refresh();
  return { ok: "Empréstimo apagado." };
}
