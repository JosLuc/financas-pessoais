"use client";

import { startTransition, useActionState, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { formatBRL } from "@/lib/money";
import { formatDateShort } from "../_lib/month";
import { CheckCircleIcon, InfoIcon, UploadIcon, XCircleIcon } from "@/components/icons";
import {
  importStatement,
  previewStatement,
  type CsvMappingInfo,
  type ImportState,
  type PreviewState,
  type RowStatus,
} from "./actions";

export interface ImportAccountOption {
  id: string;
  name: string;
  type: "BANK" | "CREDIT";
  source: "manual" | "open_finance";
  institution: string | null;
}

const MAX_BYTES = 2 * 1024 * 1024;

/** Mapeamento editável (índices como string; "" = nenhuma coluna). */
interface MappingForm {
  date: string;
  desc1: string;
  desc2: string;
  amount: string;
  credit: string;
  debit: string;
  balance: string;
  id: string;
  invert: boolean;
}

function toForm(m: CsvMappingInfo["mapping"]): MappingForm {
  const s = (v: number | null | undefined) => (v == null ? "" : String(v));
  return {
    date: s(m.date),
    desc1: s(m.description[0]),
    desc2: s(m.description[1]),
    amount: s(m.amount),
    credit: s(m.credit),
    debit: s(m.debit),
    balance: s(m.balance),
    id: s(m.id),
    invert: m.invertSign,
  };
}

const STATUS_LABEL: Record<RowStatus, string> = {
  new: "Novo",
  exists: "Já importado",
  match: "Já lançado",
};

const STATUS_CLASS: Record<RowStatus, string> = {
  new: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  exists: "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
  match: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function StatementImporter({ accounts }: { accounts: ImportAccountOption[] }) {
  const [preview, previewAction, previewPending] = useActionState<PreviewState, FormData>(previewStatement, { status: "idle" });
  const [result, importAction, importPending] = useActionState<ImportState, FormData>(importStatement, { status: "idle" });
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [run, setRun] = useState("");
  const [accountId, setAccountId] = useState(() => accounts[0]?.id ?? "");
  const [updateBalance, setUpdateBalance] = useState(false);
  const [mapping, setMapping] = useState<MappingForm | null>(null);
  const counter = useRef(0);
  const ids = useId();

  function buildForm(f: File, runToken: string, acc: string, map: MappingForm | null): FormData {
    const fd = new FormData();
    fd.set("file", f);
    fd.set("token", runToken);
    fd.set("account_id", acc);
    if (map) {
      fd.set("map_custom", "1");
      fd.set("map_date", map.date);
      fd.set("map_desc1", map.desc1);
      fd.set("map_desc2", map.desc2);
      fd.set("map_amount", map.amount);
      fd.set("map_credit", map.credit);
      fd.set("map_debit", map.debit);
      fd.set("map_balance", map.balance);
      fd.set("map_id", map.id);
      fd.set("map_invert", map.invert ? "1" : "");
    }
    return fd;
  }

  function runPreview(f: File, runToken: string, acc: string, map: MappingForm | null) {
    startTransition(() => previewAction(buildForm(f, runToken, acc, map)));
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.currentTarget.files?.[0] ?? null;
    setFileError(null);
    setMapping(null);
    setUpdateBalance(false);
    setFile(null);
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setFileError("Arquivo maior que 2 MB. Exporte um período menor.");
      return;
    }
    if (!/\.(ofx|csv|txt)$/i.test(f.name)) {
      setFileError("Envie um arquivo .ofx, .csv ou .txt.");
      return;
    }
    counter.current += 1;
    const token = `${counter.current}`;
    setFile(f);
    setRun(token);
    runPreview(f, token, accountId, null);
  }

  function onAccount(value: string) {
    setAccountId(value);
    if (file) runPreview(file, run, value, mapping);
  }

  function onMapping(patch: Partial<MappingForm>) {
    const base = mapping ?? (preview.status !== "idle" && preview.csv ? toForm(preview.csv.mapping) : null);
    if (!base || !file) return;
    const next = { ...base, ...patch };
    setMapping(next);
    runPreview(file, run, accountId, next);
  }

  function onImport() {
    if (!file) return;
    const fd = buildForm(file, run, accountId, mapping);
    if (updateBalance) fd.set("update_balance", "1");
    startTransition(() => importAction(fd));
  }

  const current = file && preview.token === run ? preview : null;
  const done = file && result.token === run && result.status === "done" ? result : null;
  const importError = file && result.token === run && result.status === "error" ? result.error : null;
  const csv = current && current.status !== "idle" ? current.csv : undefined;
  const mapForm = mapping ?? (csv ? toForm(csv.mapping) : null);
  const selected = accounts.find((a) => a.id === accountId) ?? null;
  const stmtBalance = current?.status === "preview" && current.accounts.length === 1 ? current.accounts[0] : null;
  const canUpdateBalance = !!selected && stmtBalance?.balanceCents != null && !!stmtBalance.balanceDate;

  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby={`${ids}-arquivo`} className="card flex flex-col gap-3">
        <h2 id={`${ids}-arquivo`} className="text-lg font-semibold">
          1. Escolha o arquivo
        </h2>
        <label className="flex flex-col gap-1 text-sm">
          Extrato (.ofx, .csv ou .txt)
          <input
            type="file"
            accept=".ofx,.csv,.txt,application/x-ofx,text/csv,text/plain"
            onChange={onFile}
            disabled={importPending}
            className="input file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:font-medium file:text-white"
            aria-describedby={`${ids}-arquivo-dica`}
          />
        </label>
        <p id={`${ids}-arquivo-dica`} className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
          <UploadIcon className="shrink-0" />
          Até 2 MB. Depois de escolher, mostro uma prévia antes de importar.
        </p>
        <div aria-live="polite" className="empty:hidden">
          {fileError && <ErrorLine>{fileError}</ErrorLine>}
          {previewPending && <Loading>Lendo o extrato…</Loading>}
          {!previewPending && current?.status === "error" && <ErrorLine>{current.error}</ErrorLine>}
        </div>
      </section>

      {csv && mapForm && (
        <CsvMappingEditor csv={csv} value={mapForm} onChange={onMapping} disabled={previewPending || importPending} />
      )}

      {current?.status === "preview" && (
        <section aria-labelledby={`${ids}-previa`} className="card flex flex-col gap-3">
          <h2 id={`${ids}-previa`} className="text-lg font-semibold">
            2. Confira a prévia
          </h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <Stat label="Lançamentos no arquivo" value={String(current.total)} />
            <Stat label="Novos" value={String(current.newCount)} strong />
            <Stat label="Já importados" value={String(current.alreadyExisted)} />
            <Stat label="Já lançados por outra fonte" value={String(current.matchedOtherSource)} />
          </dl>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {current.format.toUpperCase()} · {current.fileName}
            {current.period &&
              ` · ${formatDateShort(current.period.from)} a ${formatDateShort(current.period.to)}`}
            {current.accounts.map((a, i) => (
              <span key={i}>
                {" · "}
                {a.type === "CREDIT" ? "Cartão" : "Conta"} {a.masked}
                {a.balanceCents != null && (
                  <>
                    {" "}
                    — saldo {formatBRL(a.balanceCents)}
                    {a.balanceDate && ` em ${formatDateShort(a.balanceDate)}`}
                  </>
                )}
              </span>
            ))}
          </p>
          {current.skipped > 0 && (
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              {plural(current.skipped, "linha ignorada", "linhas ignoradas")} (saldo, valor zero, repetida ou sem data/valor).
            </p>
          )}
          {current.warnings.map((w) => (
            <p key={w} className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
              <InfoIcon className="mt-0.5 shrink-0" />
              {w}
            </p>
          ))}

          {current.sample.length > 0 && (
            <>
              <h3 className="text-sm font-semibold">Mais recentes</h3>
              <ul className="flex flex-col divide-y divide-border" aria-label="Prévia dos lançamentos">
                {current.sample.map((r, i) => (
                  <li key={i} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{r.description}</p>
                      <p className="flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
                        {formatDateShort(r.date)}
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[r.status]}`}>
                          {STATUS_LABEL[r.status]}
                        </span>
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-semibold tabular-nums ${r.direction === "credit" ? "text-emerald-700 dark:text-emerald-400" : ""}`}
                    >
                      <span className="sr-only">{r.direction === "credit" ? "Entrada de " : "Saída de "}</span>
                      {r.direction === "credit" ? "+" : "−"}
                      {formatBRL(r.amountCents)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {current?.status === "preview" && (
        <section aria-labelledby={`${ids}-confirmar`} className="card flex flex-col gap-3">
          <h2 id={`${ids}-confirmar`} className="text-lg font-semibold">
            3. Importar
          </h2>
          <label className="flex flex-col gap-1 text-sm">
            Conta do extrato
            <select
              className="input"
              value={accountId}
              onChange={(e) => onAccount(e.currentTarget.value)}
              disabled={importPending || previewPending}
            >
              <option value="">Sem conta</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.institution ? ` · ${a.institution}` : ""} · {a.type === "CREDIT" ? "Cartão" : "Conta"}
                  {a.source === "open_finance" ? " (Open Finance)" : ""}
                </option>
              ))}
            </select>
          </label>
          {canUpdateBalance && stmtBalance && (
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-1 size-5 shrink-0 accent-emerald-600"
                checked={updateBalance}
                onChange={(e) => setUpdateBalance(e.currentTarget.checked)}
              />
              <span>
                Atualizar o saldo de “{selected?.name}” para {formatBRL(selected?.type === "CREDIT" ? -(stmtBalance.balanceCents ?? 0) : (stmtBalance.balanceCents ?? 0))}
                {stmtBalance.balanceDate && ` (saldo do extrato em ${formatDateShort(stmtBalance.balanceDate)})`}.
                {selected?.source === "open_finance" && " Vale até o Open Finance trazer um saldo mais novo."}
              </span>
            </label>
          )}
          <button
            type="button"
            onClick={onImport}
            disabled={importPending || previewPending || !!done || (current.newCount === 0 && !updateBalance)}
            className="btn-primary"
          >
            {importPending
              ? "Importando…"
              : done
                ? "Importado"
                : current.newCount === 0
                ? updateBalance
                  ? "Só atualizar o saldo"
                  : "Nada novo para importar"
                : `Importar ${plural(current.newCount, "lançamento", "lançamentos")}`}
          </button>
          <div aria-live="polite" className="empty:hidden">
            {importError && <ErrorLine>{importError}</ErrorLine>}
            {done && (
              <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                <CheckCircleIcon className="mt-0.5 shrink-0" />
                <div className="flex flex-col gap-1">
                  <p className="font-medium">{plural(done.imported, "lançamento importado", "lançamentos importados")}.</p>
                  <ul className="list-disc pl-4">
                    <li>{plural(done.alreadyExisted, "já existia (importação anterior)", "já existiam (importação anterior)")}</li>
                    <li>{plural(done.matchedOtherSource, "já lançado por outra fonte", "já lançados por outra fonte")}</li>
                    {done.replacedRecurring > 0 && (
                      <li>
                        {plural(
                          done.replacedRecurring,
                          "conta recorrente atualizada com o valor real do extrato",
                          "contas recorrentes atualizadas com o valor real do extrato",
                        )}
                      </li>
                    )}
                    {done.skipped > 0 && <li>{plural(done.skipped, "linha ignorada", "linhas ignoradas")}</li>}
                  </ul>
                  {done.balanceMessage && <p>{done.balanceMessage}</p>}
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-neutral-600 dark:text-neutral-400">{label}</dt>
      <dd className={`tabular-nums ${strong ? "text-lg font-semibold" : "font-medium"}`}>{value}</dd>
    </div>
  );
}

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400">
      <XCircleIcon className="mt-0.5 shrink-0" />
      {children}
    </p>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm">
      <span
        className="size-4 shrink-0 rounded-full border-2 border-emerald-600 border-t-transparent motion-safe:animate-spin"
        aria-hidden="true"
      />
      {children}
    </p>
  );
}

const ROLE_FIELDS: Array<{ key: keyof Omit<MappingForm, "invert">; label: string }> = [
  { key: "date", label: "Data" },
  { key: "desc1", label: "Descrição" },
  { key: "desc2", label: "Descrição (2ª coluna, opcional)" },
  { key: "amount", label: "Valor (com sinal)" },
  { key: "credit", label: "Entrada (se separada)" },
  { key: "debit", label: "Saída (se separada)" },
  { key: "balance", label: "Saldo (opcional)" },
  { key: "id", label: "Identificador (opcional)" },
];

function CsvMappingEditor({
  csv,
  value,
  onChange,
  disabled,
}: {
  csv: CsvMappingInfo;
  value: MappingForm;
  onChange: (patch: Partial<MappingForm>) => void;
  disabled: boolean;
}) {
  const ids = useId();
  const headerName = (h: string, i: number) => h || `Coluna ${i + 1}`;
  return (
    <section aria-labelledby={`${ids}-colunas`} className="card flex flex-col gap-3">
      <h2 id={`${ids}-colunas`} className="text-lg font-semibold">
        Colunas do CSV
      </h2>
      <p className="text-sm text-neutral-600 dark:text-neutral-400">
        Detectei as colunas abaixo. Se algo estiver errado, ajuste e a prévia é refeita.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {ROLE_FIELDS.map(({ key, label }) => (
          <label key={key} className="flex flex-col gap-1 text-sm">
            {label}
            <select
              className="input"
              value={value[key]}
              disabled={disabled}
              onChange={(e) => onChange({ [key]: e.currentTarget.value })}
            >
              <option value="">—</option>
              {csv.headers.map((h, i) => (
                <option key={i} value={String(i)}>
                  {headerName(h, i)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-5 shrink-0 accent-emerald-600"
          checked={value.invert}
          disabled={disabled}
          onChange={(e) => onChange({ invert: e.currentTarget.checked })}
        />
        <span>Inverter o sinal do valor (fatura de cartão em que compras vêm positivas)</span>
      </label>
      {csv.sample.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-border" tabIndex={0} aria-label="Amostra do arquivo (role para os lados)">
          <table className="min-w-full text-left text-xs">
            <caption className="sr-only">Primeiras linhas do arquivo</caption>
            <thead className="bg-black/5 dark:bg-white/5">
              <tr>
                {csv.headers.map((h, i) => (
                  <th key={i} scope="col" className="whitespace-nowrap px-2 py-1.5 font-semibold">
                    {headerName(h, i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {csv.sample.map((r, ri) => (
                <tr key={ri} className="border-t border-border">
                  {csv.headers.map((_, ci) => (
                    <td key={ci} className="whitespace-nowrap px-2 py-1.5 tabular-nums">
                      {r[ci] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
