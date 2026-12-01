import "server-only";
import { cache } from "react";
import { requireUser } from "@/lib/supabase/server";
import { loadMonthPlan } from "@/lib/plan-data";

/**
 * Plano do mês corrente, memoizado por requisição (React `cache`): vários componentes da mesma
 * página (ex.: card do plano + saldo no Início) compartilham uma única carga.
 */
export const getMonthPlan = cache(async () => {
  const { supabase } = await requireUser();
  return loadMonthPlan(supabase);
});
