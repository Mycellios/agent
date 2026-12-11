import { readBoundedJsonResponse,readBoundedResponseBytes } from "@mycellios/core";
import { createModelPlanLimits } from "../model-plan-limits.js";
import { discoverLocalModels } from "../local-model-discovery.js";
import { nativeHostAccess, refreshExpiredModelCredential } from "@mycellios/adapters";
import type { AntseedModelCapabilities } from "@mycellios/adapters";
import { demoVideoRequestFromInput, demoVideoToolInputSchema } from "@mycellios/adapters/demo-video-tool";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { connectPairedAntseed, listPairedAntseedConnections, listPairedAntseedModels, removePairedAntseed } from "../paired-antseed.js";
import { contributionAccount } from "../contribution-account.js";
import { SecretStoreUnavailableError } from "@mycellios/adapter-kit";
import {
  assertAllowedOpenAiCompatibleUrl,
  listPiCatalog,
  modelCredentialDto,
  oauthCredentialEmail,
  prepareStoredModelAuth,
  probeCatalogProviderModels,
  probeOpenAiCompatibleModels,
  providerCatalogCache,
  readMycelliosAccount,
  MycelliosAccountAccessError,
  resolveMemberMainModel,
  selectDefaultCredentialId,
  serializeModelSecret,
  storedOpenAiCompatibleProbeHeaders,
  storedOpenAiCompatibleProbeKey,
  UNAVAILABLE_MODEL_FOR_AUTH_MESSAGE,
} from "@mycellios/adapters";
import { DEMO_VIDEO_MODEL_ID } from "@mycellios/contracts";
import type { Actor, ModelCatalogEntry, ThinkingLevel } from "@mycellios/contracts";
import {
  ANTSEED_PROVIDER_ID,
  backupChoiceKey,
  canonicalPiProviderId,
  isMycelliosBaseUrl,
  isOllamaCloudBaseUrl,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  productBrand,
  usableModelId,
} from "@mycellios/contracts";
import { clampCatalogThinkingLevel } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import {
  appliedModelRole,
  comparePreferenceOrder,
  defaultModelCredentialCandidates,
  deleteUnreferencedCredentialSecret,
  findModelCredential,
  getModelRole,
  modelCredentialProviderFilter,
  modelRoleTarget,
  newestModelCredentialOrder,
  Prisma,
  runAsSystemInTransaction,
  saveModelPreference,
  updateModelRole,
  writeModelRole,
} from "@mycellios/db";
import { mayUsePrivateEndpoint } from "../mcp-servers.js";
import {
  modelConnectionTarget,
  persistModelCredential,
  prepareAllowedThinkingLevels,
  throwIfAborted,
} from "../model-credentials.js";
import { assertCompatibleDefaultChange } from "../model-pins.js";
import { withSerializableRetry } from "../serializable-retry.js";
import type { RouterContext } from "./context.js";
import { readMycelliosChatModels } from "../mycellios-model-catalog.js";
import { ownedMycelliosConnection } from "../mycellios-owned-connection.js";
import { createMycelliosAccountCache, createMycelliosModelsCache } from "../mycellios-account-cache.js";

/** Bounds the quota rail's wait for a subscription token renewal. */
const PLAN_LIMITS_RENEWAL_TIMEOUT_MS = 8_000;

