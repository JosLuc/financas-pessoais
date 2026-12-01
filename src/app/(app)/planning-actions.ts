"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/supabase/server";
import { CATEGORIES } from "@/lib/categorize";
import { formatBRL, parseBRLToCents } from "@/lib/money";
import { todayInAppTimezone } from "@/lib/planner";

/**
 * Planejamento: contas fixas, metas e limites por categoria.
 * Toda escrita usa o client do usuário: RLS (user_id = auth.uid()) é a garantia contra BOLA; o user_id
 * tem default auth.uid() e a FK composta de recurring_payments impede marcar conta de outro usuário.
 */

export type PlanState = { ok?: string; error?: string };

/** Teto de sanidade para valores (R$ 100 milhões). */
const MAX_CENTS = 10_000_000_000;

const isoDate = z.iso.date("Data inválida");
const category = z.enum(CATEGORIES, { error: "Categoria inválida" });
const uuid = z.uuid("Registro inválido");
/** "YYYY-MM" → "YYYY-MM-01" (coluna month é sempre o primeiro dia). */
const monthParam = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido")
  .transform((m) => `${m}-01`);

function refresh() {
  revalidatePath("/", "layout");
}

/** Lê um campo de texto do FormData (ausente → ""). */
const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

/** Valor em reais digitado ("1.234,56") → centavos; null se vazio/inválido/fora do limite. */
function money(input: string, { allowZero = false, allowNegative = false } = {}): number | null {
  const cents = parseBRLToCents(input);
  if (cents == null) return null;
  if (!allowNegative && cents < 0) return null;
  if (!allowZero && cents === 0) return null;
  if (Math.abs(cents) > MAX_CENTS) return null;
  return cents;
}

/* =============================== Contas fixas =============================== */

const recurringSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome (ex.: Aluguel)").max(80, "Nome muito longo"),
  category,
  due_day: z.coerce.number({ error: "Dia de vencimento inválido" }).int("Dia de vencimento inválido").min(1, "Dia de vencimento inválido").max(31, "Dia de vencimento inválido"),
  match_hint: z
    .string()
    .trim()
    .max(60, "Texto do extrato muito longo (máx. 60)")
    .transform((s) => (s ? s : null)),
});

