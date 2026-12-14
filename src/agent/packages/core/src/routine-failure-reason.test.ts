import { describe, expect, it } from "vitest";
import { normalizeRunError } from "./run-error.js";
import {
  connectionMatchesRoutineService,
  parseRoutineFailureReason,
  ROUTINE_FAILURE_REWRITE_ERROR,
  routineFailureReason,
} from "./routine-failure-reason.js";

describe("routineFailureReason", () => {
  it("writes the notice for a dropped connection, whatever the model adds", () => {
    expect(
      routineFailureReason({
        cause: "connection",
        service: "Google Calendar",
        reason: "Composio retired the shared connection and the read failed",
      }),
    ).toEqual({
      ok: true,
      text: "Google Calendar needs to be connected again. Open Integrations and reconnect it.",
    });
  });

  it("drops a service name that reads as technical instead of showing it", () => {
    expect(routineFailureReason({ cause: "connection", service: "Composio" })).toEqual({
      ok: true,
      text: "A connection this routine uses needs to be connected again. Open Integrations and reconnect it.",
    });
    expect(routineFailureReason({ cause: "service", service: "nc-agents-01" })).toEqual({
      ok: true,
      text: "A service this routine uses did not respond, so the routine could not finish.",
    });
  });

  it("writes the service and data notices", () => {
    expect(routineFailureReason({ cause: "service", service: "Jarvis" })).toEqual({
      ok: true,
      text: "Jarvis did not respond, so the routine could not finish.",
    });
    expect(routineFailureReason({ cause: "data" })).toEqual({
      ok: true,
      text: "The routine could not find the information it needs.",
    });
  });

  it("sends the model back to rewrite a reason with servers, protocols or codes", () => {
    for (const reason of [
      "NetBird and direct SSH to the control host timed out (code 124).",
      'The command server (nc-agents-01) stopped answering ("Error POSTing to endpoint").',
      "Request to 100.102.50.179 failed",
      "Composio no longer shares the connection.",
    ]) {
      expect(routineFailureReason({ reason })).toEqual({ ok: false, error: ROUTINE_FAILURE_REWRITE_ERROR });
    }
  });

  it("keeps a plain reason, including ordinary words that look like HTTP verbs", () => {
    const reason = "I could not get the appointments for 10:30, so I could not post the summary.";
    expect(routineFailureReason({ cause: "other", reason })).toEqual({ ok: true, text: reason });
  });

  it("needs a reason when no cause fits", () => {
    expect(routineFailureReason({})).toEqual({ ok: false, error: "Give the reason the run failed." });
  });
});

describe("parseRoutineFailureReason", () => {
  it("recognizes what the code wrote and nothing else", () => {
    for (const cause of ["connection", "service", "data"] as const) {
      for (const service of ["Google Calendar", undefined]) {
        const written = routineFailureReason({ cause, service });
        expect(written.ok && parseRoutineFailureReason(written.text)).toEqual(
          service ? { cause, service } : { cause },
        );
      }
    }
    expect(parseRoutineFailureReason("The calendar was empty.")).toBeNull();
  });

  it("is what the screen classifies and translates", () => {
    const result = normalizeRunError(
      "Gmail needs to be connected again. Open Integrations and reconnect it.",
      (message, values) => `es:${message.replace("{service}", String(values?.service ?? ""))}`,
    );
    expect(result.routineFailure).toEqual({ cause: "connection", service: "Gmail" });
    expect(result.summary).toBe("es:Gmail needs to be connected again. Open Integrations and reconnect it.");
  });
});

describe("connectionMatchesRoutineService", () => {
  const calendar = { connectorId: "composio", provider: "googlecalendar", displayName: "Google Calendar" };

  it("matches the name the person knows against the provider and display name", () => {
    expect(connectionMatchesRoutineService(calendar, "Google Calendar")).toBe(true);
    expect(connectionMatchesRoutineService(calendar, "google-calendar")).toBe(true);
    expect(connectionMatchesRoutineService({ ...calendar, provider: "gmail", displayName: "Work account" }, "Gmail")).toBe(true);
  });

  it("does not match another service, and a notice with no service matches any", () => {
    expect(connectionMatchesRoutineService(calendar, "Gmail")).toBe(false);
    expect(connectionMatchesRoutineService(calendar, "X")).toBe(false);
    expect(connectionMatchesRoutineService(calendar, undefined)).toBe(true);
  });
});
