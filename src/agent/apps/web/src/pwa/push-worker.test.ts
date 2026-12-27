import { existsSync } from "node:fs";
import { MICO_AVATAR_SHAPES } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { parseDismissPayload, parsePushPayload, pushChatUrl, pushNotification } from "./push-worker.js";
import { notificationTarget } from "./notification-target.js";

const origin = "https://www.mycellios.com";
const scope = origin + "/agent/";
const now = Date.UTC(2026, 10, 8);
const payload = {
  version: 1, id: "event-1", accountId: "owner", botId: "mico-1", threadId: "thread",
  spaceId: "space", title: "Mycellios", body: "Your Mico has finished.",
  tag: "mycellios:thread", expiresAt: now + 1000,
};

describe("Web Push navigation", () => {
  it("opens the exact task in the correct Space within the installed PWA", () => {
    const parsed = parsePushPayload({ ...payload, taskThreadId: "task-1" }, now);
    expect(parsed).not.toBeNull();
    expect(notificationTarget(pushChatUrl(parsed!, scope), origin, "/agent"))
      .toBe(scope + "app/mico-1?noticeSpace=space&task=task-1");
  });
  it("keeps the exact proactive reply target with private previews and rejects ambiguous anchors", () => {
    const look = { ...payload, kind: "completion", preview: false, lookRunId: "look-1" };
    const parsed = parsePushPayload(look, now)!;
    const target = scope + "app/mico-1?noticeSpace=space&look=look-1";
    expect(pushNotification(parsed, scope, "es").options.data.url).toBe(target);
    expect(notificationTarget(target, origin, "/agent")).toBe(target);
    expect(notificationTarget(target + "&look=look-2", origin, "/agent")).toBeNull();
    expect(notificationTarget(target + "&m=message", origin, "/agent")).toBeNull();
    expect(notificationTarget(target.replace("/app/mico-1", "/app/g/mico-1"), origin, "/agent")).toBeNull();
    expect(parsePushPayload({ ...look, lookRunId: "../look" }, now)).toBeNull();
    expect(parsePushPayload({ ...look, groupId: "team" }, now)).toBeNull();
    expect(parsePushPayload({ ...look, kind: "help" }, now)).toBeNull();
  });
  it("opens a group directly and rejects malformed or expired messages", () => {
    const parsed = parsePushPayload({ ...payload, groupId: "team", taskThreadId: "task-1" }, now);
    expect(notificationTarget(pushChatUrl(parsed!, scope), origin, "/agent"))
      .toBe(scope + "app/g/team?noticeSpace=space");
    expect(parsePushPayload({ ...payload, botId: "../account" }, now)).toBeNull();
    expect(parsePushPayload(payload, now + 1001)).toBeNull();
  });
  it("shows the event and a generic mascot when previews are off, even with private metadata", () => {
    const parsed = parsePushPayload({
      ...payload, title: "Private name", body: "Private answer", kind: "help", preview: false, avatar: "sprout",
    }, now)!;
    const notice = pushNotification(parsed, scope, "es-ES");
    expect(notice.title).toBe("Tu Mico espera una respuesta");
    expect(notice.options).toMatchObject({
      body: "Abre el chat para responder.",
      icon: scope + "mycellios/notification-micos/mushroom.png",
      actions: [{ action: "open-chat", title: "Abrir chat" }],
      data: { url: scope + "app/mico-1?noticeSpace=space", botId: "mico-1" },
    });
  });
  it.each(MICO_AVATAR_SHAPES)("accepts the bundled $id artwork", ({ id }) => {
    expect(parsePushPayload({ ...payload, avatar: id }, now)?.avatar).toBe(id);
    expect(existsSync(new URL(`../../public/mycellios/notification-micos/${id}.png`, import.meta.url))).toBe(true);
  });
  it("uses extended bundled artwork on new workers and keeps private previews generic", () => {
    const parsed = parsePushPayload({ ...payload, preview: true, avatarArt: "otter" }, now)!;
    expect(pushNotification(parsed, scope, "en-US").options.icon)
      .toBe(scope + "mycellios/notification-micos/colony.png");
    expect(pushNotification({ ...parsed, preview: false }, scope, "en-US").options.icon)
      .toBe(scope + "mycellios/notification-micos/mushroom.png");
    expect(parsePushPayload({ ...payload, avatarArt: "https://external.test/track" }, now)).toBeNull();
  });
  it("shows the Mico on opt-in previews using only bundled artwork", () => {
    const preview = { ...payload, title: "Mico", body: "Draft ready", kind: "completion", preview: true };
    const parsed = parsePushPayload({ ...preview, avatar: "sprout" }, now)!;
    expect(pushNotification(parsed, scope, "en-US")).toMatchObject({
      title: "Mico", options: { body: "Draft ready", icon: scope + "mycellios/notification-micos/sprout.png" },
    });
    expect(parsePushPayload({ ...preview, avatar: "https://external.test/track" }, now)).toBeNull();
  });
});

