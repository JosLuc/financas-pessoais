"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { IScannerControls } from "@zxing/browser";
import { importNfce, type NfceState } from "../actions";
import { AlertIcon, CameraIcon, CheckCircleIcon, ImageIcon, InfoIcon, XCircleIcon } from "@/components/icons";

type CameraStatus = "off" | "starting" | "on";

function centsToInput(cents: number | null): string {
  return cents ? (cents / 100).toFixed(2).replace(".", ",") : "";
}

function cameraErrorMessage(e: unknown): string {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Permissão da câmera negada. Libere o acesso nas configurações do navegador ou use as opções abaixo.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Nenhuma câmera encontrada neste aparelho.";
  if (name === "NotReadableError") return "A câmera está sendo usada por outro app. Feche-o e tente de novo.";
  return "Não foi possível abrir a câmera. Use as opções abaixo.";
}

export function NotaScanner() {
  const [state, formAction, pending] = useActionState<NfceState, FormData>(importNfce, { status: "idle" });
  const [camera, setCamera] = useState<CameraStatus>("off");
  const [camError, setCamError] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const handledRef = useRef(false);
  const mountedRef = useRef(true);

  // Desliga a câmera ao sair da tela.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controlsRef.current?.stop();
      controlsRef.current = null;
    };
  }, []);

  function stopCamera() {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setCamera("off");
  }

  function submitRaw(raw: string) {
    const fd = new FormData();
    fd.set("raw", raw);
    startTransition(() => formAction(fd));
  }

  async function startCamera() {
    setCamError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError("Este navegador não permite usar a câmera aqui (é preciso HTTPS). Cole o link ou envie uma foto abaixo.");
      return;
    }
    handledRef.current = false;
    setCamera("starting");
    try {
      const { BrowserQRCodeReader } = await import("@zxing/browser");
      const video = videoRef.current;
      if (!video || !mountedRef.current) return;
      const reader = new BrowserQRCodeReader();
      // deviceId indefinido => facingMode "environment" (câmera traseira).
      const controls = await reader.decodeFromVideoDevice(undefined, video, (result, _err, ctrl) => {
        if (!result || handledRef.current) return;
        handledRef.current = true;
        ctrl.stop();
        controlsRef.current = null;
        setCamera("off");
        navigator.vibrate?.(60);
        submitRaw(result.getText());
      });
      if (!mountedRef.current || handledRef.current) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setCamera("on");
    } catch (e) {
      if (!mountedRef.current) return;
      setCamera("off");
      setCamError(cameraErrorMessage(e));
    }
  }

  async function onImage(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setCamError(null);
    setImageBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const { BrowserQRCodeReader } = await import("@zxing/browser");
      const result = await new BrowserQRCodeReader().decodeFromImageUrl(url);
      submitRaw(result.getText());
    } catch {
      setCamError("Não encontrei um QR Code nessa foto. Tente uma foto mais nítida e de perto, ou cole o link.");
    } finally {
      URL.revokeObjectURL(url);
      input.value = "";
      if (mountedRef.current) setImageBusy(false);
    }
  }

  const busy = pending || imageBusy;

  return (
    <div className="flex flex-col gap-4">
      {/* Resultado */}
      <div aria-live="polite" aria-atomic="true" className="empty:hidden">
        {pending && (
          <p className="flex items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm">
            <span className="size-4 shrink-0 rounded-full border-2 border-emerald-600 border-t-transparent motion-safe:animate-spin" aria-hidden="true" />
            Lendo a nota na SEFAZ…
          </p>
        )}
        {!pending && <Result state={state} />}
      </div>

      {!pending && state.status === "needs_info" && (
        <form key={state.raw} action={formAction} className="card flex flex-col gap-3" aria-labelledby="confirmar-nota">
          <h2 id="confirmar-nota" className="text-lg font-semibold">
            Confirme os dados da nota
          </h2>
          <input type="hidden" name="raw" value={state.raw} />
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              Data da compra
              <input name="date" type="date" required defaultValue={state.suggestedDate ?? ""} className="input" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Valor total (R$)
              <input
                name="total"
                required
                inputMode="decimal"
                defaultValue={centsToInput(state.totalCents)}
                placeholder="0,00"
                className="input tabular-nums"
                autoComplete="off"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            Estabelecimento (opcional)
            <input name="issuer" maxLength={120} defaultValue={state.issuerName ?? ""} placeholder="Ex.: Supermercado Bom Dia" className="input" />
          </label>
          <button type="submit" className="btn-primary" disabled={pending}>
            Salvar nota
          </button>
        </form>
      )}

      {/* Câmera */}
      <section aria-labelledby="camera" className="card flex flex-col gap-3">
        <h2 id="camera" className="text-lg font-semibold">
          Ler QR Code
        </h2>
        <div className={`relative overflow-hidden rounded-xl bg-black ${camera === "off" ? "hidden" : "aspect-square sm:aspect-video"}`}>
          <video ref={videoRef} className="size-full object-cover" playsInline muted aria-label="Visualização da câmera" />
          {camera === "on" && (
            <div className="pointer-events-none absolute inset-[15%] rounded-2xl border-4 border-white/80" aria-hidden="true" />
          )}
          {camera === "starting" && (
            <p className="absolute inset-0 flex items-center justify-center text-sm text-white">Abrindo câmera…</p>
          )}
        </div>
        {camera === "on" && (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">Aponte para o QR Code no rodapé da nota. A leitura é automática.</p>
        )}
        {camera === "off" ? (
          <button type="button" onClick={startCamera} disabled={busy} className="btn-primary inline-flex items-center justify-center gap-2">
            <CameraIcon />
            Abrir câmera
          </button>
        ) : (
          <button type="button" onClick={stopCamera} className="btn-secondary">
            Fechar câmera
          </button>
        )}
        {camError && (
          <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400">
            <XCircleIcon className="mt-0.5 shrink-0" />
            {camError}
          </p>
        )}
      </section>

      {/* Alternativas */}
      <section aria-labelledby="alternativas" className="card flex flex-col gap-4">
        <h2 id="alternativas" className="text-lg font-semibold">
          Sem câmera?
        </h2>

        <div>
          <label
            className={`btn-secondary inline-flex w-full cursor-pointer items-center justify-center gap-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-500 ${busy ? "pointer-events-none opacity-60" : ""}`}
          >
            <ImageIcon />
            {imageBusy ? "Procurando QR Code…" : "Enviar foto do QR Code"}
            <input type="file" accept="image/*" onChange={onImage} disabled={busy} className="sr-only" />
          </label>
        </div>

        <form action={formAction} className="flex flex-col gap-2">
          <label htmlFor="raw" className="text-sm">
            Ou cole o link do QR Code ou a chave de acesso (44 dígitos)
          </label>
          <textarea
            id="raw"
            name="raw"
            required
            rows={3}
            maxLength={2000}
            placeholder="https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=3526…"
            className="input font-mono text-sm"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" disabled={busy} className="btn-primary">
            Adicionar nota
          </button>
        </form>
      </section>
    </div>
  );
}

function Result({ state }: { state: NfceState }) {
  if (state.status === "idle") return null;
  const styles = {
    created: { cls: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200", Icon: CheckCircleIcon, title: "Nota adicionada" },
    linked: { cls: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200", Icon: InfoIcon, title: "Já existia, vinculei sem duplicar" },
    duplicate: { cls: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200", Icon: AlertIcon, title: "Essa nota já foi adicionada" },
    error: { cls: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200", Icon: XCircleIcon, title: "Não deu certo" },
    needs_info: { cls: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200", Icon: AlertIcon, title: "Faltam dados" },
  }[state.status];
  return (
    <div className={`flex items-start gap-3 rounded-xl border p-3 ${styles.cls}`} role={state.status === "error" ? "alert" : "status"}>
      <styles.Icon className="mt-0.5 shrink-0" />
      <div>
        <p className="font-semibold">{styles.title}</p>
        <p className="text-sm">{state.message}</p>
      </div>
    </div>
  );
}
