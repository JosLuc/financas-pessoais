import { describe, expect, it } from "vitest";
import { AUTO_SYNC_MAX_AGE_MS, formatSyncStatus, isSyncStale, parseSyncStatus, staleBefore } from "./sync-policy";

const now = new Date("2026-11-26T15:00:00.000Z");

describe("isSyncStale", () => {
  it("nunca sincronizou ou data inválida => velho", () => {
    expect(isSyncStale(null, now)).toBe(true);
    expect(isSyncStale(undefined, now)).toBe(true);
    expect(isSyncStale("lixo", now)).toBe(true);
  });

  it("menos de 6 h => fresco; 6 h ou mais => velho", () => {
    expect(isSyncStale("2026-11-26T09:00:01.000Z", now)).toBe(false);
    expect(isSyncStale("2026-11-26T09:00:00.000Z", now)).toBe(true);
    expect(isSyncStale("2026-11-25T15:00:00+00:00", now)).toBe(true);
  });

  it("aceita o formato timestamptz do Postgres", () => {
    expect(isSyncStale("2026-11-26 14:00:00.123+00", now)).toBe(false);
  });

  it("idade máxima configurável", () => {
    expect(isSyncStale("2026-11-26T14:30:00.000Z", now, 10 * 60 * 1000)).toBe(true);
  });
});

describe("staleBefore", () => {
  it("é now − 6 h em ISO", () => {
    expect(staleBefore(now)).toBe("2026-11-26T09:00:00.000Z");
    expect(Date.parse(staleBefore(now))).toBe(now.getTime() - AUTO_SYNC_MAX_AGE_MS);
  });
});

describe("status", () => {
  it("formata e lê de volta", () => {
    expect(formatSyncStatus("ok", "3 novas")).toBe("ok: 3 novas");
    expect(parseSyncStatus("ok: 3 novas")).toEqual({ kind: "ok", message: "3 novas" });
    expect(parseSyncStatus("running")).toEqual({ kind: "running", message: "" });
    expect(parseSyncStatus(null)).toEqual({ kind: null, message: "" });
    expect(parseSyncStatus("outra coisa")).toEqual({ kind: null, message: "outra coisa" });
  });
});
