"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { syncOpenFinance, type SyncState } from "@/app/(app)/actions";
import { RefreshIcon } from "./icons";
import { FormFeedback } from "./form-feedback";

/** "Sincronizar agora" (Open Finance) que atualiza a página ao terminar. */
export function SyncNowButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<SyncState>({});

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        disabled={pending}
        aria-disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setState({});
            let result: SyncState;
            try {
              result = await syncOpenFinance();
            } catch {
              result = { error: "Não foi possível sincronizar agora. Tente de novo em instantes." };
            }
            setState(result);
            router.refresh();
          })
        }
        className="btn-secondary inline-flex items-center justify-center gap-2"
      >
        <RefreshIcon className={pending ? "motion-safe:animate-spin" : undefined} />
        {pending ? "Sincronizando…" : "Sincronizar agora"}
      </button>
      <FormFeedback state={state} />
    </div>
  );
}
