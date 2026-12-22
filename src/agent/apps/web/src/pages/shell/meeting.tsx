import { Button, Dialog, DialogContent, DialogTitle, Input, Switch, Textarea } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { desktopBridge } from "../../lib/desktop";
import { rpcForSpace } from "../../lib/rpc";

type Phase = "setup" | "lobby" | "live" | "paused" | "notes";
type Props = { userId: string; spaceId: string; botId: string; name: string; es: boolean; close: () => void };
export function addressed(text: string, name: string) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ");
  const wake = words(name);
  return Boolean(wake && (" " + words(text) + " ").includes(" " + wake + " "));
}

export function Meeting({ userId, spaceId, botId, name, es, close }: Props) {
  const tr = (a: string, b: string) => (es ? a : b);
  const language = es ? "es" : "en";
  const bridge = desktopBridge()!;
  const voice = bridge.localVoice!;
  const call = bridge.meeting!;
  const rpc = rpcForSpace(spaceId);
  const [scope] = useState(() => ({ userId, spaceId, botId, threadId: crypto.randomUUID() }));
  const [phase, setPhase] = useState<Phase>("setup");
  const [url, setUrl] = useState(""),
    [guest, setGuest] = useState(name.slice(0, 60)),
    [wake, setWake] = useState(name.slice(0, 40));
  const [context, setContext] = useState(""),
    [consent, setConsent] = useState(false),
    [ready, setReady] = useState(false);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [muted, setMuted] = useState(false);
  const [gaps, setGaps] = useState(false);
  const gapWarning = tr("No se pudieron transcribir algunos fragmentos.", "Some segments could not be transcribed.");
  const [summary, setSummary] = useState(""),
    [notes, setNotes] = useState("");
  const [lines, setLines] = useState<string[]>([]),
    log = useRef<string[]>([]);
  const [task, setTask] = useState(""),
    [sending, setSending] = useState(false),
    [tasks, setTasks] = useState<string[]>([]);
  const nonce = useRef(crypto.randomUUID());
  const live = useRef(false),
    silent = useRef(false),
    mounted = useRef(true),
    generation = useRef(0);
  const inFlight = useRef<Promise<string> | null>(null);
  const pending = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const retrying = tr(
    "Falló la transcripción local. Se reintentará.",
    "Local transcription failed. Retrying.",
  );
  const issue = tr(
    "No se pudo completar la operación. Comprueba Meet, la sesión y los modelos.",
    "Could not complete the operation. Check Meet, your session and models.",
  );
  const request = async (command: Exclude<Parameters<typeof call>[0]["command"], "finish">, text?: string) => {
    const result = await call({ ...scope, command, text });
    if (typeof result !== "string") throw new Error("Unexpected meeting response");
    return result;
  };
  function cancel() {
    generation.current++;
    pending.current?.abort();
  }
  useEffect(() => {
    mounted.current = true;
    void voice
      .status()
      .then((status) => setReady(status.ready))
      .catch(() => setError(issue));
    return () => {
      mounted.current = live.current = false;
      cancel();
      void request("leave").catch(() => {});
    };
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines]);
  async function action(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (error) {
      setError(
        error instanceof Error && error.message.endsWith("Enable microphone after admission")
          ? tr(
              "Espera a que te admitan y activa el micrófono virtual en Meet antes de iniciar.",
              "Wait for admission and unmute the virtual microphone in Meet before starting.",
            )
          : issue,
      );
    } finally {
      setBusy(false);
    }
  }
  function model(mode: "check" | "reply" | "summary", transcript: string) {
    const controller = new AbortController();
    pending.current = controller;
    return rpc.threads.meeting(
      { userId, spaceId, botId, mode, language, context: mode === "check" ? "" : context, transcript },
      { signal: controller.signal },
    );
  }
  function append(line: string) {
    log.current = [...log.current, line];
    setLines(log.current);
  }
  async function reply(turn: number) {
    try {
      const result = await model("reply", log.current.join("\n").slice(-8000));
      if (generation.current !== turn || !live.current || silent.current) return;
      const spoken = await request("speak", result.answer);
      if (spoken && turn === generation.current) append(guest + ": " + spoken);
      else if (turn === generation.current) setError(issue);
    } catch {
      if (turn === generation.current) setError(issue);
    }
  }
  useEffect(() => {
    if (phase === "setup" || phase === "notes") return;
    let stopped = false,
      timer: number;
    async function poll() {
      try {
        const current = request("poll");
        inFlight.current = current;
        const text = await current.finally(() => {
          if (inFlight.current === current) inFlight.current = null;
        });
        if (!stopped) setError((previous) => (previous === retrying ? "" : previous));
        if (!stopped && live.current && text) {
          append("Meet · " + text);
          if (!silent.current && addressed(text, wake)) {
            cancel();
            const turn = generation.current;
            await request("hush");
            if (!stopped && live.current && !silent.current && turn === generation.current) void reply(turn);
          }
        }
      } catch (error) {
        if (stopped) return;
        if (error instanceof Error && error.message.endsWith("Meeting transcription retry")) {
          setError(retrying);
          timer = window.setTimeout(poll, 700);
          return;
        }
        if (error instanceof Error && error.message.endsWith("Meeting transcription skipped")) {
          setError("");
          setGaps(true);
          timer = window.setTimeout(poll, 700);
          return;
        }
        cancel();
        live.current = false;
        void request("leave").catch(() => {});
        setPhase("notes");
        setError(issue);
        return;
      }
      if (!stopped) timer = window.setTimeout(poll, 700);
    }
    timer = window.setTimeout(poll, 700);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [phase]);
  async function open() {
    await model("check", "");
    if (!mounted.current) return;
    await call({ ...scope, command: "open", consent, guest, url, language });
    if (!mounted.current) {
      await request("leave");
      return;
    }
    setPhase("lobby");
  }
  async function summarize() {
    if (mounted.current && log.current.length)
      setSummary((await model("summary", log.current.join("\n").slice(-40000))).answer);
  }
  async function finish() {
    live.current = false;
    cancel();
    setPhase("notes");
    const current = inFlight.current;
    try {
      const [last, tail] = await Promise.allSettled([current, call({ ...scope, command: "finish" })]);
      if (last.status === "fulfilled" && last.value) append("Meet · " + last.value);
      if (tail.status === "rejected") throw tail.reason;
      const text = typeof tail.value === "string" ? tail.value : tail.value.text;
      if (text) append("Meet · " + text);
      if (typeof tail.value !== "string") setGaps(true);
      if (last.status === "rejected") {
        const message = last.reason instanceof Error ? last.reason.message : "";
        if (message.endsWith("Meeting transcription skipped")) setGaps(true);
        else if (!message.endsWith("Meeting transcription retry")) throw last.reason;
      }
    } catch {
      setError(
        tr("No se pudo recuperar el final de la reunión.", "Could not recover the end of the meeting."),
      );
      return;
    } finally {
      await request("leave");
    }
    await summarize();
  }
  function save() {
    const content = [
      summary,
      notes,
      tr("Tareas iniciadas", "Started tasks"),
      ...tasks,
      tr("Transcripción", "Transcript"),
      ...(gaps ? [gapWarning] : []),
      ...lines,
    ].join("\n\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    a.download = "Meet-" + new Date().toISOString().slice(0, 10) + ".txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function startTask() {
    setSending(true);
    setError("");
    try {
      await rpc.taskInbox.start({ botId, text: task, clientNonce: nonce.current });
      setTasks((previous) => [...previous, task]);
      setTask("");
      nonce.current = crypto.randomUUID();
    } catch {
      setError(issue);
    } finally {
      setSending(false);
    }
  }
  const setup = phase === "setup",
    done = phase === "notes",
    paused = phase === "paused";
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && (setup || done) && !busy && !sending) close();
      }}
    >
      <DialogContent
        showCloseButton={(setup || done) && !busy && !sending}
        className="max-h-[90dvh] overflow-y-auto text-sm sm:max-w-xl"
      >
        <DialogTitle>Google Meet · {guest || name}</DialogTitle>
        {setup ? (
          <>
            <label>
              Google Meet
              <Input
                type="url"
                value={url}
                placeholder="https://meet.google.com/abc-defg-hij"
                onChange={(e) => setUrl(e.target.value.trim())}
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label>
                {tr("Nombre de invitado", "Guest name")}
                <Input maxLength={60} value={guest} onChange={(e) => setGuest(e.target.value)} />
              </label>
              <label>
                {tr("Responder al oír", "Answer when called")}
                <Input maxLength={40} value={wake} onChange={(e) => setWake(e.target.value)} />
              </label>
            </div>
            <label>
              {tr("Contexto público opcional", "Optional public context")}
              <Textarea maxLength={2000} value={context} onChange={(e) => setContext(e.target.value)} />
            </label>
            <p className="text-muted-foreground">
              {tr(
                "La voz se procesa en este PC. Para responder y resumir se envían texto de la reunión y contexto público al modelo configurado. Puede generar costes. El Mico no lee tu chat.",
                "Speech runs on this PC. Replies and summaries send meeting text and public context to the configured model. Charges may apply. The Mico cannot read your chat.",
              )}
            </p>
            <label className="flex items-center gap-3">
              <Switch checked={consent} onCheckedChange={setConsent} />
              {tr(
                "Todos aceptan la transcripción y el envío de texto al modelo.",
                "Everyone agrees to transcription and sending text to the model.",
              )}
            </label>
            {ready ? (
              <p>{tr("Voz local preparada", "Local voice ready")}</p>
            ) : (
              <Button
                disabled={busy}
                variant="outline"
                onClick={() =>
                  void action(async () => {
                    await voice.prepare();
                    setReady((await voice.status()).ready);
                  })
                }
              >
                {tr("Descargar modelos de voz", "Download voice models")}
              </Button>
            )}
            <Button
              disabled={
                busy ||
                !ready ||
                !consent ||
                !guest.trim() ||
                !addressed(wake, wake) ||
                !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url)
              }
              onClick={() => void action(open)}
            >
              {tr("Abrir Meet como invitado", "Open Meet as a guest")}
            </Button>
          </>
        ) : phase === "lobby" ? (
          <>
            <p>
              {tr("Solicita entrar como", "Ask to join as")} {guest}.{" "}
              {tr(
                "Tras la admisión, activa el micrófono virtual en Meet. Al iniciar, el Mico anunciará que es una IA antes de escuchar.",
                "Once admitted, unmute the virtual microphone in Meet. On start, the Mico will disclose it is AI before listening.",
              )}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  if (!(await request("start"))) throw new Error();
                  live.current = true;
                  setPhase("live");
                })
              }
            >
              {tr("Ya me admitieron · Presentarse e iniciar", "Admitted · Introduce and start")}
            </Button>
            <Button variant="outline" disabled={busy} onClick={close}>
              {tr("Cancelar", "Cancel")}
            </Button>
          </>
        ) : (
          <>
            {!done && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      cancel();
                      live.current = false;
                      await request(paused ? "resume" : "pause");
                      live.current = paused;
                      setPhase(paused ? "live" : "paused");
                    })
                  }
                >
                  {paused ? tr("Reanudar", "Resume") : tr("Pausar", "Pause")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    silent.current = !muted;
                    setMuted(!muted);
                    cancel();
                    void request("hush").catch(() => setError(issue));
                  }}
                >
                  {muted ? tr("Activar voz", "Unmute") : tr("Silenciar", "Mute")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    cancel();
                    void request("hush").catch(() => setError(issue));
                  }}
                >
                  {tr("Interrumpir", "Hush")}
                </Button>
                <Button disabled={busy} onClick={() => void action(finish)}>
                  {tr("Salir y resumir", "Leave and summarize")}
                </Button>
              </div>
            )}
            {done && (
              <div className="whitespace-pre-wrap">
                {busy ? tr("Preparando resumen…", "Preparing summary…") : summary}
              </div>
            )}
            {done && !busy && !summary && lines.length > 0 && (
              <Button onClick={() => void action(summarize)}>
                {tr("Generar resumen", "Generate summary")}
              </Button>
            )}
            {done && log.current.join("\n").length > 40000 && (
              <p>
                {tr(
                  "El resumen usa los últimos 40 000 caracteres. La exportación incluye todo.",
                  "Summary covers the last 40,000 characters. Export includes all.",
                )}
              </p>
            )}
            <h3>{tr("Transcripción", "Transcript")}</h3>
            {gaps && <p role="alert">{gapWarning}</p>}
            {!done && (
              <p role="status">
                {paused
                  ? tr("En pausa", "Paused")
                  : muted
                    ? tr("Solo transcripción", "Transcript only")
                    : tr("Escuchando · Di ", "Listening · Say ") + wake}
              </p>
            )}
            <div className="max-h-48 min-h-16 space-y-2 overflow-auto rounded-lg bg-muted p-3">
              {lines.map((line, i) => (
                <div key={i} className="break-words">
                  {line}{" "}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={sending || !!task}
                    onClick={() => setTask(line.replace(/^Meet · /, ""))}
                  >
                    {tr("Revisar como tarea", "Review as task")}
                  </Button>
                </div>
              ))}
              <div ref={end} />
            </div>
            <label>
              {tr("Notas privadas", "Private notes")}
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
            {tasks.map((text, i) => (
              <p key={i}>✓ {text}</p>
            ))}
            <label>
              {tr(
                "Revisa la tarea antes de enviarla al Mico",
                "Review the task before sending it to the Mico",
              )}
              <Textarea
                maxLength={16000}
                disabled={sending}
                value={task}
                onChange={(e) => {
                  setTask(e.target.value);
                  nonce.current = crypto.randomUUID();
                }}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={!task.trim() || sending} onClick={() => void startTask()}>
                {tr("Iniciar tarea", "Start task")}
              </Button>
              <Button variant="outline" onClick={save}>
                {tr("Guardar notas y transcripción (.txt)", "Save notes and transcript (.txt)")}
              </Button>
            </div>
            <p className="text-muted-foreground">
              {tr(
                "Guarda antes de cerrar o cambiar de chat. Las notas solo se conservan en la descarga.",
                "Save before closing or switching chats. Notes are kept only in the download.",
              )}
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