function parseRecurring(fd: FormData) {
  const parsed = recurringSchema.safeParse({
    name: field(fd, "name"),
    category: field(fd, "category"),
    due_day: field(fd, "due_day"),
    match_hint: field(fd, "match_hint"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message } as const;
  const amount_cents = money(field(fd, "amount"));
  if (!amount_cents) return { error: "Valor inválido" } as const;
  const extras = parseRecurringExtras(fd);
  if ("error" in extras) return { error: extras.error } as const;
  return { data: { ...parsed.data, amount_cents, ...extras.data } } as const;
}

const monthYm = /^\d{4}-(0[1-9]|1[0-2])$/;
const isFlag = (v: string) => v === "on" || v === "1" || v === "true";

/**
 * Campos opcionais de repetição. Só entram no patch se vierem no FormData (formulários antigos
 * não apagam o que já está gravado):
 *  - auto_create ("1"/"0"): cria o lançamento sozinho no vencimento;
 *  - on_card ("1"/"0"): cobrado no cartão (nunca cria lançamento);
 *  - start_month / end_month ("YYYY-MM"; end vazio = até cancelar);
 *  - installments_total (1–360; vazio = sem parcelas).
 */
function parseRecurringExtras(fd: FormData) {
  const out: Record<string, unknown> = {};
  if (fd.has("auto_create")) out.auto_create = isFlag(field(fd, "auto_create"));
  if (fd.has("on_card")) out.on_card = isFlag(field(fd, "on_card"));
  if (fd.has("start_month")) {
    const s = field(fd, "start_month").trim();
    if (s) {
      if (!monthYm.test(s)) return { error: "Mês inicial inválido" } as const;
      out.start_month = `${s}-01`;
    }
  }
  if (fd.has("end_month")) {
    const s = field(fd, "end_month").trim();
    if (s && !monthYm.test(s)) return { error: "Mês final inválido" } as const;
    out.end_month = s ? `${s}-01` : null;
  }
  if (fd.has("installments_total")) {
    const s = field(fd, "installments_total").trim();
    const n = Number(s);
    if (s && (!Number.isInteger(n) || n < 1 || n > 360)) return { error: "Número de parcelas inválido (1 a 360)" } as const;
    out.installments_total = s ? n : null;
  }
  if (typeof out.start_month === "string" && typeof out.end_month === "string" && out.end_month < out.start_month) {
    return { error: "O mês final precisa ser igual ou depois do inicial." } as const;
  }
  return { data: out } as const;
}

/**
 * FormData: name, amount ("1.234,56"), category (CATEGORIES), due_day (1–31), match_hint?,
 * auto_create? (padrão aqui: NÃO cria lançamento — conta fixa só para planejar/casar), on_card?,
 * start_month?, end_month?, installments_total?
 */
export async function addRecurringExpense(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const r = parseRecurring(formData);
  if ("error" in r) return { error: r.error };
  const row = { auto_create: false, start_month: `${todayInAppTimezone().slice(0, 7)}-01`, ...r.data };
  const { error } = await supabase.from("recurring_expenses").insert(row);
  if (error) return { error: "Não foi possível salvar a conta fixa." };
  refresh();
  return { ok: `Conta fixa "${r.data.name}" salva.` };
}

/** FormData: id + os mesmos campos de addRecurringExpense; active? ("true"/"false", opcional). */
export async function updateRecurringExpense(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta fixa inválida" };
  const r = parseRecurring(formData);
  if ("error" in r) return { error: r.error };
  const activeRaw = field(formData, "active");
  const patch: Record<string, unknown> = { ...r.data };
  if (activeRaw === "true" || activeRaw === "false") patch.active = activeRaw === "true";

  const { data, error } = await supabase.from("recurring_expenses").update(patch).eq("id", id.data).select("id");
  if (error) return { error: "Não foi possível atualizar a conta fixa." };
  if (!data?.length) return { error: "Conta fixa não encontrada." };
  refresh();
  return { ok: "Conta fixa atualizada." };
}

const suggestionSchema = z.object({
  merchant: z.string().trim().min(1, "Comerciante inválido").max(60, "Nome muito longo"),
  match_hint: z.string().trim().max(60, "Texto do extrato muito longo (máx. 60)"),
  day: z.coerce.number({ error: "Dia inválido" }).int("Dia inválido").min(1, "Dia inválido").max(31, "Dia inválido"),
  category,
});

const titleCase = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

/**
 * Aceita uma sugestão de conta fixa (MonthPlanData.recurringSuggestions). FormData: merchant, amount
 * ("1.234,56") ou amount_cents (inteiro), day (1–31), category, on_card ("1"/"0"), match_hint? (padrão =
 * merchant). Sempre auto_create = false: a sugestão vem de débitos do banco/cartão, que continuam chegando
 * sozinhos — a conta fixa só planeja e casa com eles (nunca gera lançamento estimado).
 */
export async function acceptRecurringSuggestion(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const parsed = suggestionSchema.safeParse({
    merchant: field(formData, "merchant"),
    match_hint: field(formData, "match_hint") || field(formData, "merchant"),
    day: field(formData, "day"),
    category: field(formData, "category"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const rawCents = field(formData, "amount_cents").trim();
  const cents = rawCents ? (/^\d{1,12}$/.test(rawCents) ? Number(rawCents) : null) : money(field(formData, "amount"));
  if (!cents || cents <= 0 || cents > MAX_CENTS) return { error: "Valor inválido" };

  const hint = parsed.data.match_hint.toLowerCase();
  // Idempotente: não duplica se a sugestão já foi aceita (duplo clique / outra aba).
  const { data: dup } = await supabase
    .from("recurring_expenses")
    .select("id")
    .eq("active", true)
    .eq("match_hint", hint)
    .limit(1);
  if (dup?.length) return { ok: "Essa conta fixa já está cadastrada." };

  const name = titleCase(parsed.data.merchant).slice(0, 80);
  const { error } = await supabase.from("recurring_expenses").insert({
    name,
    amount_cents: cents,
    category: parsed.data.category,
    due_day: parsed.data.day,
    match_hint: hint,
    on_card: isFlag(field(formData, "on_card")),
    auto_create: false,
    start_month: `${todayInAppTimezone().slice(0, 7)}-01`,
  });
  if (error) return { error: "Não foi possível salvar a conta fixa." };
  refresh();
  return { ok: `Conta fixa "${name}" criada (${formatBRL(cents)}, dia ${parsed.data.day}).` };
}

/**
 * Encerra uma conta recorrente/parcelada: FormData id, month? ("YYYY-MM", último mês que ainda vale;
 * padrão = mês passado, ou seja, não vale mais a partir deste mês). Lançamentos já criados ficam.
 */
export async function endRecurring(formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const raw = field(formData, "month").trim();
  if (raw && !monthYm.test(raw)) return { error: "Mês inválido" };
  const current = todayInAppTimezone().slice(0, 7);
  const [y, m] = current.split("-").map(Number);
  const lastMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const endYm = raw || lastMonth;

  const { data: rec, error: readErr } = await supabase.from("recurring_expenses").select("start_month").eq("id", id.data).maybeSingle();
  if (readErr) return { error: "Não foi possível ler a conta." };
  if (!rec) return { error: "Conta não encontrada." };
  const startYm = String(rec.start_month).slice(0, 7);
  // Encerrar antes de começar = desativar (o check start ≤ end não permite end < start).
  const patch = endYm < startYm ? { active: false } : { end_month: `${endYm}-01` };
  const { error } = await supabase.from("recurring_expenses").update(patch).eq("id", id.data);
  if (error) return { error: "Não foi possível encerrar." };
  refresh();
  return { ok: endYm < startYm ? "Conta encerrada." : `Conta encerrada: último mês ${endYm.split("-").reverse().join("/")}.` };
}

/** FormData: id. Apaga também os pagamentos marcados (ON DELETE CASCADE). */
export async function deleteRecurringExpense(formData: FormData): Promise<void> {
  const { supabase } = await requireUser();
  const id = uuid.parse(formData.get("id"));
  await supabase.from("recurring_expenses").delete().eq("id", id);
  refresh();
}

/**
 * FormData: recurring_id, month ("YYYY-MM"). Marca como paga manualmente (idempotente). Se o mês tinha
 * sido desmarcado (dismissed), volta a valer; o vínculo com transação existente, se houver, é mantido.
 */
export async function markRecurringPaid(formData: FormData): Promise<void> {
  const { supabase } = await requireUser();
  const recurringId = uuid.parse(formData.get("recurring_id"));
  const month = monthParam.parse(formData.get("month"));
  // Upsert com merge: só a coluna dismissed é atualizada numa linha existente.
  const { error } = await supabase
    .from("recurring_payments")
    .upsert({ recurring_id: recurringId, month, dismissed: false }, { onConflict: "recurring_id,month" });
  if (error) throw new Error("Não foi possível marcar como paga.");
  refresh();
}

/**
 * FormData: recurring_id, month ("YYYY-MM"). Desmarca o pagamento do mês e faz isso "grudar":
 *  - a linha do mês fica com transaction_id = null e dismissed = true, então o casamento automático e a
 *    geração do lançamento recorrente (que rodam no after() logo em seguida) pulam esse mês;
 *  - se o lançamento vinculado foi GERADO pela conta (source 'recurring'), ele é apagado (senão a despesa
 *    continuaria contando); lançamento do banco/manual/nota continua lá, só sem vínculo.
 */
export async function unmarkRecurringPaid(formData: FormData): Promise<void> {
  const { supabase } = await requireUser();
  const recurringId = uuid.parse(formData.get("recurring_id"));
  const month = monthParam.parse(formData.get("month"));
  const { data: current, error: readErr } = await supabase
    .from("recurring_payments")
    .select("transaction_id")
    .eq("recurring_id", recurringId)
    .eq("month", month)
    .maybeSingle();
  if (readErr) throw new Error("Não foi possível desmarcar.");

  // 1) Dispensa o mês (desvincula). A FK composta + RLS impedem mexer em conta de outro usuário.
  const { error } = await supabase
    .from("recurring_payments")
    .upsert(
      { recurring_id: recurringId, month, transaction_id: null, dismissed: true },
      { onConflict: "recurring_id,month" },
    );
  if (error) throw new Error("Não foi possível desmarcar.");

  // 2) Remove o lançamento gerado pela conta (só se for mesmo um recorrente; RLS garante o usuário).
  const txId = current?.transaction_id as string | null | undefined;
  if (txId) {
    const { error: delErr } = await supabase.from("transactions").delete().eq("id", txId).eq("source", "recurring");
    if (delErr) console.error("[recurring] falha ao remover lançamento ao desmarcar", { code: delErr.code });
  }
  refresh();
}

/* =============================== Metas =============================== */

const goalSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome à meta (ex.: Reserva de emergência)").max(80, "Nome muito longo"),
  target_date: isoDate,
});

/** FormData: name, target ("5.000"), target_date (YYYY-MM-DD, hoje ou futuro), saved? ("0"). */
export async function addGoal(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const parsed = goalSchema.safeParse({ name: field(formData, "name"), target_date: field(formData, "target_date") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (parsed.data.target_date < todayInAppTimezone()) return { error: "A data da meta precisa ser hoje ou no futuro." };
  const target_cents = money(field(formData, "target"));
  if (!target_cents) return { error: "Valor da meta inválido" };
  const savedRaw = field(formData, "saved").trim();
  const saved_cents = savedRaw ? money(savedRaw, { allowZero: true }) : 0;
  if (saved_cents == null) return { error: "Valor já guardado inválido" };

  const { error } = await supabase.from("goals").insert({ ...parsed.data, target_cents, saved_cents });
  if (error) return { error: "Não foi possível salvar a meta." };
  refresh();
  return { ok: `Meta "${parsed.data.name}" criada.` };
}

/**
 * FormData: id e UM destes:
 *  - saved: novo total guardado (substitui), ex.: "1.500";
 *  - add: valor a somar ao guardado (negativo para retirar), ex.: "200" ou "-50".
 * O resultado nunca fica negativo.
 */
export async function updateGoalSaved(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Meta inválida" };
  const savedRaw = field(formData, "saved").trim();
  const addRaw = field(formData, "add").trim();
  if (!savedRaw && !addRaw) return { error: "Informe o valor" };

  const { data: goal, error: readErr } = await supabase.from("goals").select("saved_cents").eq("id", id.data).maybeSingle();
  if (readErr) return { error: "Não foi possível ler a meta." };
  if (!goal) return { error: "Meta não encontrada." };
  const current = Number(goal.saved_cents);

  let next: number;
  if (savedRaw) {
    const v = money(savedRaw, { allowZero: true });
    if (v == null) return { error: "Valor inválido" };
    next = v;
  } else {
    const delta = money(addRaw, { allowNegative: true });
    if (delta == null) return { error: "Valor inválido" };
    next = current + delta;
    if (next < 0) return { error: `Não dá para retirar mais do que o guardado (${formatBRL(current)}).` };
  }
  if (next > MAX_CENTS) return { error: "Valor inválido" };

  // Concorrência otimista: só grava se ninguém mudou o valor desde a leitura.
  const { data, error } = await supabase
    .from("goals")
    .update({ saved_cents: next })
    .eq("id", id.data)
    .eq("saved_cents", current)
    .select("id");
  if (error) return { error: "Não foi possível atualizar a meta." };
  if (!data?.length) return { error: "A meta mudou enquanto você editava. Tente de novo." };
  refresh();
  return { ok: `Guardado: ${formatBRL(next)}.` };
}

/** FormData: id. */
export async function deleteGoal(formData: FormData): Promise<void> {
  const { supabase } = await requireUser();
  const id = uuid.parse(formData.get("id"));
  await supabase.from("goals").delete().eq("id", id);
  refresh();
}

/* =============================== Limites por categoria =============================== */

/** FormData: category, limit ("800"). Vazio ou 0 remove o limite da categoria. */
export async function setCategoryBudget(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase, user } = await requireUser();
  const cat = category.safeParse(formData.get("category"));
  if (!cat.success) return { error: "Categoria inválida" };
  const raw = field(formData, "limit").trim();
  const limit = raw ? money(raw, { allowZero: true }) : 0;
  if (limit == null) return { error: "Valor inválido" };

  if (limit === 0) {
    const { error } = await supabase.from("category_budgets").delete().eq("category", cat.data);
    if (error) return { error: "Não foi possível remover o limite." };
    refresh();
    return { ok: `Limite de ${cat.data} removido.` };
  }
  const { error } = await supabase
    .from("category_budgets")
    .upsert(
      { user_id: user.id, category: cat.data, limit_cents: limit, updated_at: new Date().toISOString() },
      { onConflict: "user_id,category" },
    );
  if (error) return { error: "Não foi possível salvar o limite." };
  refresh();
  return { ok: `Limite de ${cat.data}: ${formatBRL(limit)} por mês.` };
}

const suggestedSchema = z
  .array(
    z.object({
      category,
      limitCents: z.number().int().min(0).max(MAX_CENTS),
    }),
  )
  .min(1, "Nenhum limite para aplicar")
  .max(CATEGORIES.length);

/**
 * FormData: budgets = JSON de `{ category, limitCents }[]` (ex.: plan.suggestedBudgets mapeado).
 * Grava todos de uma vez (upsert). Aqui 0 é um limite válido ("cortar tudo"), não remoção.
 */
export async function applySuggestedBudgets(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const { supabase, user } = await requireUser();
  let json: unknown;
  try {
    json = JSON.parse(field(formData, "budgets").slice(0, 20_000));
  } catch {
    return { error: "Dados inválidos" };
  }
  const parsed = suggestedSchema.safeParse(json);
  if (!parsed.success) return { error: parsed.error.issues[0].message };

  const byCategory = new Map(parsed.data.map((b) => [b.category, b.limitCents]));
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from("category_budgets").upsert(
    [...byCategory].map(([cat, limit]) => ({ user_id: user.id, category: cat, limit_cents: limit, updated_at: nowIso })),
    { onConflict: "user_id,category" },
  );
  if (error) return { error: "Não foi possível aplicar os limites." };
  refresh();
  return { ok: `${byCategory.size} limite${byCategory.size > 1 ? "s" : ""} aplicado${byCategory.size > 1 ? "s" : ""}.` };
}
