import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input, NativeSelect, Textarea } from "@mycellios/ui-web";
import { Plus, Trash2, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "../../lib/rpc";
import {
  DEMO_FORMATS, MAX_SCENES, emptyForm, emptyScene, fromJson, hasAdvancedActions, hasContent, toInput, validate,
  type DemoForm, type DemoFormat, type DemoInput, type Issue, type SceneForm,
} from "./demo-studio-model";
import { StoreAppHeader } from "./StoreAppHeader";
import "./studio-ia.css";
import "./demo-studio.css";

type Action = "info" | "quote" | "execute" | "status" | "content" | "done";
type Reply = {
  status?: string; code?: string; message?: string; viewer?: string; maxSeconds?: number; serviceFeeBasisPoints?: number;
  maximumMicrounits?: number; expiresAt?: number; token?: string; url?: string; data?: string;
  response?: { formats?: string[]; seconds?: number; mycellios?: { creditsMicrounits?: number } };
};
type CatalogIssue = "" | "disabled" | "connection" | "unavailable";
type Quote = { maximumMicrounits: number; token: string; expiresAt: number; input: DemoInput; format: DemoFormat; voice: boolean };
/** Everything needed to re-send the one purchase unchanged. Saved before execute, so a reload can recover it. */
type Purchase = { key: string; input: DemoInput; quoteToken: string; expiresAt: number; savedAt: number };
/** How long a missing purchase keeps being re-read before it counts as never submitted (an execute may still be in flight). */
const MISSING_GRACE_MS = 3 * 60_000;
function readPurchase(raw: string | null): Purchase | null {
  try {
    const value = JSON.parse(raw ?? "") as Partial<Purchase>;
    if (typeof value.key !== "string" || !KEY_SHAPE.test(value.key) || typeof value.quoteToken !== "string" || !value.input || typeof value.input !== "object"
      || !Number.isFinite(value.expiresAt) || !Number.isFinite(value.savedAt)) return null;
    return value as Purchase;
  } catch { return null; }
}
const KEY_SHAPE = /^[a-f0-9-]{36}$/;
const POLL_DELAYS_MS = [2000, 4000, 6000, 10_000, 15_000];
/** Errors the API raises before anything reaches the service: no purchase can exist. */
const NOTHING_SENT = new Set(["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "PRECONDITION_FAILED"]);
const errorCode = (error: unknown) => (error && typeof error === "object" && "code" in error ? String(error.code) : "");
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));

export function DemoStudio({ onBack }: { onBack: () => void }) {
  const { t, i18n } = useLingui();
  const [form, setForm] = useState<DemoForm>(emptyForm);
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState("");
  const [catalog, setCatalog] = useState<CatalogIssue>("");
  const [ready, setReady] = useState(false);
  const [maxSeconds, setMaxSeconds] = useState(180);
  const [feePercent, setFeePercent] = useState(4);
  const [showIssues, setShowIssues] = useState(false);
  const [quote, setQuote] = useState<Quote>();
  const [refusal, setRefusal] = useState("");
  const [pending, setPending] = useState("");
  const [failure, setFailure] = useState("");
  const [result, setResult] = useState<NonNullable<Reply["response"]>>();
  const [videoUrl, setVideoUrl] = useState("");
  const [videoGone, setVideoGone] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [payment, setPayment] = useState("");
  const key = useRef("");
  const purchase = useRef<Purchase | null>(null);
  const resent = useRef(false);
  const fetching = useRef(false);
  const doneInFlight = useRef(false);
  const checkoutKey = useRef("");
  const viewer = useRef("");
  const recoveryKey = useRef("");
  const lock = useRef(false);
  const alive = useRef(true);
  const blobUrl = useRef("");

  const call = useCallback(async (action: Action, payload?: unknown, withKey = false) =>
    await rpc.models.mycelliosDemoVideo({
      action, ...(action !== "info" ? { expectedUserId: viewer.current } : {}),
      payload: JSON.stringify(payload ?? {}), ...(withKey ? { key: key.current } : {}),
    }) as Reply, []);
  async function act(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { await work(); }
    catch { if (alive.current) setError(t`Something went wrong. If a recording is already in progress, do not send it again; check its status instead.`); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const forgetKey = () => { if (recoveryKey.current) sessionStorage.removeItem(recoveryKey.current); key.current = ""; purchase.current = null; resent.current = false; };
  const dropVideo = () => { if (blobUrl.current) URL.revokeObjectURL(blobUrl.current); blobUrl.current = ""; setVideoUrl(""); };

  const refusalText = (code?: string, detail?: string) => {
    switch (code) {
      case "demo_video_too_long": return t`This recording would run longer than the ${maxSeconds} second limit. Shorten the scenes, actions or voiceover.`;
      case "demo_video_rejected": return detail ? t`The recorder could not use this site or screenplay: ${detail}` : t`The recorder could not use this site or screenplay.`;
      case "demo_video_busy": return t`The recorder is busy right now. Try again in a few minutes.`;
      case "demo_video_unavailable": return t`The recorder is unavailable right now. Try again later.`;
      case "demo_video_failed": return detail ? t`The recording failed: ${detail}` : t`The recording could not be completed.`;
      case "demo_video_job_missing": return t`The recording could not be completed.`;
      case "insufficient_contribution_credits": return t`You do not have enough Credits. Add Credits and see the price again.`;
      default: return t`The price changed or expired. See the price again to continue.`;
    }
  };

  /** One status answer: completed fetches the video; anything else keeps polling or ends honestly. */
  function accept(reply: Reply) {
    if (reply.status === "completed") { setPending(""); setResult(reply.response ?? {}); void fetchVideo(reply.response); return; }
    if (reply.status === "not_submitted") {
      forgetKey(); setPending(""); setQuote(undefined);
      setFailure(reply.code ? refusalText(reply.code, reply.message) : t`The recording was not started.`);
      return;
    }
    if (reply.status === "failed") {
      forgetKey(); setPending("");
      setFailure(reply.code ? refusalText(reply.code, reply.message) : t`The recording could not be completed.`);
      return;
    }
    setPending(reply.status === "running" ? "running" : "reconciling");
  }

  /**
   * A status read. "Not found" is not proof of anything while the execute that created the purchase may
   * still be in flight (or its answer was lost): the same key, request and quote are sent again, which the
   * service answers with the same purchase and never a second one. Once the quote has expired that is no
   * longer possible, so status keeps being read for a bounded window before it counts as never submitted.
   */
  async function onStatus(reply: Reply) {
    const saved = purchase.current;
    if (reply.status !== "not_submitted" || !saved) { accept(reply); return; }
    if (Date.now() < saved.expiresAt && !resent.current) {
      resent.current = true; setPending("reconciling");
      try {
        const again = await call("execute", { input: saved.input, quoteToken: saved.quoteToken }, true);
        // Only a purchase the service can show leaves the window early. "Not submitted" here can still be
        // a race with the first execute (or an expired quote), so it never clears the key.
        if (alive.current && again.status !== "not_submitted") accept(again);
      }
      catch { /* stays pending; status keeps being read */ }
      return;
    }
    if (Date.now() > Math.max(saved.expiresAt, saved.savedAt) + MISSING_GRACE_MS) { accept(reply); return; }
    setPending("reconciling");
  }

  async function fetchVideo(response: Reply["response"]) {
    if (fetching.current) return;
    fetching.current = true; setLoadingVideo(true); setVideoGone(false); setError("");
    const format = DEMO_FORMATS.find(item => item === response?.formats?.[0]);
    try {
      const value = await call("content", { idempotencyKey: key.current, ...(format ? { format } : {}) });
      if (!alive.current || !value.data) return;
      dropVideo();
      blobUrl.current = URL.createObjectURL(new Blob([bytesOf(value.data) as BlobPart], { type: "video/mp4" }));
      setVideoUrl(blobUrl.current);
    } catch (cause) {
      if (alive.current) {
        // The service no longer has it: the purchase is over, so its key must never serve another demo.
        if (errorCode(cause) === "NOT_FOUND") { setVideoGone(true); forgetKey(); } else setError(t`The video could not be loaded. Try again.`);
      }
    } finally { fetching.current = false; if (alive.current) setLoadingVideo(false); }
  }

  async function loadInfo() {
    await act(async () => {
      setCatalog("");
      let reply: Reply;
      try { reply = await call("info"); }
      catch (cause) {
        if (alive.current) { const code = errorCode(cause); setCatalog(code === "PRECONDITION_FAILED" ? "disabled" : code === "UNAUTHORIZED" ? "connection" : "unavailable"); }
        return;
      }
      if (!alive.current) return;
      if (typeof reply.maxSeconds === "number") setMaxSeconds(reply.maxSeconds);
      if (typeof reply.serviceFeeBasisPoints === "number") setFeePercent(reply.serviceFeeBasisPoints / 100);
      if (!reply.viewer) { setCatalog("unavailable"); return; }
      viewer.current = reply.viewer; recoveryKey.current = "demo-studio-" + reply.viewer; setReady(true);
      // A purchase started before a reload is only ever read back, never submitted again.
      const saved = readPurchase(sessionStorage.getItem(recoveryKey.current));
      if (saved) {
        purchase.current = saved; key.current = saved.key; setPending("reconciling");
        const status = await call("status", { idempotencyKey: saved.key });
        if (alive.current) await onStatus(status);
      }
    });
  }

  useEffect(() => {
    alive.current = true; void loadInfo();
    return () => { alive.current = false; if (blobUrl.current) URL.revokeObjectURL(blobUrl.current); };
  }, []);
  // Status reads back off from 2 s to 15 s and pause while the tab is hidden.
  const polling = Boolean(pending) && pending !== "submitting";
  useEffect(() => {
    if (!polling) return;
    let attempt = 0; let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(async () => {
        if (!document.hidden) await act(async () => { const reply = await call("status", { idempotencyKey: key.current }); if (alive.current) await onStatus(reply); });
        attempt += 1; if (alive.current) next();
      }, POLL_DELAYS_MS[Math.min(attempt, POLL_DELAYS_MS.length - 1)]);
    };
    next();
    return () => clearTimeout(timer);
  }, [polling]);
  // Any edit invalidates the price the person saw.
  useEffect(() => { setQuote(undefined); setRefusal(""); }, [form]);

  const issues = validate(form);
  const unsaved = !finished && (hasContent(form) || Boolean(pending) || Boolean(videoUrl && !saved));
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const issueText = (issue: Issue) => {
    const n = "scene" in issue ? issue.scene : 0;
    switch (issue.code) {
      case "url_missing": return t`Enter the address of the site to record.`;
      case "url_invalid": return t`The site must be a public https address on the default port, without a login or a # part.`;
      case "url_private": return t`Use a public website. Local, internal and private addresses cannot be recorded.`;
      case "title_long": return t`The brand name can have up to 120 characters.`;
      case "scenes_none": return t`Add at least one scene.`;
      case "scenes_many": return t`Use at most ${MAX_SCENES} scenes.`;
      case "path": return t`Scene ${n}: the page must be a path on the same site, starting with a single /.`;
      case "caption": return t`Scene ${n}: the caption can have up to 300 characters.`;
      case "voiceover": return t`Scene ${n}: the voiceover can have up to 600 characters.`;
      case "selector": return t`Scene ${n}: selectors can have up to 500 characters.`;
      default: return t`Scene ${n}: add a page, caption, voiceover or action.`;
    }
  };

  const editScene = (index: number, patch: Partial<SceneForm>) =>
    setForm(current => ({ ...current, scenes: current.scenes.map((scene, i) => (i === index ? { ...scene, ...patch } : scene)) }));
  const moveScene = (index: number, by: -1 | 1) => setForm(current => {
    const scenes = [...current.scenes]; const target = index + by;
    if (target < 0 || target >= scenes.length) return current;
    [scenes[index], scenes[target]] = [scenes[target]!, scenes[index]!];
    return { ...current, scenes };
  });
  const editable = !pending && !result;

  function toggleJson() {
    if (!jsonMode) { setJsonText(JSON.stringify(toInput(form), null, 2)); setJsonError(""); }
    setJsonMode(!jsonMode);
  }
  function editJson(text: string) {
    setJsonText(text);
    // Any edit, valid or not, invalidates the price the person saw.
    setQuote(undefined); setRefusal("");
    const parsed = fromJson(text);
    if ("error" in parsed) {
      setJsonError(parsed.error === "syntax" ? t`This is not valid JSON.` : parsed.error === "unknown_field"
        ? t`Only url, title, format, voice and scenes are allowed at the top level.` : parsed.error === "format"
          ? t`The format must be 16x9, 9x16 or 1x1.` : parsed.error === "scene_field"
            ? t`Scene fields can only be url, caption, voiceover, focus, actions, motion (true or false) and zoom (1 to 4).` : parsed.error === "actions"
              ? t`Each action must be a click, hover, move, scroll, type, press or wait with the fields the recorder expects, up to 24 per scene.` : parsed.error === "voice"
                ? t`Voice must be true or false.` : t`The screenplay needs a scenes list, and every scene must be an object with text fields.`);
      return;
    }
    setJsonError(""); setForm(parsed.form);
  }

  function seePrice() {
    setShowIssues(true);
    if (issues.length) return;
    const input = toInput(form);
    void act(async () => {
      setRefusal(""); setFailure("");
      let reply: Reply;
      try { reply = await call("quote", input); }
      catch (cause) {
        if (!alive.current) return;
        const code = errorCode(cause);
        setError(code === "BAD_REQUEST" ? t`The recorder cannot use this screenplay as written. Check the site and scenes. No Credits were charged.`
          : code === "FORBIDDEN" || code === "UNAUTHORIZED" ? t`Your account changed. Reopen Demo Studio to continue. No Credits were charged.`
            : t`The price could not be checked right now. Try again. No Credits were charged.`);
        return;
      }
      if (!alive.current) return;
      if (reply.status === "refused") { setRefusal(refusalText(reply.code, reply.message)); return; }
      if (!Number.isSafeInteger(reply.maximumMicrounits) || !reply.token) { setError(t`The price is unavailable right now. Nothing was charged.`); return; }
      setQuote({ maximumMicrounits: reply.maximumMicrounits!, token: reply.token, expiresAt: Number(reply.expiresAt) || 0, input, format: form.format, voice: form.voice });
    });
  }

  function create() {
    if (!quote) return;
    const accepted = quote;
    // The price card goes away the moment it is used; no later outcome can bring a stale one back.
    setQuote(undefined);
    void act(async () => {
      // The key is saved before the purchase is sent; a reload then only reads this key's status.
      key.current ||= crypto.randomUUID();
      purchase.current = { key: key.current, input: accepted.input, quoteToken: accepted.token, expiresAt: accepted.expiresAt, savedAt: Date.now() };
      resent.current = false;
      sessionStorage.setItem(recoveryKey.current, JSON.stringify(purchase.current));
      setPending("submitting"); setResult(undefined); setFailure(""); dropVideo(); setSaved(false);
      let reply: Reply;
      try { reply = await call("execute", { input: accepted.input, quoteToken: accepted.token }, true); }
      catch (cause) {
        if (!alive.current) return;
        if (NOTHING_SENT.has(errorCode(cause))) { forgetKey(); setPending(""); setError(t`The recording was not started. Nothing was sent and no Credits were charged. See the price again to continue.`); return; }
        // The service may have accepted it: only its status under the same key can say.
        setPending("reconciling"); return;
      }
      if (alive.current) accept(reply);
    });
  }

  /** Tells the service the file is held. Its own guard: nothing else in flight may drop it, and it is only marked saved once done succeeded. */
  async function finish() {
    if (doneInFlight.current || finished || !key.current) return;
    doneInFlight.current = true; setFinishing(true); setError("");
    try {
      try { await call("done", { idempotencyKey: key.current }); }
      catch (cause) { if (errorCode(cause) !== "NOT_FOUND") throw cause; }
      if (!alive.current) return;
      forgetKey(); setSaved(true); setFinished(true);
    } catch {
      if (alive.current) setError(t`The service's copy could not be released yet. Press Finish to try again.`);
    } finally { doneInFlight.current = false; if (alive.current) setFinishing(false); }
  }
  function startOver() {
    // A new demo is a new purchase: the old key (and its settled purchase) never carries over.
    forgetKey(); dropVideo(); setForm(emptyForm()); setResult(undefined); setFinished(false); setSaved(false); setFailure("");
    setVideoGone(false); setShowIssues(false); setJsonMode(false); setJsonError(""); setError(""); setConfirmLeave(false); setQuote(undefined); setRefusal("");
  }

  const creditsUsed = new Intl.NumberFormat(i18n.locale || "en", { maximumFractionDigits: 6 }).format((result?.mycellios?.creditsMicrounits ?? 0) / 1_000_000);
  const seconds = result?.seconds ?? 0;
  const credits = (microunits: number) => new Intl.NumberFormat(i18n.locale || "en", { maximumFractionDigits: 6 }).format(microunits / 1_000_000);
  const price = quote ? credits(quote.maximumMicrounits) : "";
  const pendingText = pending === "running" ? t`Your demo is being recorded. This can take a few minutes.` : pending === "submitting" ? t`Sending your demo to the recorder…` : t`Checking the result and its cost. There is no need to send it again.`;

  return <section className="studio-ia demo-studio">
    <StoreAppHeader title={t`Demo Studio`} subtitle={t`Turn a public website into a narrated demo video.`}
      onBack={() => { if (unsaved) setConfirmLeave(true); else onBack(); }} />
    {confirmLeave ? <div role="alertdialog" aria-label={t`Leave Demo Studio?`} className="demo-studio-leave">
      <p>{pending ? t`Your recording is still being made. You can come back to this page in this tab and it will pick up where it left off.`
        : videoUrl && !saved ? t`You have not downloaded your video yet. If you leave, you can fetch it again from this tab for 24 hours.`
          : t`Your screenplay has not been used yet. If you leave, it is lost.`}</p>
      <div className="demo-studio-row">
        <Button variant="secondary" onClick={() => setConfirmLeave(false)}>{t`Stay`}</Button>
        <Button onClick={onBack}>{t`Leave`}</Button>
      </div>
    </div> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {catalog ? <div className="studio-ia-unavailable" role="status">
      <Video size={24} strokeWidth={1.5} aria-hidden="true" />
      <h2>{catalog === "disabled" ? t`Demo Studio is not active yet` : catalog === "connection" ? t`Connect your Mycellios account` : t`Demo Studio is unavailable right now`}</h2>
      <p>{catalog === "disabled" ? t`Recording demo videos is not enabled in this environment.` : catalog === "connection" ? t`Check your Mycellios connection in Connections and try again.`
        : t`The service is temporarily unavailable. You can try again without sending anything.`} <Trans>No Credits have been spent.</Trans></p>
      <Button variant="secondary" disabled={busy} onClick={() => void loadInfo()}>{busy ? t`Checking…` : catalog === "disabled" ? t`Check availability` : t`Try again`}</Button>
    </div> : null}
    {busy && !ready && !catalog ? <p role="status" className="text-sm text-muted-foreground">{t`Loading…`}</p> : null}

    {ready ? <>
      {editable ? <>
        <div className="demo-studio-row demo-studio-toolbar">
          <Button variant="ghost" aria-pressed={jsonMode} disabled={busy || Boolean(jsonMode && jsonError)} onClick={toggleJson}>
            {jsonMode ? t`Back to the form` : t`Advanced: edit JSON`}
          </Button>
        </div>
        {jsonMode ? <label className="block text-sm"><Trans>Screenplay (JSON)</Trans>
          <Textarea className="mt-2 demo-studio-json" spellCheck={false} value={jsonText} disabled={busy} onChange={event => editJson(event.target.value)} />
          {jsonError ? <span role="alert" className="text-sm text-destructive">{jsonError}</span> : null}
        </label> : <>
          <label className="block text-sm"><Trans>Site to record</Trans>
            <Input className="mt-2" inputMode="url" placeholder="https://example.com" value={form.url} disabled={busy} onChange={event => setForm({ ...form, url: event.target.value })} />
          </label>
          <label className="block text-sm"><Trans>Brand name (optional)</Trans>
            <Input className="mt-2" maxLength={120} value={form.title} disabled={busy} onChange={event => setForm({ ...form, title: event.target.value })} />
          </label>
          <label className="block text-sm"><Trans>Format</Trans>
            <NativeSelect className="mt-2 w-full" value={form.format} disabled={busy} onChange={event => setForm({ ...form, format: event.target.value as DemoFormat })}>
              <option value="16x9">{t`Landscape 16:9`}</option><option value="9x16">{t`Vertical 9:16`}</option><option value="1x1">{t`Square 1:1`}</option>
            </NativeSelect>
          </label>
          <label className="demo-studio-check text-sm">
            <input type="checkbox" checked={form.voice} disabled={busy} onChange={event => setForm({ ...form, voice: event.target.checked })} />
            <span><Trans>Add a voiceover</Trans> <span className="text-muted-foreground"><Trans>(English only)</Trans></span></span>
          </label>
          <ol className="demo-studio-scenes" aria-label={t`Scenes`}>
            {form.scenes.map((scene, index) => { const n = index + 1; return <li key={index} className="demo-studio-scene">
              <div className="demo-studio-row"><h2>{t`Scene ${n}`}</h2>
                <span className="demo-studio-spacer" />
                <Button variant="ghost" size="sm" aria-label={t`Move scene ${n} up`} disabled={busy || index === 0} onClick={() => moveScene(index, -1)}>↑</Button>
                <Button variant="ghost" size="sm" aria-label={t`Move scene ${n} down`} disabled={busy || index === form.scenes.length - 1} onClick={() => moveScene(index, 1)}>↓</Button>
                <Button variant="ghost" size="icon" aria-label={t`Remove scene ${n}`} disabled={busy || form.scenes.length === 1}
                  onClick={() => setForm({ ...form, scenes: form.scenes.filter((_, i) => i !== index) })}><Trash2 size={16} aria-hidden="true" /></Button>
              </div>
              <label className="block text-sm"><Trans>Page on the site (optional)</Trans>
                <Input className="mt-2" placeholder="/pricing" value={scene.path} disabled={busy} onChange={event => editScene(index, { path: event.target.value })} /></label>
              <label className="block text-sm"><Trans>Caption</Trans>
                <Input className="mt-2" maxLength={300} value={scene.caption} disabled={busy} onChange={event => editScene(index, { caption: event.target.value })} /></label>
              {form.voice ? <label className="block text-sm"><Trans>Voiceover (optional)</Trans>
                <Textarea className="mt-2 demo-studio-short" maxLength={600} value={scene.voiceover} disabled={busy} onChange={event => editScene(index, { voiceover: event.target.value })} /></label> : null}
              <label className="block text-sm"><Trans>Highlight an element (CSS selector, optional)</Trans>
                <Input className="mt-2" placeholder="#pricing-table" value={scene.focus} disabled={busy} onChange={event => editScene(index, { focus: event.target.value })} /></label>
              <label className="block text-sm"><Trans>Click an element (CSS selector, optional)</Trans>
                <Input className="mt-2" placeholder="button.signup" value={scene.click} disabled={busy || hasAdvancedActions(scene)} onChange={event => editScene(index, { click: event.target.value })} /></label>
              {hasAdvancedActions(scene) ? <p className="text-xs text-muted-foreground"><Trans>This scene has advanced actions. Edit them in the JSON view.</Trans></p> : null}
            </li>; })}
          </ol>
          <Button variant="secondary" className="demo-studio-add" disabled={busy || form.scenes.length >= MAX_SCENES} onClick={() => setForm({ ...form, scenes: [...form.scenes, emptyScene()] })}>
            <Plus size={16} aria-hidden="true" />{t`Add a scene`}
          </Button>
        </>}
        {showIssues && issues.length ? <ul role="alert" className="demo-studio-issues text-sm text-destructive">{issues.map((issue, i) => <li key={i}>{issueText(issue)}</li>)}</ul> : null}
        {refusal ? <p role="alert" className="text-sm text-destructive">{refusal} <Trans>No Credits were charged.</Trans></p> : null}
        <Button className="studio-ia-price-action" disabled={busy || Boolean(jsonError)} onClick={seePrice}>{t`See price`}</Button>
        {quote ? <div className="studio-ia-quote">
          <p><strong><Trans>Up to {price} Credits</Trans></strong></p>
          <p className="text-xs text-muted-foreground">{t`Includes the ${feePercent}% Mycellios service fee. Processed by an external recorder. You pay for the seconds actually recorded, never more than this price.`}</p>
          <Button disabled={busy || Boolean(jsonError)} onClick={create}>{t`Create and use Credits`}</Button>
        </div> : null}
      </> : null}

      {pending ? <div className="space-y-2">
        <p role="status" className="text-sm">{pendingText}</p>
        {pending !== "submitting" ? <Button variant="ghost" disabled={busy} onClick={() => void act(async () => { const reply = await call("status", { idempotencyKey: key.current }); if (alive.current) await onStatus(reply); })}>{t`Check status`}</Button> : null}
      </div> : null}
      {failure ? <div className="demo-studio-failure" role="alert"><p>{failure}</p><p className="text-sm"><Trans>No Credits were charged. Your screenplay is still here.</Trans></p></div> : null}

      {result ? <div className="studio-ia-result">
        <h2>{finished ? t`Your demo video was saved` : t`Your demo video is ready`}</h2>
        {videoUrl ? <>
          <video controls src={videoUrl} className="w-full rounded-lg" />
          <div className="demo-studio-row">
            <a className="text-sm underline" href={videoUrl} download={`demo-${result.formats?.[0] ?? form.format}.mp4`}
              onClick={() => void finish()}>{t`Download video`}</a>
            {!finished ? <Button variant="secondary" disabled={finishing} onClick={() => void finish()}>{t({ message: "Finish", context: "demo studio action" })}</Button> : null}
          </div>
          <p className="text-xs text-muted-foreground">{finished ? t`The service's copy was removed. Keep this page open to use the video, or create another demo.`
            : t`The service keeps your video for 24 hours until you download it or press Finish.`}</p>
        </> : videoGone ? <p role="alert" className="text-sm"><Trans>The video is no longer available. It was either saved already or expired.</Trans></p>
          : loadingVideo ? <p role="status" className="text-sm text-muted-foreground"><Trans>Loading your video…</Trans></p> : null}
        {!videoUrl && !videoGone && !loadingVideo ? <Button variant="secondary" disabled={busy} onClick={() => void fetchVideo(result)}>{t`Load video`}</Button> : null}
        <p className="text-xs text-muted-foreground">{t`${creditsUsed} Credits used`}{seconds ? <>{" · "}{t`${seconds} s recorded`}</> : null}</p>
        {finished || videoGone ? <Button variant="secondary" onClick={startOver}>{t`Create another demo`}</Button> : null}
      </div> : null}

      <div className="studio-ia-topup">
        <p className="text-sm"><Trans>Need more Credits?</Trans></p>
        <Button variant="secondary" disabled={busy || Boolean(pending)} onClick={() => void act(async () => {
          checkoutKey.current ||= crypto.randomUUID();
          const reply = await rpc.models.mycelliosMedia({ action: "checkout", expectedUserId: viewer.current, payload: JSON.stringify({ dollars: 5 }), key: checkoutKey.current }) as Reply;
          if (reply.url?.startsWith("https://checkout.stripe.com/")) setPayment(reply.url);
        })}>{t`Add 5 Credits · 5 USD`}</Button>
        {payment ? <a className="ml-3 text-sm underline" href={payment} target="_blank" rel="noopener noreferrer">{t`Continue to payment`}</a> : null}
      </div>
    </> : null}
  </section>;
}
