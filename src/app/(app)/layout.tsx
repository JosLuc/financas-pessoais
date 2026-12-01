import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/supabase/server";
import { maybeAutoSync } from "@/lib/auto-sync";
import { signOut } from "@/app/login/actions";
import { AppNav } from "@/components/app-nav";
import { LogoutIcon } from "@/components/icons";
import { PageSkeleton } from "@/components/skeleton";

/**
 * Tempo máximo (s) de cada função deste segmento, que inclui o after() da sincronização automática e as
 * server actions das páginas filhas (sincronizar agora, importar extrato). 60 s é o teto do Vercel Hobby
 * sem Fluid Compute. Se a função morrer no meio, a trava "running" expira sozinha (SYNC_LOCK_TTL_MS = 5 min,
 * e a automática só volta a rodar depois de 6 h), então nada fica preso.
 */
export const maxDuration = 60;

/**
 * Lê a sessão dentro do Suspense (Cache Components) e redireciona para /login se necessário.
 * Também agenda a sincronização Open Finance automática (roda em after(), não atrasa a página).
 */
async function AuthGate({ children }: { children: ReactNode }) {
  const auth = await requireUser();
  await maybeAutoSync(auth);
  return <>{children}</>;
}

function SignOutButton({ compact = false }: { compact?: boolean }) {
  return (
    <form action={signOut}>
      <button
        type="submit"
        className={
          compact
            ? "inline-flex size-11 items-center justify-center rounded-xl text-neutral-600 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-neutral-400 dark:hover:bg-white/5"
            : "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 font-medium text-neutral-700 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-neutral-300 dark:hover:bg-white/5"
        }
        aria-label={compact ? "Sair da conta" : undefined}
      >
        <LogoutIcon />
        {!compact && "Sair"}
      </button>
    </form>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh md:flex">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2"
      >
        Pular para o conteúdo
      </a>

      {/* Desktop: navegação lateral */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-6 border-r border-border bg-card p-4 md:flex">
        <p className="px-3 pt-2 text-lg font-semibold">
          <span className="text-emerald-600 dark:text-emerald-400">●</span> Finanças
        </p>
        <div className="flex-1">
          <AppNav variant="side" />
        </div>
        <SignOutButton />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Celular: barra superior com título e sair */}
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-background/90 px-4 pt-[env(safe-area-inset-top)] backdrop-blur md:hidden">
          <p className="py-2 font-semibold">
            <span className="text-emerald-600 dark:text-emerald-400">●</span> Finanças
          </p>
          <SignOutButton compact />
        </header>

        <main
          id="conteudo"
          className="mx-auto w-full max-w-3xl flex-1 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:px-8 md:pt-8 md:pb-12"
        >
          <Suspense fallback={<PageSkeleton />}>
            <AuthGate>{children}</AuthGate>
          </Suspense>
        </main>
      </div>

      {/* Celular: navegação inferior fixa */}
      <AppNav variant="bottom" />
    </div>
  );
}
