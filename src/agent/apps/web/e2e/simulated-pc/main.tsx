import "../../src/lib/zod-config";
import { I18nProvider } from "@lingui/react";
import {
  BotAvatar,
  Button,
  buttonVariants,
  DEFAULT_BOT_AVATAR_COLOR,
  TooltipProvider,
} from "@mycellios/ui-web";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { FileText, MessageCircle, Monitor, Square } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { SideConversationView } from "../../src/components/SideConversationView";
import { ThreadStatusMark } from "../../src/components/ThreadStatusMark";
import { readComposerDraft, writeComposerDraft } from "../../src/lib/composer-draft";
import { activateUiLocale, i18n } from "../../src/lib/i18n";
import { queryClient } from "../../src/lib/query";
import { createSpaceRpc } from "../../src/lib/rpc";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import "../../src/styles.css";
import "./local.css";

type Snapshot = {
  botId: string;
  spaceId: string;
  name: string;
  prompt: string;
  state: "pending" | "active" | "stopped" | "revoked" | "expired" | "disconnected";
  phase: "idle" | "consent" | "working" | "approval";
  deadline: number | null;
  canResume: boolean;
  firstTurn: boolean;
  revision: number;
  notice: string;
  document?: { text: string; version: number };
};
type Action = "permit" | "decline" | "stop" | "revoke" | "disconnect" | "reconnect";
const device = location.pathname === "/pc";
const queryKey = ["simulated-pc", device] as const;
const access = {
  pending: "Sin acceso al PC",
  active: "Acceso temporal",
  stopped: "Acceso cerrado",
  revoked: "Acceso revocado",
  expired: "Acceso caducado",
  disconnected: "PC desconectado",
};

async function getState(signal: AbortSignal): Promise<Snapshot> {
  const response = await fetch(device ? "/__pc/state?device=1" : "/__pc/state", {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
  });
  if (!response.ok) throw new Error();
  const next: Snapshot = await response.json();
  const previous = queryClient.getQueryData<Snapshot>(queryKey);
  if (
    !Number.isSafeInteger(next.revision) ||
    (previous && next.revision < previous.revision) ||
    (device && !next.document)
  ) {
    throw new Error();
  }
  return next;
}

function Exercise() {
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [warning, setWarning] = useState("");
  const { data, isError, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => getState(signal),
    refetchInterval: 600,
    refetchIntervalInBackground: true,
    enabled: !busy,
    networkMode: "always",
    retry: false,
  });

  async function control(action: Action) {
    if (
      !data ||
      sending.current ||
      (isError && action !== "stop") ||
      (!device && action !== "stop")
    )
      return;
    sending.current = true;
    setBusy(true);
    setWarning("");
    try {
      await queryClient.cancelQueries({ queryKey });
      const response = await fetch("/__pc/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, revision: data.revision }),
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 409)
        setWarning("El turno cambió. Revisa el estado antes de continuar.");
      else if (!response.ok) throw new Error();
    } catch {
      setWarning("No se pudo confirmar la acción. Comprueba el estado antes de repetirla.");
    } finally {
      await refetch();
      sending.current = false;
      setBusy(false);
    }
  }

  if (!data)
    return (
      <p className="p-4" role="status">
        {isError ? "Sin conexión con el ensayo. Reintentando…" : "Cargando el ensayo local…"}
      </p>
    );
  const running = data.phase !== "idle";
  const active = data.state === "active";
  const consent = data.phase === "consent" && data.state !== "disconnected";
  const offline = data.state === "disconnected";
  const until =
    active && data.deadline ? new Date(data.deadline).toLocaleTimeString("es-ES") : null;
  return (
    <main className="exercise">
      <header className="row border-b border-border">
        {device ? (
          <Monitor aria-hidden size={28} />
        ) : (
          <BotAvatar identity="mico" color={DEFAULT_BOT_AVATAR_COLOR} size={36} />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="font-medium">{device ? "PC simulado" : data.name}</h1>
          <p className="text-xs text-muted-foreground">
            {device ? "Modelo simulado" : "Modelo y PC simulados"}
          </p>
        </div>
        <a className={buttonVariants({ variant: "outline" })} href={device ? "/" : "/pc"}>
          {device ? <MessageCircle aria-hidden /> : <Monitor aria-hidden />}
          {device ? "Volver al chat" : "Ver PC"}
        </a>
      </header>
      <div className="row text-sm">
        <div className="min-w-0 flex-1" role="status">
          <div className="flex flex-wrap items-center gap-2">
            {running && (
              <ThreadStatusMark status={data.phase === "working" ? "working" : "waiting"} />
            )}
            {isError
              ? "Estado sin actualizar"
              : consent
                ? "Permiso pendiente en el PC"
                : access[data.state]}
            {!isError && until && <span>hasta las {until}</span>}
          </div>
          {!isError && data.notice && <p className="text-muted-foreground">{data.notice}</p>}
          {!device && !isError && data.firstTurn && !offline && (
            <p className="text-muted-foreground">
              Revisa el texto entre comillas, envía el mensaje y abre «Ver PC» para dar permiso.
            </p>
          )}
        </div>
        {running && (
          <Button variant="destructive" disabled={busy} onClick={() => control("stop")}>
            <Square aria-hidden fill="currentColor" />
            Detener
          </Button>
        )}
      </div>
      {(isError || warning) && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {isError ? "Sin conexión con el ensayo. Reintentando…" : warning}
        </p>
      )}
      {device ? (
        <div className="rk-scroll min-h-0 overflow-y-auto">
          {!isError && consent && (
            <section className="bg-muted px-4 py-3 text-sm">
              <h2 className="font-medium">¿Permites que {data.name} acceda a este documento?</h2>
              <p>
                Podrá leerlo durante 2 minutos. Para cambiar el texto tendrás que aprobar la
                propuesta en el chat.
              </p>
              <div className="row">
                <Button disabled={busy} onClick={() => control("permit")}>
                  Permitir acceso
                </Button>
                <Button disabled={busy} variant="outline" onClick={() => control("decline")}>
                  Rechazar
                </Button>
              </div>
            </section>
          )}
          {!isError && (
            <div className="row">
              {active && (
                <Button disabled={busy} variant="outline" onClick={() => control("revoke")}>
                  Revocar acceso
                </Button>
              )}
              <Button
                disabled={busy || (offline && running)}
                variant="ghost"
                onClick={() => control(offline ? "reconnect" : "disconnect")}
              >
                {offline ? "Volver a conectar" : "Desconectar"}
              </Button>
            </div>
          )}
          {data.document && (
            <article className="border-t border-border px-4 py-4">
              <h2 className="flex items-center gap-2 font-medium">
                <FileText size={18} aria-hidden />
                Reunión de equipo.txt
                <span className="ms-auto text-sm text-muted-foreground">
                  Versión {data.document.version}
                </span>
              </h2>
              <p className="mt-4 whitespace-pre-wrap">{data.document.text}</p>
            </article>
          )}
        </div>
      ) : (
        <Chat key={data.botId} data={data} unavailable={isError || busy} />
      )}
    </main>
  );
}

