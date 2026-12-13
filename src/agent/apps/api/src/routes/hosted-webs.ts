import { hostedWebAssetService } from "../hosted-webs/assets.js";
import { ORPCError } from "@orpc/server";
import { ANTSEED_RADAR_HTML } from "../hosted-webs/antseed-template.js";
import { createWebPreview } from "../hosted-webs/preview.js";
import { hostedWebDataService } from "../hosted-webs/data.js";
import { hostedWebDbService } from "../hosted-webs/db.js";
import { hostedWebSelfService } from "../hosted-webs/self.js";
import { hostedWebRoomEnabled, hostedWebRoomService } from "../hosted-webs/room.js";
import { hostedWebFilesConfig, hostedWebFilesService, sweepHostedWebFiles } from "../hosted-webs/files.js";
import { hostedWebService } from "../hosted-webs/service.js";
import { hostedWebConnectorsEnabled, hostedWebConnectorsService } from "../hosted-webs/connectors.js";
import { hostedWebModelEnabled, hostedWebModelService } from "../hosted-webs/model.js";
import { demoVideoGateway } from "../demo-video-gateway.js";
import { ownedMycelliosConnection } from "../mycellios-owned-connection.js";
import { hostedWebVideoEnabled, hostedWebVideoService } from "../hosted-webs/video.js";
import type { Actor, HostedWebPresence } from "@mycellios/contracts";
import type { RouterContext } from "./context.js";
import { HEARTBEAT_MS, SESSION_RECHECK_MS } from "./shared.js";

