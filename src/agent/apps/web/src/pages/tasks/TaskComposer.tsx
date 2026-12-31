import { desktopBridge } from "../../lib/desktop";
import { getGeneralPreferences } from "../../lib/general-preferences";
import { botColors } from "@mycellios/ui-tokens";
import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import {
  BotAvatar,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from "@mycellios/ui-web";
import { ArrowUp, ChevronDown, LoaderCircle, Mic, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type DictationSnapshot, dictation } from "../../lib/dictation";

/** Micos whose name contains the search, ignoring case; every Mico for an empty search. */
export function matchingMicos(bots: Bot[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return needle ? bots.filter((bot) => bot.name.toLocaleLowerCase().includes(needle)) : bots;
}

/** Who gets the task: a searchable list of the Micos, with the chosen one checked. */
export function TaskAgentSelect({
  bots,
  botId,
  onChange,
  disabled,
  compact,
}: {
  bots: Bot[];
  botId: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  /** Only the avatar shows, for a line that already names the Mico. */
  compact?: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState("");
  const bot = bots.find((item) => item.id === botId);
  const shown = matchingMicos(bots, query);
  const search = query.trim();
  function toggle(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger
        disabled={disabled}
        className={`rk-task-agent ${compact ? "rk-task-agent-compact" : ""}`}
        aria-label={t`Assign task to Mico`}
        title={compact ? bot?.name : undefined}
      >
        <BotAvatar identity={bot?.id ?? "task"} color={bot?.color ?? botColors[3]} size={18} />
        {compact ? null : <span className="truncate">{bot?.name ?? t`Choose a Mico`}</span>}
        <ChevronDown size={11} />
      </PopoverTrigger>
      {open ? (
        <PopoverContent align="start" className="w-64 gap-0 overflow-hidden p-0" data-testid="task-agent-picker">
          {/* cmdk names its search box after this label. */}
          <Command shouldFilter={false} label={t`Search Micos`}>
            <CommandInput
              value={query}
              onValueChange={setQuery}
              aria-label={t`Search Micos`}
              placeholder={t`Search Micos…`}
              autoFocus
            />
            <CommandList className="max-h-72 p-1">
              {search ? (
                <CommandEmpty className="px-3 py-4 text-center text-xs text-muted-foreground">
                  {t`No Mico matches “${search}”`}
                </CommandEmpty>
              ) : null}
              {shown.length ? (
                <CommandGroup className="p-0">
                  {shown.map((item) => (
                    <CommandItem
                      key={item.id}
                      value={item.id}
                      data-checked={item.id === botId}
                      onSelect={() => {
                        onChange(item.id);
                        toggle(false);
                      }}
                    >
                      <BotAvatar identity={item.id} color={item.color} size={18} />
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
export function TaskComposer({
  value,
  onChange,
  onSubmit,
  bots,
  botId,
  onAgent,
  disabled,
  agentDisabled = disabled,
  transcribe,
  autoFocus,
  onFiles,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text?: string) => void;
  bots: Bot[];
  botId: string;
  onAgent: (id: string) => void;
  disabled: boolean;
  agentDisabled?: boolean;
  transcribe?: boolean;
  autoFocus?: boolean;
  onFiles?: (files: File[]) => void;
}) {
  const { t } = useLingui();
  const editor = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const pickFor = useRef<string | null>(null);
  const [model, setModel] = useState<{
    ready: boolean;
    preparing: boolean;
    downloaded: number;
    total: number;
    error?: string;
  } | null>(null);
  const alive = useRef(true),
    preparing = useRef(false);
  useEffect(() => {
    if (!model?.preparing) return;
    const native = desktopBridge()?.localVoice;
    if (!native) return;
    let active = true;
    const timer = setInterval(
      () =>
        void native
          .status()
          .then((status) => {
            const asr = status.models?.asr ?? status;
            if (active && alive.current) setModel(asr.ready ? null : asr);
          })
          .catch(() => {}),
      1000,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [model?.preparing]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [speech, setSpeech] = useState<DictationSnapshot>({ status: "idle", transcript: "" }),
    [recording, setRecording] = useState(false);
  const capture = useRef(0);
  const owns = useRef(false),
    sendOnFinish = useRef(false),
    latest = useRef({ value, onChange, onSubmit });
  latest.current = { value, onChange, onSubmit };
  useEffect(() => {
    const field = editor.current;
    if (field) {
      field.style.height = "auto";
      field.style.height = `${Math.min(180, Math.max(44, field.scrollHeight))}px`;
    }
  }, [value]);
  useEffect(() => {
    if (autoFocus) editor.current?.focus();
  }, [autoFocus]);
  useEffect(
    () =>
      dictation.subscribe((snapshot) => {
        if (!owns.current) return;
        setSpeech(snapshot);
        if (snapshot.status === "idle") {
          owns.current = false;
          setRecording(false);
        }
      }),
    [],
  );
  // Never start or finish a recording for a task that has since changed owner or closed.
  useEffect(() => {
    setRecording(false);
    setModel(null);
    setSpeech({ status: "idle", transcript: "" });
    return () => {
      capture.current++;
      pickFor.current = null;
      sendOnFinish.current = false;
      if (owns.current) {
        owns.current = false;
        dictation.stop("cancel");
      }
    };
  }, [botId, disabled]);
  function stop(cancel: boolean) {
    if (cancel) {
      capture.current++;
      sendOnFinish.current = false;
      owns.current = false;
      setRecording(false);
      dictation.stop("cancel");
    } else dictation.submitHold();
  }
  async function listen() {
    if (disabled || recording || owns.current) return;
    const own = ++capture.current;
    const native = desktopBridge()?.localVoice;
    if (native && !getGeneralPreferences().networkTranscriptionAccount) {
      try {
        const fullStatus = await native.status();
        const status = fullStatus.models?.asr ?? fullStatus;
        if (!alive.current || capture.current !== own) return;
        if (!status.ready) {
          setModel(status);
          return;
        }
      } catch {
        if (alive.current && capture.current === own)
          setSpeech({
            status: "idle",
            transcript: "",
            error: t`Could not prepare local voice. Try again.`,
          });
        return;
      }
    }
    if (!alive.current || capture.current !== own) return;
    owns.current = true;
    setRecording(true);
    setSpeech({ status: "listening", transcript: "" });
    sendOnFinish.current = false;
    void dictation.listen({
      botId,
      mode: "hold",
      transcribe,
      onFinal: (text) => {
        if (!alive.current || capture.current !== own) return;
        capture.current++;
        const next = [latest.current.value, text].filter(Boolean).join(" ");
        latest.current.onChange(next);
        if (sendOnFinish.current) latest.current.onSubmit(next);
        owns.current = false;
        setRecording(false);
      },
    });
  }
  async function prepareVoice() {
    const native = desktopBridge()?.localVoice;
    if (!native || preparing.current || disabled) return;
    const own = ++capture.current;
    preparing.current = true;
    setModel({ ready: false, preparing: true, downloaded: 0, total: 0 });
    try {
      if (native.prepareModel) await native.prepareModel("asr");
      else await native.prepare();
      if (alive.current && capture.current === own) {
        setModel(null);
        await listen();
      }
    } catch {
      if (alive.current && capture.current === own)
        setModel({
          ready: false,
          preparing: false,
          downloaded: 0,
          total: 0,
          error: t`Could not prepare local voice. Try again.`,
        });
    } finally {
      preparing.current = false;
    }
  }
  const target = bots.find((bot) => bot.id === botId)?.name;
  const canPick = Boolean(
    target && !disabled && !recording && speech.status === "idle" && !model?.preparing,
  );
  const uploadLabel = target ? t`Upload files to ${target}` : t`Attach files`;
  return (
    <form
      className="rk-task-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        if (recording) {
          sendOnFinish.current = true;
          stop(false);
        } else onSubmit();
      }}
      onDragOver={(event) => {
        if (onFiles && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (onFiles && event.dataTransfer.files.length) {
          event.preventDefault();
          if (canPick) onFiles(Array.from(event.dataTransfer.files));
        }
      }}
    >
      {recording ? (
        <div className="rk-task-recording" role="status">
          <span className="rk-task-recording-dot" />
          <span>
            {speech.status === "transcribing"
              ? t`Transcribing…`
              : speech.transcript || t`Listening…`}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Cancel recording`}
            onClick={() => stop(true)}
          >
            <X size={15} />
          </Button>
        </div>
      ) : (
        <Textarea
          disabled={disabled}
          ref={editor}
          aria-label={t`What would you like done?`}
          placeholder={t`What would you like done?`}
          value={value}
          maxLength={16000}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!disabled && value.trim()) onSubmit();
            }
          }}
          onPaste={(event) => {
            if (onFiles && event.clipboardData.files.length) {
              event.preventDefault();
              if (canPick) onFiles(Array.from(event.clipboardData.files));
            }
          }}
        />
      )}
      <div className="rk-task-composer-bottom">
        <TaskAgentSelect
          bots={bots}
          botId={botId}
          onChange={onAgent}
          disabled={agentDisabled || recording}
        />
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          {onFiles ? (
            <>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                disabled={!canPick}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  const owner = pickFor.current;
                  pickFor.current = null;
                  if (canPick && owner === botId && files.length) onFiles(files);
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="rk-task-upload"
                aria-label={uploadLabel}
                title={uploadLabel}
                disabled={!canPick}
                onClick={() => {
                  pickFor.current = botId;
                  picker.current?.click();
                }}
              >
                <Paperclip size={15} />
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="rk-task-mic"
            aria-label={recording ? t`Finish dictation` : t`Dictate task`}
            disabled={disabled || speech.status === "transcribing" || Boolean(model?.preparing)}
            onClick={() => (recording ? stop(false) : listen())}
          >
            {speech.status === "transcribing" ? (
              <LoaderCircle size={15} className="animate-spin" />
            ) : (
              <Mic size={15} />
            )}
          </Button>
          <Button
            type="submit"
            size="icon-sm"
            className="rk-task-send"
            aria-label={t`Send task`}
            disabled={disabled || (!recording && !value.trim())}
          >
            <ArrowUp size={16} />
          </Button>
        </div>
      </div>
      {speech.error ? (
        <p className="px-1 pt-1 text-xs text-destructive" role="alert">
          {speech.error}
        </p>
      ) : null}
      {model && !model.ready ? (
        <div
          className="flex flex-wrap items-center gap-2 px-1 pt-2 text-xs text-muted-foreground"
          role="status"
        >
          <span>
            {model.preparing
              ? t`Preparing local voice…`
              : model.error || t`Prepare voice on this device without an API key.`}
          </span>
          {model.preparing ? (
            <span>
              {model.total > 0 ? `${Math.round((model.downloaded / model.total) * 100)} %` : ""}
            </span>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={() => void prepareVoice()}
            >{t`Prepare local voice`}</Button>
          )}
        </div>
      ) : null}
    </form>
  );
}
