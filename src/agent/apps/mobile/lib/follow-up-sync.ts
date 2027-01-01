import { FollowUpProfile, MeSchema, followUpProfileChange } from "@mycellios/contracts";
import { AppState } from "react-native";
import {
  captureApiRequestContext,
  currentApiBase,
  isServerReachable,
  rpc,
  subscribeServerReachable,
} from "./api";
import {
  currentReadySessionGeneration,
  currentSessionGeneration,
  readFollowUpSnapshot,
  subscribeSessionGeneration,
  writeFollowUpSnapshot,
} from "./session";

const identity = MeSchema.pick({ userId: true, email: true });
function decode(value: string, userId: string) {
  try {
    const { email, ...fields } = JSON.parse(value);
    return {
      email: MeSchema.shape.email.parse(email),
      profile: FollowUpProfile.parse({ ...fields, userId, revision: 0 }),
    };
  } catch {
    return null;
  }
}

async function reconcile(generation: number, signal: AbortSignal) {
  const requestContext = await captureApiRequestContext();
  const current = () =>
    !signal.aborted &&
    generation === currentSessionGeneration() &&
    generation === currentReadySessionGeneration() &&
    requestContext.apiBase === currentApiBase();
  if (
    !current() ||
    requestContext.sessionGeneration !== generation ||
    !requestContext.headers.authorization ||
    !requestContext.apiBase.startsWith("https://")
  )
    return;

  const options = {
    requestContext,
    signal,
    skipSpaceAuthRecovery: true,
    timeoutMs: 5000,
    rejectRedirects: true,
  };
  const { userId, email } = identity.parse(await rpc("me", undefined, options));
  if (!current()) return;
  const raw = await readFollowUpSnapshot();
  if (!current()) return;
  const saved = raw ? decode(raw, userId) : null;
  if (raw && saved?.email !== email) await writeFollowUpSnapshot(generation, "");
  if (!current()) return;
  const target = FollowUpProfile.parse(await rpc("preferences/followUpProfile", { v: 2 }, options));
  const now = Date.now();
  if (!current() || target.userId !== userId || !target.settings || target.at > now + 300_000)
    return;

  // Only the currently authenticated server supplies a user id and revision.
  if (
    saved?.email === email &&
    saved.profile.settings &&
    saved.profile.at > 0 &&
    saved.profile.at <= now + 300_000
  ) {
    const source = saved.profile;
    const change = followUpProfileChange(source, target, now);
    if (change) {
      await rpc("preferences/updateAssistance", change, options);
      return;
    }
    if (!followUpProfileChange(target, source, now)) return;
  }
  if (!target.at) return;
  const { at, alerts, startHour, endHour, zone, settings } = target;
  await writeFollowUpSnapshot(
    generation,
    JSON.stringify({ email, at, alerts, startHour, endHour, zone, settings }),
  );
}

let active: { generation: number; controller: AbortController; done: Promise<void> } | undefined;

// A foreground event and a focused screen can ask for the same refresh. An
// explicit edit always needs a fresh read after any older refresh settles.
export async function syncFollowUpProfile(edited = false): Promise<void> {
  const generation = currentSessionGeneration();
  if (generation !== currentReadySessionGeneration()) return;
  if (active?.generation === generation) {
    if (!edited) return active.done;
    await active.done;
    if (generation !== currentSessionGeneration()) return;
    return syncFollowUpProfile();
  }
  active?.controller.abort();
  const controller = new AbortController();
  const done = reconcile(generation, controller.signal)
    .catch(() => undefined) // Offline, outdated host or revision conflict: retry on the next refresh.
    .finally(() => {
      if (active?.controller === controller) active = undefined;
    });
  active = { generation, controller, done };
  return done;
}

export function startFollowUpSync() {
  const resume = () => void syncFollowUpProfile();
  const session = subscribeSessionGeneration(() => {
    active?.controller.abort();
    resume();
  });
  const reachable = subscribeServerReachable(() => {
    if (isServerReachable()) resume();
  });
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") resume();
  });
  resume();
  return () => {
    session();
    reachable();
    foreground.remove();
    active?.controller.abort();
    active = undefined;
  };
}
