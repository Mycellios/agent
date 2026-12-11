import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Field, FieldLabel, Input } from "@mycellios/ui-web";
import { useEffect, useId, useState } from "react";
import { SettingsLabel } from "../../components/SettingsRows";
import {
  forgetLiveTranscriptionStatus,
  type LiveTranscriptionStatus,
  refreshLiveTranscriptionStatus,
} from "../../lib/live-transcription";
import { useBoundSpaceId, useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";

/**
 * The person's own Google Gemini key for live transcription of calls and voice conversations.
 * Shown only where the operator turned the feature on. The key is stored on the server and is
 * never read back; it does not become a voice, a speaker or a payer for anything else.
 */
export function LiveTranscriptionSettings({
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const boundSpaceId = useBoundSpaceId();
  const keyId = useId();
  const [status, setStatus] = useState<LiveTranscriptionStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [pending, setPending] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void refreshLiveTranscriptionStatus(boundSpaceId ?? undefined).then((next) => {
      if (alive) setStatus(next);
    });
    return () => {
      alive = false;
    };
  }, [boundSpaceId]);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  if (!status?.enabled) return null;

  const busy = pending !== null;
  const canConnect = apiKey.trim().length >= 8;

  function markPending(next: "connect" | "disconnect" | null) {
    setPending(next);
    onBusyChange?.(next !== null);
  }

  async function reload() {
    // The cached status (and any earlier block) described the previous key.
    forgetLiveTranscriptionStatus();
    setStatus(await refreshLiveTranscriptionStatus(boundSpaceId ?? undefined));
  }

  async function connect() {
    if (!canConnect) return;
    setError(null);
    setNotice(null);
    markPending("connect");
    try {
      await rpc.voice.connect({ provider: "gemini", apiKey: apiKey.trim() });
      setApiKey("");
      await reload();
      setNotice(t`Connected Google Gemini.`);
    } catch (err) {
      setError(errorText(err, t`Could not connect Google Gemini`));
    } finally {
      markPending(null);
    }
  }

  async function disconnect() {
    setError(null);
    setNotice(null);
    markPending("disconnect");
    try {
      await rpc.voice.disconnect({ provider: "gemini" });
      setApiKey("");
      await reload();
    } catch (err) {
      setError(errorText(err, t`Could not disconnect Google Gemini`));
    } finally {
      markPending(null);
    }
  }

  return (
    <section data-testid="live-transcription-settings" className="mt-8">
      <h3 className="mb-2 text-sm font-medium text-foreground">
        <Trans>Live transcription</Trans>
      </h3>
      <p className="mb-4 text-sm text-muted-foreground">
        <Trans>
          Calls and voice conversations show your words as you speak. Google charges your key about
          $0.0064 per minute of listening. On Google's free tier, Google may use the audio and text
          to improve its products.
        </Trans>
      </p>
      {error ? <p className="mb-4 text-sm text-destructive">{error}</p> : null}
      {notice ? <p className="mb-4 text-sm text-success">{notice}</p> : null}
      {status.connected ? (
        <div className="flex items-center gap-3">
          <span className="text-sm text-foreground">
            <Trans>Connected</Trans>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void disconnect()}
          >
            {pending === "disconnect" ? <Trans>Disconnecting…</Trans> : <Trans>Disconnect</Trans>}
          </Button>
        </div>
      ) : (
        <>
          <Field>
            <SettingsLabel
              name={t`Google Gemini API key`}
              help={t`A secret key from Google AI Studio. It is stored on the server and used only to transcribe your voice. Never share it in a conversation.`}
            >
              <FieldLabel htmlFor={keyId}>
                <Trans>Google Gemini API key</Trans>
              </FieldLabel>
            </SettingsLabel>
            <Input
              id={keyId}
              type="password"
              autoComplete="new-password"
              value={apiKey}
              disabled={busy}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={t`Paste your API key`}
            />
          </Field>
          <Button
            type="button"
            className="mt-3"
            disabled={busy || !canConnect}
            onClick={() => void connect()}
          >
            {pending === "connect" ? <Trans>Connecting…</Trans> : <Trans>Connect</Trans>}
          </Button>
        </>
      )}
    </section>
  );
}
