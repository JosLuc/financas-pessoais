import type { PlanStatus } from "@/lib/planner";
import type { Level } from "@/lib/insights";
import { LEVEL_META } from "./level";

export const STATUS_LEVEL: Record<PlanStatus, Level> = { verde: "good", amarelo: "warn", vermelho: "bad" };

export const STATUS_TEXT: Record<PlanStatus, string> = {
  verde: "Seu mês está no verde",
  amarelo: "Seu mês está no amarelo",
  vermelho: "Seu mês está no vermelho",
};

export function statusMeta(status: PlanStatus) {
  return LEVEL_META[STATUS_LEVEL[status]];
}

/** Barra de progresso decorativa: o valor sempre aparece também em texto ao lado. */
export function ProgressBar({ value, level }: { value: number; level?: Level }) {
  const color =
    level === "bad"
      ? "bg-red-600 dark:bg-red-500"
      : level === "warn"
        ? "bg-amber-500 dark:bg-amber-400"
        : "bg-emerald-600 dark:bg-emerald-500";
  return (
    <div className="h-2.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" aria-hidden="true">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(value > 0 ? 2 : 0, Math.min(100, value))}%` }} />
    </div>
  );
}
