/**
 * Contas (bank_accounts) e saúde dos items Open Finance: regras puras, sem I/O.
 */

export type AccountType = "BANK" | "CREDIT" | "OTHER";

export interface AccountLike {
  id: string;
  type: AccountType;
  /** Valor sincronizado (OF) ou digitado (manual). BANK: saldo; CREDIT: fatura em aberto (positivo = devido). */
  balance_cents: number;
  balance_override_cents?: number | null;
  is_primary?: boolean;
  include_in_balance?: boolean;
  source?: "open_finance" | "manual";
  name?: string;
}

/** Saldo que vale: o override do usuário (se houver) no lugar do sincronizado. */
export function effectiveBalance(a: Pick<AccountLike, "balance_cents" | "balance_override_cents">): number {
  return a.balance_override_cents ?? a.balance_cents;
}

export interface BalanceSummary {
  /** Soma dos saldos efetivos das contas BANK marcadas "no saldo"; undefined se não houver nenhuma. */
  bankBalanceCents: number | undefined;
  /** Soma das faturas (CREDIT "no saldo"); fatura negativa (crédito a favor) não abate as outras. */
  creditCardOpenCents: number | undefined;
}

export function summarizeBalances(accounts: readonly AccountLike[]): BalanceSummary {
  const included = accounts.filter((a) => a.include_in_balance !== false);
  const bank = included.filter((a) => a.type === "BANK");
  const credit = included.filter((a) => a.type === "CREDIT");
  return {
    bankBalanceCents: bank.length ? bank.reduce((s, a) => s + effectiveBalance(a), 0) : undefined,
    creditCardOpenCents: credit.length ? credit.reduce((s, a) => s + Math.max(0, effectiveBalance(a)), 0) : undefined,
  };
}

/**
 * O override de saldo deve ser limpo nesta sincronização?
 * - Sabendo quando o Pluggy atualizou o item: limpa se a atualização é posterior ao override.
 * - Sem essa data: limpa só se o saldo sincronizado mudou (sinal de dado novo do banco).
 */
export function shouldClearOverride(input: {
  overrideAt: string | null;
  itemUpdatedAt: string | null;
  previousSyncedCents: number;
  newSyncedCents: number;
}): boolean {
  if (!input.overrideAt) return false;
  if (input.itemUpdatedAt) return Date.parse(input.itemUpdatedAt) > Date.parse(input.overrideAt);
  return input.previousSyncedCents !== input.newSyncedCents;
}

/** Conta a marcar como principal quando nenhuma é: a primeira BANK (por nome, depois id). */
export function pickAutoPrimary(accounts: readonly AccountLike[]): string | null {
  if (accounts.some((a) => a.is_primary)) return null;
  const banks = accounts
    .filter((a) => a.type === "BANK")
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id));
  return banks[0]?.id ?? null;
}

/* ------------------------------ Saúde do Open Finance ------------------------------ */

/** Meu Pluggy gratuito: até 5 conexões. */
export const PLUGGY_CONNECTIONS_LIMIT = 5;
/** Sem atualização há mais que isso → dados desatualizados (o Meu Pluggy atualiza a cada ~24 h). */
export const STALE_AFTER_MS = 48 * 3_600_000;

export interface ItemHealthRow {
  id: string;
  item_id: string;
  label: string | null;
  institution: string | null;
  status: string | null;
  execution_status: string | null;
  last_updated_at: string | null;
  consent_expires_at: string | null;
  last_error: string | null;
  checked_at: string | null;
}

export interface DataHealth {
  items: ItemHealthRow[];
  /** Nenhum item atualizado nas últimas 48 h (false se não há items). */
  stale: boolean;
  /** Mensagens curtas para um banner. */
  errors: string[];
  connectionsUsed: number;
  connectionsLimit: number;
}

const OK_STATUS = new Set(["UPDATED", "UPDATING"]);

export function computeDataHealth(items: readonly ItemHealthRow[], now: Date = new Date()): DataHealth {
  const errors: string[] = [];
  const nowMs = now.getTime();
  for (const it of items) {
    const name = it.label || it.institution || "Banco";
    if (it.last_error) errors.push(`${name}: ${it.last_error}`);
    else if (it.status && !OK_STATUS.has(it.status)) errors.push(`${name}: conexão com status ${it.status}.`);
    if (it.consent_expires_at) {
      const exp = Date.parse(it.consent_expires_at);
      if (Number.isFinite(exp) && exp < nowMs) errors.push(`${name}: consentimento Open Finance vencido; renove no Meu Pluggy.`);
      else if (Number.isFinite(exp) && exp - nowMs < 7 * 86_400_000) errors.push(`${name}: consentimento vence em menos de 7 dias.`);
    }
  }
  const latest = items
    .map((i) => (i.last_updated_at ? Date.parse(i.last_updated_at) : NaN))
    .filter(Number.isFinite)
    .reduce((a, b) => Math.max(a, b), -Infinity);
  const stale = items.length > 0 && (!Number.isFinite(latest) || nowMs - latest > STALE_AFTER_MS);
  return {
    items: [...items],
    stale,
    errors,
    connectionsUsed: items.length,
    connectionsLimit: PLUGGY_CONNECTIONS_LIMIT,
  };
}

/* ------------------------------ Nome exibido ------------------------------ */

/** Nome para exibir: o apelido do usuário (se houver) no lugar do nome que veio do banco. */
export function displayName(a: { nickname?: string | null; name: string }): string {
  const nick = a.nickname?.trim();
  return nick ? nick : a.name;
}

/** Apelido digitado → valor a gravar (vazio = limpar). Inválido (> 60 caracteres) → undefined. */
export function normalizeNickname(raw: string): string | null | undefined {
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > 60 ? undefined : s;
}

/* ------------------------------ Base do saldo do plano ------------------------------ */

export type BalanceBasis = "primary" | "included";

/**
 * Saldo de partida do plano: a conta principal (padrão) ou a soma das contas no saldo. Sem conta principal
 * (ou sem as incluídas), cai na outra opção; sem nenhuma conta BANK, undefined.
 */
export function planBalance(
  accounts: readonly AccountLike[],
  basis: BalanceBasis,
): { cents: number | undefined; basisUsed: BalanceBasis | null } {
  const primary = accounts.find((a) => a.type === "BANK" && a.is_primary);
  const included = summarizeBalances(accounts).bankBalanceCents;
  if (basis === "primary" && primary) return { cents: effectiveBalance(primary), basisUsed: "primary" };
  if (included !== undefined) return { cents: included, basisUsed: "included" };
  if (primary) return { cents: effectiveBalance(primary), basisUsed: "primary" };
  return { cents: undefined, basisUsed: null };
}
