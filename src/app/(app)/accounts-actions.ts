"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { normalizeNickname } from "@/lib/accounts";
import { cleanOwnNames } from "@/lib/classify";
import { parseBRLToCents } from "@/lib/money";
import { isPluggyConfigured, verifyPluggyItem } from "@/lib/pluggy";
import { isValidItemId, PluggyError } from "@/lib/pluggy-api";
import { defaultPlannedPayDay } from "@/lib/card-cycle";
import { readIncomeSources, recategorizeImported, salaryPayDays } from "@/lib/sync";
import { requireUser } from "@/lib/supabase/server";

/**
 * Bancos e saldo: items do Meu Pluggy, conta principal, contas no saldo, contas manuais,
 * saldo editado e nomes do titular. Todas as escritas usam o client do usuário: o RLS
 * (user_id = auth.uid()) impede mexer em linhas de outro usuário (BOLA).
 */

export type AccountsState = { ok?: string; error?: string };

/** Teto de sanidade para valores (R$ 100 milhões). */
const MAX_CENTS = 10_000_000_000;
const uuid = z.uuid("Registro inválido");

function refresh() {
  revalidatePath("/", "layout");
}

const field = (fd: FormData, name: string) => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

/** Saldo digitado ("1.234,56", "-50") → centavos; aceita negativo (cheque especial) e zero. */
function balance(input: string): number | null {
  const cents = parseBRLToCents(input.trim());
  if (cents == null || Math.abs(cents) > MAX_CENTS) return null;
  return cents;
}

/* =============================== Items do Meu Pluggy =============================== */

/**
 * FormData: item_id (UUID do item no Meu Pluggy), label? (ex.: "Banco Exemplo").
 * Valida o item no Pluggy (GET /items/{id}) antes de salvar.
 */
export async function addPluggyItem(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const itemId = field(formData, "item_id").trim().toLowerCase();
  if (!isValidItemId(itemId)) return { error: "ID do item inválido: copie o UUID do item no Meu Pluggy (ex.: 1a2b3c4d-...)." };
  const label = field(formData, "label").replace(/\s+/g, " ").trim().slice(0, 80) || null;
  if (!isPluggyConfigured()) return { error: "Open Finance não configurado no servidor (PLUGGY_CLIENT_ID/SECRET)." };

  const { count } = await supabase.from("pluggy_items").select("id", { count: "exact", head: true });
  if ((count ?? 0) >= 5) return { error: "Limite de 5 conexões do Meu Pluggy gratuito atingido. Remova uma antes." };

  let info;
  try {
    info = await verifyPluggyItem(itemId);
  } catch (e) {
    if (e instanceof PluggyError && (e.status === 403 || e.status === 404 || e.status === 400)) {
      return {
        error:
          e.status === 404 || e.status === 400
            ? "O Pluggy não encontrou esse item. Confira o ID copiado do Meu Pluggy."
            : "Esse item não está autorizado para a aplicação. No Meu Pluggy, autorize a aplicação para essa conexão e tente de novo.",
      };
    }
    if (e instanceof PluggyError && e.status === 401) return { error: "Credenciais do Pluggy recusadas no servidor." };
    return { error: "Não consegui falar com o Pluggy agora. Tente de novo em instantes." };
  }

  const { error } = await supabase.from("pluggy_items").insert({
    item_id: itemId,
    label: label ?? info.institution,
    institution: info.institution,
    status: info.status,
    execution_status: info.executionStatus,
    last_updated_at: info.lastUpdatedAt,
    consent_expires_at: info.consentExpiresAt,
    last_error: info.error,
    checked_at: new Date().toISOString(),
  });
  if (error) {
    if (error.code === "23505") return { error: "Esse banco já está cadastrado." };
    return { error: "Não foi possível salvar o banco." };
  }
  refresh();
  return { ok: `${label ?? info.institution ?? "Banco"} conectado. Sincronize para trazer contas e transações.` };
}

/**
 * FormData: id (linha de pluggy_items). Para de sincronizar esse item; contas e transações já
 * importadas ficam.
 */
