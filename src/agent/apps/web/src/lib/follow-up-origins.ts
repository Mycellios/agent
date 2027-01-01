import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import {
  SPACE_ID_HEADER,
  FollowUpProfile,
  AssistanceView,
  followUpProfileChange,
  latestFollowUpProfile,
  type FollowUpOrigin,
} from "@mycellios/contracts";
import { appPath } from "./app-path";
import { desktopBridge } from "./desktop";
import type { RpcClient } from "./rpc";
import { readBrowserServers, safeServerUrl, serverDisplayName } from "./server-connections";

// Do not use the active host's auth, task headers or redirect handling on a different host.
function remoteClient(base: string): RpcClient {
  return createORPCClient(
    new RPCLink<{ spaceId?: string | null }>({
      url: base + "/rpc",
      fetch(input, init, options) {
        const request = new Request(input, init);
        if (options.context.spaceId)
          request.headers.set(SPACE_ID_HEADER, options.context.spaceId);
        return fetch(request, {
          credentials: "include",
          redirect: "error",
          referrerPolicy: "no-referrer",
          cache: "no-store",
        });
      },
    }),
  );
}

export async function ownedFollowUps(
  client: RpcClient,
  signal: AbortSignal,
  server = "",
  name = "",
  email?: string,
  expectedUserId?: string,
) {
  // Reserve time to reconcile the responsive hosts if one saved server stalls.
  // Feedback uses its own deadline and may arrive long after discovery.
  const read = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
  const me = await client.me(undefined, { signal: read });
  if (
    !me.userId ||
    !me.email ||
    (server && me.email !== email) ||
    (expectedUserId && me.userId !== expectedUserId)
  )
    return [];
  const nav = await client.spaces.list(undefined, { signal: read });
  if (!server && !nav.spaces.some((space) => space.id === nav.current.id)) return [];
  const spaces = nav.spaces.filter((space) => server || space.id !== nav.current.id);
  const rows = await Promise.allSettled(
    spaces.map(async (space) => {
      const context = { spaceId: space.id };
      const view = AssistanceView.parse(
        await client.preferences.assistance(undefined, { context, signal: read }),
      );
      if (view.profileUserId && view.profileUserId !== me.userId) throw Error("Session changed");
      // Validate before allowing provider-controlled dates into the renderer.
      new Intl.DateTimeFormat(undefined, { timeZone: view.zone });
      return {
        server,
        userId: me.userId,
        spaceId: space.id,
        name: [name, space.name].filter(Boolean).join(" · "),
        view,
        async update(input) {
          const background = input.change.kind === "syncProfile";
          const identity = await client.me(undefined, {
            context,
            signal: background ? signal : AbortSignal.timeout(5000),
          });
          if (
            identity.userId !== me.userId ||
            identity.email !== me.email ||
            identity.spaceId !== space.id
          )
            throw Error("Session changed");
          return client.preferences.updateAssistance(
            input,
            background ? { context, signal } : { context },
          );
        },
      } satisfies FollowUpOrigin;
    }),
  );
  return rows.flatMap((row) => (row.status === "fulfilled" ? [row.value] : []));
}

export async function followUpOrigins(
  client: RpcClient,
  signal: AbortSignal,
  expectedUserId?: string,
) {
  if (!client.spaces || !client.me) return [];
  const local = ownedFollowUps(client, signal, "", "", undefined, expectedUserId).catch(() => []);
  const remote = async () => {
    const other = await otherServers();
    if (!other.length) return [];
    const me = await client.me(undefined, { signal });
    if (!me.email || (expectedUserId && me.userId !== expectedUserId)) return [];
    const rows = await Promise.allSettled(
      other.map((entry) =>
        ownedFollowUps(
          remoteClient(entry.serverUrl),
          signal,
          entry.serverUrl,
          serverDisplayName(entry),
          me.email,
        ),
      ),
    );
    return rows.flatMap((row) => (row.status === "fulfilled" ? row.value : []));
  };
  const hosts = (await Promise.all([local, remote().catch(() => [])])).flat();
  if (
    signal.aborted ||
    (hosts.length &&
      expectedUserId &&
      (await client.me(undefined, { signal })).userId !== expectedUserId)
  )
    return [];
  return hosts;
}

function viewProfile(view: AssistanceView, userId: string): FollowUpProfile | null {
  const { profileAt: at, revision, settings, zone } = view;
  // alertsEnabled can also reflect this Space's contact grant.
  const alerts = view.profileAlerts ?? true;
  if (view.profileUserId && view.profileUserId !== userId) return null;
  const parsed = FollowUpProfile.safeParse({
    userId,
    revision,
    at,
    alerts,
    zone,
    startHour: settings.startHour,
    endHour: settings.endHour,
    ...(view.profileVersion === 2 && view.profileUserId === userId ? { settings } : {}),
  });
  return parsed.success ? parsed.data : null;
}

