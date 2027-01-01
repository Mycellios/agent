import { expect, it, vi } from "vitest";
import { SPACE_ID_HEADER, globalFollowUps, rateAtOrigin } from "@mycellios/contracts";
import { proactivityFixture } from "../../e2e/fixtures/proactivity-fixture";
import { followUpOrigins, ownedFollowUps } from "./follow-up-origins";
import type { RpcClient } from "./rpc";

it("keeps equal IDs independent, skips shared/unavailable spaces and pins feedback to its owner", async () => {
  const local = await proactivityFixture().client.preferences.assistance();
  const other = structuredClone(local);
  other.revision = 8;
  other.offers = [{ ...other.offers[0]!, due: new Date(Date.now() + 3000).toISOString() }];
  const me = { email: "a@example.org", userId: "owner", spaceId: "b" };
  const updateAssistance = vi.fn();
  const assistance = vi.fn(async (_: unknown, options: { context: { spaceId: string } }) => {
    if (options.context.spaceId !== "b") throw Error("offline");
    return other;
  });
  const client = {
    me: async () => ({ ...me }),
    spaces: {
      list: async () => ({
        current: { id: "a" },
        spaces: [{ id: "a" }, { id: "b", name: "Team" }, { id: "c" }],
        sharedSpaces: [{ id: "unowned" }],
      }),
    },
    preferences: { assistance, updateAssistance },
  } as unknown as RpcClient;
  const signal = new AbortController().signal;
  expect(await ownedFollowUps(client, signal, "remote", "Remote", "different@example.org")).toEqual(
    [],
  );
  const others = await ownedFollowUps(client, signal);
  expect(assistance).toHaveBeenCalledTimes(2);
  expect(others).toHaveLength(1);
  const { first, more, later } = globalFollowUps(local, others, Date.now());
  expect(first).toHaveLength(3);
  expect(first[0]!.item.title).toContain("Team");
  expect(first[0]!.key).not.toEqual(first[1]!.key);
  expect(more).toHaveLength(2);
  expect(later).toHaveLength(1);
  const origin = first[0]!.origin!;
  const change = { kind: "rate", id: first[0]!.item.id, action: "later" } as const;
  await rateAtOrigin(origin, change);
  expect(updateAssistance).toHaveBeenCalledWith(
    { revision: 8, change },
    { context: { spaceId: "b" } },
  );
  me.userId = "someone-else";
  await expect(rateAtOrigin(origin, change)).rejects.toThrow("Session changed");
  await expect(rateAtOrigin(origin, { kind: "reset" })).rejects.toThrow();
  expect(updateAssistance).toHaveBeenCalledTimes(1);
});

it("puts future deadlines before missed ones, then distributes undated offers across servers", async () => {
  const view = await proactivityFixture().client.preferences.assistance();
  const now = Date.now();
  const item = view.offers[1]!;
  const other = (server: string) => ({
    server,
    spaceId: "b",
    name: server,
    view: { ...view, offers: [item] },
    update: vi.fn(),
  });
  const offers = [
    item,
    { ...item, id: "second" },
    { ...item, id: "past", due: new Date(now - 1).toISOString() },
    { ...item, id: "soon", due: new Date(now + 1).toISOString() },
  ];
  const { first, more } = globalFollowUps({ ...view, offers }, [other("a"), other("b")], now);
  expect(first.map((row) => row.item.id)).toEqual(["soon", "past", item.id]);
  expect(more.map((row) => row.origin?.server)).toEqual(["a", "b", undefined]);
});

