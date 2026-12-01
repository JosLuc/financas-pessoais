"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { BankIcon, CalendarIcon, CardIcon, HomeIcon, ListIcon, MoreIcon, QrIcon, ReceiptIcon, TargetIcon, UploadIcon, WalletIcon } from "./icons";

type Item = { href: string; label: string; Icon: typeof HomeIcon };

const HOME: Item = { href: "/", label: "Início", Icon: HomeIcon };
const LANCAMENTOS: Item = { href: "/lancamentos", label: "Lançamentos", Icon: ListIcon };
const CARTOES: Item = { href: "/cartoes", label: "Cartões", Icon: CardIcon };
const PLANO: Item = { href: "/plano", label: "Plano", Icon: TargetIcon };
const NOTA: Item = { href: "/nota", label: "Nota (QR)", Icon: QrIcon };

/** Itens principais (barra inferior no celular). Cartões no lugar da Nota: o usuário revisa os cartões antes de cada fechamento. */
const PRIMARY: Item[] = [HOME, LANCAMENTOS, CARTOES, PLANO];

/** Itens secundários (menu "Mais" no celular). A Nota (QR) continua aqui, no topo. */
const MORE: Item[] = [
  NOTA,
  { href: "/emprestimos", label: "Empréstimos", Icon: ReceiptIcon },
  { href: "/contas-fixas", label: "Contas fixas", Icon: CalendarIcon },
  { href: "/renda", label: "Renda", Icon: WalletIcon },
  { href: "/bancos", label: "Bancos e saldo", Icon: BankIcon },
  { href: "/importar", label: "Importar extrato", Icon: UploadIcon },
];

/** Ordem da navegação lateral (desktop). */
const SIDE: Item[] = [HOME, PLANO, CARTOES, LANCAMENTOS, ...MORE];

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

const bottomItemCls =
  "flex min-h-14 w-full flex-col items-center justify-center gap-0.5 px-1 text-[11px] leading-tight font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500";

/** Navegação principal: barra inferior fixa no celular, lateral no desktop. */
export function AppNav({ variant }: { variant: "bottom" | "side" }) {
  const pathname = usePathname();

  if (variant === "bottom") {
    return (
      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      >
        <ul className="mx-auto grid max-w-lg grid-cols-5">
          {PRIMARY.map(({ href, label, Icon }) => {
            const active = isActive(pathname, href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`${bottomItemCls} ${active ? "text-emerald-700 dark:text-emerald-400" : "text-neutral-600 dark:text-neutral-400"}`}
                >
                  <Icon width={22} height={22} strokeWidth={active ? 2.4 : 2} />
                  <span className="text-center">{label}</span>
                </Link>
              </li>
            );
          })}
          <li className="relative">
            <MoreMenu pathname={pathname} />
          </li>
        </ul>
      </nav>
    );
  }

  return (
    <nav aria-label="Principal">
      <ul className="flex flex-col gap-1">
        {SIDE.map(({ href, label, Icon }) => {
          const active = isActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-xl px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                  active
                    ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                    : "text-neutral-700 hover:bg-black/5 dark:text-neutral-300 dark:hover:bg-white/5"
                }`}
              >
                <Icon />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Botão "Mais" com painel de links (padrão disclosure, não role="menu"):
 * aria-expanded/aria-controls, foco vai para o 1º link ao abrir, Esc fecha e devolve o foco,
 * clique fora ou em um link fecha.
 */
function MoreMenu({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const active = MORE.some((i) => isActive(pathname, i.href));

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    function onPointer(e: PointerEvent) {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false);
    }
    function onFocusOut(e: FocusEvent) {
      // Tab para fora do painel (e do botão) fecha o menu.
      const next = e.relatedTarget as Node | null;
      if (next && !panelRef.current?.contains(next) && !buttonRef.current?.contains(next)) setOpen(false);
    }
    const panel = panelRef.current;
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    panel?.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      panel?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={`${bottomItemCls} ${active || open ? "text-emerald-700 dark:text-emerald-400" : "text-neutral-600 dark:text-neutral-400"}`}
      >
        <MoreIcon width={22} height={22} strokeWidth={active ? 2.4 : 2} />
        <span className="text-center">
          Mais
          {active && <span className="sr-only"> (página atual está aqui)</span>}
        </span>
      </button>
      <div
        ref={panelRef}
        id={panelId}
        hidden={!open}
        className="absolute right-2 bottom-[calc(100%+0.5rem)] w-56 rounded-2xl border border-border bg-card p-2 shadow-lg"
      >
        <ul className="flex flex-col gap-1">
          {MORE.map(({ href, label, Icon }) => {
            const itemActive = isActive(pathname, href);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={itemActive ? "page" : undefined}
                  onClick={() => setOpen(false)}
                  className={`flex min-h-11 items-center gap-3 rounded-xl px-3 font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500 ${
                    itemActive
                      ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                      : "text-neutral-700 hover:bg-black/5 dark:text-neutral-300 dark:hover:bg-white/5"
                  }`}
                >
                  <Icon />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
