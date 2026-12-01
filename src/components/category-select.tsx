"use client";

import { useRef, useTransition } from "react";
import { CATEGORIES } from "@/lib/categorize";
import { updateCategory } from "@/app/(app)/actions";

/** Select de categoria que salva ao trocar (Server Action updateCategory). */
export function CategorySelect({ id, category, description }: { id: string; category: string | null; description: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const current = category && (CATEGORIES as readonly string[]).includes(category) ? category : "Outros";
  const selectId = `cat-${id}`;

  return (
    <form
      ref={formRef}
      action={(fd) => startTransition(() => updateCategory(fd))}
      className="min-w-0"
    >
      <input type="hidden" name="id" value={id} />
      <label htmlFor={selectId} className="sr-only">
        Categoria de {description}
      </label>
      <select
        id={selectId}
        name="category"
        defaultValue={current}
        disabled={pending}
        aria-busy={pending}
        onChange={() => formRef.current?.requestSubmit()}
        className="min-h-11 max-w-full rounded-lg border border-border bg-card px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60"
      >
        {CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </form>
  );
}