it("uses only the saved server session and never forwards local authorization or follows redirects", async () => {
  const view = await proactivityFixture().client.preferences.assistance();
  const nav = { current: { id: "work" }, spaces: [{ id: "work", name: "Office" }] };
  const identity = { userId: "remote", email: "owner@example.org", spaceId: "work" };
  const client = {
    me: async () => ({ ...identity, userId: "local" }),
    spaces: { list: async () => nav },
  } as unknown as RpcClient;
  const requests: Request[] = [];
  vi.stubGlobal("location", { origin: "https://local.example.org" });
  vi.stubGlobal("localStorage", {
    getItem: () =>
      JSON.stringify([{ serverUrl: "https://remote.example.org/agent", name: "Other" }]),
  });
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    requests.push(new Request(request, init));
    const path = new URL(request.url).pathname;
    return Response.json({
      json: path.endsWith("/me") ? identity : path.endsWith("/spaces/list") ? nav : view,
    });
  });
  try {
    const origins = await followUpOrigins(client, new AbortController().signal);
    expect(origins).toHaveLength(1);
    await rateAtOrigin(origins[0]!, { kind: "rate", id: view.offers[0]!.id, action: "dismiss" });
    expect(requests.at(-1)?.url).toBe(
      "https://remote.example.org/agent/rpc/preferences/updateAssistance",
    );
    expect(requests.at(-1)?.headers.get(SPACE_ID_HEADER)).toBe("work");
    for (const request of requests) {
      expect(request.redirect).toBe("error");
      expect(request.credentials).toBe("include");
      expect(request.headers.has("authorization")).toBe(false);
      expect(request.headers.has("cookie")).toBe(false);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("relays a newer account alert window once per host without copying local grants or overwriting newer settings", async () => {
  const { syncAlertProfile } = await import("./follow-up-origins");
  const view = await proactivityFixture().client.preferences.assistance();
  const local = { ...view, profileAt: 200, profileAlerts: false };
  const update = vi.fn(async () => ({ ...view, revision: 4, profileAt: 200 }));
  const target = (server: string, at: number, spaceId: string) => ({
    server,
    userId: "destination",
    spaceId,
    name: spaceId,
    view: { ...view, revision: 3, profileAt: at },
    update,
  });
  const hosts = [
    target("", 0, "current"),
    target("a", 100, "one"),
    target("a", 100, "two"),
    target("b", 300, "three"),
  ];
  const signal = new AbortController().signal;
  await syncAlertProfile(local, hosts, signal);
  await syncAlertProfile(local, hosts, signal);
  expect(update).toHaveBeenCalledExactlyOnceWith({
    revision: 3,
    change: {
      kind: "syncProfile",
      userId: "destination",
      at: 200,
      alerts: false,
      startHour: view.settings.startHour,
      endHour: view.settings.endHour,
      zone: view.zone,
    },
  });
  expect(hosts.map((h) => h.view.revision)).toEqual([3, 4, 4, 3]);
});

it("resumes on a matching session without reading chats or copying any actual follow-ups", async () => {
  const { resumeFollowUpSync } = await import("./follow-up-origins");
  const profile = {
    userId: "owner",
    at: 100,
    revision: 7,
    alerts: false,
    startHour: 9,
    endHour: 17,
    zone: "UTC",
  };
  const me = { userId: "other", spaceId: "remote-space", email: "a@example.org" };
  const client = {
    me: async () => ({ ...me, userId: "owner" }),
    preferences: { followUpProfile: async () => profile },
  } as unknown as RpcClient;
  const paths: string[] = [];
  vi.stubGlobal("location", { origin: "https://local.example.org" });
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify([{ serverUrl: "https://remote.example.org", name: "Office" }]),
  });
  vi.stubGlobal("fetch", async (request: Request) => {
    const path = new URL(request.url).pathname;
    paths.push(path);
    return Response.json({
      json: path.endsWith("/me") ? me : { ...profile, userId: "other", at: 20 },
    });
  });
  try {
    const signal = new AbortController().signal;
    await resumeFollowUpSync(client, "logged-out", signal);
    expect(paths).toEqual([]);
    await resumeFollowUpSync(client, "owner", signal);
    expect(paths).toEqual([
      "/rpc/me",
      "/rpc/preferences/followUpProfile",
      "/rpc/preferences/updateAssistance",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a pin across hosts below snooze and binds a historical restore to its exact version", async () => {
  const { globalPlanHistory } = await import("@mycellios/contracts");
  const local = await proactivityFixture().client.preferences.assistance();
  const remote = structuredClone(local);
  remote.offers = [
    { ...local.offers[1]!, pinned: true },
    { ...local.offers.at(-1)!, pinned: true },
  ];
  const update = vi.fn(async () => remote);
  const origin = { view: remote, server: "other", spaceId: "work", name: "Office", update };
  const list = globalFollowUps(local, [origin], Date.now());
  expect(list.first[0]?.origin).toBe(origin);
  expect(list.later.some((row) => row.origin === origin)).toBe(true);
  const { change } = globalPlanHistory(local, [origin]).find((row) => row.origin === origin)!;
  await expect(
    rateAtOrigin(origin, { kind: "restore", id: change.id, version: "stale" }),
  ).rejects.toThrow();
  await rateAtOrigin(origin, { kind: "restore", id: change.id, version: change.version });
  expect(update).toHaveBeenCalledExactlyOnceWith({
    revision: remote.revision,
    change: { kind: "restore", id: change.id, version: change.version },
  });
});

it("imports the newest full profile before relaying it and keeps each receiver's local grants", async () => {
  const { syncAlertProfile } = await import("./follow-up-origins");
  const view = await proactivityFixture().client.preferences.assistance();
  const local = {
    ...view,
    profileUserId: "local",
    profileVersion: 2 as const,
    profileAlerts: true,
    profileAt: 10,
  };
  const settings = { ...view.settings, enabled: false, waiting: false, idea: true };
  const winner = {
    ...local,
    profileUserId: "first",
    profileAt: 20,
    zone: "Asia/Tokyo",
    settings,
    profileAlerts: false,
  };
  const saved = { ...winner, profileUserId: "local", revision: 2 };
  const updateAssistance = vi.fn(async () => saved);
  const client = {
    me: async () => ({ userId: "local" }),
    preferences: { updateAssistance },
  } as unknown as RpcClient;
  const first = vi.fn();
  const update = vi.fn(async () => ({ ...winner, profileUserId: "second", revision: 9 }));
  const other = { ...local, profileUserId: "second", revision: 8 };
  const origins = [
    { server: "one", userId: "first", spaceId: "a", view: winner, name: "A", update: first },
    { server: "two", userId: "second", spaceId: "b", view: other, name: "B", update },
    {
      server: "two",
      userId: "second",
      spaceId: "c",
      view: { ...other, primaryId: "another" },
      name: "C",
      update,
    },
  ];
  const signal = new AbortController().signal;
  expect(await syncAlertProfile(local, origins, signal, client)).toEqual(saved);
  const change = {
    kind: "syncProfile",
    at: 20,
    alerts: false,
    startHour: settings.startHour,
    endHour: settings.endHour,
    zone: winner.zone,
    settings,
  };
  expect(updateAssistance).toHaveBeenCalledExactlyOnceWith(
    { revision: local.revision, change: { ...change, userId: "local" } },
    { signal },
  );
  expect(first).not.toHaveBeenCalled();
  expect(update).toHaveBeenCalledExactlyOnceWith({
    revision: 8,
    change: { ...change, userId: "second" },
  });
  expect(origins[2]?.view).toMatchObject({
    profileAt: 20,
    revision: 9,
    primaryId: "another",
    settings,
  });
  await syncAlertProfile(saved, origins, signal, client);
  expect(update).toHaveBeenCalledOnce();
});

it("stops before propagating a concurrent change and refuses another session's profile", async () => {
  const { syncAlertProfile } = await import("./follow-up-origins");
  const view = await proactivityFixture().client.preferences.assistance();
  const local = {
    ...view,
    profileUserId: "current",
    profileVersion: 2 as const,
    profileAt: 100,
    profileAlerts: true,
  };
  const newer = {
    ...local,
    profileUserId: "different",
    profileAt: 101,
    settings: { ...local.settings, enabled: false },
  };
  const update = vi.fn();
  const updateAssistance = vi.fn(async () => {
    throw Error("revision conflict");
  });
  const client = {
    me: async () => ({ userId: "current" }),
    preferences: { updateAssistance },
  } as unknown as RpcClient;
  const origin = { server: "a", userId: "remote", view: newer, name: "A", spaceId: "a", update };
  const older = {
    ...origin,
    server: "b",
    view: { ...newer, profileUserId: "remote", profileAt: 90 },
  };
  const signal = new AbortController().signal;
  await syncAlertProfile(local, [origin], signal, client);
  expect(updateAssistance).not.toHaveBeenCalled();
  await expect(
    syncAlertProfile(local, [{ ...origin, userId: "different" }, older], signal, client),
  ).rejects.toThrow("revision conflict");
  expect(update).not.toHaveBeenCalled();
});

it("applies a verified remote pause even when a second saved server never answers", async () => {
  const { resumeFollowUpSync } = await import("./follow-up-origins");
  const view = await proactivityFixture().client.preferences.assistance();
  const owner = { userId: "owner", email: "me@example.org", spaceId: "local" };
  const settings = { ...view.settings, enabled: false };
  const local = {
    userId: owner.userId,
    revision: 5,
    at: 10,
    alerts: true,
    zone: view.zone,
    startHour: settings.startHour,
    endHour: settings.endHour,
    settings: view.settings,
  };
  const newer = { ...local, userId: "remote", revision: 3, at: 20, settings };
  const updateAssistance = vi.fn(async () => ({
    ...view,
    settings,
    profileAt: newer.at,
    profileUserId: owner.userId,
    profileVersion: 2,
  }));
  const client = {
    me: async () => owner,
    preferences: { followUpProfile: async () => local, updateAssistance },
  } as unknown as RpcClient;
  vi.stubGlobal("location", { origin: "https://local.example.org" });
  vi.stubGlobal("localStorage", {
    getItem: () =>
      JSON.stringify([
        { serverUrl: "https://offline.example.org", name: "Offline" },
        { serverUrl: "https://remote.example.org", name: "Remote" },
      ]),
  });
  let expired = false;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const shorten = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => timeout(ms === 4000 ? 75 : ms));
  vi.stubGlobal("fetch", async (request: Request) => {
    const url = new URL(request.url);
    if (url.hostname === "offline.example.org") {
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener(
          "abort",
          () => {
            expired = true;
            reject(new Error("offline"));
          },
          { once: true },
        );
      });
    }
    return Response.json({
      json: url.pathname.endsWith("/me") ? { ...owner, userId: "remote", spaceId: "work" } : newer,
    });
  });
  try {
    const signal = timeout(2000);
    expect(await resumeFollowUpSync(client, owner.userId, signal)).toBe(true);
    expect(expired).toBe(true);
    expect(signal.aborted).toBe(false);
    expect(updateAssistance).toHaveBeenCalledExactlyOnceWith(
      {
        revision: 5,
        change: {
          kind: "syncProfile",
          userId: "owner",
          at: 20,
          alerts: true,
          zone: view.zone,
          startHour: settings.startHour,
          endHour: settings.endHour,
          settings,
        },
      },
      { signal },
    );
  } finally {
    shorten.mockRestore();
    vi.unstubAllGlobals();
  }
});
