import { Trans, useLingui } from "@lingui/react/macro";
import type {
  Bot,
  PrivateConversation,
  PrivateCreditModel,
  PrivateMcpServer,
  PrivateMico,
  PrivateMicoEngine,
  PrivateMicoEngineOptions,
  PrivateMicoKeyProvider,
  PrivateMicosBridge,
  PrivateMicosStatus,
  PrivateNote,
} from "@mycellios/contracts";
import { PRIVATE_EXPORT_PASSPHRASE_MIN_LENGTH, PRIVATE_MICO_KEY_PROVIDERS } from "@mycellios/contracts";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  Input,
  NativeSelect,
  NativeSelectOption,
  Switch,
  Textarea,
} from "@mycellios/ui-web";
import { Lock, Plus, XIcon } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { PrivateMicoChat } from "../components/PrivateMicoChat";
import {
  engineLabel,
  KEY_PROVIDER_LABELS,
  movePrivateMicoToCloud,
  parseMcpServerForm,
  privateEngineChoices,
  privateErrorText,
  privateMicosBridge,
} from "../lib/private-micos";
import { useSpaceRpc } from "../lib/space-rpc";

const OWN_KEY = "key";
const CREDITS = "credits";

const engineChoiceKey = (engine: PrivateMicoEngine) =>
  engine.kind === "key" ? OWN_KEY
    : engine.kind === "credits" ? CREDITS
    : `${engine.kind}:${engine.kind === "native" ? engine.engine : engine.modelId}`;

/**
 * Private Micos on this PC (specs/private-mico/spec.md): their list, conversations and settings,
 * all read from Desktop's encrypted store through the private bridge.
 */
