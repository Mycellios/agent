import { t } from "@lingui/core/macro";
import { Button } from "@mycellios/ui-web";
import { Disclosure } from "@mycellios/ui-web/components/ui/disclosure";
import { NativeSelect, NativeSelectOption } from "@mycellios/ui-web/components/ui/native-select";
import { Textarea } from "@mycellios/ui-web/components/ui/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { RpcClient } from "../../lib/rpc";

type Threads = Pick<RpcClient["threads"], "cloudAppStatus" | "cloudAppSend" | "cloudAppStop">;
type Status = Awaited<ReturnType<Threads["cloudAppStatus"]>>;
type Device = Status["devices"][number];
type Target = { userId: string; spaceId: string; botId: string; threadId: string };
type Draft = {
  scope: { key: string };
  text: string;
  device?: Device;
  invalid?: boolean;
  sending?: boolean;
  stopping?: string;
  stopFailed?: string;
  receipt?: { runId: string; deviceName: string; state: "checking" };
};

function live(session: Status["session"]) {
  return session?.state === "pending" || session?.state === "active";
}

// Lives with the chat, outside both the panel and the ordinary composer/outbox.
export function useCloudApps(
  threads: Threads,
  target: Target | null,
  panelOpen: boolean,
  runId?: string,
) {
  const key = JSON.stringify([target?.userId, target?.spaceId, target?.botId, target?.threadId]);
  // A late receipt from an earlier visit must not clear a new draft in the same chat.
  const scope = useMemo(() => ({ key }), [key]);
  const queryClient = useQueryClient();
  const queryKey = ["cloud-app-status", key];
  const [draft, setDraft] = useState<Draft>({ scope, text: "" });
  if (scope !== draft.scope) setDraft({ scope, text: "" });
  const input = target && { botId: target.botId, threadId: target.threadId };
  const { data, isError, isPaused, refetch } = useQuery({
    queryKey,
    enabled: !!input,
    queryFn: ({ signal }) => threads.cloudAppStatus(input!, { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: "always",
    refetchInterval: (query) =>
      live(query.state.data?.session ?? null) || draft.receipt || draft.sending
        ? 1500
        : panelOpen && query.state.data?.available
          ? 5000
          : false,
  });
  useEffect(() => {
    if (input && (panelOpen || runId)) void refetch({ cancelRefetch: false });
  }, [scope, panelOpen, runId, refetch]);
  const stale = isError || isPaused;
  const device = draft.device;
  const missing =
    !!device && data?.devices.filter((d) => d.deviceKey === device.deviceKey).length !== 1;
  const session = data?.session;
  const confirmed = draft.receipt && session?.runId === draft.receipt.runId;
  useEffect(() => {
    if (confirmed)
      setDraft((previous) =>
        previous.scope === scope ? { ...previous, receipt: undefined } : previous,
      );
    if (device && (missing || stale)) {
      setDraft((previous) =>
        previous.device === device && !previous.invalid ? { ...previous, invalid: true } : previous,
      );
    }
  }, [scope, confirmed, device, missing, stale]);

  if (
    !input ||
    scope !== draft.scope ||
    (!data?.available && !draft.receipt && !live(session ?? null))
  )
    return null;
  const active =
    draft.receipt && !confirmed ? draft.receipt : session && live(session) ? session : undefined;
  const invalid = draft.invalid || missing || stale;
  const canSend =
    !!data?.available && !!device && !invalid && !!draft.text.trim() && !draft.sending && !active;
  const patch = (change: Partial<Draft>) =>
    setDraft((previous) => (previous.scope === scope ? { ...previous, ...change } : previous));
  async function send() {
    if (!input || !canSend || !device) return;
    patch({ sending: true });
    try {
      const { runId } = await threads.cloudAppSend({
        ...input,
        deviceKey: device.deviceKey,
        text: draft.text.trim(),
        clientNonce: crypto.randomUUID(),
        ...(session && (session.state === "disconnected" || session.state === "expired")
          ? { previousRunId: session.runId }
          : {}),
      });
      patch({
        text: "",
        device: undefined,
        invalid: false,
        receipt: { runId, deviceName: device.name, state: "checking" },
      });
    } catch {
      patch({ invalid: true });
    } finally {
      patch({ sending: false });
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  }
  async function stop() {
    if (!input || !active || draft.stopping) return;
    const { runId } = active;
    patch({ stopping: runId, stopFailed: undefined });
    try {
      await threads.cloudAppStop({ ...input, runId });
      patch({ receipt: undefined });
    } catch {
      patch({ stopFailed: runId });
    } finally {
      patch({ stopping: undefined });
      void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  }
  return {
    active,
    devices: data?.devices ?? [],
    draft,
    invalid,
    canSend,
    send,
    stop,
    stale,
    previous: !active && session && session.state !== "completed" ? session : null,
    select: (device?: Device) => patch({ device, invalid: false }),
    edit: (text: string) => patch({ text }),
    recover: () => {
      if (!draft.text && !active && !draft.sending && session?.prompt) {
        patch({ text: session.prompt, device: undefined, invalid: false });
      }
    },
  };
}

type Props = { model: NonNullable<ReturnType<typeof useCloudApps>>; name: string };

export function CloudAppNotice({ model, name }: Props) {
  const { active, draft, stale, stop } = model;
  if (!active) return null;
  const session = active.state === "checking" ? null : active;
  return (
    <div className="pointer-events-auto flex items-center gap-3 rounded-xl bg-muted px-3 py-2 text-sm">
      <div role="status" className="min-w-0 flex-1 wrap-anywhere">
        <p className="font-medium">
          <bdi>{name}</bdi> · <bdi>{active.deviceName}</bdi>
        </p>
        <p>
          {stale || !session
            ? t`Checking PC access…`
            : session.state === "pending"
              ? t`Confirm the Notepad window on your PC.`
              : t`PC access active. Review each change in chat.`}
        </p>
        {session && (
          <p className="text-muted-foreground">
            {t`Expires`}{" "}
            <time dateTime={new Date(session.expiresAt).toISOString()}>
              {new Date(session.expiresAt).toLocaleTimeString()}
            </time>
          </p>
        )}
        {draft.stopFailed === active.runId && (
          <p className="text-destructive">{t`Stop not confirmed. Try again.`}</p>
        )}
      </div>
      <Button
        type="button"
        variant="destructive"
        className="min-h-11 min-w-11"
        disabled={!!draft.stopping}
        onClick={stop}
      >
        {t`Stop`}
      </Button>
    </div>
  );
}

export function CloudAppPanel({ model, name }: Props) {
  const { draft, devices, invalid, active, previous, stale } = model;
  const pcId = useId();
  const promptId = useId();
  const select = useRef<HTMLSelectElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const section = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const wasActive = useRef(!!active);
  useEffect(() => {
    // Return keyboard users to the next action when the request replaces the form.
    if (wasActive.current !== !!active && open && document.activeElement === document.body) {
      section.current?.querySelector("button")?.focus();
    }
    wasActive.current = !!active;
  }, [active, open]);
  return (
    <section ref={section} className="space-y-2 text-sm">
      {active && <CloudAppNotice model={model} name={name} />}
      {!active && (
        <Disclosure
          open={open}
          onOpenChange={setOpen}
          summary={t`Use apps on a PC`}
          summaryClassName="min-h-11 w-full justify-between font-medium"
          contentClassName="space-y-3"
        >
          <p className="text-muted-foreground">{t`Your Mico stays in the cloud. Confirm the Notepad window on your PC and review each change in chat.`}</p>
          <label className="block space-y-1" htmlFor={pcId}>
            <span>{t`Windows PC`}</span>
            <NativeSelect
              id={pcId}
              ref={select}
              className="w-full [&_select]:min-h-11"
              disabled={draft.sending || stale || !devices.length}
              value={invalid ? "" : (draft.device?.deviceKey ?? "")}
              aria-invalid={!!invalid}
              onChange={(event) =>
                model.select(devices.find((d) => d.deviceKey === event.target.value))
              }
            >
              <NativeSelectOption value="" disabled>
                {invalid && draft.device ? draft.device.name : t`Choose a PC`}
              </NativeSelectOption>
              {devices.map((d) => (
                <NativeSelectOption key={d.deviceKey} value={d.deviceKey}>
                  {d.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          {stale || invalid || !devices.length ? (
            <p role="status" className="text-muted-foreground">
              {stale
                ? t`Checking PC access…`
                : !devices.length
                  ? t`No compatible Windows PC is connected.`
                  : t`PC unavailable or request unconfirmed. Check chat and choose a PC again.`}
            </p>
          ) : null}
          <label className="block space-y-1" htmlFor={promptId}>
            <span>{t`Notepad request`}</span>
            <Textarea
              id={promptId}
              ref={text}
              autoComplete="off"
              maxLength={4000}
              className="max-h-48 resize-y"
              value={draft.text}
              readOnly={draft.sending}
              onChange={(event) => model.edit(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.stopPropagation();
              }}
            />
          </label>
          {previous?.prompt && !draft.text && !draft.sending && (
            <div className="space-y-1">
              <p className="text-muted-foreground wrap-anywhere">
                <bdi>{previous.deviceName}</bdi> · {t`PC access ended`}
              </p>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-11 w-full whitespace-normal"
                onClick={() => {
                  model.recover();
                  (select.current?.disabled ? text : select).current?.focus();
                }}
              >{t`Restore request as draft`}</Button>
            </div>
          )}
          <Button
            type="button"
            className="h-auto min-h-11 w-full whitespace-normal"
            disabled={!model.canSend}
            onClick={model.send}
          >
            {draft.sending ? t`Sending…` : t`Send request`}
          </Button>
        </Disclosure>
      )}
    </section>
  );
}
