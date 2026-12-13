import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { type ClientHttp2Session, connect } from "node:http2";

/**
 * iOS Live Activity pushes for a running turn (specs/apple-live-activities/spec.md).
 *
 * The content-state keys below are the Swift `TurnActivityAttributes.ContentState` Codable keys
 * in apps/mobile/targets/turn-activity; change both together. Delivery goes straight to APNs
 * with token-based (.p8) authentication, because Expo's push service does not send the
 * `liveactivity` push type. Everything here is off until an owner configures an APNs key.
 */
export const TURN_ACTIVITY_ATTRIBUTES_TYPE = "TurnActivityAttributes";
export const TURN_ACTIVITY_LINE_MAX = 120;

export type TurnActivityPhase = "working" | "waiting" | "done" | "failed" | "stopped";

export interface TurnActivityContentState {
  phase: TurnActivityPhase;
  /** What the Mico is doing now, or what it asks. Generic when previews are private. */
  line: string;
  /** Seconds since 1970, when the turn started; the widget counts up from it. */
  startedAt: number;
  /**
   * Set while the Mico waits on an ordinary question with fixed answers (never an approval, a
   * secret or a takeover): the message that holds it, as threads/answer expects.
   */
  askId?: string;
  /** The waiting run, so an answer from the Lock Screen or the watch reaches threads/answer. */
  runId?: string;
  /** The question's answers; only with previews allowed, since their labels are its content. */
  actions?: TurnActivityAction[];
  /** The question is in a task conversation (threads/answer then names it as taskThreadId). */
  taskThread?: boolean;
}

export type TurnActivityAction = { id: string; label: string };
export const TURN_ACTIVITY_ACTIONS_MAX = 4;

export interface TurnActivityAttributes {
  botId: string;
  threadId: string;
  botName: string;
}

/** Maps a run status to what the Live Activity shows; null for statuses it does not show. */
export function turnActivityPhase(status: string | null | undefined): TurnActivityPhase | null {
  switch (status) {
    case "queued":
    case "leased":
    case "running":
      return "working";
    case "waiting_input":
    case "waiting_takeover":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
    default:
      return null;
  }
}

const GENERIC_LINE: Record<TurnActivityPhase, string> = {
  working: "Working…",
  waiting: "Needs your answer",
  done: "Done",
  failed: "Could not finish",
  stopped: "Stopped",
};

function shorten(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const characters = Array.from(clean);
  return characters.length <= max ? clean : `${characters.slice(0, max - 1).join("")}…`;
}

export function turnActivityState(input: {
  status: string;
  line?: string;
  startedAt: Date;
  askId?: string;
  runId?: string;
  actions?: readonly TurnActivityAction[];
  taskThread?: boolean;
  /** The owner's notification preview privacy: lock-screen text stays generic. */
  privatePreview: boolean;
}): TurnActivityContentState | null {
  const phase = turnActivityPhase(input.status);
  if (!phase) return null;
  const line =
    !input.privatePreview && input.line?.trim()
      ? shorten(input.line, TURN_ACTIVITY_LINE_MAX)
      : GENERIC_LINE[phase];
  return {
    phase,
    line,
    startedAt: Math.floor(input.startedAt.getTime() / 1000),
    ...(phase === "waiting" && input.askId ? turnActivityAnswer(input) : {}),
  };
}

/** What lets the Lock Screen or the watch answer a waiting question; hidden previews drop the labels. */
function turnActivityAnswer(input: {
  askId?: string;
  runId?: string;
  actions?: readonly TurnActivityAction[];
  taskThread?: boolean;
  privatePreview: boolean;
}): Pick<TurnActivityContentState, "askId" | "runId" | "actions" | "taskThread"> {
  const actions = (input.actions ?? [])
    .filter((action) => action.id && action.id.length <= 64 && action.label.trim())
    .slice(0, TURN_ACTIVITY_ACTIONS_MAX)
    .map((action) => ({ id: action.id, label: shorten(action.label, 40) }));
  return {
    askId: input.askId!.slice(0, 128),
    ...(input.runId ? { runId: input.runId.slice(0, 128) } : {}),
    ...(input.runId && !input.privatePreview && actions.length ? { actions } : {}),
    ...(input.taskThread ? { taskThread: true } : {}),
  };
}

export type LiveActivityPush = {
  headers: Record<string, string>;
  payload: { aps: Record<string, unknown> };
};

/**
 * One APNs request for a Live Activity. `start` (push-to-start, iOS 17.2+) carries the static
 * attributes; `update` and `end` address an activity's own push token.
 */
export function buildTurnActivityPush(input: {
  event: "start" | "update" | "end";
  state: TurnActivityContentState;
  bundleId: string;
  now: Date;
  attributes?: TurnActivityAttributes;
  /** A banner (with a sound unless `sound` is false), only when the turn starts, finishes or asks. */
  alert?: { title: string; body: string; sound?: boolean };
  staleAfterSeconds?: number;
  dismissAfterSeconds?: number;
}): LiveActivityPush {
  if (!/^[A-Za-z0-9.-]{3,155}$/.test(input.bundleId))
    throw new Error("Invalid iOS bundle identifier");
  if (input.event === "start" && !input.attributes)
    throw new Error("A push-to-start needs the activity attributes");
  const seconds = Math.floor(input.now.getTime() / 1000);
  const aps: Record<string, unknown> = {
    timestamp: seconds,
    event: input.event,
    "content-state": input.state,
  };
  if (input.event !== "end") aps["stale-date"] = seconds + (input.staleAfterSeconds ?? 15 * 60);
  if (input.event === "end")
    aps["dismissal-date"] = seconds + (input.dismissAfterSeconds ?? 15 * 60);
  if (input.event === "start") {
    aps["attributes-type"] = TURN_ACTIVITY_ATTRIBUTES_TYPE;
    aps.attributes = {
      botId: input.attributes!.botId,
      threadId: input.attributes!.threadId,
      botName: shorten(input.attributes!.botName, 60),
    };
  }
  if (input.alert) {
    aps.alert = { title: shorten(input.alert.title, 100), body: shorten(input.alert.body, 180) };
    if (input.alert.sound !== false) aps.sound = "default";
  }
  const urgent =
    Boolean(input.alert) || input.event !== "update" || input.state.phase !== "working";
  return {
    headers: {
      "apns-push-type": "liveactivity",
      "apns-topic": `${input.bundleId}.push-type.liveactivity`,
      // Priority 5 for routine progress keeps within the system's update budget.
      "apns-priority": urgent ? "10" : "5",
      "apns-expiration": String(seconds + 60 * 60),
    },
    payload: { aps },
  };
}