export function hostedWebRoutes({ deps, authed }: RouterContext) {
  const filesConfig = hostedWebFilesConfig(
    process.env,
    deps.artifacts,
    deps.env?.maxUploadSizeBytes,
  );
  const files = hostedWebFilesService(deps.prisma, deps.artifacts, filesConfig);
  const assetStore = deps.hostedWebAssetStore ?? deps.artifacts;
  const assets = hostedWebAssetService(deps.prisma, assetStore, filesConfig, process.env, deps.env?.screenProxySecret);
  if (deps.hostedWebAssetStore) {
    setInterval(
      () => void sweepHostedWebFiles(deps.prisma, assetStore, 50, true).catch(() => undefined),
      30 * 60 * 1000,
    ).unref();
  }
  // Account deletion may finish after its own sweep; catch those objects later.
  setInterval(() => void files.sweep().catch(() => undefined), 30 * 60 * 1000).unref();
  const service = hostedWebService(deps.prisma, {
    filesAvailable: filesConfig.available,
    secret: deps.env?.screenProxySecret,
    personSecret: deps.env?.hostedWebPersonSecret,
  });
  const data = hostedWebDataService(deps.prisma);
  const docs = hostedWebDbService(deps.prisma, { personSecret: deps.env?.hostedWebPersonSecret });
  const self = hostedWebSelfService(deps.prisma);
  const room = hostedWebRoomService(deps.prisma, { available: hostedWebRoomEnabled(process.env) });
  const { callServerTool, listServerTools } = deps.mcp ?? {};
  const connectors = hostedWebConnectorsService(deps.prisma, {
    available: hostedWebConnectorsEnabled(process.env),
    mcp:
      callServerTool && listServerTools
        ? { callServerTool: callServerTool.bind(deps.mcp), listServerTools: listServerTools.bind(deps.mcp) }
        : undefined,
    managed: (id) => deps.connectors.managed(id),
  });
  const model = hostedWebModelService(deps.prisma, {
    available: hostedWebModelEnabled(process.env),
    runtime: deps.hostedWebModel?.runtime,
    apiKey: deps.hostedWebModel?.apiKey,
    provider: deps.env?.defaultProvider ?? "",
    modelId: deps.env?.defaultModel ?? "",
  });
  // The viewer's own Mycellios key (or SSO token): the recorder bills their Credits, never the owner's.
  const video = hostedWebVideoService(deps.prisma, {
    available: hostedWebVideoEnabled(process.env),
    call: demoVideoGateway({
      fetch: deps.modelConnectionFetch,
      token: async (userId, headers) =>
        (await ownedMycelliosConnection(deps, userId))?.saved.apiKey ??
        (deps.env.mycelliosSso && headers ? await deps.auth.oidcAccessToken(headers, userId) : null),
    }),
  });
  const viewing = (context: { actor: Actor; requestHeaders?: Headers; signal?: AbortSignal }) => ({
    actor: context.actor,
    headers: context.requestHeaders,
    signal: context.signal,
  });

  return {
    webs: {
      agent: authed.webs.agent.handler(({ context, input }) =>
        service.agent(context.actor, input.id),
      ),
      assignAgent: authed.webs.assignAgent.handler(({ context, input }) =>
        service.assignAgent(context.actor, input.id, input.botId),
      ),
      revision: authed.webs.revision.handler(({ context, input }) =>
        service.revision(context.actor, input.id),
      ),
      team: authed.webs.team.handler(({ context, input }) =>
        service.team(context.actor, input.id),
      ),
      presence: authed.webs.presence.handler(async function* ({ context, input }) {
        // Only the app's owner in its Space; the topic is per app and holds no content.
        await service.assertOwner(context.actor, input.id);
        const siteId = input.id;
        if (!deps.webPresence) {
          while (!context.signal?.aborted) {
            await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS));
            yield { siteId, at: new Date().toISOString() };
          }
          return;
        }
        const follow = deps.webPresence.follow(siteId, context.signal);
        let pending: Promise<IteratorResult<HostedWebPresence>> | undefined;
        let authorizedAt = Date.now();
        try {
          while (!context.signal?.aborted) {
            pending ??= follow.next();
            let timer: ReturnType<typeof setTimeout> | undefined;
            const next = await Promise.race([
              pending,
              new Promise<"silent">((resolve) => {
                timer = setTimeout(() => resolve("silent"), HEARTBEAT_MS);
              }),
            ]).finally(() => clearTimeout(timer));
            if (Date.now() - authorizedAt >= SESSION_RECHECK_MS) {
              if (context.stillAuthorized && !(await context.stillAuthorized()))
                throw new ORPCError("UNAUTHORIZED");
              await service.assertOwner(context.actor, siteId);
              authorizedAt = Date.now();
            }
            if (next === "silent") {
              yield { siteId, at: new Date().toISOString() };
              continue;
            }
            pending = undefined;
            if (next.done) return;
            yield next.value;
          }
        } finally {
          void follow.return(undefined).catch(() => {});
        }
      }),
      list: authed.webs.list.handler(({ context, input }) =>
        service.list(context.actor, input.filter, input.query),
      ),
      card: authed.webs.card.handler(({ context, input }) =>
        service.card(context.actor, input.id),
      ),
      draft: authed.webs.draft.handler(({ context, input }) =>
        service.draft(context.actor, input.id),
      ),
      // People in a Space someone else owns may edit apps shared with them, never create one.
      save: authed.webs.save.handler(({ context, input }) =>
        service.save(context.actor, input, null, "manual", {
          canCreate: !context.spaceRole || context.spaceRole === "owner",
        }),
      ),
      sharing: {
        get: authed.webs.sharing.get.handler(({ context, input }) =>
          service.sharing(context.actor, input.id),
        ),
        set: authed.webs.sharing.set.handler(({ context, input }) =>
          service.setSharing(context.actor, input),
        ),
      },
      open: authed.webs.open.handler(({ context, input }) => service.open(context.actor, input.id)),
      viewer: authed.webs.viewer.handler(({ context, input }) =>
        service.viewer(context.actor, input),
      ),
      profiles: authed.webs.profiles.handler(({ context, input }) =>
        service.profiles(context.actor, input),
      ),
      publish: authed.webs.publish.handler(({ context, input }) =>
        service.publish(context.actor, input.id, input.version),
      ),
      unpublish: authed.webs.unpublish.handler(({ context, input }) =>
        service.unpublish(context.actor, input.id),
      ),
      pin: authed.webs.pin.handler(({ context, input }) =>
        service.pin(context.actor, input.id, input.pinned),
      ),
      clone: authed.webs.clone.handler(({ context, input }) =>
        service.clone(context.actor, input.id, input.newId),
      ),
      antseed: authed.webs.antseed.handler(({ context, input }) =>
        service.save(context.actor, {
          id: input.id,
          version: 0,
          slug: `antseed-radar-${input.id.slice(0, 8)}`,
          title: "Antseed Radar",
          summary:
            "Explora modelos y precios públicos de Antseed y estima el coste de tus consultas.",
          bundle: {
            files: [
              {
                path: "index.html",
                base64: Buffer.from(ANTSEED_RADAR_HTML).toString("base64"),
              },
            ],
          },
        }),
      ),
      history: {
        list: authed.webs.history.list.handler(({ context, input }) =>
          service.history(context.actor, input.id),
        ),
        restore: authed.webs.history.restore.handler(({ context, input }) =>
          service.restore(context.actor, input.id, input.snapshotId, input.version),
        ),
      },
      files: {
        status: authed.webs.files.status.handler(() => files.status()),
        put: authed.webs.files.put.handler(({ context, input }) => files.put(context.actor, input)),
        get: authed.webs.files.get.handler(({ context, input }) => files.get(context.actor, input)),
        delete: authed.webs.files.delete.handler(({ context, input }) =>
          files.delete(context.actor, input),
        ),
        list: authed.webs.files.list.handler(({ context, input }) => files.list(context.actor, input)),
      },
      connectors: {
        status: authed.webs.connectors.status.handler(({ context, input }) =>
          connectors.status(context.actor, input),
        ),
        describe: authed.webs.connectors.describe.handler(({ context, input }) =>
          connectors.describe(context.actor, input),
        ),
        call: authed.webs.connectors.call.handler(({ context, input }) =>
          connectors.call(context.actor, input),
        ),
      },
      model: {
        status: authed.webs.model.status.handler(({ context, input }) =>
          model.status(context.actor, input),
        ),
        ask: authed.webs.model.ask.handler(({ context, input }) =>
          model.ask(context.actor, input, context.signal),
        ),
      },
      video: {
        status: authed.webs.video.status.handler(({ context, input }) => video.status(viewing(context), input)),
        quote: authed.webs.video.quote.handler(({ context, input }) => video.quote(viewing(context), input)),
        start: authed.webs.video.start.handler(({ context, input }) => video.start(viewing(context), input)),
        list: authed.webs.video.list.handler(({ context, input }) => video.list(viewing(context), input)),
        poll: authed.webs.video.poll.handler(({ context, input }) => video.poll(viewing(context), input)),
        file: authed.webs.video.file.handler(({ context, input }) => video.file(viewing(context), input)),
        release: authed.webs.video.release.handler(({ context, input }) => video.release(viewing(context), input)),
      },
      data: {
        get: authed.webs.data.get.handler(({ context, input }) => data.get(context.actor, input)),
        set: authed.webs.data.set.handler(({ context, input }) => data.set(context.actor, input)),
        delete: authed.webs.data.delete.handler(({ context, input }) =>
          data.delete(context.actor, input),
        ),
        list: authed.webs.data.list.handler(({ context, input }) => data.list(context.actor, input)),
      },
      self: {
        save: authed.webs.self.save.handler(({ context, input }) => self.save(context.actor, input)),
      },
      assets: {
        status: authed.webs.assets.status.handler(() => assets.status()),
        open: authed.webs.assets.open.handler(({ context, input }) => assets.open(context.actor, input)),
        put: authed.webs.assets.put.handler(({ context, input }) => assets.put(context.actor, input)),
      },
      room: {
        poll: authed.webs.room.poll.handler(({ context, input }) => room.poll(context.actor, input)),
        post: authed.webs.room.post.handler(({ context, input }) => room.post(context.actor, input)),
      },
      db: {
        get: authed.webs.db.get.handler(({ context, input }) => docs.get(context.actor, input)),
        set: authed.webs.db.set.handler(({ context, input }) => docs.set(context.actor, input)),
        update: authed.webs.db.update.handler(({ context, input }) => docs.update(context.actor, input)),
        delete: authed.webs.db.delete.handler(({ context, input }) => docs.delete(context.actor, input)),
        query: authed.webs.db.query.handler(({ context, input }) => docs.query(context.actor, input)),
        summary: authed.webs.db.summary.handler(({ context, input }) => docs.summary(context.actor, input)),
      },
      preview: authed.webs.preview.handler(async ({ context, input }) => {
        const draft = await service.draft(context.actor, input.id);
        if (draft.version !== input.version)
          throw new ORPCError("CONFLICT", {
            message: "Reload the current draft before previewing.",
          });
        return createWebPreview(
          context.actor,
          draft.id,
          draft.version,
          draft.bundle,
        );
      }),
    },
  };
}