export function modelsRoutes(ctx: RouterContext) {
  const {
    deps,
    codexCatalog,
    connectModelCredential,
    refreshExpiredCredential,
    chatCatalog,
    withDeploymentDefault,
    modelRoleCatalog,
    validateRoleChoices,
    authed,
  } = ctx;
  // An expired subscription token is renewed through the runtime's locked refresh
  // (bounded), so an account that is still connected never reads as signed out.
  const planLimits = createModelPlanLimits(deps, Date.now, (scope, secretId, provider) =>
    refreshExpiredModelCredential(deps.prisma, deps.secrets, scope, secretId, provider, {
      signal: AbortSignal.timeout(PLAN_LIMITS_RENEWAL_TIMEOUT_MS),
    }),
  );
  // A compatible provider can now have several independent connections.
  // Select an owned Mycellios endpoint, never the newest arbitrary gateway.
  const ownedMycellios = (actor: Actor) => ownedMycelliosConnection(deps, actor.userId);
  const readAccountCached = createMycelliosAccountCache();
  const readModelsCached = createMycelliosModelsCache<Awaited<ReturnType<typeof readMycelliosChatModels>>>();
  return {
    models: {
      planLimits: authed.models.planLimits.handler(({ context, input }) => planLimits(context.actor, input?.refresh)),
      discoverLocal: authed.models.discoverLocal.handler(async ({ context }) => {
        if (!(await nativeHostAccess(deps.dataDir, context.actor)))
          throw new ORPCError("FORBIDDEN");
        return discoverLocalModels(context.signal);
      }),

      contributionStatus: authed.models.contributionStatus.handler(async ({ context, input }) => {
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        return contributionAccount(token, deps.modelConnectionFetch, context.signal).status(input.nodeId);
      }),
      contributionControl: authed.models.contributionControl.handler(async ({ context, input }) => {
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        return contributionAccount(token, deps.modelConnectionFetch, context.signal).control(input.nodeId, input.action);
      }),
      contributionPower: authed.models.contributionPower.handler(async ({ context, input }) => {
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        return contributionAccount(token, deps.modelConnectionFetch, context.signal).power(input.nodeId, input.level);
      }),
      contributionAutoUpdate: authed.models.contributionAutoUpdate.handler(async ({ context, input }) => {
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        return contributionAccount(token, deps.modelConnectionFetch, context.signal).autoUpdate(input.nodeId, input.enabled);
      }),
      contributionEnrollment: authed.models.contributionEnrollment.handler(async ({ context }) => {
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        return contributionAccount(token, deps.modelConnectionFetch, context.signal).enroll();
      }),
      browserContributionLink: authed.models.browserContributionLink.handler(async ({ context, input }) => {
        if (input.expectedUserId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
        if (!deps.env.mycelliosSso || !context.requestHeaders) throw new ORPCError("FORBIDDEN");
        const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(context.signal ? [context.signal] : [])]);
        try {
          const response = await (deps.modelConnectionFetch ?? fetch)(productBrand.apiBaseUrl + "/browser/contributors", {
            method: "POST", redirect: "error", cache: "no-store", signal,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ workerId: input.workerId, token: input.token }),
          });
          if (!response.ok) {
            await response.body?.cancel();
            const code = response.status === 401 ? "UNAUTHORIZED" : response.status === 403 ? "FORBIDDEN"
              : response.status === 404 || response.status === 501 ? "PRECONDITION_FAILED"
                : response.status === 409 ? "CONFLICT" : "SERVICE_UNAVAILABLE";
            throw new ORPCError(code, { message: "Could not link browser earnings to your Mycellios account." });
          }
          const result = await readBoundedJsonResponse<{ linked?: unknown }>(response, 4096, signal);
          if (result.linked !== true) throw new Error("link not confirmed");
          return { linked: true };
        } catch (error) {
          if (error instanceof ORPCError) throw error;
          throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Could not link browser earnings to your Mycellios account." });
        }
      }),
      connectMycellios: authed.models.connectMycellios.handler(({ context }) =>
        ctx.mycelliosProvider.connect(context.actor, context.requestHeaders, context.signal),
      ),
      mycelliosVideoEdit:authed.models.mycelliosVideoEdit.handler(async({context,input})=>{
        if(process.env.MYCELLIOS_MANAGED_APPS_ENABLED!=="true")throw new ORPCError("PRECONDITION_FAILED",{message:"El editor con monedero está en preparación. No se ha enviado ni cobrado nada."});
        const owned=await ownedMycellios(context.actor);
        const token=owned?.saved.apiKey??(deps.env.mycelliosSso&&context.requestHeaders?await deps.auth.oidcAccessToken(context.requestHeaders,context.actor.userId):null);
        if(!token)throw new ORPCError("UNAUTHORIZED");
        const signal=AbortSignal.any([AbortSignal.timeout(170000),...(context.signal?[context.signal]:[])]);
        const response=await(deps.modelConnectionFetch??fetch)(productBrand.apiBaseUrl+"/managed/video-edit/"+input.action,{
          method:input.action==="info"?"GET":"POST",redirect:"error",signal,headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},
          ...(input.action==="info"?{}:{body:input.payload}),
        });
        if(!response.ok){await response.body?.cancel();throw new ORPCError("SERVICE_UNAVAILABLE",{message:"No se pudo completar la operación del editor. Consulta el trabajo antes de volver a enviarlo."});}
        if(input.action==="content"){
          if(!response.headers.get("content-type")?.startsWith("video/mp4")){await response.body?.cancel();throw new ORPCError("SERVICE_UNAVAILABLE");}
          const bytes=await readBoundedResponseBytes(response,{maxBytes:67_108_864,tooLargeMessage:"El vídeo supera el límite permitido.",read:operation=>operation()});
          return {data:Buffer.from(bytes).toString("base64"),mediaType:"video/mp4"};
        }
        return await readBoundedJsonResponse(response,2_000_000,signal);
      }),
      mycelliosMedia: authed.models.mycelliosMedia.handler(async ({context,input})=>{
        if(process.env.MYCELLIOS_MANAGED_APPS_ENABLED!=="true"&&process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED!=="true")throw new ORPCError("PRECONDITION_FAILED",{message:"Estas apps están en preparación. No se ha gastado ningún crédito."});
        if(input.action!=="models"&&input.expectedUserId!==context.actor.userId)throw new ORPCError("FORBIDDEN",{message:"La cuenta ha cambiado. Vuelve a abrir la app antes de continuar."});
        const owned=await ownedMycellios(context.actor);
        const token=owned?.saved.apiKey ?? (deps.env.mycelliosSso && context.requestHeaders ? await deps.auth.oidcAccessToken(context.requestHeaders,context.actor.userId):null);
        if(!token)throw new ORPCError("UNAUTHORIZED");
        const path=input.action==="checkout"?"/wallet/checkout":"/managed/media/"+input.action;
        const signal=AbortSignal.any([AbortSignal.timeout(150000),...(context.signal?[context.signal]:[])]);
        const response=await (deps.modelConnectionFetch??fetch)(productBrand.apiBaseUrl+path,{method:input.action==="models"?"GET":"POST",redirect:"error",signal,
          headers:{authorization:`Bearer ${token}`,"content-type":"application/json",...(input.key?{"idempotency-key":input.key}:{})},
          ...(input.action==="models"?{}:{body:input.payload??"{}"})});
        if(input.action==="status"&&response.status===404){await response.body?.cancel();return {status:"not_submitted"};}
        if(!response.ok){await response.body?.cancel();throw new ORPCError("SERVICE_UNAVAILABLE",{message:"No se ha podido completar la operación. Consulta el estado antes de volver a enviarla."});}
        if(input.action==="content") {
          const bytes=await readBoundedResponseBytes(response,{maxBytes:67_108_864,tooLargeMessage:"El vídeo supera el límite de descarga.",read:operation=>operation()});
          return {data:Buffer.from(bytes).toString("base64"),mediaType:"video/mp4"};
        }
        const value=await readBoundedJsonResponse<Record<string,unknown>>(response,24_000_000,signal);
        return input.action==="models"?{...value,viewer:context.actor.userId}:value;
      }),
      mycelliosDemoVideo: authed.models.mycelliosDemoVideo.handler(async ({ context, input }) => {
        // Opt-in twice: Credit media (managed apps or the media studio, as for Estudio IA) and the recorder.
        // Nothing is read or sent when either is off.
        if ((process.env.MYCELLIOS_MANAGED_APPS_ENABLED !== "true" && process.env.MYCELLIOS_MEDIA_STUDIO_ENABLED !== "true")
          || process.env.MYCELLIOS_DEMO_VIDEO_ENABLED !== "true")
          throw new ORPCError("PRECONDITION_FAILED", { message: "Demo Studio is not enabled yet. No Credits were spent." });
        if (input.action !== "info" && input.expectedUserId !== context.actor.userId)
          throw new ORPCError("FORBIDDEN", { message: "The account changed. Reopen the app before continuing." });
        // Everything the person sends is validated here, by the same schema as the Mico tool, before any
        // credential lookup or network call: the browser never picks the upstream URL, price or file size.
        const invalid = (cause: unknown) => new ORPCError("BAD_REQUEST", { cause, message: "This demo is not valid. Nothing was sent or charged." });
        const payload = (() => { try { return JSON.parse(input.payload ?? "{}") as unknown; } catch (cause) { throw invalid(cause); } })();
        const recording = (value: unknown) => {
          const parsed = demoVideoToolInputSchema.safeParse(value);
          if (!parsed.success) throw invalid(parsed.error);
          return { model: DEMO_VIDEO_MODEL_ID, ...demoVideoRequestFromInput(parsed.data) };
        };
        const serviceKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/);
        let body: unknown;
        if (input.action === "quote") body = recording(payload);
        else if (input.action === "execute") {
          const parsed = z.object({ input: z.unknown(), quoteToken: z.string().min(1).max(2048) }).strict().safeParse(payload);
          if (!parsed.success || !serviceKey.safeParse(input.key).success) throw invalid(parsed.success ? undefined : parsed.error);
          body = { request: recording(parsed.data.input), quoteToken: parsed.data.quoteToken };
        } else if (input.action !== "info") {
          const parsed = z.object({ idempotencyKey: serviceKey, ...(input.action === "content" ? { format: z.enum(["16x9", "9x16", "1x1"]).optional() } : {}) }).strict().safeParse(payload);
          if (!parsed.success) throw invalid(parsed.error);
          body = parsed.data;
        }
        const owned = await ownedMycellios(context.actor);
        const token = owned?.saved.apiKey ?? (deps.env.mycelliosSso && context.requestHeaders ? await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId) : null);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        const signal = AbortSignal.any([AbortSignal.timeout(150000), ...(context.signal ? [context.signal] : [])]);
        const response = await (deps.modelConnectionFetch ?? fetch)(productBrand.apiBaseUrl + "/managed/demo-video/" + input.action, {
          method: input.action === "info" ? "GET" : "POST", redirect: "error", signal,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(input.action === "execute" ? { "idempotency-key": input.key! } : {}) },
          ...(input.action === "info" ? {} : { body: JSON.stringify(body) }),
        });
        // The service never created a purchase under an unknown key, so nothing was submitted or charged.
        if (input.action === "status" && response.status === 404) { await response.body?.cancel(); return { status: "not_submitted" }; }
        // A recording the service refuses to price (for example over its length limit) is an answer, not an outage.
        if (input.action === "quote" && response.status === 422) {
          const refusal = await readBoundedJsonResponse<{ error?: { code?: unknown } }>(response, 20_000, signal).catch(() => undefined);
          const code = refusal?.error?.code;
          return { status: "refused", code: typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? code : "demo_video_rejected" };
        }
        if ((input.action === "content" || input.action === "done") && response.status === 404) { await response.body?.cancel(); throw new ORPCError("NOT_FOUND", { message: "The video is no longer available." }); }
        if (!response.ok) { await response.body?.cancel(); throw new ORPCError("SERVICE_UNAVAILABLE", { message: "The operation could not be completed. Check its status before sending it again." }); }
        if (input.action === "content") {
          if (!response.headers.get("content-type")?.startsWith("video/mp4")) { await response.body?.cancel(); throw new ORPCError("SERVICE_UNAVAILABLE"); }
          // The recorder encodes to at most 10 MiB; one MiB of headroom for container overhead.
          const bytes = await readBoundedResponseBytes(response, { maxBytes: 11 * 1024 * 1024, tooLargeMessage: "The video is larger than the allowed download.", read: operation => operation() });
          return { data: Buffer.from(bytes).toString("base64"), mediaType: "video/mp4" };
        }
        const value = await readBoundedJsonResponse<Record<string, unknown>>(response, 2_000_000, signal);
        return input.action === "info" ? { ...value, viewer: context.actor.userId } : value;
      }),
      mycelliosModels: authed.models.mycelliosModels.handler(async ({ context }) => {
        const owned = await ownedMycellios(context.actor);
        const token = owned?.saved.apiKey ?? (deps.env.mycelliosSso && context.requestHeaders
          ? await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId)
          : null);
        if (!token) throw new ORPCError("UNAUTHORIZED");
        try {
          // One shared read per owner and minute; it keeps its own deadlines, not the caller's signal.
          return await readModelsCached(
            { userId: context.actor.userId, baseUrl: productBrand.apiBaseUrl, apiKey: token, credentialId: owned?.credential.id },
            async () => {
              const account = await readMycelliosAccount({ baseUrl: productBrand.apiBaseUrl, apiKey: token }, {
                fetch: deps.modelConnectionFetch, signal: AbortSignal.timeout(15_000),
              });
              if (!account?.contributionFundingSupported) throw new Error("Credit funding is unavailable");
              return readMycelliosChatModels(token, { fetch: deps.modelConnectionFetch, credentialId: owned?.credential.id });
            },
            { signal: context.signal },
          );
        } catch (error) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            cause: error,
            message: "Mycellios models are temporarily unavailable. Try again.",
          });
        }
      }),
      mycelliosAccount: authed.models.mycelliosAccount.handler(async ({ context, input }) => {
        // Authorization is resolved on every call; only the authority read is shared.
        const readOwned = (connection: { baseUrl: string; apiKey?: string }, credentialId?: string) =>
          readAccountCached({ ...connection, userId: context.actor.userId, credentialId },
            () => readMycelliosAccount(connection, { fetch: deps.modelConnectionFetch }),
            { refresh: input?.refresh, signal: context.signal });
        try {
          // Existing owned connections keep working independently of SSO refresh.
          const owned = await ownedMycellios(context.actor);
          if (owned) return await readOwned(owned.saved, owned.credential.id);
          // The signed-in account has a balance even before connecting a model.
          // Never display another provider's or another account's key balance as this user's Credits.
          if (deps.env.mycelliosSso && context.requestHeaders) {
            const token = await deps.auth.oidcAccessToken(context.requestHeaders, context.actor.userId);
            if (!token) throw new ORPCError("UNAUTHORIZED");
            return await readOwned({ baseUrl: productBrand.apiBaseUrl, apiKey: token });
          }
          return null;
        } catch (error) {
          if (error instanceof MycelliosAccountAccessError)
            throw new ORPCError(error.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", {
              message: "Sign in again to see your Mycellios credits.",
            });
          if (error instanceof ORPCError && (error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN")) throw error;
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            cause: error,
            message: "Mycellios credits are temporarily unavailable.",
          });
        }
      }),

      pairedAntseedDevices: authed.models.pairedAntseedDevices.handler(({ context }) =>
        deps.pairedAntseedDevices?.(context.actor) ?? [],
      ),
      connectPairedAntseed: authed.models.connectPairedAntseed.handler(({ context, input }) =>
        connectPairedAntseed(deps, context.actor, input, context.signal),
      ),
      pairedAntseedConnections: authed.models.pairedAntseedConnections.handler(({ context }) =>
        deps.pairedAntseedRequest ? listPairedAntseedConnections(deps.prisma, context.actor) : [],
      ),
      removePairedAntseed: authed.models.removePairedAntseed.handler(({ context, input }) =>
        removePairedAntseed(deps, context.actor, input.id, context.signal),
      ),
      list: authed.models.list.handler(async ({ context }) => {
        const catalog: ModelCatalogEntry[] = await chatCatalog(context.actor);
        if (deps.pairedAntseedRequest) catalog.push(...await listPairedAntseedModels(deps.prisma, context.actor));
        const configured = process.env.MYCELLIOS_ANTSEED_GATEWAY_URL?.trim();
        if (!configured) return catalog;
        try {
          const url = assertAllowedOpenAiCompatibleUrl(configured);
          if (url.protocol !== "https:" || productBrand.apiHosts.some((host) => host === url.hostname)) return catalog;
          return catalog.map((entry) => entry.provider === ANTSEED_PROVIDER_ID && entry.placeholder
            ? { ...entry, gatewayBaseUrl: url.href }
            : entry);
        } catch {
          return catalog;
        }
      }),
      credentials: authed.models.credentials.handler(async ({ context }) => {
        const [rows, main] = await Promise.all([
          deps.prisma.userModelCredential.findMany({
            where: { userId: context.actor.userId },
            include: { userPreferences: { where: { userId: context.actor.userId } } },
            orderBy: newestModelCredentialOrder,
          }),
          resolveMemberMainModel({ prisma: deps.prisma, secretStore: deps.secrets }, context.actor),
        ]);
        const secrets = rows.length
          ? await deps.prisma.secret.findMany({
              where: {
                id: { in: rows.map((row) => row.secretId) },
                userId: context.actor.userId,
                spaceId: null,
              },
              select: { id: true, ciphertext: true },
            })
          : [];
        const ciphertextById = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));
        const preferenceRanks = new Map(
          rows
            .flatMap((row) => row.userPreferences)
            .sort(comparePreferenceOrder)
            .map((preference, index) => [preference.credentialId, index]),
        );
        return Promise.all(
          rows.map(async ({ userPreferences, ...row }) => {
            const preference = userPreferences[0];
            const own = {
              ...row,
              defaultModel: preference?.modelId ?? null,
              thinkingLevel: preference?.thinkingLevel ?? null,
            };
            const runsMain = main?.credential && main.credential.id === row.id;
            const dto = (plaintext?: string) => {
              const listed = modelCredentialDto(own, plaintext);
              // The connection running the main model shows that model, as apps read it,
              // while its own model stays enabled.
              const shown = runsMain
                ? modelCredentialDto(
                    {
                      ...row,
                      isDefault: true,
                      defaultModel: main.modelId,
                      thinkingLevel: main.thinkingLevel ?? null,
                    },
                    plaintext,
                  )
                : listed;
              return {
                ...shown,
                ...(shown.enabledModelIds
                  ? {
                      enabledModelIds: [
                        ...new Set([...shown.enabledModelIds, ...(listed.enabledModelIds ?? [])]),
                      ],
                    }
                  : {}),
                ...(preference
                  ? { preferenceRank: preferenceRanks.get(preference.credentialId) }
                  : {}),
              };
            };
            const ciphertext = ciphertextById.get(row.secretId);
            if (!ciphertext) return dto();
            try {
              return dto(await deps.secrets.load(ciphertext, row.secretId));
            } catch (error) {
              if (error instanceof SecretStoreUnavailableError)
                throw new ORPCError("SERVICE_UNAVAILABLE", { cause: error });
              return dto();
            }
          }),
        );
      }),
      forRole: authed.models.forRole.handler(async ({ context, input }) =>
        modelRoleCatalog(context.actor, input.role),
      ),
      role: authed.models.role.handler(async ({ context, input }) => {
        if (input.expectedUserId && input.expectedUserId !== context.actor.userId)
          throw new ORPCError("FORBIDDEN");
        return withDeploymentDefault(
          input.role,
          await getModelRole(
            deps.prisma,
            await modelRoleTarget(deps.prisma, context.actor, input.scope),
            input.role,
          ),
          context.actor,
          input.scope,
        );
      }),
      setRole: authed.models.setRole.handler(async ({ context, input }) => {
        if (input.expectedUserId && input.expectedUserId !== context.actor.userId)
          throw new ORPCError("FORBIDDEN");
        const { role, primary, backups, scope } = input;
        await validateRoleChoices(context.actor, role, [
          ...(primary ? [primary] : []),
          ...(backups ?? []),
        ]);
        return withDeploymentDefault(
          role,
          await updateModelRole(
            deps.prisma,
            { userId: context.actor.userId, spaceId: context.actor.spaceId, scope },
            role,
            { primary, backups },
          ),
          context.actor,
          scope,
        );
      }),
      backups: authed.models.backups.handler(async ({ context }) =>
        (await appliedModelRole(deps.prisma, context.actor, "main")).backups.map(
          ({ provider, modelId }) => ({ provider, modelId }),
        ),
      ),
      setBackups: authed.models.setBackups.handler(async ({ context, input }) => {
        await validateRoleChoices(context.actor, "main", input);
        await updateModelRole(
          deps.prisma,
          { userId: context.actor.userId, spaceId: context.actor.spaceId },
          "main",
          { backups: input },
        );
        return { ok: true as const };
      }),
      connect: authed.models.connect.handler(async ({ context, input }) =>
        connectModelCredential(context.actor, input, context.signal),
      ),
      probeOpenAiCompatible: authed.models.probeOpenAiCompatible.handler(
        async ({ context, input }) => {
          const provider = input.provider ?? OPENAI_COMPATIBLE_PROVIDER_ID;
          let apiKey = input.apiKey;
          let headers = input.headers;
          if (!apiKey?.trim() || headers === undefined) {
            try {
              const preferred = await findModelCredential(deps.prisma, context.actor, provider);
              const credentials = await deps.prisma.userModelCredential.findMany({
                where: { userId: context.actor.userId, provider },
                orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
              });
              const candidates = input.credentialId
                ? credentials.filter((credential) => credential.id === input.credentialId)
                : preferred
                  ? [
                      preferred,
                      ...credentials.filter((credential) => credential.id !== preferred.id),
                    ]
                  : credentials;
              const secrets = await deps.prisma.secret.findMany({
                where: {
                  id: { in: candidates.map((credential) => credential.secretId) },
                  userId: context.actor.userId,
                  spaceId: null,
                },
                select: { id: true, ciphertext: true },
              });
              const ciphertexts = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));
              for (const credential of candidates) {
                const ciphertext = ciphertexts.get(credential.secretId);
                if (!ciphertext) continue;
                try {
                  const plaintext = await deps.secrets.load(ciphertext, credential.secretId);
                  const savedKey = storedOpenAiCompatibleProbeKey(input.baseUrl, plaintext);
                  const savedHeaders = storedOpenAiCompatibleProbeHeaders(input.baseUrl, plaintext);
                  if (!savedKey && savedHeaders === undefined) continue;
                  // A saved key and its routing headers are one credential. Explicit
                  // replacements may override either field, but never borrow from another row.
                  if (!apiKey?.trim()) apiKey = savedKey;
                  headers ??= savedHeaders;
                  break;
                } catch {
                  // An unreadable secret must not prevent trying the remaining credentials.
                }
              }
            } catch {
              // An unavailable saved key must not prevent a keyless probe.
            }
          }
          if (provider === ANTSEED_PROVIDER_ID && !apiKey?.trim()) {
            throw new ORPCError("BAD_REQUEST", {
              message: "An AntSeed gateway API key is required.",
            });
          }
          try {
            let capabilities: AntseedModelCapabilities[] = [];
            const models = await probeOpenAiCompatibleModels(
              { ...input, apiKey, headers },
              provider === ANTSEED_PROVIDER_ID ||
                isOllamaCloudBaseUrl(input.baseUrl) ||
                isMycelliosBaseUrl(input.baseUrl)
                ? deps.modelConnectionFetch
                : undefined,
              context.signal,
              {
                allowPrivate: mayUsePrivateEndpoint(deps),
                ...(provider === ANTSEED_PROVIDER_ID && {
                  catalogProbe: true,
                  onAntseedCapabilities: (entries: AntseedModelCapabilities[]) => {
                    capabilities = entries.filter(({ id, ...settings }) => Object.keys(settings).length > 0);
                  },
                }),
              },
            );
            return capabilities.length ? { models, capabilities } : { models };
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Could not list models",
            });
          }
        },
      ),
      probeCatalog: authed.models.probeCatalog.handler(async ({ context, input }) => {
        try {
          const models = await probeCatalogProviderModels(
            { provider: input.provider, apiKey: input.apiKey },
            deps.modelConnectionFetch,
            context.signal,
          );
          return { models };
        } catch (error) {
          throw new ORPCError("BAD_REQUEST", {
            message: error instanceof Error ? error.message : "Could not list models",
          });
        }
      }),
      beginOAuth: authed.models.beginOAuth.handler(async ({ context, input }) => {
        // An older app's sign-in renews the provider's newest connection, bound now so a
        // disconnect of that connection retires it and it never lands on another one.
        const target = await modelConnectionTarget(
          deps,
          context.actor,
          input.provider,
          input.credentialId,
        );
        return deps.oauthLogins.begin({
          userId: context.actor.userId,
          spaceId: context.actor.spaceId,
          provider: input.provider,
          credentialId: target?.id ?? null,
          modelId: input.modelId,
          thinkingLevel: input.thinkingLevel,
          makeDefault: input.makeDefault,
          settingsScope: input.scope,
          label: input.label,
          codePage: input.codePage,
          signal: context.signal,
        });
      }),
      submitOAuthCode: authed.models.submitOAuthCode.handler(async ({ context, input }) => {
        return deps.oauthLogins.submit(input.loginId, context.actor, input.code);
      }),
      completeOAuth: authed.models.completeOAuth.handler(async ({ context, input }) => {
        const result = await deps.oauthLogins.complete(input.loginId, {
          userId: context.actor.userId,
          spaceId: context.actor.spaceId,
        });
        return result.status === "connected" ? { status: "ready" as const } : result;
      }),
      finishOAuth: authed.models.finishOAuth.handler(async ({ context, input }) => {
        throwIfAborted(context.signal);
        const result = await deps.oauthLogins.finish(
          input.loginId,
          context.actor,
          async (login) => {
            const target = await modelConnectionTarget(
              deps,
              context.actor,
              login.provider,
              login.credentialId,
            );
            return persistModelCredential(
              deps,
              context.actor,
              {
                provider: login.provider,
                credentialId: target?.id ?? null,
                plaintext: serializeModelSecret({ kind: "oauth", credential: login.credential }),
                // A second account is told apart by the email it signed in with.
                label:
                  oauthCredentialEmail(login.credential) ??
                  login.label ??
                  listPiCatalog().find((entry) => entry.provider === login.provider)?.providerName,
                modelId: login.modelId,
                thinkingLevel: login.thinkingLevel,
                makeDefault: login.makeDefault,
                scope: login.settingsScope,
                signal: login.signal,
              },
              codexCatalog,
            );
          },
        );
        if (result.status === "pending") {
          throw new ORPCError("CONFLICT", { message: "Sign-in has not finished yet." });
        }
        if (result.status === "error") {
          throw new ORPCError("NOT_FOUND", { message: result.error });
        }
        return result.value;
      }),
      cancelOAuth: authed.models.cancelOAuth.handler(async ({ context, input }) => {
        await deps.oauthLogins.cancel(input.loginId, context.actor);
        return { ok: true as const };
      }),
      setDefault: authed.models.setDefault.handler(async ({ context, input }) => {
        const modelId = usableModelId(input.modelId);
        if (!modelId) throw new ORPCError("BAD_REQUEST", { message: "Choose a model" });
        // An omitted level keeps the one this model already has in the main list: on the
        // chosen connection first, then on another, as writeModelRole does.
        const savedChoices = async (
          client: Pick<
            PrismaClient,
            "spaceModelRoleChoice" | "userModelRoleChoice" | "spaceSettingOverride"
          >,
        ) => {
          const main = await appliedModelRole(client, context.actor, "main");
          const key = backupChoiceKey({ provider: input.provider, modelId });
          return [...(main.primary ? [main.primary] : []), ...main.backups].filter(
            (choice) => backupChoiceKey(choice) === key,
          );
        };
        const loadModelState = async (
          client: Pick<PrismaClient, "userModelPreference" | "userModelCredential">,
        ) => {
          const [preferences, credentials] = await Promise.all([
            client.userModelPreference.findMany({
              where: {
                userId: context.actor.userId,
                credential: { provider: modelCredentialProviderFilter(input.provider) },
              },
              include: { credential: true },
            }),
            client.userModelCredential.findMany({
              where: {
                userId: context.actor.userId,
                provider: modelCredentialProviderFilter(input.provider),
              },
            }),
          ]);
          return {
            preferences,
            candidates: defaultModelCredentialCandidates({
              provider: input.provider,
              modelId: input.modelId,
              preferences,
              credentials,
            }),
          };
        };
        await withSerializableRetry(async () => {
          const preparedState = await loadModelState(deps.prisma);
          const preparedAuth = new Map(
            await Promise.all(
              preparedState.candidates.map(
                async (candidate) =>
                  [
                    candidate.secretId,
                    await prepareStoredModelAuth(
                      deps.prisma,
                      deps.secrets,
                      context.actor.userId,
                      candidate.secretId,
                      input.provider,
                      input.modelId,
                      codexCatalog,
                      {
                        onExpiredToken: () =>
                          refreshExpiredCredential(
                            context.actor,
                            candidate.secretId,
                            input.provider,
                          ),
                      },
                    ),
                  ] as const,
              ),
            ),
          );
          const needsThinking =
            input.thinkingLevel === undefined
              ? (await savedChoices(deps.prisma)).some((choice) => Boolean(choice.thinkingLevel))
              : Boolean(input.thinkingLevel);
          const compatible = input.provider === OPENAI_COMPATIBLE_PROVIDER_ID;
          // Compatible defaults always load the secret so the transaction rechecks it.
          const thinking =
            needsThinking || compatible
              ? await prepareAllowedThinkingLevels(
                  deps,
                  context.actor,
                  input.provider,
                  input.modelId,
                )
              : { allowed: undefined, secret: undefined };
          if (compatible) {
            await assertCompatibleDefaultChange(deps, context.actor, modelId, thinking);
          }
          return deps.prisma.$transaction(
            async (tx) => {
              const { preferences, candidates } = await loadModelState(tx);
              if (candidates.length === 0) {
                throw new ORPCError("NOT_FOUND", {
                  message: `No model credential is connected for ${input.provider}.`,
                });
              }
              if (thinking.secret) {
                const current = await tx.secret.findFirst({
                  where: { id: thinking.secret.id, userId: context.actor.userId, spaceId: null },
                  select: { ciphertext: true },
                });
                if (current?.ciphertext !== thinking.secret.ciphertext) {
                  throw new ORPCError("CONFLICT", { message: "Model credentials changed; retry." });
                }
              }
              const savedModelId = new Map(
                preferences.map((preference) => [preference.credential.id, preference.modelId]),
              );
              const readyIds: string[] = [];
              let authFailure: string | undefined;
              let sawReadable = false;
              for (const candidate of candidates) {
                const prepared = preparedAuth.get(candidate.secretId);
                const current = await tx.secret.findFirst({
                  where: { id: candidate.secretId, userId: context.actor.userId, spaceId: null },
                  select: { id: true, ciphertext: true },
                });
                if (!prepared || (current?.ciphertext ?? null) !== prepared.ref) {
                  throw new ORPCError("CONFLICT", { message: "Model credentials changed; retry." });
                }
                const auth = prepared.auth;
                if (auth.status === "unreadable") continue;
                sawReadable = true;
                if (auth.status === "rejected") {
                  authFailure ??= auth.message;
                  continue;
                }
                // The enabled-list check and execution must use the same connection.
                if (compatible && thinking.secret && candidate.secretId !== thinking.secret.id)
                  continue;
                readyIds.push(candidate.id);
              }
              const chosenId = selectDefaultCredentialId({
                provider: input.provider,
                modelId: input.modelId,
                orderedIds: candidates.map((candidate) => candidate.id),
                readyIds,
                savedModelId: (credentialId) => savedModelId.get(credentialId),
              });
              const fallbackId = !sawReadable ? candidates[0]?.id : undefined;
              const credentialId = chosenId ?? fallbackId;
              if (!credentialId) {
                throw new ORPCError("BAD_REQUEST", {
                  message: authFailure ?? UNAVAILABLE_MODEL_FOR_AUTH_MESSAGE,
                });
              }
              const saved = input.thinkingLevel === undefined ? await savedChoices(tx) : [];
              let thinkingLevel: string | null =
                input.thinkingLevel === undefined
                  ? ((saved.find((choice) => choice.credentialId === credentialId) ?? saved[0])
                      ?.thinkingLevel ?? null)
                  : input.thinkingLevel;
              if (thinkingLevel) {
                if (!needsThinking) {
                  throw new ORPCError("CONFLICT", { message: "Model preferences changed; retry." });
                }
                thinkingLevel = clampCatalogThinkingLevel(thinkingLevel, thinking.allowed);
              }
              await writeModelRole(tx, await modelRoleTarget(tx, context.actor), "main", {
                primary: {
                  provider: input.provider,
                  modelId,
                  thinkingLevel: thinkingLevel as ThinkingLevel | null,
                  credentialId,
                },
              });
              // Older apps edit one model per connection here, so it becomes the connection's own.
              await saveModelPreference(tx, context.actor, credentialId, modelId, thinkingLevel);
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          );
        }).catch((error: unknown) => {
          if (error instanceof SecretStoreUnavailableError)
            throw new ORPCError("SERVICE_UNAVAILABLE", { cause: error });
          throw error;
        });
        return { ok: true as const };
      }),
      rename: authed.models.rename.handler(async ({ context, input }) => {
        const builtin = await ownedMycellios(context.actor);
        if (builtin?.credential.id === input.credentialId)
          throw new ORPCError("FORBIDDEN", { message: "Mycellios is included with your account and cannot be renamed." });
        const renamed = await deps.prisma.userModelCredential.updateMany({
          where: { id: input.credentialId, userId: context.actor.userId },
          data: { label: input.label },
        });
        if (renamed.count === 0)
          throw new ORPCError("NOT_FOUND", { message: "Connection not found" });
        return { ok: true as const };
      }),
      disconnect: authed.models.disconnect.handler(async ({ context, input }) => {
        const builtin = canonicalPiProviderId(input.provider) === OPENAI_COMPATIBLE_PROVIDER_ID
          ? await ownedMycellios(context.actor) : null;
        if (builtin && input.credentialId === builtin.credential.id)
          throw new ORPCError("FORBIDDEN", { message: "Mycellios is included with your account and cannot be removed." });
        // Retire pending sign-ins in every space first — the credentials are
        // account-wide, so a finishing OAuth session anywhere could otherwise
        // re-persist a credential the delete below just removed. Removing one
        // connection leaves sign-ins that add another account running.
        await deps.oauthLogins.cancelProvider({
          userId: context.actor.userId,
          provider: input.provider,
          credentialId: input.credentialId,
        });
        await withSerializableRetry(() =>
          deps.prisma.$transaction(
            async (tx) => {
              const provider = modelCredentialProviderFilter(input.provider);
              const connections = await tx.userModelCredential.findMany({
                where: { userId: context.actor.userId, provider },
              });
              // Older apps disconnect every connection of the provider.
              const removable = connections.filter((row) => row.id !== builtin?.credential.id);
              const existing = input.credentialId
                ? removable.filter((row) => row.id === input.credentialId)
                : removable;
              if (input.credentialId && existing.length === 0) return;
              const ids = existing.map((row) => row.id);
              const lastConnection = existing.length === connections.length;
              const roleRows = {
                userId: context.actor.userId,
                provider,
                OR: [
                  { credentialId: { in: ids } },
                  // Rows that name no connection ran on the provider's last one.
                  ...(lastConnection ? [{ credentialId: null }] : []),
                ],
              };
              // Its models leave every purpose in the account's models and every Space's,
              // like the connection itself; the tenant scope would otherwise limit the
              // Space deletes to the active Space.
              await tx.userModelRoleChoice.deleteMany({ where: roleRows });
              await runAsSystemInTransaction(
                tx,
                "disconnect a model connection from every Space",
                async () => {
                  await tx.spaceModelRoleChoice.deleteMany({ where: roleRows });
                },
              );
              if (existing.length === 0) return;
              // Credentials belong to the account, not the space — disconnecting
              // removes them everywhere, matching voice.disconnect. Their own models
              // go with them.
              await tx.userModelCredential.deleteMany({
                where: { userId: context.actor.userId, id: { in: ids } },
              });
              for (const row of existing) {
                await deleteUnreferencedCredentialSecret(tx, {
                  credentialKind: "model",
                  credentialId: row.id,
                  secretId: row.secretId,
                });
              }
            },
            { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
          ),
        );
        (deps.providerCatalog ?? providerCatalogCache).invalidate(
          canonicalPiProviderId(input.provider),
        );
        return { ok: true as const };
      }),
    },
  };
}
