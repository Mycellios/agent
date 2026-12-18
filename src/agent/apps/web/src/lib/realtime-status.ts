import { useEffect, useState } from "react";
import type { GeneralPreferences } from "./general-preferences";
import { appPath } from "./app-path";
import { withSpaceHeaders } from "./rpc.js";

/** Who would pay the person's next live call: their own OpenAI key, their Credits, or nobody. */
export type RealtimeStatus = {
  enabled: boolean;
  payer: "own_key" | "credits" | null;
  maxMinutes?: number;
  qwen?: boolean;
  omni?: boolean;
};

export function liveVoiceSelected(
  prefs: Pick<GeneralPreferences, "realtimeCalls" | "realtimeCallsChosen" | "speechEngine" | "networkSpeechAccount" | "networkTranscriptionAccount">,
  status: RealtimeStatus | null,
) {
  if (prefs.realtimeCalls || prefs.realtimeCallsChosen) return prefs.realtimeCalls;
  return Boolean(status?.qwen && prefs.speechEngine === "local" &&
    !prefs.networkSpeechAccount && !prefs.networkTranscriptionAccount);
}

const UNAVAILABLE: RealtimeStatus = { enabled: false, payer: null };

export async function readRealtimeStatus(
  spaceId: string | null | undefined,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<RealtimeStatus> {
  try {
    const res = await fetchImpl(appPath("/api/voice/realtime/status"), {
      credentials: "include",
      headers: withSpaceHeaders({}, spaceId ?? null),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500),
    });
    // An older server has no status route: it offers no live voice to pay for.
    if (!res.ok) return UNAVAILABLE;
    const body = (await res.json()) as Partial<RealtimeStatus>;
    const payer = body.payer === "own_key" || body.payer === "credits" ? body.payer : null;
    const maxMinutes =
      typeof body.maxMinutes === "number" && Number.isFinite(body.maxMinutes) ? body.maxMinutes : undefined;
    return {
      enabled: body.enabled === true, payer,
      ...(body.enabled === true && payer === "credits" && body.qwen === true ? { qwen: true, ...(body.omni === true ? { omni: true } : {}) } : {}),
      ...(maxMinutes ? { maxMinutes } : {}),
    };
  } catch {
    return UNAVAILABLE;
  }
}

/** Read once per Space; null while unknown. */
export function useRealtimeStatus(spaceId: string | null | undefined, skip = false): RealtimeStatus | null {
  const [status, setStatus] = useState<RealtimeStatus | null>(null);
  useEffect(() => {
    if (skip) return;
    const abort = new AbortController();
    void readRealtimeStatus(spaceId, abort.signal).then(next => {
      if (!abort.signal.aborted) setStatus(next);
    });
    return () => abort.abort();
  }, [spaceId, skip]);
  return status;
}
