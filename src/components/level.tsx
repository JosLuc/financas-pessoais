import type { Level } from "@/lib/insights";
import { AlertIcon, CheckCircleIcon, XCircleIcon } from "./icons";

/** Semáforo acessível: cor + ícone + texto (nunca só cor). */
export const LEVEL_META: Record<Level, { label: string; text: string; bg: string; border: string; Icon: typeof AlertIcon }> = {
  good: {
    label: "Bom",
    text: "text-emerald-700 dark:text-emerald-400",
    bg: "bg-emerald-50 dark:bg-emerald-950/40",
    border: "border-emerald-200 dark:border-emerald-900",
    Icon: CheckCircleIcon,
  },
  warn: {
    label: "Atenção",
    text: "text-amber-700 dark:text-amber-400",
    bg: "bg-amber-50 dark:bg-amber-950/40",
    border: "border-amber-200 dark:border-amber-900",
    Icon: AlertIcon,
  },
  bad: {
    label: "Alerta",
    text: "text-red-700 dark:text-red-400",
    bg: "bg-red-50 dark:bg-red-950/40",
    border: "border-red-200 dark:border-red-900",
    Icon: XCircleIcon,
  },
};

export function LevelBadge({ level }: { level: Level }) {
  const m = LEVEL_META[level];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${m.text} ${m.bg} ${m.border}`}>
      <m.Icon width={14} height={14} />
      {m.label}
    </span>
  );
}