describe("refined and answered notices", () => {
  it("shows a refined failure's own copy and keeps an unknown refinement on the base copy", () => {
    const failed = parsePushPayload({ ...payload, title: "Private name", body: "Quota text", kind: "failure", detail: "usage_limit", preview: false }, now)!;
    expect(pushNotification(failed, scope, "es-ES")).toMatchObject({ title: "Límite de uso alcanzado", options: { body: expect.not.stringContaining("Quota") } });
    expect(pushNotification({ ...failed, detail: "sign_in" }, scope, "en-US").title).toBe("Provider sign-in needed");
    const later = parsePushPayload({ ...payload, kind: "failure", detail: "something_new", preview: false }, now)!;
    expect(later).not.toBeNull();
    expect(pushNotification(later, scope, "en-US").title).toBe("Task interrupted");
  });
  it("names an away PC with its own copy, and the server's preview names the PC", () => {
    const away = parsePushPayload({ ...payload, id: "pcaway-1", title: "Mycellios", body: "Hidden", kind: "failure", detail: "pc_away", preview: false }, now)!;
    expect(pushNotification(away, scope, "es-ES")).toMatchObject({ title: "Hay trabajo esperando a un PC", options: { data: { noticeId: "pcaway-1" } } });
    expect(pushNotification(away, scope, "en-US").title).toBe("Work is waiting for a PC");
    const shown = parsePushPayload({ ...payload, title: "MAC is away", body: "3 items wait for it.", kind: "failure", detail: "pc_away", preview: true }, now)!;
    expect(pushNotification(shown, scope, "en-US")).toMatchObject({ title: "MAC is away", options: { body: "3 items wait for it." } });
  });
  it("tags each notice with its id so an answer elsewhere closes exactly that one", () => {
    const parsed = parsePushPayload({ ...payload, kind: "help" }, now)!;
    expect(pushNotification(parsed, scope, "en-US").options.data).toMatchObject({ noticeId: "event-1" });
  });
  it("accepts only bounded close messages and never treats them as notices", () => {
    const close = { version: 2, type: "dismiss", id: "dismiss:event-1", accountId: "owner", notice: "event-1", threadId: "thread", expiresAt: now + 1000 };
    expect(parseDismissPayload(close, now)).toEqual(close);
    expect(parsePushPayload(close, now)).toBeNull();
    expect(parseDismissPayload({ ...close, threadId: "../x" }, now)).toBeNull();
    expect(parseDismissPayload({ ...close, expiresAt: now + 1_000_000 }, now)).toBeNull();
    expect(parseDismissPayload(payload, now)).toBeNull();
  });
});

it("opens only a private suggestion in the correct Space's Follow-ups list", () => {
  const parsed = parsePushPayload({ ...payload, kind: "completion", suggestion: true, preview: true, body: "Meet Léa at 17:00" }, now)!;
  const notice = pushNotification(parsed, scope, "en");
  expect(notice.options.body).toBe("You have a private suggestion.");
  expect(JSON.stringify(notice)).not.toContain("Léa");
  expect(notificationTarget(notice.options.data.url, origin, "/agent")).toBe(scope + "app?noticeSpace=space&settings=proactivity&space=space&followUps=list");
  expect(notificationTarget(notice.options.data.url.replace("space=space", "space=other"), origin, "/agent")).toBeNull();
  expect(parsePushPayload({ ...parsed, groupId: "group" }, now)).toBeNull();
});
