import { pendingManagedCharge, COMPUTER_RATE_LIMIT_ERROR, desktopDiagnosticRunId, parseDesktopDiagnostic } from "@mycellios/contracts";
import { stuckWorkStatusMessages } from "./stuck-work.js";
import { parseRoutineFailureReason, ROUTINE_FAILURE_TEXT } from "./routine-failure-reason.js";
import { isTechnicalErrorMessage } from "./user-error.js";

/** Paths, SQL states and database error codes are implementation details, not copy. */
const TECHNICAL_DETAIL = /(?:^|[\s(])(?:[A-Za-z]:\\|~?\/(?:[\w.-]+\/)+)|\bhttps?:\/\/|\bSQLSTATE\b|\bP\d{4}\b|\b(?:SQLITE|PG|ER)_[A-Z_]+\b|\[path\]|\b(?:trace|request)[ _-]?id\b|\btrace\b/i;
/** Vague placeholders say less than the generic sentence. */
const UNINFORMATIVE = /^(?:(?:an? )?(?:unknown|unexpected|internal) error|error|failed|something (?:unexpected happened|went wrong)|an error (?:occurred|has occurred))[.!]?$/i;

/** An unknown error message short and plain enough to show as it is (at most 400 characters). */
function isReadableErrorText(text: string): boolean {
  return text.length > 0 && text.length <= 400 && !text.includes("\n") &&
    !UNINFORMATIVE.test(text) && !isTechnicalErrorMessage(text) && !TECHNICAL_DETAIL.test(text);
}

export const MISSING_TOOL_FINAL_RESPONSE_ERROR =
  "The tools finished, but the model did not write a final answer. Rephrase the request and try again.";

/** Resumed without its saved turn, the model did not call the action the user approved. */
export const APPROVED_ACTION_NOT_RUN_ERROR =
  "The model did not run the approved action. Try again.";

/** The model ran out of output tokens before writing anything the run could use. */
export const MODEL_OUTPUT_LIMIT_ERROR = "The model hit its output limit before writing a response.";

/** The model ran out of output tokens partway through its reply, even after continuing it. */
export const MODEL_OUTPUT_CUT_ERROR = "The model hit its output limit before finishing its reply.";

/** The bot's instructions and tools alone do not fit the selected model's context window. */
export const MODEL_CONTEXT_TOO_SMALL_ERROR =
  "This model's context window is too small. Choose another model.";

/** A run that starts with no model the user can reach. */
export const MISSING_MODEL_RUN_ERROR = "Connect a model in Settings before running bots.";

/** A deployment model run while the organization has not chosen Mycellios credits. */
export const HOSTED_MODEL_CREDITS_REQUIRED_ERROR =
  "Connect your own API key in Models or choose Mycellios credits in Billing.";
const LEGACY_HOSTED_MODEL_CREDITS_ERROR =
  "Connect your own API key in Models or choose Mycellios credits in Billing.";

/** The API rejects a send with this message until the user can reach a model. */
export const MODEL_REQUIRED_SEND_ERROR = "Connect a model to start a run.";

/** Recognize the send rejection across RPC errors and persisted outbox messages. */
export function isModelRequiredSendError(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error !== null && typeof error === "object" && "message" in error
        ? error.message
        : undefined;
  return typeof message === "string" && message.trim() === MODEL_REQUIRED_SEND_ERROR;
}

/** What the API itself answers for an unexpected failure. */
const INTERNAL_RUN_ERROR = "Internal server error";
// A database client error quotes the query, the server file that ran it and a source excerpt;
// a lost or refused database connection names the database host or the pool.
const DATABASE_ERROR =
  /Invalid `[^`]*` invocation|Transaction API error|Transaction already closed|\b(?:Prisma\w*|DriverAdapter)Error\b|\bDatabaseNotReachable\b|Can't reach database server|timeout exceeded when trying to connect|^Connection terminated(?: unexpectedly| due to connection timeout)?\.?$/m;
// An indented "at â€¦" line that ends in a source location, as a JavaScript stack frame does.
const STACK_FRAME = /^\s+at\s.*(?::\d+:\d+\)?|\((?:<anonymous>|native|index \d+)\))\s*$/;
// A file on the server, never the path part of a web URL: no word character, dot or slash
// before it.
const SERVER_FILE_PATH =
  /file:\/\/\S+|(?<![\w.:/-])\/(?:[\w.@+-]+\/)+[\w@+-]+\.[a-z]{1,5}\b(?::\d+){0,2}/gi;

/**
 * The run error saved for the user's Details view and failure push. Provider messages pass
 * through; a server fault loses its stack frames and file paths, and a database error says
 * nothing of the query.
 */
export function userRunError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    (error instanceof Error && /^(?:Prisma|DriverAdapter)/.test(error.name)) ||
    DATABASE_ERROR.test(message)
  ) {
    return INTERNAL_RUN_ERROR;
  }
  const cleaned = message
    .split("\n")
    .filter((line) => !STACK_FRAME.test(line))
    .join("\n")
    .replace(SERVER_FILE_PATH, "[path]")
    .trim();
  return cleaned || INTERNAL_RUN_ERROR;
}

const MODEL_OUTPUT_RUN_ERRORS = new Set([
  MISSING_TOOL_FINAL_RESPONSE_ERROR,
  APPROVED_ACTION_NOT_RUN_ERROR,
]);
/** App advice whose fix is connecting a model. */
const MODEL_CONNECTION_RUN_ERRORS = new Set([
  MISSING_MODEL_RUN_ERROR,
  HOSTED_MODEL_CREDITS_REQUIRED_ERROR,
]);
const APP_RUN_ERRORS = new Set([
  ...MODEL_OUTPUT_RUN_ERRORS,
  ...MODEL_CONNECTION_RUN_ERRORS,
  COMPUTER_RATE_LIMIT_ERROR,
  ...stuckWorkStatusMessages(),
]);

export const RUN_ERROR_LIMIT_MESSAGES = {
  key: {
    none: "{provider} key hit its limit.",
    daily: "{provider} key hit its daily limit.",
    weekly: "{provider} key hit its weekly limit.",
    monthly: "{provider} key hit its monthly limit.",
  },
  credit: {
    none: "{provider} reached its credit limit.",
    daily: "{provider} reached its daily credit limit.",
    weekly: "{provider} reached its weekly credit limit.",
    monthly: "{provider} reached its monthly credit limit.",
  },
  spending: {
    none: "{provider} reached its spending limit.",
    daily: "{provider} reached its daily spending limit.",
    weekly: "{provider} reached its weekly spending limit.",
    monthly: "{provider} reached its monthly spending limit.",
  },
} as const;

export type RunErrorTranslator = (
  message: string,
  values?: Record<string, string | number>,
) => string;

const english: RunErrorTranslator = (message, values) =>
  message.replace(/\{(\w+)\}/g, (match, key: string) => String(values?.[key] ?? match));

export type ModelBackupOutcome = {
  provider: string;
  modelId: string;
  status: "failed" | "skipped";
  reason: string;
};

/** Persist fallback outcomes with the original failure, without changing provider diagnostics. */
export function modelFallbackFailure(primaryError: string, backups: ModelBackupOutcome[]): string {
  return JSON.stringify({ modelFallbackVersion: 1, primaryError, backups });
}

/** Read a persisted fallback failure back into its parts; any other text returns undefined. */
export function parseModelFallbackFailure(
  details: string,
): { primaryError: string; backups: ModelBackupOutcome[] } | undefined {
  const record = asRecord(parseJson(details.trim()));
  if (
    record.modelFallbackVersion !== 1 ||
    typeof record.primaryError !== "string" ||
    !Array.isArray(record.backups) ||
    record.backups.length === 0 ||
    !record.backups.every((item: unknown) => {
      const outcome = asRecord(item);
      return (
        typeof outcome.provider === "string" &&
        typeof outcome.modelId === "string" &&
        typeof outcome.reason === "string" &&
        (outcome.status === "failed" || outcome.status === "skipped")
      );
    })
  ) {
    return undefined;
  }
  return { primaryError: record.primaryError, backups: record.backups as ModelBackupOutcome[] };
}

/** Known causes of failed runs, including failures outside the model provider. */
export type RunErrorKind =
  | "pending-charge"
  | "key"
  | "credit"
  | "spending"
  | "rate"
  | "auth"
  | "access"
  | "model"
  | "context"
  | "output"
  | "quota"
  | "interrupted"
  | "maintenance"
  /** The Mico's own continuation limits ended the turn (WORK_INCOMPLETE): not a model fault. */
  | "incomplete"
  /** No PC of the owner can take the Mico now (its home is offline, or none is chosen): the fix is its PC choice. */
  | "home"
  /** The host cut a turn that sent nothing for too long (runStalledError): some steps may have run. */
  | "stalled";

/** The current model call is automatically retrying within the same turn. */
export const MODEL_RETRY_ACTIVITY = "Retrying the model request…";

export const DESKTOP_RUN_INTERRUPTED_ERROR =
  "Desktop execution interrupted; check existing results before retrying";

/**
 * The PC that runs this Mico is not connected. The turn never moves to the cloud;
 * the owner reconnects that PC or switches the Mico's computer explicitly.
 */
export const DESKTOP_OFFLINE_ERROR =
  "The PC assigned to this Mico is offline. Open Mycellios Desktop on that PC and reconnect to continue.";
/** The relay's and the Desktop runtime's wording of an offline PC, shown with the text above. */
const DESKTOP_OFFLINE_DETAILS = [
  "The paired PC is disconnected. Start Mycellios Desktop on that computer.",
  "Your Desktop is offline. Reconnect it to continue. This Mico did not move to the cloud; switch its computer explicitly if you want to run it there.",
];

/**
 * A PC of the owner is online but cannot take this Mico: the PC chosen for it is
 * offline while another is online, or nothing identifies one of several PCs. Sending
 * from, opening or connecting the Mico in Desktop chooses that PC and the server
 * remembers it; the turn never moves to the cloud.
 */
export const DESKTOP_OWNER_UNRESOLVED_ERROR =
  "Mycellios could not find the right PC for this Mico. Open the chat in Mycellios Desktop on the PC you want to use, then try again.";
/**
 * The Mico's home PC is offline while another PC of the owner is online
 * (specs/desktop-mico-ownership/spec.md). It never moves by itself: the owner turns that
 * PC on or moves the Mico in its computer settings, where its home PC is named.
 */
export const DESKTOP_HOME_OFFLINE_ERROR =
  "This Mico's PC is offline. Turn that PC on and open Mycellios Desktop, or move the Mico to a PC that is online in its computer settings.";
/** Stored on runs before a saved PC also applied with one PC online; shown with the current text. */
const PREVIOUS_DESKTOP_OWNER_UNRESOLVED_ERROR =
  "Several of your PCs are connected and none has been chosen for this Mico yet. In Mycellios Desktop on the PC that should run it, send the message again or choose that PC in the Mico's computer settings.";
/** Stored on runs before the choice was remembered; shown with the current text. */
const LEGACY_DESKTOP_OWNER_UNRESOLVED_ERROR =
  "More than one of your PCs is connected and none is clearly this Mico's. Send it a message from Mycellios Desktop on the PC that should run it.";

const DESKTOP_SETUP_INTERRUPTED_PREFIX = "Desktop turn interrupted while preparing its computer: ";

/**
 * A computer setup that failed after the turn reached the PC. The turn may have
 * changed local files, so it is reported with its reason and never replayed.
 */
export function desktopSetupInterruptedMessage(reason: string): string {
  const detail = reason.trim().replace(/[.s]+$/u, "") || "unknown error";
  return `${DESKTOP_SETUP_INTERRUPTED_PREFIX}${detail}. Check what the Mico already did, then send a new message.`;
}

/** A deploy drained the worker before this turn finished. Safe to retry when it produced no output. */
export const RUN_INTERRUPTED_BY_MAINTENANCE_ERROR =
  "Backend maintenance in progress. This turn was interrupted; retry in a minute.";

const RUN_STALLED = /^Mycellios stopped this turn after (\d{1,4}) minutes without progress\b/;

/**
 * The host ended a turn whose model, engine or tool sent nothing for too long (15 minutes, or an
 * hour inside one tool call). It is a failure, never replayed: steps before it may have run.
 */
export function runStalledError(minutes: number): string {
  return `Mycellios stopped this turn after ${Math.max(1, Math.round(minutes))} minutes without progress. Some steps may already have run; check them before you continue.`;
}

/** Whether a run error is the host's stall cut (runStalledError). */
export function isStalledRunError(details: string | null | undefined): boolean {
  return RUN_STALLED.test(details?.trim() ?? "");
}

const UNCERTAIN_DESKTOP_RUN = new Set([
  DESKTOP_RUN_INTERRUPTED_ERROR,
  "Desktop execution disconnected; check existing results before retrying",
  "Desktop runtime disconnected; check existing results before retrying",
  "Desktop agent did not finish; check existing results before retrying",
  "Desktop operation interrupted. Check results before retrying.",
  "Desktop executor unavailable; check the PC connection before retrying",
  "Desktop runtime disconnected",
  "Desktop run already active",
  "This local run already started. Check existing results before retrying.",
  "This run already finished on your PC. Ask again if you need a new answer.",
  "This run was interrupted on your PC. Send a new message to continue.",
  "This Desktop run was already dispatched. Check existing results before retrying.",
  "The account model stream was interrupted. Check existing results before retrying.",
]);

const isUncertainDesktopText = (text: string) =>
  UNCERTAIN_DESKTOP_RUN.has(text) ||
  text.startsWith(DESKTOP_SETUP_INTERRUPTED_PREFIX) ||
  !!parseDesktopDiagnostic(text);

/** A Desktop dispatch with an uncertain outcome may have acted without reporting the result. */
export function isUncertainDesktopRun(details: string | null | undefined): boolean {
  if (!details) return false;
  const fallback = parseModelFallbackFailure(details.trim());
  const uncertain = (text: string) => isUncertainDesktopText(text.trim());
  return uncertain(fallback?.primaryError ?? details) ||
    (fallback?.backups.some(backup => uncertain(backup.reason)) ?? false);
}

/** The relay gave no answer about the PC before the turn reached it (an update or a lost connection). */
export const DESKTOP_UNREACHABLE_ERROR =
  "Your PC did not answer in time. Check that Mycellios Desktop is open and online, then try again.";

/**
 * The turn stopped because of the infrastructure (a deploy or a lost PC connection), not the
 * model or the person. Its outcome is unknown, so it is never replayed; a fresh turn told to
 * check what already happened may continue the work instead.
 */
export function isInterruptedRunError(details: string | null | undefined): boolean {
  if (!details) return false;
  const trimmed = details.trim();
  return /^Backend maintenance in progress\b/i.test(trimmed) || trimmed === DESKTOP_UNREACHABLE_ERROR ||
    isUncertainDesktopRun(details);
}

/** A support copy contains correlation and fixed categories, never provider text or prompts. */
export function desktopRunDiagnosticText(details: string, runId: string | null): string | undefined {
  if (!isUncertainDesktopRun(details)) return;
  const diagnostic = parseDesktopDiagnostic(details.trim());
  return JSON.stringify({schema:"mycellios-run-diagnostics/1",
    runId:desktopDiagnosticRunId(runId) ?? null,
    code:diagnostic?.code ?? "unknown_legacy_interruption",
    phase:diagnostic?.phase ?? null,stage:diagnostic?.stage ?? null,
    operationId:diagnostic?.operationId ?? null,outcome:"unconfirmed"},null,2);
}

/**
 * Fixed failure strings from the model runtime's stop-reason mapping (including a stop reason
 * it does not know yet, such as Gemini's MALFORMED_RESPONSE, and a refusal), from Anthropic's
 * policy blocks, and from provider APIs that reject a model's malformed tool call or empty
 * reply. Never matched against model prose.
 */
const MODEL_OUTPUT_FAILURE =
  /^(?:Provider (?:finish_reason|stopped with): |Unhandled stop reason: |Provider returned an empty response\b|Failed to parse tool call arguments as JSON\b|Tool call validation failed\b|The model refused to complete the request\b|This request (?:triggered restrictions on [^\n.]{1,80} and )?was blocked (?:under|as it seems to violate) Anthropic's )/;

/**
 * Fetch refuses to send a key that is not a valid header value, such as one pasted with a code
 * sample around it or with non-Latin characters. Its message quotes the key, so it is checked
 * before anything reads that text.
 */
const MALFORMED_KEY_HEADER =
  /^(?:TypeError: )?(?:Headers\.append: "[\s\S]*" is an invalid header value\.|Cannot convert argument to a ByteString because the character at index \d+ has a value of \d+ which is greater than 255\.)$/;

/** The provider says the selected model is gone or cannot serve this kind of request. */
const MODEL_UNAVAILABLE =
  /\bmodel\b(?:(?!\.\s)[\s\S]){0,80}?\b(?:not found|does not exist|unavailable|not available|not supported|isn['\u2019]t supported|(?:is|has been) deprecated|does(?: not|n['\u2019]t) support)\b|\bnot supported (?:with|by|for) (?:this|the) model\b/i;

/**
 * Keep provider diagnostics available without exposing them in the visible summary. `recovery`
 * is the one action that fixes the failure: "connection" opens the model connections (a
 * rejected or capped key, or no model at all) and "model" picks another model (a provider out
 * of quota or credits, refusing the model to the account, or unable to serve it). Transient
 * failures carry none: their summary already says to try again.
 */
export function normalizeRunError(
  details: string,
  translate: RunErrorTranslator = english,
  locale = "en-US",
  now = Date.now(),
  providerLabel?: string,
): {
  summary: string;
  details: string;
  recovery?: "connection" | "model" | "computer";
  resetAt?: number;
  kind?: RunErrorKind;
  period?: "none" | "daily" | "weekly" | "monthly";
  /**
   * The model provider could not serve the turn (limit, balance, outage, rejected key or model).
   * Another model could have continued it, so the person is pointed to their backup list.
   */
  providerFailure?: true;
  /** A routine reported why it could not finish, in the sentences the code owns. */
  routineFailure?: { cause: "connection" | "service" | "data"; service?: string };
} {
  if (details.trim() === LEGACY_HOSTED_MODEL_CREDITS_ERROR) {
    details = HOSTED_MODEL_CREDITS_REQUIRED_ERROR;
  }
  const trimmed = details.trim();
  if (pendingManagedCharge(trimmed)) {
    return { kind: "pending-charge", details, summary: translate("Charge under review. No new paid request was sent.") };
  }
  const routineFailure = parseRoutineFailureReason(trimmed);
  if (routineFailure) {
    const { cause, service } = routineFailure;
    const template = {
      connection: service ? ROUTINE_FAILURE_TEXT.connection : ROUTINE_FAILURE_TEXT.connectionAny,
      service: service ? ROUTINE_FAILURE_TEXT.service : ROUTINE_FAILURE_TEXT.serviceAny,
      data: service ? ROUTINE_FAILURE_TEXT.data : ROUTINE_FAILURE_TEXT.dataAny,
    }[cause];
    return { summary: translate(template, service ? { service } : undefined), details, routineFailure };
  }
  if (/^Backend maintenance in progress\b/i.test(trimmed)) {
    return {
      summary: translate("Mycellios is updating. This turn was interrupted before it finished."),
      details,
      kind: "maintenance",
    };
  }
  // A deploy restarted the relay while the PC was working: name the update, not the PC.
  // The outcome is still uncertain, so the person checks what already happened.
  if (parseDesktopDiagnostic(trimmed)?.code === "relay_restarted") {
    return {
      summary: translate("Mycellios restarted for an update while this turn was running. Review what it already did before continuing."),
      details,
      kind: "interrupted",
    };
  }
  if (isUncertainDesktopText(trimmed)) {
    return {
      summary: translate("Desktop could not confirm the result. Review what it already did before continuing."),
      details,
      kind: "interrupted",
    };
  }
  if (trimmed === INTERNAL_RUN_ERROR) {
    return { summary: translate("Mycellios encountered an internal error."), details };
  }
  const stalled = RUN_STALLED.exec(trimmed);
  if (stalled) {
    return {
      summary: translate("Mycellios stopped this turn after {minutes} minutes without progress. Check what it already did before continuing.", { minutes: Number(stalled[1]) }),
      details,
      kind: "stalled",
    };
  }
  if (trimmed === "This user and Space are not authorized to use the server's native agents.") {
    return {
      summary: translate("This server cannot run this Mico's native agent for your account. Connect your Desktop or review the Mico settings."),
      details,
      recovery: "computer",
    };
  }
  if (trimmed === "Install OpenCode on the computer running this server first." ||
      /^Install and sign in to (?:codex|claude|acp) on the computer running this server first\.$/.test(trimmed) ||
      trimmed === "The configured native agent executable is unavailable. Correct its path or remove the override.") {
    return {
      summary: translate("The native agent is not available on this computer. Check its installation and Mico settings."),
      details,
      recovery: "computer",
    };
  }
  if (trimmed === DESKTOP_OWNER_UNRESOLVED_ERROR || trimmed === PREVIOUS_DESKTOP_OWNER_UNRESOLVED_ERROR ||
    trimmed === LEGACY_DESKTOP_OWNER_UNRESOLVED_ERROR)
    return { summary: translate(DESKTOP_OWNER_UNRESOLVED_ERROR), details, recovery: "computer", kind: "home" };
  if (trimmed === DESKTOP_HOME_OFFLINE_ERROR)
    return { summary: translate(DESKTOP_HOME_OFFLINE_ERROR), details, recovery: "computer", kind: "home" };
  if (trimmed === DESKTOP_OFFLINE_ERROR || DESKTOP_OFFLINE_DETAILS.includes(trimmed))
    return { summary: translate(DESKTOP_OFFLINE_ERROR), details, recovery: "computer" };
  if (trimmed === "Bot has no computer")
    return {
      summary: translate(
        "This Mico needs a workspace to run this task.",
      ),
      details,
      recovery: "computer",
    };
  if (/^Computers unavailable[.:]/.test(trimmed))
    return {
      summary: translate("This task needs a workspace. Cloud workspaces are not available here yet."),
      details,
      recovery: "computer",
    };
  if (
    trimmed === "This task is bound to your Desktop. Reconnect the PC to resume it." ||
    trimmed === "The selected local computer is disconnected. Reconnect Desktop before continuing this project." ||
    trimmed === "Connect this Mico task to its local project on the current PC before editing. No other computer workspace will be used." ||
    trimmed === "The isolated project connection changed. Reopen this conversation on the linked PC before continuing."
  ) {
    return {
      summary: translate("Open this chat in Mycellios Desktop on the PC with the project, then retry."),
      details,
    };
  }
  // "429: {...}", "429 {...}", or the model runtime's "<provider> API error (429): {...}".
  const prefix = trimmed.match(
    /^(?:[^\n():]{1,60} API error \((\d{3})\):\s*|(\d{3})(?:\s*:\s*|\s+)|\[([a-z0-9_-]+)\/[^\]\n]{1,180}\]\s+\[(\d{3})\]:\s*)/i,
  );
  const body = trimmed.slice(prefix?.[0].length ?? 0);
  const record = asRecord(parseJson(body));
  const fallback = parseModelFallbackFailure(trimmed);
  if (fallback) {
    const diagnostics = [
      fallback.primaryError,
      ...fallback.backups.map((item) => `${item.provider} ${item.modelId}: ${item.reason}`),
    ].join("\n");
    // An uncertain dispatch anywhere in the chain takes precedence over model recovery.
    if (isUncertainDesktopRun(trimmed)) {
      return {
        ...normalizeRunError(DESKTOP_RUN_INTERRUPTED_ERROR, translate, locale, now),
        details: diagnostics,
      };
    }
    const primary = normalizeRunError(fallback.primaryError, translate, locale, now);
    const failed = fallback.backups.some((item) => item.status === "failed");
    const skipped = fallback.backups.some((item) => item.status === "skipped");
    const message = failed
      ? skipped
        ? "{summary} Backup models failed or were unavailable for this request."
        : "{summary} Your backup models also failed."
      : "{summary} No backup model was usable for this request.";
    return {
      ...primary,
      summary: translate(message, { summary: primary.summary }),
      // One diagnostic line per model instead of the persisted JSON envelope.
      details: diagnostics,
    };
  }
  // Preserve only known recovery advice: provider diagnostics can also be plain text.
  if (APP_RUN_ERRORS.has(trimmed)) {
    return MODEL_OUTPUT_RUN_ERRORS.has(trimmed)
      ? { summary: details, details, kind: "output" }
      : MODEL_CONNECTION_RUN_ERRORS.has(trimmed)
        ? { summary: translate(trimmed), details, recovery: "connection" }
        : { summary: details, details };
  }
  if (trimmed === MODEL_OUTPUT_CUT_ERROR || trimmed === MODEL_OUTPUT_LIMIT_ERROR) {
    return {
      summary: translate(trimmed),
      details,
      recovery: "model",
      kind: "output",
    };
  }
  if (trimmed === MODEL_CONTEXT_TOO_SMALL_ERROR) {
    return {
      summary: translate(MODEL_CONTEXT_TOO_SMALL_ERROR),
      details,
      recovery: "model",
      kind: "context",
    };
  }
  if (MALFORMED_KEY_HEADER.test(trimmed)) {
    return {
      summary: translate("{provider} rejected the API key. Check your connection settings.", {
        provider: providerLabel ?? translate("Your model provider"),
      }),
      details,
      recovery: "connection",
      kind: "auth",
    };
  }
  const error = asRecord(record.error);
  let payload = Object.keys(error).length ? error : record;
  // Gateways in front of Google pass Google's own error envelope as a JSON string message.
  const wrapped =
    typeof payload.message === "string" ? asRecord(asRecord(parseJson(payload.message)).error) : {};
  if (Object.keys(wrapped).length) payload = wrapped;
  const message = typeof payload.message === "string" ? payload.message : body;
  const metadata = asRecord(payload.metadata ?? record.metadata);
  const signals = [
    message,
    JSON.stringify(metadata),
    JSON.stringify(payload.details ?? ""),
    ...[payload.type, payload.code, payload.status, payload.param].map((value) =>
      String(value ?? ""),
    ),
  ].join(" ");
  const status =
    [prefix?.[1], prefix?.[2], prefix?.[4], record.status, record.statusCode, record.code, payload.status, payload.statusCode, payload.code, payload.httpCode]
      .map(Number)
      .find((value) => Number.isInteger(value) && value >= 100 && value <= 599) ??
    // Bedrock names its modeled exception instead of reporting the HTTP status.
    (/^AccessDeniedException\b/.test(trimmed) ? 403 : undefined);
  const provider = providerLabel ?? (prefix?.[3]?.toLowerCase() === "groq"
    ? "Groq"
    : /\bopenrouter\b|openrouter_/i.test(signals)
    ? translate("Your OpenRouter")
    : /\bopenai\b|openai_/i.test(signals)
      ? translate("Your OpenAI")
      : /\banthropic\b|anthropic_/i.test(signals)
        ? translate("Your Anthropic")
        : translate("Your model provider"));

  let resetAt: number | undefined;
  let kind: RunErrorKind | undefined;
  let period: "none" | "daily" | "weekly" | "monthly" | undefined;
  let recovery: "connection" | "model" | undefined;
  let providerFailure = false;
  let summary = providerLabel
    ? translate("{provider} could not complete the request. The cause is unknown.", { provider })
    : translate("The model provider returned an error.");
  const shortRateWindow = /\bper[ -](?:second|minute|hour)\b|\b(?:rpm|tpm)\b/i.test(signals);
  const usageQuota = !shortRateWindow &&
    /\b(?:quota[_ -](?:exceeded|exhausted)|(?:daily|weekly|monthly|usage|request) quota|usage limit)\b/i.test(signals);
  const financialQuota =
    /insufficient[_ ](?:quota|balance)|credits?|funds|spend|budget|billing|openrouter_key_limit/i.test(
      signals,
    );
  if (/^WORK_INCOMPLETE:/.test(trimmed)) {
    kind = "incomplete";
    summary = translate("The Mico stopped before it finished the task. Ask it to continue.");
  } else if (status === 413 && shortRateWindow && /\brequest too large\b/i.test(message)) {
    kind = "context";
    recovery = "model";
    summary = translate("{provider} rejected this request because it exceeds the plan's tokens-per-minute limit. Choose another model.", { provider });
  } else if (
    (status === 429 ||
      /rate[_ -]limit|too many requests|resource[_ ]?exhausted|request limit reached/i.test(
        signals,
      )) &&
    !financialQuota &&
    !usageQuota
  ) {
    kind = "rate";
    providerFailure = true;
    summary = translate("{provider} is rate limiting requests. Try again shortly.", { provider });
  } else if (
    status === 402 || usageQuota ||
    /\b(?:daily|weekly|monthly|usage)[\s\S]{0,30}limit|\b(?:quota|insufficient[_ ](?:quota|credits?|funds|balance)|credit[_ ]balance|(?:no|out of|more) credits?)\b|(?:key|credit|spend|spending|budget|billing)[\s\S]{0,40}(?:limit|exceed|exhaust|insufficient)|(?:limit|insufficient)[\s\S]{0,30}(?:credit|spend|budget)/i.test(
      signals,
    )
  ) {
    // "Monthly included credits" in an upsell names no limit period.
    const limitPeriod = message.match(
      /\b(daily|weekly|monthly)\b(?:\s+\w+){0,2}\s+(?:limit|quota|cap|budget)|\b(?:limit|quota)\b[^.]{0,20}?\b(daily|weekly|monthly)\b|\bper[ -](day)\b/i,
    );
    period = limitPeriod?.[3]
      ? "daily"
      : (((limitPeriod?.[1] ?? limitPeriod?.[2])?.toLowerCase() as
          | "daily"
          | "weekly"
          | "monthly"
          | undefined) ?? "none");
    // OpenRouter names the limit that tripped. "Make sure your key is on the correct account"
    // in a credit error is not a key limit.
    const limitSource = typeof metadata.limit_source === "string" ? metadata.limit_source : "";
    kind = (
      limitSource
        ? /key_limit/.test(limitSource)
        : /key[_ ]limit|\bkey\b[^.]{0,30}\blimit\b/i.test(signals)
    )
      ? "key"
      : /credit|insufficient_quota/i.test(signals)
        ? "credit"
        : usageQuota && !financialQuota
          ? "quota"
          : "spending";
    // A capped key is fixed by connecting another; an account out of money or quota is not, but
    // another model keeps the user going.
    recovery = kind === "key" ? "connection" : "model";
    providerFailure = true;
    summary = kind === "quota"
      ? translate("{provider} reached its usage quota.", { provider })
      : translate(RUN_ERROR_LIMIT_MESSAGES[kind][period], { provider });
    const reset =
      message.match(
        /\bresets?(?:\s+at|\s+on)?\s*[:=]?\s*(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)/i,
      )?.[1] ??
      metadata.reset_at ??
      metadata.reset;
    if (typeof reset === "string" && /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/.test(reset)) {
      const date = new Date(reset);
      if (
        date.getUTCFullYear() === Number(reset.slice(0, 4)) &&
        date.getUTCMonth() + 1 === Number(reset.slice(5, 7)) &&
        date.getUTCDate() === Number(reset.slice(8, 10)) &&
        date.getTime() > now
      ) {
        resetAt = date.getTime();
        summary = translate("{summary} Resets {date}.", {
          summary,
          date: new Intl.DateTimeFormat(locale, {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          }).format(date),
        });
      }
    }
  } else if (
    typeof payload.param === "string" &&
    /^max_(?:completion_|output_)?tokens$/.test(payload.param)
  ) {
    // The model's own output cap is below what every run asks for, so retrying cannot help.
    recovery = "model";
    kind = "context";
    summary = translate(MODEL_CONTEXT_TOO_SMALL_ERROR);
  } else if (
    status === 413 ||
    /context[_ -](?:length|window)|maximum context|exceeds the model context|prompt is too long|too many tokens|request too large/i.test(
      signals,
    )
  ) {
    kind = "context";
    summary = translate(
      "The request did not fit the model's context. Retry or choose a model with a larger context.",
    );
  } else if (status === 429) {
    kind = "rate";
    providerFailure = true;
    summary = translate("{provider} is rate limiting requests. Try again shortly.", { provider });
  } else if (
    status === 401 ||
    ((status === 403 ||
      /(?:invalid|incorrect)[_ -](?:api[_ -])?key|api[_ -]?key[_ -](?:invalid|expired)|authentication_error|\bauthentication token has expired\b/i.test(
        signals,
      )) &&
      /auth|unauthorized|invalid|key/i.test(signals))
  ) {
    recovery = "connection";
    kind = "auth";
    providerFailure = true;
    summary = translate("{provider} rejected the API key. Check your connection settings.", {
      provider,
    });
  } else if (status === 403) {
    // The key works, but the provider refuses this model to the account or plan, or serves it
    // only inside its own apps.
    recovery = "model";
    kind = "access";
    providerFailure = true;
    summary = translate("{provider} denied access to this model.", { provider });
  } else if (
    status === 404 ||
    status === 410 ||
    payload.param === "model" ||
    /model[_ -]not[_ -](?:found|supported)/i.test(signals) ||
    (!(status !== undefined && status >= 500) && MODEL_UNAVAILABLE.test(message))
  ) {
    recovery = "model";
    kind = "model";
    providerFailure = true;
    summary = translate("{provider} can't run this model.", { provider });
  } else if (
    status === 529 ||
    /overload|over capacity|experiencing high demand|too many concurrent requests/i.test(signals)
  ) {
    providerFailure = true;
    summary = translate("{provider} is overloaded right now. Try again in a moment.", { provider });
  } else if (
    status === 502 ||
    status === 503 ||
    /temporarily unavailable|service unavailable|bad gateway|origin_bad_gateway/i.test(signals)
  ) {
    providerFailure = true;
    summary = translate("{provider} is temporarily unavailable.", { provider });
  } else if (
    // The provider SDKs report a refused or unresolvable host as a bare "Connection error.".
    /^connection error\.?$/i.test(message.trim()) ||
    /ECONNREFUSED|connection refused|ENOTFOUND|getaddrinfo|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN/i.test(
      signals,
    )
  ) {
    providerFailure = true;
    summary = translate("{provider} couldn't be reached. Check that it's running.", { provider });
  } else if (
    status === 408 ||
    status === 504 ||
    /timed?[_ -]?out|timeout|ETIMEDOUT|stream ended|\bterminated\b|socket hang up|ECONNRESET|connection reset|fetch failed|network error/i.test(
      signals,
    )
  ) {
    providerFailure = true;
    summary = translate("{provider} took too long to respond. Try again.", { provider });
  } else if (
    MODEL_OUTPUT_FAILURE.test(trimmed) ||
    MODEL_OUTPUT_FAILURE.test(message)
  ) {
    recovery = "model";
    kind = "output";
    summary = translate("The model returned an unusable response. Try again.");
  } else if (status !== undefined && status >= 500) {
    providerFailure = true;
    summary = translate("{provider} returned a server error.", { provider });
  } else if (status === undefined && isReadableErrorText(trimmed)) {
    // A short message written for people says more than the generic sentence.
    summary = trimmed;
  }
  return {
    summary,
    details,
    ...(kind ? { kind } : {}),
    ...(providerFailure ? { providerFailure: true as const } : {}),
    ...(period ? { period } : {}),
    ...(recovery ? { recovery } : {}),
    ...(resetAt ? { resetAt } : {}),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Plain text is handled by the caller; malformed HTTP envelopes still get a safe summary.
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const USAGE_LIMIT_KINDS = new Set<RunErrorKind>(["quota", "credit", "spending", "key"]);

/**
 * Which notice a failed run sends: a sign-in the person must redo, a usage or credit limit
 * that stopped the turn, or an ordinary failure. Reads only the saved error, never prompts.
 */
export function runErrorNotice(details: string | null | undefined): "failure" | "usage_limit" | "sign_in" {
  const trimmed = details?.trim();
  if (!trimmed) return "failure";
  // Fixed native-agent sentences (native-agent-errors.ts) and the refreshed-account refusal.
  if (/^The native agent account has reached its usage limit\b/.test(trimmed)) return "usage_limit";
  if (/^The native agent needs you to sign in again\b/.test(trimmed) || /\bConnect the provider again\.$/.test(trimmed))
    return "sign_in";
  const { kind } = normalizeRunError(trimmed);
  if (kind === "auth") return "sign_in";
  return kind && USAGE_LIMIT_KINDS.has(kind) ? "usage_limit" : "failure";
}