export type ApnsConfig = {
  teamId: string;
  keyId: string;
  privateKey: KeyObject;
  bundleId: string;
  production: boolean;
};

/** Reads the optional APNs key; returns undefined when Live Activity pushes are not configured. */
export function apnsConfigFromEnv(env: NodeJS.ProcessEnv): ApnsConfig | undefined {
  if (env.MYCELLIOS_LIVE_ACTIVITY_PUSH !== "1") return undefined;
  const {
    APNS_TEAM_ID: teamId,
    APNS_KEY_ID: keyId,
    APNS_PRIVATE_KEY: pem,
    APNS_BUNDLE_ID: bundleId,
  } = env;
  if (!teamId || !keyId || !pem || !bundleId)
    throw new Error(
      "Live Activity push needs APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY and APNS_BUNDLE_ID",
    );
  if (!/^[A-Z0-9]{10}$/.test(teamId) || !/^[A-Z0-9]{10}$/.test(keyId))
    throw new Error("Invalid APNs team or key id");
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(pem.replace(/\\n/g, "\n"));
  } catch {
    throw new Error("Invalid APNs private key");
  }
  if (privateKey.asymmetricKeyType !== "ec")
    throw new Error("The APNs key must be the .p8 (P-256) key");
  return {
    teamId,
    keyId,
    privateKey,
    bundleId,
    production: env.APNS_ENVIRONMENT !== "development",
  };
}

/** The provider token APNs expects: an ES256 JWT, reused for up to 50 minutes. */
export function apnsProviderToken(
  config: Pick<ApnsConfig, "teamId" | "keyId" | "privateKey">,
  now: Date,
): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${encode({ alg: "ES256", kid: config.keyId })}.${encode({ iss: config.teamId, iat: Math.floor(now.getTime() / 1000) })}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: config.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${unsigned}.${signature.toString("base64url")}`;
}

export type ApnsTransport = (request: {
  origin: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}) => Promise<{ status: number; reason?: string }>;

/** Default transport: one shared HTTP/2 connection to APNs. */
export function http2ApnsTransport(): ApnsTransport & { close: () => void } {
  let session: ClientHttp2Session | undefined;
  const transport = (async ({ origin, path, headers, body }) => {
    if (!session || session.closed || session.destroyed) {
      session = connect(origin);
      session.on("error", () => {
        session = undefined;
      });
    }
    const active = session;
    return new Promise((resolve, reject) => {
      const stream = active.request({ ":method": "POST", ":path": path, ...headers });
      stream.setTimeout(10_000, () => stream.close());
      let status = 0;
      let text = "";
      stream.on("response", (response) => {
        status = Number(response[":status"] ?? 0);
      });
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        if (text.length < 4096) text += chunk;
      });
      stream.on("end", () => {
        let reason: string | undefined;
        try {
          reason = text ? (JSON.parse(text) as { reason?: string }).reason : undefined;
        } catch {
          reason = undefined;
        }
        resolve({ status, reason });
      });
      stream.on("error", reject);
      stream.end(body);
    });
  }) as ApnsTransport & { close: () => void };
  transport.close = () => session?.close();
  return transport;
}

/**
 * Sends Live Activity pushes. Tokens are never logged; a 410 or BadDeviceToken tells the caller
 * to forget the token.
 */
export class ApnsLiveActivitySender {
  private token?: { value: string; issued: number };
  constructor(
    private readonly config: ApnsConfig,
    private readonly transport: ApnsTransport = http2ApnsTransport(),
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private providerToken(): string {
    const now = this.clock();
    if (this.token && now.getTime() - this.token.issued < 50 * 60 * 1000) return this.token.value;
    const value = apnsProviderToken(this.config, now);
    this.token = { value, issued: now.getTime() };
    return value;
  }

  async send(activityToken: string, push: LiveActivityPush): Promise<"sent" | "forget" | "retry"> {
    if (!/^[0-9a-f]{16,200}$/i.test(activityToken)) return "forget";
    const result = await this.transport({
      origin: this.config.production
        ? "https://api.push.apple.com"
        : "https://api.sandbox.push.apple.com",
      path: `/3/device/${activityToken}`,
      headers: {
        ...push.headers,
        authorization: `bearer ${this.providerToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(push.payload),
    });
    if (result.status === 200) return "sent";
    if (
      result.status === 410 ||
      result.reason === "BadDeviceToken" ||
      result.reason === "Unregistered"
    )
      return "forget";
    if (result.status === 403 && result.reason === "ExpiredProviderToken") this.token = undefined;
    return "retry";
  }
}
