import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { SettingsRow } from "../../components/SettingsRows";
import { microphoneDeliversSignal } from "../../lib/dictation-readiness";

/** Test only the local audio input. Never send a turn or start transcription. */
export function MicrophoneTest() {
  const { t } = useLingui();
  const [state, setState] = useState<"idle" | "waiting" | "listening" | "ok" | "failed">("idle");
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function check() {
    if (current.current) {
      current.current.abort();
      setState("idle");
      return;
    }
    const test = new AbortController();
    current.current = test;
    setState("waiting");
    let stream: MediaStream | undefined;
    const timer = setTimeout(() => {
      test.abort();
      setState("failed");
    }, 15000);
    test.signal.onabort = () => {
      clearTimeout(timer);
      current.current = null;
      stream?.getTracks().forEach(track => track.stop());
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (test.signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      setState("listening");
      const heard = await microphoneDeliversSignal(stream, 4000);
      if (!test.signal.aborted) setState(heard ? "ok" : "failed");
    } catch {
      if (!test.signal.aborted) setState("failed");
    } finally {
      test.abort();
    }
  }

  const busy = state === "waiting" || state === "listening";
  return <SettingsRow layout="inline" label={t`Microphone`} control={
    <Button variant="outline" size="sm" className="max-md:min-h-11" onClick={() => void check()}>{busy ? t`Cancel` : t`Test`}</Button>
  }>
    <p role="status" className="text-sm text-muted-foreground">
      {state === "ok" ? t`Sound detected` : state === "failed" ? t`Could not use the microphone. Check its permission and try again.`
        : state === "listening" ? t`Speak now` : state === "waiting" ? t`Allow microphone access` : null}
    </p>
  </SettingsRow>;
}