// Both entry points elect one winner before writing anything. A legacy server
// can receive an alert window but never change another host's review settings.
type ProfileTarget = {
  profile: FollowUpProfile;
  update: FollowUpOrigin["update"];
  applied?: (view: AssistanceView) => void;
};
async function reconcile(local: ProfileTarget, remotes: ProfileTarget[], signal: AbortSignal) {
  if (!remotes.length || signal.aborted) return;
  const targets = [local, ...remotes];
  const now = Date.now();
  const winner = local.profile.settings
    ? latestFollowUpProfile(
        targets.map((row) => row.profile),
        now,
      )
    : local.profile;
  if (!winner) return;
  const apply = async (row: ProfileTarget) => {
    const input = followUpProfileChange(winner, row.profile, now);
    if (!input || signal.aborted) return;
    const result = await row.update(input);
    if (!row.applied || signal.aborted) return;
    const saved = AssistanceView.parse(result);
    if (
      saved.profileAt !== winner.at ||
      (saved.profileUserId && saved.profileUserId !== row.profile.userId)
    )
      throw Error("Session changed");
    row.applied(saved);
  };
  // A conflicting local edit must never be overwritten or propagated to peers.
  await apply(local);
  if (!signal.aborted) await Promise.allSettled(remotes.map(apply));
}

export async function syncAlertProfile(
  local: AssistanceView,
  origins: FollowUpOrigin[],
  signal: AbortSignal,
  client?: RpcClient,
) {
  const byServer = new Map<string, ProfileTarget>();
  const profile = viewProfile(local, local.profileUserId ?? "legacy");
  if (!profile || signal.aborted) return;
  for (const origin of origins) {
    if (!origin.server || !origin.userId || byServer.has(origin.server)) continue;
    const remote = viewProfile(origin.view, origin.userId);
    if (!remote) continue;
    byServer.set(origin.server, {
      profile: remote,
      update: origin.update,
      applied: (saved) => {
        // The revision is per account. The suggestions themselves stay per Space.
        for (const row of origins) {
          if (
            row.server !== origin.server ||
            row.userId !== origin.userId ||
            row.view.revision !== remote.revision
          )
            continue;
          row.view =
            row === origin
              ? saved
              : {
                  ...row.view,
                  revision: saved.revision,
                  settings: saved.settings,
                  zone: saved.zone,
                  profileAt: saved.profileAt,
                  profileAlerts: saved.profileAlerts,
                };
        }
      },
    });
  }
  let fresh: AssistanceView | undefined;
  await reconcile(
    {
      profile,
      async update(input) {
        if (
          !client ||
          !local.profileUserId ||
          (await client.me(undefined, { signal })).userId !== local.profileUserId
        )
          throw Error("Session changed");
        return client.preferences.updateAssistance(input, { signal });
      },
      applied: (saved) => {
        fresh = saved;
      },
    },
    [...byServer.values()],
    signal,
  );
  return fresh;
}

async function otherServers() {
  const desktop = desktopBridge()?.servers;
  const here = new URL(appPath("/"), location.origin).href.replace(/\/+$/, "");
  const { current, servers } = desktop
    ? await desktop.list()
    : { current: here, servers: readBrowserServers(here) };
  return servers.filter((entry) => {
    const base = safeServerUrl(entry.serverUrl);
    return (
      base &&
      base === entry.serverUrl &&
      base.startsWith("https://") &&
      base !== current &&
      base !== here
    );
  });
}

// Login, focus and reconnect require only profile metadata, not chat contents.
export async function resumeFollowUpSync(client: RpcClient, userId: string, signal: AbortSignal) {
  const servers = await otherServers();
  if (!servers.length || signal.aborted) return;
  const parsed = FollowUpProfile.safeParse(
    await client.preferences.followUpProfile({ v: 2 }, { signal }),
  );
  if (!parsed.success || parsed.data.userId !== userId) return;
  const me = await client.me(undefined, { signal });
  if (!me.email || me.userId !== userId) return;
  const hosts = [...new Set(servers.map((server) => server.serverUrl))];
  const peers = await Promise.allSettled(
    hosts.map(async (server) => {
      const remote = remoteClient(server);
      const read = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
      const identity = await remote.me(undefined, { signal: read });
      if (identity.email !== me.email || !identity.spaceId) return;
      const context = { spaceId: identity.spaceId };
      const profile = FollowUpProfile.parse(
        await remote.preferences.followUpProfile({ v: 2 }, { signal: read, context }),
      );
      if (profile.userId !== identity.userId) return;
      return {
        profile,
        update: (input) => remote.preferences.updateAssistance(input, { signal, context }),
      } satisfies ProfileTarget;
    }),
  );
  const remotes = peers.flatMap((row) =>
    row.status === "fulfilled" && row.value ? [row.value] : [],
  );
  let changed = false;
  await reconcile(
    {
      profile: parsed.data,
      update: (input) => client.preferences.updateAssistance(input, { signal }),
      applied: () => {
        changed = true;
      },
    },
    remotes,
    signal,
  );
  return changed;
}