export function PrivateMicosOverlay({ initialMicoId, onClose, onMovedToCloud }: {
  /** The Mico to open first, such as one just moved here; kept in memory, never in the URL. */
  initialMicoId?: string;
  onClose(): void;
  onMovedToCloud(bot: Bot): void;
}) {
  const { t } = useLingui();
  const bridge = privateMicosBridge();
  const [micoId, onSelect] = useState(initialMicoId);
  const [status, setStatus] = useState<PrivateMicosStatus | null>(null);
  const [micos, setMicos] = useState<PrivateMico[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const selected = adding ? undefined : micos.find((mico) => mico.id === micoId) ?? micos[0];

  const reload = useCallback(async () => {
    if (!bridge) return;
    const next = await bridge.status();
    setStatus(next);
    setMicos(next.available ? await bridge.list() : []);
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    void reload().catch((cause) => setError(privateErrorText(cause)));
    return bridge.onEvent((event) => {
      if (event.type === "changed") void reload().catch(() => undefined);
    });
  }, [bridge, reload]);

  const unavailable = !bridge
    ? t`Private Micos need Mycellios Desktop on this PC.`
    : status && !status.available
      ? status.reason === "signed-out"
        ? t`Sign in on this PC to use Private Micos.`
        : status.reason === "unsupported"
          ? t`This version of Mycellios Desktop cannot keep Private Micos. Update it to continue.`
          : t`The private store on this PC could not be opened.`
      : "";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        data-testid="private-micos"
        showCloseButton={false}
        className="flex h-[min(860px,calc(100dvh-2rem))] w-[calc(100dvw-2rem)] max-w-5xl flex-col gap-0 overflow-hidden bg-background p-0 sm:max-w-5xl"
      >
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-3">
          <DialogTitle className="flex items-center gap-2 text-base font-medium">
            <Lock className="size-4" aria-hidden />
            <Trans>Private Micos</Trans>
          </DialogTitle>
          <DialogClose aria-label={t`Close`} render={<Button variant="ghost" size="icon-sm" />}>
            <XIcon />
          </DialogClose>
        </div>
        {unavailable ? (
          <p className="p-6 text-sm text-muted-foreground" role="status">{unavailable}</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <aside className="flex shrink-0 flex-col gap-1 border-b border-border p-3 sm:w-60 sm:border-b-0 sm:border-e">
              {micos.map((mico) => (
                <Button key={mico.id} variant="ghost" className="justify-start truncate" aria-current={mico.id === selected?.id ? "page" : undefined}
                  onClick={() => { setAdding(false); onSelect(mico.id); }}>
                  {mico.name}
                </Button>
              ))}
              <Button variant="ghost" className="justify-start" onClick={() => { setAdding(true); onSelect(undefined); }}>
                <Plus aria-hidden />
                <Trans>New Private Mico</Trans>
              </Button>
            </aside>
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
              {error ? <p role="alert" className="px-5 pt-4 text-sm text-destructive">{error}</p> : null}
              {!bridge || !status?.available ? null : selected ? (
                <PrivateMicoView key={selected.id} bridge={bridge} mico={selected}
                  onDeleted={() => { onSelect(undefined); void reload(); }}
                  onMovedToCloud={onMovedToCloud} />
              ) : (
                <NewPrivateMico bridge={bridge} onCreated={(mico) => { setAdding(false); onSelect(mico.id); void reload(); }} />
              )}
            </main>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function useEngines(bridge: PrivateMicosBridge) {
  const [options, setOptions] = useState<PrivateMicoEngineOptions | null>(null);
  const refresh = useCallback(() => bridge.engines().then(setOptions).catch(() => setOptions({ native: [], device: [], keys: [], credits: false })), [bridge]);
  useEffect(() => { void refresh(); }, [refresh]);
  return { options, refresh };
}

function NewPrivateMico({ bridge, onCreated }: { bridge: PrivateMicosBridge; onCreated(mico: PrivateMico): void }) {
  const { t } = useLingui();
  const ids = useId();
  const { options } = useEngines(bridge);
  const choices = options ? privateEngineChoices(options) : [];
  const [name, setName] = useState("");
  const [choice, setChoice] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const engine = (choices.find((item) => item.key === choice) ?? choices[0])?.engine;

  async function run(work: () => Promise<PrivateMico | null>) {
    setBusy(true);
    setError("");
    try {
      const mico = await work();
      if (mico) onCreated(mico);
    } catch (cause) {
      setError(privateErrorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 overflow-y-auto p-6">
      <form className="max-w-md space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (engine && name.trim()) void run(() => bridge.create({ name: name.trim(), engine }));
      }}>
        <p className="text-sm text-muted-foreground">
          <Trans>A Private Mico keeps everything on this PC and answers with a CLI signed in here, a local model or your own key.</Trans>
        </p>
        <label htmlFor={`${ids}-name`} className="block text-sm"><Trans>Name</Trans></label>
        <Input id={`${ids}-name`} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        {options && !choices.length ? (
          <p className="text-sm text-muted-foreground"><Trans>Sign in to Codex or Claude Code on this PC, or install a local model, first.</Trans></p>
        ) : (
          <>
            <label htmlFor={`${ids}-engine`} className="block text-sm"><Trans>Answers with</Trans></label>
            <NativeSelect id={`${ids}-engine`} value={choice || choices[0]?.key || ""} onChange={(event) => setChoice(event.target.value)}>
              {choices.map((item) => <NativeSelectOption key={item.key} value={item.key}>{item.label}</NativeSelectOption>)}
            </NativeSelect>
          </>
        )}
        <Button type="submit" disabled={busy || !engine || !name.trim()}><Trans>Create</Trans></Button>
      </form>
      <form className="max-w-md space-y-3 border-t border-border pt-6" onSubmit={(event) => {
        event.preventDefault();
        void run(() => bridge.importFile({ passphrase }));
      }}>
        <label htmlFor={`${ids}-restore`} className="block text-sm"><Trans>Restore a backup</Trans></label>
        <Input id={`${ids}-restore`} type="password" autoComplete="off" value={passphrase} placeholder={t`Backup passphrase`}
          onChange={(event) => setPassphrase(event.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || passphrase.length < PRIVATE_EXPORT_PASSPHRASE_MIN_LENGTH}>
          <Trans>Choose file</Trans>
        </Button>
      </form>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

function PrivateMicoView({ bridge, mico, onDeleted, onMovedToCloud }: {
  bridge: PrivateMicosBridge; mico: PrivateMico; onDeleted(): void; onMovedToCloud(bot: Bot): void;
}) {
  const { t } = useLingui();
  const [tab, setTab] = useState<"chat" | "settings">("chat");
  const [conversations, setConversations] = useState<PrivateConversation[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const list = await bridge.conversations(mico.id);
    setConversations(list);
    setConversationId((current) => current && list.some((item) => item.id === current) ? current : list[0]?.id);
  }, [bridge, mico.id]);
  useEffect(() => {
    void load().catch((cause) => setError(privateErrorText(cause)));
    return bridge.onEvent((event) => { if (event.type === "changed") void load().catch(() => undefined); });
  }, [bridge, load]);

  async function startConversation() {
    try {
      const conversation = await bridge.createConversation(mico.id);
      setConversations((list) => [conversation, ...list]);
      setConversationId(conversation.id);
    } catch (cause) {
      setError(privateErrorText(cause));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="me-auto truncate text-sm font-medium">{mico.name}</h2>
        <Button size="sm" variant={tab === "chat" ? "secondary" : "ghost"} aria-pressed={tab === "chat"} onClick={() => setTab("chat")}><Trans>Chat</Trans></Button>
        <Button size="sm" variant={tab === "settings" ? "secondary" : "ghost"} aria-pressed={tab === "settings"} onClick={() => setTab("settings")}><Trans>Settings</Trans></Button>
      </div>
      {error ? <p role="alert" className="px-4 pt-3 text-sm text-destructive">{error}</p> : null}
      {tab === "chat" ? (
        <>
          <div className="flex items-center gap-2 px-4 pt-3">
            {conversations.length ? (
              <NativeSelect aria-label={t`Conversation`} value={conversationId ?? ""} onChange={(event) => setConversationId(event.target.value)}>
                {conversations.map((item) => (
                  <NativeSelectOption key={item.id} value={item.id}>{item.title || t`New conversation`}</NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => void startConversation()}>
              <Plus aria-hidden />
              <Trans>New conversation</Trans>
            </Button>
          </div>
          {conversationId ? <PrivateMicoChat key={conversationId} bridge={bridge} mico={mico} conversationId={conversationId} /> : null}
        </>
      ) : (
        <PrivateMicoSettings bridge={bridge} mico={mico} onDeleted={onDeleted} onMovedToCloud={onMovedToCloud} />
      )}
    </div>
  );
}

function PrivateMicoSettings({ bridge, mico, onDeleted, onMovedToCloud }: {
  bridge: PrivateMicosBridge; mico: PrivateMico; onDeleted(): void; onMovedToCloud(bot: Bot): void;
}) {
  const { t } = useLingui();
  const ids = useId();
  const rpc = useSpaceRpc();
  const { options, refresh } = useEngines(bridge);
  const choices = options ? privateEngineChoices(options) : [];
  const [name, setName] = useState(mico.name);
  const [instructions, setInstructions] = useState(mico.instructions);
  const [choice, setChoice] = useState(engineChoiceKey(mico.engine));
  const [provider, setProvider] = useState<PrivateMicoKeyProvider>(mico.engine.kind === "key" ? mico.engine.provider : "anthropic");
  const [modelId, setModelId] = useState(mico.engine.kind === "key" ? mico.engine.modelId : "");
  const [baseUrl, setBaseUrl] = useState(mico.engine.kind === "key" ? mico.engine.baseUrl ?? "" : "");
  const [apiKey, setApiKey] = useState("");
  const [notes, setNotes] = useState<PrivateNote[]>([]);
  const [newNote, setNewNote] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadNotes = useCallback(() => bridge.notes(mico.id).then(setNotes), [bridge, mico.id]);
  useEffect(() => { void loadNotes().catch(() => undefined); }, [loadNotes]);

  // The account's Credits models are read only once this Mico allowed Credits in Desktop's dialog.
  const creditsAllowed = Boolean(mico.creditsAllowedAt);
  const [creditModels, setCreditModels] = useState<PrivateCreditModel[]>([]);
  const [creditModel, setCreditModel] = useState(mico.engine.kind === "credits" ? mico.engine.modelId : "");
  const [creditsError, setCreditsError] = useState("");
  useEffect(() => {
    setCreditModels([]);
    setCreditsError("");
    if (!creditsAllowed || !options?.credits) return;
    let current = true;
    void bridge.creditModels(mico.id).then(
      (list) => {
        if (!current) return;
        setCreditModels(list);
        setCreditModel((selected) => selected || list[0]?.id || "");
      },
      (cause) => { if (current) setCreditsError(privateErrorText(cause)); },
    );
    return () => { current = false; };
  }, [bridge, mico.id, creditsAllowed, options?.credits]);

  async function act(work: () => Promise<unknown>, done = "") {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
      if (done) setMessage(done);
    } catch (cause) {
      setError(privateErrorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const engine: PrivateMicoEngine | undefined = choice === OWN_KEY
    ? modelId.trim()
      ? { kind: "key", provider, modelId: modelId.trim(), ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}) }
      : undefined
    : choice === CREDITS
      ? creditModel ? { kind: "credits", modelId: creditModel } : undefined
      : choices.find((item) => item.key === choice)?.engine ?? (choice.startsWith(`${mico.engine.kind}:`) ? mico.engine : undefined);
  const current = choices.some((item) => item.key === choice) || choice === OWN_KEY || (choice === CREDITS && creditsAllowed);

  return (
    <div className="min-h-0 flex-1 space-y-8 overflow-y-auto p-6">
      <form className="max-w-xl space-y-3" onSubmit={(event) => {
        event.preventDefault();
        if (engine) void act(() => bridge.update({ id: mico.id, expectedRevision: mico.revision, name: name.trim(), instructions, engine }), t`Saved`);
      }}>
        <label htmlFor={`${ids}-name`} className="block text-sm"><Trans>Name</Trans></label>
        <Input id={`${ids}-name`} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        <label htmlFor={`${ids}-instructions`} className="block text-sm"><Trans>Instructions</Trans></label>
        <Textarea id={`${ids}-instructions`} value={instructions} rows={6} onChange={(event) => setInstructions(event.target.value)} />
        <label htmlFor={`${ids}-engine`} className="block text-sm"><Trans>Answers with</Trans></label>
        <NativeSelect id={`${ids}-engine`} value={choice} onChange={(event) => setChoice(event.target.value)}>
          {!current ? <NativeSelectOption value={choice}>{engineLabel(mico.engine)}</NativeSelectOption> : null}
          {choices.map((item) => <NativeSelectOption key={item.key} value={item.key}>{item.label}</NativeSelectOption>)}
          <NativeSelectOption value={OWN_KEY}>{t`Your own key`}</NativeSelectOption>
          {creditsAllowed ? <NativeSelectOption value={CREDITS}>{t`Mycellios Credits (through the cloud)`}</NativeSelectOption> : null}
        </NativeSelect>
        {choice === OWN_KEY ? (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <NativeSelect aria-label={t`Provider`} value={provider} onChange={(event) => setProvider(event.target.value as PrivateMicoKeyProvider)}>
              {PRIVATE_MICO_KEY_PROVIDERS.map((id) => <NativeSelectOption key={id} value={id}>{KEY_PROVIDER_LABELS[id]}</NativeSelectOption>)}
            </NativeSelect>
            <Input aria-label={t`Model`} placeholder={t`Model`} value={modelId} onChange={(event) => setModelId(event.target.value)} />
            {provider === "openai-compatible" ? (
              <Input aria-label={t`Address`} placeholder="http://127.0.0.1:11434/v1" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
            ) : null}
            <div className="flex gap-2">
              <Input aria-label={t`API key`} type="password" autoComplete="off" placeholder={options?.keys.includes(provider) ? t`Saved on this PC` : t`API key`}
                value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
              <Button type="button" variant="secondary" disabled={busy || !apiKey.trim()}
                onClick={() => void act(async () => { await bridge.setKey({ provider, key: apiKey.trim() }); setApiKey(""); await refresh(); }, t`Key saved on this PC`)}>
                <Trans>Save key</Trans>
              </Button>
            </div>
          </div>
        ) : null}
        {choice === CREDITS ? (
          <div className="space-y-2 rounded-lg border border-border p-3" data-testid="private-credit-models">
            {creditModels.length ? (
              <NativeSelect aria-label={t`Credits model`} value={creditModel} onChange={(event) => setCreditModel(event.target.value)}>
                {!creditModels.some((item) => item.id === creditModel) && creditModel
                  ? <NativeSelectOption value={creditModel}>{creditModel}</NativeSelectOption> : null}
                {creditModels.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.label}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
            {creditsError ? <p role="alert" className="text-sm text-destructive">{creditsError}</p> : null}
            <p className="text-xs text-muted-foreground">
              <Trans>Each model call is paid with your Credits and passes through the Mycellios cloud. Tools and the conversation stay on this PC.</Trans>
            </p>
          </div>
        ) : null}
        <Button type="submit" disabled={busy || !engine || !name.trim()}><Trans>Save</Trans></Button>
      </form>

      <section className="max-w-xl space-y-3">
        <h3 className="text-sm font-medium"><Trans>Notes</Trans></h3>
        {notes.map((note) => (
          <NoteEditor key={note.path} note={note} disabled={busy}
            onSave={(content) => void act(async () => { await bridge.saveNote({ micoId: mico.id, path: note.path, content }); await loadNotes(); }, t`Saved`)}
            onRemove={() => void act(async () => { await bridge.removeNote({ micoId: mico.id, path: note.path }); await loadNotes(); })} />
        ))}
        <form className="flex gap-2" onSubmit={(event) => {
          event.preventDefault();
          const path = newNote.trim();
          if (path) void act(async () => { await bridge.saveNote({ micoId: mico.id, path, content: "" }); setNewNote(""); await loadNotes(); });
        }}>
          <Input aria-label={t`Note name`} placeholder="MEMORY.md" value={newNote} onChange={(event) => setNewNote(event.target.value)} />
          <Button type="submit" variant="secondary" disabled={busy || !newNote.trim()}><Trans>Add note</Trans></Button>
        </form>
      </section>

      <PrivateMcpSettings bridge={bridge} mico={mico} disabled={busy} act={act} />

      <section className="max-w-xl space-y-3" data-testid="private-credits">
        <h3 className="text-sm font-medium"><Trans>Mycellios Credits</Trans></h3>
        <p className="text-sm text-muted-foreground">
          {creditsAllowed
            ? <Trans>Allowed. When this Mico answers with Credits, each model call goes through the Mycellios cloud. Its conversations stay stored only on this PC.</Trans>
            : <Trans>Off. With Credits, each model call of this Mico would go through the Mycellios cloud, so the conversation leaves this PC for those calls. Desktop asks you to confirm first.</Trans>}
        </p>
        {options && !options.credits ? (
          <p className="text-sm text-muted-foreground"><Trans>Model calls with Credits are not available for Private Micos yet.</Trans></p>
        ) : null}
        <Button variant="secondary" disabled={busy}
          onClick={() => void act(async () => { await bridge.setCredits({ id: mico.id, allowed: !creditsAllowed }); })}>
          {creditsAllowed ? <Trans>Turn off Credits</Trans> : <Trans>Allow Credits…</Trans>}
        </Button>
      </section>

      <section className="max-w-xl space-y-3">
        <h3 className="text-sm font-medium"><Trans>Backup</Trans></h3>
        <div className="flex gap-2">
          <Input aria-label={t`Backup passphrase`} type="password" autoComplete="new-password" placeholder={t`Backup passphrase`}
            value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
          <Button variant="secondary" disabled={busy || passphrase.length < PRIVATE_EXPORT_PASSPHRASE_MIN_LENGTH}
            onClick={() => void act(async () => { if (await bridge.exportFile({ id: mico.id, passphrase })) setPassphrase(""); }, t`Backup saved`)}>
            <Trans>Export</Trans>
          </Button>
        </div>
      </section>

      <section className="flex max-w-xl flex-wrap gap-2 border-t border-border pt-6">
        <Button variant="secondary" disabled={busy} onClick={() => void act(async () => {
          const bot = await movePrivateMicoToCloud(rpc, mico.id, bridge);
          if (bot) onMovedToCloud(bot);
        })}>
          <Trans>Move to the cloud</Trans>
        </Button>
        <Button variant="destructive" disabled={busy} onClick={() => void act(async () => { if (await bridge.remove(mico.id)) onDeleted(); })}>
          <Trans>Delete</Trans>
        </Button>
      </section>
      {message ? <p role="status" className="text-sm text-muted-foreground">{message}</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

/**
 * Local stdio MCP servers: set up once on this PC (Desktop confirms each command in its own
 * dialog) and enabled for this Mico one by one. Credentials stay in the encrypted store.
 */
function PrivateMcpSettings({ bridge, mico, disabled, act }: {
  bridge: PrivateMicosBridge; mico: PrivateMico; disabled: boolean;
  act(work: () => Promise<unknown>, done?: string): Promise<void>;
}) {
  const { t } = useLingui();
  const ids = useId();
  const [servers, setServers] = useState<PrivateMcpServer[]>([]);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [formError, setFormError] = useState("");
  const load = useCallback(() => bridge.mcpServers().then(setServers), [bridge]);
  useEffect(() => {
    void load().catch(() => undefined);
    return bridge.onEvent((event) => { if (event.type === "changed") void load().catch(() => undefined); });
  }, [bridge, load]);
  const enabled = new Set(mico.mcpServerIds);

  function toggle(id: string, on: boolean) {
    const next = on ? [...mico.mcpServerIds, id] : mico.mcpServerIds.filter((item) => item !== id);
    void act(() => bridge.update({ id: mico.id, expectedRevision: mico.revision, mcpServerIds: next }));
  }

  return (
    <section className="max-w-xl space-y-3" data-testid="private-mcp">
      <h3 className="text-sm font-medium"><Trans>Local tools (MCP)</Trans></h3>
      <p className="text-sm text-muted-foreground">
        <Trans>MCP servers that run as commands on this PC. Turn each one on for this Mico; they start in its folder when it answers.</Trans>
      </p>
      {servers.map((server) => {
        const serverName = server.name;
        return (
          <div key={server.id} className="flex items-start gap-3 rounded-lg border border-border p-3">
            <Switch id={`${ids}-${server.id}`} className="mt-1" aria-label={t`Use ${serverName} with this Mico`}
              checked={enabled.has(server.id)} disabled={disabled} onCheckedChange={(on) => toggle(server.id, on)} />
            <label htmlFor={`${ids}-${server.id}`} className="min-w-0 flex-1 text-sm">
              <span className="block font-medium">{serverName}</span>
              <span className="block truncate font-mono text-xs text-muted-foreground">{[server.command, ...server.args].join(" ")}</span>
              {server.envNames.length ? (
                <span className="block truncate text-xs text-muted-foreground">{server.envNames.join(", ")}</span>
              ) : null}
            </label>
            <Button size="sm" variant="ghost" disabled={disabled} aria-label={t`Remove ${serverName}`}
              onClick={() => void act(() => bridge.removeMcpServer(server.id))}>
              <Trans>Remove</Trans>
            </Button>
          </div>
        );
      })}
      <form className="space-y-2 rounded-lg border border-border p-3" onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseMcpServerForm(args, env);
        if (!parsed) {
          setFormError(t`Write each variable as NAME=value on its own line.`);
          return;
        }
        setFormError("");
        void act(async () => {
          const added = await bridge.addMcpServer({ name: name.trim(), command: command.trim(), ...parsed });
          if (!added) return;
          setName(""); setCommand(""); setArgs(""); setEnv("");
          await load();
        });
      }}>
        <Input aria-label={t`Server name`} placeholder={t`Server name`} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        <Input aria-label={t`Command`} placeholder="npx" value={command} onChange={(event) => setCommand(event.target.value)} />
        <Textarea aria-label={t`Arguments, one per line`} placeholder={t`Arguments, one per line`} rows={2} value={args} onChange={(event) => setArgs(event.target.value)} />
        <Textarea aria-label={t`Environment, NAME=value per line`} placeholder={t`Environment, NAME=value per line`} rows={2} value={env}
          autoComplete="off" spellCheck={false} onChange={(event) => setEnv(event.target.value)} />
        {formError ? <p role="alert" className="text-sm text-destructive">{formError}</p> : null}
        <Button type="submit" variant="secondary" disabled={disabled || !name.trim() || !command.trim()}><Trans>Add server…</Trans></Button>
      </form>
    </section>
  );
}

function NoteEditor({ note, disabled, onSave, onRemove }: { note: PrivateNote; disabled: boolean; onSave(content: string): void; onRemove(): void }) {
  const [content, setContent] = useState(note.content);
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="truncate text-xs text-muted-foreground">{note.path}</p>
      <Textarea aria-label={note.path} value={content} rows={3} onChange={(event) => setContent(event.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={disabled || content === note.content} onClick={() => onSave(content)}><Trans>Save</Trans></Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={onRemove}><Trans>Delete</Trans></Button>
      </div>
    </div>
  );
}
