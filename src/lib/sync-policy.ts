/** Regras puras da sincronização automática (sem I/O). */

/** Sincroniza sozinho ao abrir o app se a última sincronização tiver mais de 6 h. */
export const AUTO_SYNC_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** Uma sincronização "running" mais velha que isso é considerada travada (função morta por timeout). */
export const SYNC_LOCK_TTL_MS = 5 * 60 * 1000;

/** true se nunca sincronizou, se a data é inválida, ou se a última sincronização é mais velha que `maxAgeMs`. */
export function isSyncStale(lastSyncAt: string | null | undefined, now: Date, maxAgeMs = AUTO_SYNC_MAX_AGE_MS): boolean {
  if (!lastSyncAt) return true;
  const t = Date.parse(lastSyncAt);
  if (Number.isNaN(t)) return true;
  return now.getTime() - t >= maxAgeMs;
}

/** Instante (ISO) antes do qual a sincronização está velha — usado no filtro atômico do UPDATE. */
export function staleBefore(now: Date, maxAgeMs = AUTO_SYNC_MAX_AGE_MS): string {
  return new Date(now.getTime() - maxAgeMs).toISOString();
}

/** Texto gravado em user_settings.last_sync_status. */
export type SyncStatusKind = "running" | "ok" | "error";

export function formatSyncStatus(kind: SyncStatusKind, message?: string): string {
  return (message ? `${kind}: ${message}` : kind).slice(0, 300);
}

export function parseSyncStatus(status: string | null | undefined): { kind: SyncStatusKind | null; message: string } {
  if (!status) return { kind: null, message: "" };
  const m = status.match(/^(running|ok|error)(?::\s*([\s\S]*))?$/);
  if (!m) return { kind: null, message: status };
  return { kind: m[1] as SyncStatusKind, message: m[2] ?? "" };
}
