import { ROUTINE_FAILURE_REASON_MAX_LENGTH } from "./routine-runs.js";
import { isTechnicalErrorMessage } from "./user-error.js";

/**
 * Why a routine run could not do its job, as far as the person is concerned. The code owns the
 * wording of the first three causes, so a model cannot put a server, a tool or a vendor in front
 * of the person. `other` keeps the model's own sentence once it passes the plain-language check.
 */
export const ROUTINE_FAILURE_CAUSES = ["connection", "service", "data", "other"] as const;
export type RoutineFailureCause = (typeof ROUTINE_FAILURE_CAUSES)[number];

const SERVICE_MAX_LENGTH = 60;

/** The sentences the person reads. `{service}` is the name the person knows, such as Google Calendar. */
export const ROUTINE_FAILURE_TEXT = {
  connection: "{service} needs to be connected again. Open Integrations and reconnect it.",
  connectionAny: "A connection this routine uses needs to be connected again. Open Integrations and reconnect it.",
  service: "{service} did not respond, so the routine could not finish.",
  serviceAny: "A service this routine uses did not respond, so the routine could not finish.",
  data: "The routine could not find the information it needs in {service}.",
  dataAny: "The routine could not find the information it needs.",
} as const;

/**
 * Words that mean nothing to most people: infrastructure, protocols, hosts and codes. A reason or a
 * service name with one of them is sent back to the model to be rewritten.
 */
const INTERNAL_TERMS =
  /\b(?:composio|netbird|wireguard|ssh|sftp|vpn|docker|kubernetes|nginx|postgres|redis|endpoint|localhost|stdout|stderr|exit code|status code|errno|http|https|json|payload|stack trace|dns|tls|ssl|daemon)\b|\bcode \d{2,3}\b|\bport \d{2,5}\b|\b[a-z]+(?:-[a-z0-9]+)+-\d{1,3}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/i;
/** HTTP verbs as protocol words (upper case only: "get" and "post" are ordinary words). */
const HTTP_VERBS = /\b(?:GET|POST|PUT|PATCH|DELETE)(?:ing)?\b/;

export function isPlainForPerson(text: string): boolean {
  return !INTERNAL_TERMS.test(text) && !HTTP_VERBS.test(text) && !isTechnicalErrorMessage(text);
}

/** The service name as the person knows it, or undefined when it is missing or reads as technical. */
export function cleanRoutineFailureService(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || text.length > SERVICE_MAX_LENGTH || /[.!?:;{}]/.test(text)) return undefined;
  return isPlainForPerson(text) ? text : undefined;
}

export const ROUTINE_FAILURE_REWRITE_ERROR =
  "Rewrite the reason for someone who is not technical: say what the routine could not do and what the person can do next. Do not name servers, hosts, tools, protocols, vendors or error codes.";

export type RoutineFailureReasonResult = { ok: true; text: string } | { ok: false; error: string };

/** The text stored as the run's reason, from what the model reported. */
export function routineFailureReason(input: {
  cause?: unknown;
  service?: unknown;
  reason?: unknown;
}): RoutineFailureReasonResult {
  const cause = ROUTINE_FAILURE_CAUSES.find((value) => value === input.cause) ?? "other";
  const service = cleanRoutineFailureService(input.service);
  if (cause === "connection") {
    return {
      ok: true,
      text: service
        ? ROUTINE_FAILURE_TEXT.connection.replace("{service}", service)
        : ROUTINE_FAILURE_TEXT.connectionAny,
    };
  }
  if (cause === "service") {
    return {
      ok: true,
      text: service ? ROUTINE_FAILURE_TEXT.service.replace("{service}", service) : ROUTINE_FAILURE_TEXT.serviceAny,
    };
  }
  if (cause === "data") {
    return {
      ok: true,
      text: service ? ROUTINE_FAILURE_TEXT.data.replace("{service}", service) : ROUTINE_FAILURE_TEXT.dataAny,
    };
  }
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) return { ok: false, error: "Give the reason the run failed." };
  if (reason.length > ROUTINE_FAILURE_REASON_MAX_LENGTH) {
    return { ok: false, error: `Keep the reason within ${ROUTINE_FAILURE_REASON_MAX_LENGTH} characters.` };
  }
  if (!isPlainForPerson(reason)) return { ok: false, error: ROUTINE_FAILURE_REWRITE_ERROR };
  return { ok: true, text: reason };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const withService = (template: string) =>
  new RegExp(`^${escape(template).replace("\\{service\\}", "(.{1,60})")}$`);
const CONNECTION = withService(ROUTINE_FAILURE_TEXT.connection);
const SERVICE = withService(ROUTINE_FAILURE_TEXT.service);
const DATA = withService(ROUTINE_FAILURE_TEXT.data);

/** A stored reason written by `routineFailureReason`, so the screen can translate it and offer the fix. */
export function parseRoutineFailureReason(
  text: string,
): { cause: Exclude<RoutineFailureCause, "other">; service?: string } | null {
  const value = text.trim();
  if (value === ROUTINE_FAILURE_TEXT.connectionAny) return { cause: "connection" };
  if (value === ROUTINE_FAILURE_TEXT.serviceAny) return { cause: "service" };
  if (value === ROUTINE_FAILURE_TEXT.dataAny) return { cause: "data" };
  const connection = CONNECTION.exec(value);
  if (connection) return { cause: "connection", service: connection[1] };
  const service = SERVICE.exec(value);
  if (service) return { cause: "service", service: service[1] };
  const data = DATA.exec(value);
  if (data) return { cause: "data", service: data[1] };
  return null;
}

const alphanumeric = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Whether a connection the person just made is the service a routine said it needed. The notice holds the
 * name the person knows ("Google Calendar"); the connection holds its provider slug and a display name.
 * A notice with no service stands for any connection.
 */
export function connectionMatchesRoutineService(
  connection: { provider: string; displayName: string },
  service: string | undefined,
): boolean {
  if (!service) return true;
  const wanted = alphanumeric(service);
  if (wanted.length < 3) return false;
  return [connection.provider, connection.displayName]
    .map(alphanumeric)
    .some((name) => name.length >= 3 && (name.includes(wanted) || wanted.includes(name)));
}