export async function removePluggyItem(formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Item inválido" };
  const { error } = await supabase.from("pluggy_items").delete().eq("id", id.data);
  if (error) return { error: "Não foi possível remover." };
  refresh();
  return { ok: "Banco removido. Os dados já importados continuam no app." };
}

/** FormData: enabled ("true"/"false"). Desliga/liga o Open Finance (sincronizações); dados ficam. */
export async function setOpenFinanceEnabled(formData: FormData): Promise<AccountsState> {
  const { supabase, user } = await requireUser();
  const raw = field(formData, "enabled");
  if (raw !== "true" && raw !== "false") return { error: "Valor inválido" };
  const { error } = await supabase
    .from("user_settings")
    .upsert(
      { user_id: user.id, open_finance_enabled: raw === "true", updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    );
  if (error) return { error: "Não foi possível salvar." };
  refresh();
  return { ok: raw === "true" ? "Open Finance ligado." : "Open Finance desligado. Os dados importados continuam no app." };
}

/* =============================== Contas =============================== */

/** FormData: id. Torna a conta principal (desmarca as outras). */
export async function setPrimaryAccount(formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const { data: acc } = await supabase.from("bank_accounts").select("id, type").eq("id", id.data).maybeSingle();
  if (!acc) return { error: "Conta não encontrada." };
  if (acc.type !== "BANK") return { error: "Só conta corrente/poupança pode ser a principal." };
  // Duas etapas (o índice único parcial impede duas principais): desmarca as outras, marca esta.
  const { error: e1 } = await supabase.from("bank_accounts").update({ is_primary: false }).eq("is_primary", true).neq("id", id.data);
  if (e1) return { error: "Não foi possível alterar a conta principal." };
  const { error: e2 } = await supabase.from("bank_accounts").update({ is_primary: true }).eq("id", id.data);
  if (e2) return { error: "Não foi possível alterar a conta principal." };
  refresh();
  return { ok: "Conta principal atualizada." };
}

/** FormData: id, include ("true"/"false"). Inclui/exclui a conta da soma do saldo (e da fatura). */
export async function setIncludeInBalance(formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  const raw = field(formData, "include");
  if (!id.success || (raw !== "true" && raw !== "false")) return { error: "Dados inválidos" };
  const { data, error } = await supabase
    .from("bank_accounts")
    .update({ include_in_balance: raw === "true" })
    .eq("id", id.data)
    .select("id");
  if (error) return { error: "Não foi possível salvar." };
  if (!data?.length) return { error: "Conta não encontrada." };
  refresh();
  return { ok: raw === "true" ? "Conta incluída no saldo." : "Conta fora do saldo." };
}

/**
 * FormData: id, nickname (vazio = voltar ao nome do banco). Apelido da conta/cartão (até 60 caracteres);
 * a sincronização nunca sobrescreve.
 */
export async function setAccountNickname(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const nickname = normalizeNickname(field(formData, "nickname"));
  if (nickname === undefined) return { error: "Apelido muito longo (até 60 caracteres)." };
  const { data, error } = await supabase
    .from("bank_accounts")
    .update({ nickname, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .select("id");
  if (error) return { error: "Não foi possível salvar o apelido." };
  if (!data?.length) return { error: "Conta não encontrada." };
  refresh();
  return { ok: nickname ? `Agora aparece como "${nickname}".` : "Voltando a usar o nome do banco." };
}

/**
 * FormData: basis ("primary" | "included"). Base do saldo do plano: só a conta principal (padrão) ou a soma
 * das contas marcadas "no saldo".
 */
export async function setBalanceBasis(formData: FormData): Promise<AccountsState> {
  const { supabase, user } = await requireUser();
  const basis = field(formData, "basis");
  if (basis !== "primary" && basis !== "included") return { error: "Valor inválido" };
  const { error } = await supabase
    .from("user_settings")
    .upsert({ user_id: user.id, balance_basis: basis, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return { error: "Não foi possível salvar." };
  refresh();
  return {
    ok: basis === "primary" ? "O plano usa o saldo da conta principal." : "O plano usa a soma das contas no saldo.",
  };
}

const manualSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome à conta").max(80, "Nome muito longo"),
  institution: z
    .string()
    .trim()
    .max(80, "Nome do banco muito longo")
    .transform((s) => s || null),
  type: z.enum(["BANK", "CREDIT"], { error: "Tipo inválido" }),
});

/**
 * FormData: name, institution?, type ("BANK" | "CREDIT"), balance ("1.234,56"; em CREDIT = fatura em aberto).
 * A 1ª conta BANK vira principal se nenhuma for.
 */
export async function addManualAccount(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const parsed = manualSchema.safeParse({
    name: field(formData, "name"),
    institution: field(formData, "institution"),
    type: field(formData, "type"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const cents = balance(field(formData, "balance") || "0");
  if (cents == null) return { error: "Saldo inválido" };

  const { count } = await supabase.from("bank_accounts").select("id", { count: "exact", head: true }).eq("is_primary", true);
  const { error } = await supabase.from("bank_accounts").insert({
    external_id: `manual:${randomUUID()}`,
    name: parsed.data.name,
    institution: parsed.data.institution,
    type: parsed.data.type,
    balance_cents: cents,
    source: "manual",
    is_primary: parsed.data.type === "BANK" && (count ?? 0) === 0,
  });
  if (error) return { error: "Não foi possível salvar a conta." };
  refresh();
  return { ok: `Conta "${parsed.data.name}" criada.` };
}

/** FormData: id, balance. Atualiza o saldo de uma conta MANUAL. */
export async function updateManualBalance(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const cents = balance(field(formData, "balance"));
  if (cents == null) return { error: "Saldo inválido" };
  const { data, error } = await supabase
    .from("bank_accounts")
    .update({ balance_cents: cents, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .eq("source", "manual")
    .select("id");
  if (error) return { error: "Não foi possível salvar." };
  if (!data?.length) return { error: "Conta manual não encontrada." };
  refresh();
  return { ok: "Saldo atualizado." };
}

/**
 * FormData: id, balance (vazio = voltar ao saldo do banco). Para conta do Open Finance: o valor
 * digitado vale até a próxima sincronização com dado mais novo do banco. Em conta manual, atualiza o saldo.
 */
export async function setBalanceOverride(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const raw = field(formData, "balance").trim();
  const cents = raw ? balance(raw) : null;
  if (raw && cents == null) return { error: "Saldo inválido" };

  const { data: acc } = await supabase.from("bank_accounts").select("id, source").eq("id", id.data).maybeSingle();
  if (!acc) return { error: "Conta não encontrada." };
  if (acc.source === "manual") {
    if (cents == null) return { error: "Informe o saldo." };
    return updateManualBalance(_prev, formData);
  }
  const { error } = await supabase
    .from("bank_accounts")
    .update(
      cents == null
        ? { balance_override_cents: null, override_at: null }
        : { balance_override_cents: cents, override_at: new Date().toISOString() },
    )
    .eq("id", id.data);
  if (error) return { error: "Não foi possível salvar." };
  refresh();
  return { ok: cents == null ? "Voltando a usar o saldo do banco." : "Saldo ajustado. Vale até o banco trazer um saldo mais novo." };
}

/** FormData: id. Apaga uma conta MANUAL (contas do Open Finance voltariam na próxima sincronização). */
export async function deleteManualAccount(formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Conta inválida" };
  const { data, error } = await supabase.from("bank_accounts").delete().eq("id", id.data).eq("source", "manual").select("id");
  if (error) return { error: "Não foi possível apagar." };
  if (!data?.length) return { error: "Só contas manuais podem ser apagadas." };
  refresh();
  return { ok: "Conta apagada." };
}

/* =============================== Nomes do titular =============================== */

/**
 * FormData: names (um por linha; como aparece no extrato, ex.: nome completo). Usado para marcar
 * Pix/TED entre contas próprias como transferência. Reclassifica os importados em seguida.
 */
export async function setOwnNames(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase, user } = await requireUser();
  const raw = field(formData, "names").slice(0, 2000);
  const names = cleanOwnNames(raw.split(/\r?\n/));
  const { error } = await supabase
    .from("user_settings")
    .upsert({ user_id: user.id, own_names: names, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) return { error: "Não foi possível salvar os nomes." };
  let changed = 0;
  try {
    changed = await recategorizeImported(supabase, names);
  } catch {
    console.error("[accounts] falha ao reclassificar após mudar nomes");
  }
  refresh();
  return {
    ok: `${names.length} nome${names.length === 1 ? "" : "s"} salvo${names.length === 1 ? "" : "s"}` +
      (changed ? `; ${changed} lançamento${changed > 1 ? "s" : ""} reclassificado${changed > 1 ? "s" : ""}.` : "."),
  };
}

/* =============================== Ciclo do cartão =============================== */

const dayField = (label: string) =>
  z.coerce
    .number({ error: `${label} inválido` })
    .int(`${label} inválido`)
    .min(1, `${label} precisa ser de 1 a 31`)
    .max(31, `${label} precisa ser de 1 a 31`);

const cycleSchema = z.object({
  closing_day: dayField("Dia do fechamento"),
  due_day: dayField("Dia do vencimento"),
});

/**
 * FormData: id (bank_accounts CREDIT), closing_day, due_day (1–31), planned_pay_day? (1–31; vazio = o dia
 * de salário que cai no vencimento ou antes, o mais perto). Trava o ciclo (cycle_locked): a sincronização
 * não sobrescreve mais fechamento/vencimento/dia de pagamento.
 */
export async function setCardCycle(_prev: AccountsState, formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Cartão inválido" };
  const parsed = cycleSchema.safeParse({ closing_day: field(formData, "closing_day"), due_day: field(formData, "due_day") });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const rawPay = field(formData, "planned_pay_day").trim();
  let planned: number | null = null;
  if (rawPay) {
    const p = dayField("Dia de pagamento").safeParse(rawPay);
    if (!p.success) return { error: p.error.issues[0].message };
    planned = p.data;
  }

  if (planned == null) planned = defaultPlannedPayDay(parsed.data.due_day, salaryPayDays(await readIncomeSources(supabase)));
  const { data, error } = await supabase
    .from("bank_accounts")
    .update({ ...parsed.data, planned_pay_day: planned, cycle_locked: true, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .eq("type", "CREDIT")
    .select("id");
  if (error) return { error: "Não foi possível salvar o ciclo do cartão." };
  if (!data?.length) return { error: "Cartão não encontrado." };
  refresh();
  return {
    ok:
      `Fecha dia ${parsed.data.closing_day}, vence dia ${parsed.data.due_day}` +
      (planned ? `, pagamento planejado no dia ${planned}.` : "."),
  };
}

/**
 * FormData: id. Volta ao ciclo automático: destrava e recalcula o dia de pagamento padrão pelo salário
 * (a próxima sincronização atualiza fechamento/vencimento pelo banco, em cartão do Open Finance).
 */
export async function clearCardCycle(formData: FormData): Promise<AccountsState> {
  const { supabase } = await requireUser();
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Cartão inválido" };
  const [{ data: acc }, sources] = await Promise.all([
    supabase.from("bank_accounts").select("due_day").eq("id", id.data).eq("type", "CREDIT").maybeSingle(),
    readIncomeSources(supabase),
  ]);
  if (!acc) return { error: "Cartão não encontrado." };
  const planned = defaultPlannedPayDay(acc.due_day == null ? null : Number(acc.due_day), salaryPayDays(sources));
  const { data, error } = await supabase
    .from("bank_accounts")
    .update({ cycle_locked: false, planned_pay_day: planned, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .eq("type", "CREDIT")
    .select("id");
  if (error) return { error: "Não foi possível salvar." };
  if (!data?.length) return { error: "Cartão não encontrado." };
  refresh();
  return { ok: "Ciclo do cartão volta a ser automático (atualiza na próxima sincronização)." };
}
