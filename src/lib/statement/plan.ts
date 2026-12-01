/**
 * Planejamento puro da importação de extrato: decide o que inserir, o que já foi importado e o
 * que já existe vindo de outra fonte. Mesmo pipeline de classificação do Open Finance.
 *
 * MANUAL-FIRST: lançamento existente (manual, nota, Open Finance ou outro extrato) vence; a linha do
 * extrato que casar com ele é pulada. Casamento 1-para-1. Lançamentos GERADOS por conta recorrente não
 * entram aqui: a linha do extrato é inserida e substitui o recorrente (planPlaceholderReplacements).
 * `findCrossSourceMatch` é a regra única entre fontes, usada também pelo Open Finance.
 */
import { classifyImported, inferDirection, type Direction, type TxKind } from "../classify";
import type { IncomeSource } from "../income";
import type { StatementRow } from "./types";

/** Janela (dias) para considerar a mesma transação em outra fonte. */
export const CROSS_SOURCE_DAYS = 2;

/** Lançamento já gravado, candidato ao casamento entre fontes. */
export interface ExistingTx {
  id: string;
  occurred_on: string;
  amount_cents: number;
  kind: TxKind | string;
  source: string;
  direction: Direction | null;
  description: string;
}

/** Candidato ao casamento entre fontes: `direction` pode faltar (é inferido de kind/descrição). */
export type CrossSourceTx = Omit<ExistingTx, "direction"> & { direction?: Direction | null };

export interface NewImportRow {
  description: string;
  amount_cents: number;
  occurred_on: string;
  kind: TxKind;
  category: string;
  source: "import";
  external_id: string;
  direction: Direction;
  account_external_id: string | null;
}

export interface StatementImportPlan {
  rows: NewImportRow[];
  /** Já importadas antes (mesmo external_id) ou repetidas no arquivo. */
  alreadyExisted: number;
  /** Puladas porque já existem como manual/nota/Open Finance/outro extrato. */
  matchedOtherSource: number;
  /** Ids existentes usados no casamento (para depuração/testes). */
  matchedIds: string[];
}

export interface StatementPlanOptions {
  ownNames?: readonly string[];
  /** Tipo da conta escolhida (ou do arquivo): CREDIT ativa a regra de pagamento de fatura. */
  accountType?: "BANK" | "CREDIT" | "OTHER" | null;
  /** external_id da conta escolhida em bank_accounts (vai para account_external_id). */
  accountExternalId?: string | null;
  /** Renda cadastrada: crédito com valor/data de uma fonte vira Salário. */
  incomeSources?: readonly IncomeSource[];
}

const dayDiff = (a: string, b: string) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/** Sentido do lançamento existente (direction gravado, ou inferido do kind/descrição). */
function existingDirection(t: CrossSourceTx): Direction | null {
  return inferDirection({
    kind: (t.kind === "income" || t.kind === "expense" || t.kind === "transfer" ? t.kind : "transfer") as TxKind,
    description: t.description ?? "",
    direction: t.direction ?? null,
  });
}

/**
 * Mesmo valor (±1 centavo), data a até `maxDays` (padrão 2; Open Finance usa 3) e sentido compatível
 * (igual, ou desconhecido no existente). Devolve o mais próximo em data. Vale para despesas, créditos e
 * transferências.
 */
export function findCrossSourceMatch<T extends CrossSourceTx>(
  candidates: readonly T[],
  used: ReadonlySet<string>,
  row: Pick<StatementRow, "date" | "amountCents" | "direction">,
  maxDays = CROSS_SOURCE_DAYS,
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    if (used.has(c.id)) continue;
    if (Math.abs(Number(c.amount_cents) - row.amountCents) > 1) continue;
    const dist = dayDiff(c.occurred_on, row.date);
    if (dist > maxDays) continue;
    const dir = existingDirection(c);
    if (dir && dir !== row.direction) continue;
    if (dist < bestDist) {
      best = c;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * - `existing`: lançamentos do período (todas as fontes exceto `recurring`), EXCETO os do próprio
 *   arquivo já importado. Os gerados por conta recorrente são substituídos depois da inserção.
 * - `knownExternalIds`: external_ids `source = 'import'` já gravados.
 * Linhas processadas em ordem de data para o casamento 1-para-1 ser determinístico.
 */
export function planStatementImport(
  rows: readonly StatementRow[],
  existing: readonly ExistingTx[],
  knownExternalIds: ReadonlySet<string>,
  opts: StatementPlanOptions = {},
): StatementImportPlan {
  const seen = new Set(knownExternalIds);
  const used = new Set<string>();
  const out: NewImportRow[] = [];
  let alreadyExisted = 0;
  let matchedOtherSource = 0;
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.externalId.localeCompare(b.externalId));

  for (const r of sorted) {
    if (seen.has(r.externalId)) {
      alreadyExisted++;
      continue;
    }
    seen.add(r.externalId);
    const description = r.description.trim().slice(0, 200) || "Sem descrição";
    const { kind, category } = classifyImported({
      description,
      direction: r.direction,
      accountType: opts.accountType ?? null,
      ownNames: opts.ownNames,
      amountCents: r.amountCents,
      date: r.date,
      incomeSources: opts.incomeSources,
    });

    const match = findCrossSourceMatch(existing, used, r);
    if (match) {
      used.add(match.id);
      matchedOtherSource++;
      continue;
    }
    out.push({
      description,
      amount_cents: r.amountCents,
      occurred_on: r.date,
      kind,
      category,
      source: "import",
      external_id: r.externalId,
      direction: r.direction,
      account_external_id: opts.accountExternalId ? opts.accountExternalId.slice(0, 100) : null,
    });
  }
  return { rows: out, alreadyExisted, matchedOtherSource, matchedIds: [...used] };
}
