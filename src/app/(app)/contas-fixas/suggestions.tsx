"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { acceptRecurringSuggestion, type PlanState } from "../planning-actions";
import { FormFeedback } from "@/components/form-feedback";
import { SubmitButton } from "@/components/submit-button";
import { CardIcon } from "@/components/icons";
import { formatBRL } from "@/lib/money";

export interface SuggestionView {
  merchant: string;
  matchHint: string;
  avgAmountCents: number;
  typicalDay: number;
  category: string;
  onCard: boolean;
  monthsCount: number;
}

const muted = "text-neutral-600 dark:text-neutral-400";
const STORAGE_KEY = "fixas-sugestoes-ignoradas";
const EVENT = "fixas-sugestoes-ignoradas";

/* Sugestões ignoradas ficam só neste navegador (localStorage), lidas via useSyncExternalStore. */
function readIgnored(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}
function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}
function parseList(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function ignore(hint: string) {
  const list = parseList(readIgnored());
  if (!list.includes(hint)) list.push(hint);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(-100)));
  } catch {
    /* sem storage: some só até recarregar */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function RecurringSuggestions({ suggestions }: { suggestions: SuggestionView[] }) {
  const raw = useSyncExternalStore(subscribe, readIgnored, () => "[]");
  const ignored = new Set(parseList(raw));
  const visible = suggestions.filter((s) => !ignored.has(s.matchHint));
  // A sugestão aceita some da lista (revalidação): o aviso de sucesso fica aqui, fora do item.
  const [added, setAdded] = useState<PlanState>({});

  return (
    <div className="flex flex-col gap-3">
      <FormFeedback state={added} />
      {visible.length === 0 ? (
        <p className={`text-sm ${muted}`}>Nenhuma sugestão pendente. Quando uma despesa se repetir por alguns meses, ela aparece aqui.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {visible.map((s) => (
            <SuggestionItem key={s.matchHint} s={s} onAdded={(ok) => setAdded({ ok })} />
          ))}
        </ul>
      )}
    </div>
  );
}

function SuggestionItem({ s, onAdded }: { s: SuggestionView; onAdded: (msg: string) => void }) {
  const [state, formAction] = useActionState<PlanState, FormData>(async (prev, fd) => {
    const r = await acceptRecurringSuggestion(prev, fd);
    if (r.ok) onAdded(r.ok);
    return r;
  }, {});
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium break-words capitalize">{s.merchant}</p>
        <p className={`text-sm ${muted}`}>
          {s.category} · por volta do dia {s.typicalDay} · {s.monthsCount} {s.monthsCount === 1 ? "mês" : "meses"} seguidos
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-2">
          <span className="font-semibold tabular-nums">~{formatBRL(s.avgAmountCents)}</span>
          {s.onCard && (
            <span className="inline-flex items-center gap-1 rounded-full border border-violet-300 px-2 py-0.5 text-xs font-medium text-violet-800 dark:border-violet-800 dark:text-violet-300">
              <CardIcon width={12} height={12} />
              No cartão
            </span>
          )}
        </p>
      </div>
      {!state.ok && (
        <div className="flex flex-wrap gap-2">
          <form action={formAction}>
            <input type="hidden" name="merchant" value={s.merchant} />
            <input type="hidden" name="match_hint" value={s.matchHint} />
            <input type="hidden" name="amount_cents" value={String(s.avgAmountCents)} />
            <input type="hidden" name="day" value={String(s.typicalDay)} />
            <input type="hidden" name="category" value={s.category} />
            <input type="hidden" name="on_card" value={s.onCard ? "1" : "0"} />
            <SubmitButton pendingText="Adicionando…" className="btn-primary">
              Adicionar<span className="sr-only"> {s.merchant} como conta fixa</span>
            </SubmitButton>
          </form>
          <button type="button" className="btn-secondary" onClick={() => ignore(s.matchHint)}>
            Ignorar<span className="sr-only"> sugestão {s.merchant}</span>
          </button>
        </div>
      )}
      <FormFeedback state={{ error: state.error }} />
    </li>
  );
}