function Chat({ data, unavailable }: { data: Snapshot; unavailable: boolean }) {
  const client = useMemo(() => createSpaceRpc(data.spaceId), [data.spaceId]);
  const draftKey = `bot:${data.botId}`;
  const container = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [recovery, setRecovery] = useState<"ready" | "occupied" | "restored">("ready");
  const initial = useRef(data);
  const canSend = !unavailable && data.phase === "idle";
  useLayoutEffect(() => {
    // A second tab may take the PC offline again without remounting this chat.
    if (!data.canResume) setRecovery("ready");
  }, [data.canResume]);
  useLayoutEffect(() => {
    const marker = `simulated-pc.example.${draftKey}`;
    let offered = false;
    try {
      offered = localStorage.getItem(marker) === "1";
      localStorage.setItem(marker, "1");
    } catch {
      // The native draft also works in memory when storage is unavailable.
    }
    if (initial.current.firstTurn && !offered && !readComposerDraft(draftKey)) {
      writeComposerDraft(draftKey, initial.current.prompt);
    }
    setGeneration(1);
  }, [draftKey]);
  useLayoutEffect(() => {
    if (generation > 1)
      container.current?.querySelector<HTMLTextAreaElement>("form textarea")?.focus();
  }, [generation]);

  function resume() {
    const field = container.current?.querySelector<HTMLTextAreaElement>("form textarea");
    if (!field || field.value || readComposerDraft(draftKey)) {
      setRecovery("occupied");
      field?.focus();
      return;
    }
    writeComposerDraft(draftKey, data.prompt);
    setRecovery("restored");
    setGeneration((value) => value + 1);
  }

  return (
    <SpaceRpcProvider spaceId={data.spaceId} client={client}>
      {data.canResume && !unavailable && !data.firstTurn && (
        <div className="row text-sm">
          {recovery !== "restored" && (
            <Button variant="outline" onClick={resume}>
              Retomar
            </Button>
          )}
          <p className="min-w-0 flex-1 text-muted-foreground" role="status">
            {recovery === "occupied"
              ? "Se conserva tu borrador. Vacíalo para recuperar la petición anterior."
              : recovery === "restored"
                ? "Petición recuperada. Revísala antes de enviarla."
                : "Recupera la petición sin enviarla."}
          </p>
        </div>
      )}
      <div
        ref={container}
        className="conversation"
        aria-busy={unavailable}
        data-approval={data.phase === "approval" && data.state === "active" && !unavailable}
        data-can-send={canSend}
        onInput={() => setRecovery("ready")}
        onSubmitCapture={(event) => {
          if (!canSend) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onKeyDownCapture={(event) => {
          if (
            !canSend &&
            event.target instanceof HTMLTextAreaElement &&
            event.key === "Enter" &&
            !event.shiftKey
          ) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        {generation > 0 && (
          <SideConversationView
            key={generation}
            embedded
            botId={data.botId}
            title={data.name}
            micoName={data.name}
            client={client}
            onOpenInChat={() => {}}
            onClose={() => {}}
          />
        )}
      </div>
    </SpaceRpcProvider>
  );
}

document.title = device ? "PC simulado · Mycellios" : "Chat · Mycellios";
const root = createRoot(document.getElementById("root")!);
void activateUiLocale("es").then((locale) => {
  if (locale !== "es")
    return root.render(<p role="alert">No se pudo cargar el idioma español. Recarga la página.</p>);
  root.render(
    <I18nProvider i18n={i18n}>
      <BrowserRouter>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Exercise />
          </TooltipProvider>
        </QueryClientProvider>
      </BrowserRouter>
    </I18nProvider>,
  );
});
