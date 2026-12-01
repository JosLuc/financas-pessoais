/** Placeholder de carregamento com altura reservada (evita CLS). */
export function PageSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Carregando" className="flex flex-col gap-4 motion-safe:animate-pulse">
      <div className="h-8 w-48 rounded-lg bg-black/10 dark:bg-white/10" />
      <div className="grid grid-cols-2 gap-3">
        <div className="h-24 rounded-2xl bg-black/5 dark:bg-white/5" />
        <div className="h-24 rounded-2xl bg-black/5 dark:bg-white/5" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-28 rounded-2xl bg-black/5 dark:bg-white/5" />
      ))}
      <span className="sr-only">Carregando…</span>
    </div>
  );
}
