import { describe, expect, it } from "vitest";
import {
  notificationOpenTarget,
  notificationOpenTargetFromLink,
  notificationResponseRoute,
  privateTaskWebUrl,
  threadRouteSpaceOnFocus,
  threadSpaceRequest,
  threadSpaceSwitchResult,
} from "./notification-open.js";

const DEFAULT_ACTION = "expo.modules.notifications.actions.DEFAULT";

describe("notification tap routing", () => {
  it("preserves explicit private targets without reinterpreting legacy thread ids", () => {
    expect(notificationOpenTarget({ botId: "b", threadId: "t", taskThreadId: "t", spaceId: "s" }))
      .toEqual({ pathname: "/thread", params: { botId: "b", threadId: "t", taskThreadId: "t", spaceId: "s" } });
    expect(notificationOpenTarget({ botId: "b", groupId: "g", taskThreadId: "t" }))
      .toEqual({ pathname: "/group-thread", params: { groupId: "g" } });
    expect(privateTaskWebUrl("https://example.test/agent", "b", "private", "s"))
      .toBe("https://example.test/agent/app/b?task=private&taskSpace=s");
  });
  it("opens suggestions in Follow-ups with only their Space, leaving completions alone", () => {
    const data = { kind: "completion", botId: "b", spaceId: "s", suggestionId: "msg" };
    expect(notificationOpenTarget(data)).toEqual({ pathname: "/(settings)/proactivity", params: { spaceId: "s", followUps: "list" } });
    expect(notificationOpenTarget({ ...data, kind: "help" })?.pathname).toBe("/thread");
  });
  it("opens the bot thread from an Expo push payload", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        threadId: "thread-1",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-1" },
    });
  });

  it("keeps the space and the exact thread when the payload has them", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        threadId: "thread-9",
        spaceId: "space-2",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it("opens the group thread when the run belongs to a group", () => {
    expect(
      notificationOpenTarget({
        kind: "completion",
        botId: "bot-1",
        groupId: "group-1",
        threadId: "thread-9",
        spaceId: "space-2",
      }),
    ).toEqual({
      pathname: "/group-thread",
      params: { groupId: "group-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it("reads the Android notification extra keys", () => {
    expect(
      notificationOpenTarget({
        "rakazo.botId": "bot-1",
        "rakazo.threadId": "thread-9",
        "rakazo.spaceId": "space-2",
      }),
    ).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-9", spaceId: "space-2" },
    });
  });

  it.each(["mycellios", "rakazo"])("opens direct and group notifications with the %s scheme", (scheme) => {
    expect(
      notificationOpenTargetFromLink(
        `${scheme}://thread?botId=bot-1&name=Ada%20Lovelace&spaceId=space-2&threadId=thread-9`,
      ),
    ).toEqual({
      pathname: "/thread",
      params: {
        botId: "bot-1",
        name: "Ada Lovelace",
        spaceId: "space-2",
        threadId: "thread-9",
      },
    });
    expect(
      notificationOpenTargetFromLink(
        `${scheme}://group-thread?groupId=group-1&name=Squad&spaceId=space-2&threadId=thread-9`,
      ),
    ).toEqual({
      pathname: "/group-thread",
      params: { groupId: "group-1", name: "Squad", spaceId: "space-2", threadId: "thread-9" },
    });
  });

  it("ignores taps that do not name a bot or group", () => {
    expect(notificationOpenTarget(null)).toBeNull();
    expect(notificationOpenTarget({ kind: "completion" })).toBeNull();
    expect(notificationOpenTargetFromLink("https://example.com/thread?botId=bot-1")).toBeNull();
    expect(notificationOpenTargetFromLink("rakazo://account")).toBeNull();
    expect(notificationOpenTargetFromLink("not a url")).toBeNull();
  });

  it("routes only the default tap, which is how a notification opens the app", () => {
    const response = {
      actionIdentifier: DEFAULT_ACTION,
      notification: {
        request: {
          content: { data: { botId: "bot-1", threadId: "thread-1", spaceId: "space-2" } },
        },
      },
    };
    expect(notificationResponseRoute(response, DEFAULT_ACTION)).toEqual({
      pathname: "/thread",
      params: { botId: "bot-1", threadId: "thread-1", spaceId: "space-2" },
    });
    expect(
      notificationResponseRoute({ ...response, actionIdentifier: "dismiss" }, DEFAULT_ACTION),
    ).toBeNull();
  });
});

describe("notification space switch", () => {
  it("shows the thread when the notification is already in the selected space", () => {
    expect(threadSpaceRequest(undefined, "space-1")).toEqual({ action: "show" });
    expect(threadSpaceRequest("space-1", "space-1")).toEqual({ action: "show" });
    expect(threadSpaceRequest(["space-1"], "space-1")).toEqual({ action: "show" });
  });

  it("switches when the notification names a different space", () => {
    expect(threadSpaceRequest("space-2", "space-1")).toEqual({
      action: "switch",
      spaceId: "space-2",
    });
    expect(threadSpaceRequest("space-2", null)).toEqual({ action: "switch", spaceId: "space-2" });
  });

  it("does not pretend a broken space id can be selected", () => {
    expect(threadSpaceRequest("", "space-1")).toEqual({ action: "unavailable" });
    expect(threadSpaceRequest(["space-1", "space-2"], "space-1")).toEqual({
      action: "unavailable",
    });
  });

  it("shows the thread only after the selected space is the one the notification asked for", () => {
    expect(threadSpaceSwitchResult("space-2", true, "space-2")).toBe("ready");
    expect(threadSpaceSwitchResult("space-2", true, "space-1")).toBe("failed");
    expect(threadSpaceSwitchResult("space-2", false, "space-2")).toBe("failed");
  });

  it("adopts the live space when a covered thread route is shown again", () => {
    const next = threadRouteSpaceOnFocus({
      focused: true,
      appliedFocus: false,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: true,
    });
    expect(next).toEqual({
      focused: true,
      appliedFocus: true,
      activeSpaceId: "space-2",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(threadSpaceRequest("space-1", next.activeSpaceId)).toEqual({
      action: "switch",
      spaceId: "space-1",
    });
  });

  it("keeps showing a route that never named a space", () => {
    const next = threadRouteSpaceOnFocus({
      focused: true,
      appliedFocus: false,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(threadSpaceRequest(undefined, next.activeSpaceId)).toEqual({ action: "show" });
  });

  it("does not follow a space change while the route stays covered or stays visible", () => {
    const covered = threadRouteSpaceOnFocus({
      focused: false,
      appliedFocus: true,
      activeSpaceId: "space-1",
      liveSpaceId: "space-2",
      switchFailed: false,
    });
    expect(covered.activeSpaceId).toBe("space-1");
    expect(covered.appliedFocus).toBe(false);
    expect(
      threadRouteSpaceOnFocus({
        focused: true,
        appliedFocus: true,
        activeSpaceId: "space-1",
        liveSpaceId: "space-2",
        switchFailed: false,
      }).activeSpaceId,
    ).toBe("space-1");
  });
});
