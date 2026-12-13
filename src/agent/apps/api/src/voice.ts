import { renderNetworkTranscription } from "./mycellios-network-transcription.js";
import type { LiveTranscriptionConfig, RealtimeCallsConfig } from "./env.js";
import { ORPCError } from "@orpc/server";
import type { AdapterContext, SecretStore } from "@mycellios/adapter-kit";
import { VoiceAccountError } from "@mycellios/adapter-kit";
import {
  createVoiceProvider,
  isFishSpeechModelId,
  isVoiceProviderId,
  listVoiceCatalog,
  MAX_SPEAK_CHARS,
  MAX_TRANSCRIBE_BYTES,
  NoVoiceConfigured,
  OPENAI_COMPATIBLE_VOICE_PROVIDER_ID,
  openAiCompatibleVoiceServer,
  serializeOpenAiCompatibleVoiceSecret,
  voiceCatalogEntry,
} from "@mycellios/adapters";
import type {
  Actor,
  SettingsScope,
  VoiceAccountErrorCode,
  VoiceCredential,
  VoiceStatus,
} from "@mycellios/contracts";
import { isNetworkVoiceErrorCode, productBrand, SettingsScopeSchema } from "@mycellios/contracts";
import { isVocabularyEcho, toUtterances, transcriptionVocabulary } from "@mycellios/core";
import {
  deleteUnreferencedCredentialSecret,
  findDefaultVoiceCredential,
  findVoiceCredential,
  findVoicePreference,
  IsolationError,
  lockSpaceSettings,
  newestVoiceCredentialOrder,
  Prisma,
  type PrismaClient,
  runAsSystemInTransaction,
  runAsTenant,
  saveVoicePreference,
  selectVoicePreference,
  voicePreferenceTarget,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { Context, Hono } from "hono";
import { readBoundedBody } from "./http-body.js";
import { renderNetworkSpeech } from "./mycellios-network-speech.js";
import { ownedMycelliosConnection } from "./mycellios-owned-connection.js";
import { withSerializableRetry } from "./serializable-retry.js";

export interface VoiceDeps {
  prisma: PrismaClient;
  secrets: SecretStore;
  /** The instance flag (`MCP_ALLOW_PRIVATE_ENDPOINT`). */
  env?: {
    mcpAllowPrivateEndpoint?: boolean;
    mycelliosNetworkSpeechIdentityIds?: string[];
    mycelliosZonosSpeechUserId?: string;
    mycelliosAntseedSpeechUserId?: string;
    mycelliosNetworkTranscriptionIdentityIds?: string[];
    realtimeCalls?: RealtimeCallsConfig;
    liveTranscription?: LiveTranscriptionConfig;
  };
}

/** A self-hosted speech server on a private address is limited like model endpoints. */
async function voiceMayUsePrivateEndpoint(deps: VoiceDeps, _actor: Actor, provider: string) {
  return (
    provider === OPENAI_COMPATIBLE_VOICE_PROVIDER_ID && deps.env?.mcpAllowPrivateEndpoint === true
  );
}

/** The voice adapter for a credential, with the actor's private-endpoint decision. */
export async function voiceProviderFor(deps: VoiceDeps, actor: Actor, provider: string) {
  return createVoiceProvider(provider, {
    allowPrivateEndpoint: await voiceMayUsePrivateEndpoint(deps, actor, provider),
  });
}

export { listVoiceCatalog };

const SPEAK_TIMEOUT_MS = 60_000;
export const MAX_SPEAK_REQUEST_BYTES = 16 * 1024;
export const MAX_TRANSCRIBE_REQUEST_BYTES = 4 * Math.ceil(MAX_TRANSCRIBE_BYTES / 3) + 1024;

export function voiceContext(actor: Actor, signal?: AbortSignal): AdapterContext {
  return {
    operationId: "voice",
    traceId: "voice",
    spaceId: actor.spaceId,
    userId: actor.userId,
    signal: signal ?? new AbortController().signal,
  };
}

export function catalogEntry(provider: string) {
  return voiceCatalogEntry(provider);
}

export function toVoiceStatus(cred: { provider: string; voiceId: string } | null): VoiceStatus {
  const entry = cred ? catalogEntry(cred.provider) : undefined;
  return {
    configured: Boolean(cred),
    ready: Boolean(cred?.voiceId),
    transcribe: Boolean(entry?.transcribe && cred),
    provider: cred?.provider ?? null,
    voiceId: cred?.voiceId ?? "",
  };
}

export function toVoiceCredential(row: {
  id: string;
  provider: string;
  isDefault: boolean;
  voiceId: string;
  speechModel?: string | null;
  server?: { endpoint: string; ttsModel: string; sttModel: string };
}): VoiceCredential {
  return {
    id: row.id,
    provider: row.provider,
    hasKey: true,
    isDefault: row.isDefault,
    voiceId: row.voiceId,
    speechModel: row.speechModel ?? "",
    transcribe: Boolean(catalogEntry(row.provider)?.transcribe),
    endpoint: row.server?.endpoint ?? "",
    ttsModel: row.server?.ttsModel ?? "",
    sttModel: row.server?.sttModel ?? "",
  };
}

/**
 * A self-hosted connection's address and model ids, read from its secret. Undefined for
 * hosted providers and for a secret that cannot be read, which still lists the connection.
 */
export async function voiceCredentialServer(
  deps: VoiceDeps,
  actor: Actor,
  row: { provider: string; secretId: string },
) {
  if (row.provider !== OPENAI_COMPATIBLE_VOICE_PROVIDER_ID) return undefined;
  try {
    const secret = await deps.prisma.secret.findFirst({
      where: { id: row.secretId, userId: actor.userId, spaceId: null },
    });
    if (!secret) return undefined;
    return openAiCompatibleVoiceServer(await deps.secrets.load(secret.ciphertext, secret.id));
  } catch {
    // Reconnecting replaces an unreadable secret.
    return undefined;
  }
}

/**
 * Another server or speech model has its own voices, so saved voice choices cannot carry
 * over. Only self-hosted connections can change either while keeping the credential.
 */
export function voiceChoicesChanged(previousPlaintext: string | undefined, plaintext: string) {
  const previous = previousPlaintext ? openAiCompatibleVoiceServer(previousPlaintext) : undefined;
  if (!previous) return false;
  const next = openAiCompatibleVoiceServer(plaintext);
  return previous.endpoint !== next?.endpoint || previous.ttsModel !== next?.ttsModel;
}

/**
 * The secret to store. Hosted providers keep the bare key; a self-hosted server stores
 * its base URL, optional key, and model ids, validated like model connections.
 */
export function voiceCredentialPlaintext(input: {
  provider: string;
  plaintext: string;
  baseUrl?: string;
  ttsModel?: string;
  sttModel?: string;
  /** The stored secret for this provider; blank fields keep its key and models. */
  previousPlaintext?: string;
  allowPrivateEndpoint?: boolean;
}): string {
  if (input.provider !== OPENAI_COMPATIBLE_VOICE_PROVIDER_ID) {
    if (input.plaintext.trim().length < 8) {
      throw new ORPCError("BAD_REQUEST", { message: "Enter an API key." });
    }
    return input.plaintext;
  }
  try {
    return serializeOpenAiCompatibleVoiceSecret(
      {
        baseUrl: input.baseUrl ?? "",
        apiKey: input.plaintext,
        ttsModel: input.ttsModel,
        sttModel: input.sttModel,
      },
      input.previousPlaintext,
      { allowPrivate: input.allowPrivateEndpoint },
    );
  } catch (error) {
    throw new ORPCError("BAD_REQUEST", {
      message: error instanceof Error ? error.message : "That server URL is not valid.",
    });
  }
}

const FISH_AUDIO_PROVIDER = "fish-audio";

/** Empty clears the Fish override. Anything else must be a header-safe model id. */
export function fishSpeechModelValue(speechModel: string): string | null {
  const trimmed = speechModel.trim();
  if (!trimmed) return null;
  if (!isFishSpeechModelId(trimmed)) {
    throw new ORPCError("BAD_REQUEST", { message: "That speech model id is not valid." });
  }
  return trimmed;
}

export async function loadDefaultVoiceCredential(
  deps: VoiceDeps,
  actor: Actor,
  scope?: SettingsScope,
) {
  return loadVoiceCredential(deps, actor, undefined, scope);
}

export async function loadVoiceCredential(
  deps: VoiceDeps,
  actor: Actor,
  provider?: string,
  scope?: SettingsScope,
) {
  const cred = provider
    ? await findVoiceCredential(deps.prisma, actor, provider, scope)
    : await findDefaultVoiceCredential(deps.prisma, actor, scope);
  if (!cred) return null;
  const secret = await deps.prisma.secret.findFirst({
    where: { id: cred.secretId, userId: actor.userId, spaceId: null },
  });
  if (!secret) return null;
  return { cred, apiKey: await deps.secrets.load(secret.ciphertext, secret.id) };
}

export async function resolveVoiceTarget(
  deps: VoiceDeps,
  actor: Actor,
  input: { botId?: string; voiceId?: string; scope?: SettingsScope },
) {
  let botVoiceId: string | null = null;
  if (input.botId) {
    const bot = await deps.prisma.bot.findFirst({
      where: { id: input.botId, spaceId: actor.spaceId, userId: actor.userId },
      select: { voiceId: true },
    });
    if (!bot) throw new IsolationError();
    botVoiceId = bot.voiceId;
  }
  const loaded = await loadDefaultVoiceCredential(deps, actor, input.scope);
  if (!loaded) throw new NoVoiceConfigured("key");
  const voiceId = input.voiceId || botVoiceId || loaded.cred.voiceId;
  if (!voiceId) throw new NoVoiceConfigured("voice");
  return { ...loaded, voiceId };
}

export async function persistVoiceCredential(
  deps: VoiceDeps,
  actor: Actor,
  input: {
    provider: string;
    plaintext: string;
    voiceId?: string;
    speechModel?: string;
    baseUrl?: string;
    ttsModel?: string;
    sttModel?: string;
    /** Which copy the connection becomes the default voice in; omitted is what applies. */
    scope?: SettingsScope;
    signal?: AbortSignal;
  },
): Promise<VoiceCredential> {
  if (!isVoiceProviderId(input.provider)) {
    throw new ORPCError("BAD_REQUEST", { message: "Unknown voice provider." });
  }
  const previous =
    input.provider === OPENAI_COMPATIBLE_VOICE_PROVIDER_ID
      ? // An unreadable old secret only means nothing is inherited; the form must be complete.
        await loadVoiceCredential(deps, actor, input.provider).catch(() => null)
      : null;
  const allowPrivateEndpoint = await voiceMayUsePrivateEndpoint(deps, actor, input.provider);
  const plaintext = voiceCredentialPlaintext({
    ...input,
    previousPlaintext: previous?.apiKey,
    allowPrivateEndpoint,
  });
  const server =
    input.provider === OPENAI_COMPATIBLE_VOICE_PROVIDER_ID
      ? openAiCompatibleVoiceServer(plaintext)
      : undefined;
  const choicesChanged = voiceChoicesChanged(previous?.apiKey, plaintext);
  const requestedSpeechModel =
    input.provider === FISH_AUDIO_PROVIDER && input.speechModel !== undefined
      ? fishSpeechModelValue(input.speechModel)
      : undefined;
  const provider = createVoiceProvider(input.provider, { allowPrivateEndpoint });
  const verified = await provider.verify(plaintext, voiceContext(actor, input.signal));
  if (!verified.ok) {
    throw new ORPCError("BAD_REQUEST", { message: verified.message ?? "That key was rejected." });
  }
  let voiceId = choicesChanged ? "" : (input.voiceId?.trim() ?? "");
  let validVoiceIds: string[] = [];
  if (!voiceId) {
    const voices = await provider.listVoices(plaintext, voiceContext(actor, input.signal));
    voiceId = voices[0]?.id ?? "";
    validVoiceIds = voices.map((voice) => voice.id);
  }
  const stored = await deps.secrets.put(plaintext, voiceContext(actor, input.signal));
  const cred = await withSerializableRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        const existing = await tx.userVoiceCredential.findFirst({
          where: { userId: actor.userId, provider: input.provider },
          orderBy: newestVoiceCredentialOrder,
        });
        const secret = await tx.secret.create({
          data: {
            id: stored.id,
            userId: actor.userId,
            spaceId: null,
            kind: "voice",
            ciphertext: stored.ciphertext,
          },
        });
        const credential = !existing
          ? await tx.userVoiceCredential.create({
              data: {
                userId: actor.userId,
                provider: input.provider,
                secretId: secret.id,
              },
            })
          : await tx.userVoiceCredential.update({
              where: { id: existing.id },
              data: { secretId: secret.id },
            });
        await lockSpaceSettings(tx, actor);
        const target = await voicePreferenceTarget(tx, actor, input.scope);
        const previousPreference = existing
          ? await findVoicePreference(tx, target, existing.id)
          : null;
        const selectedVoiceId =
          voiceId || (choicesChanged ? "" : previousPreference?.voiceId) || "";
        const speechModel =
          requestedSpeechModel !== undefined
            ? requestedSpeechModel
            : previousPreference?.speechModel;
        await selectVoicePreference(tx, target, credential.id, selectedVoiceId, speechModel);
        if (existing && choicesChanged) {
          // The credential is account-wide but the account and each Space that overrides
          // voice keep their own voice. Move every other copy whose voice the new server
          // or model lacks onto the new default.
          const stale = {
            userId: actor.userId,
            credentialId: existing.id,
            voiceId: { notIn: validVoiceIds },
          };
          if (target.scope === "space") {
            await tx.userVoicePreference.updateMany({
              where: stale,
              data: { voiceId: selectedVoiceId },
            });
          }
          await runAsSystemInTransaction(
            tx,
            "move a voice connection's other Spaces onto its new server",
            () =>
              tx.spaceVoicePreference.updateMany({
                where: {
                  ...stale,
                  spaceMember: { settingOverrides: { some: { setting: "voice" } } },
                  ...(target.scope === "space" ? { spaceId: { not: actor.spaceId } } : {}),
                },
                data: { voiceId: selectedVoiceId },
              }),
          );
        }
        if (existing) {
          await deleteUnreferencedCredentialSecret(tx, {
            credentialKind: "voice",
            credentialId: existing.id,
            secretId: existing.secretId,
          });
        }
        return {
          ...credential,
          isDefault: true,
          voiceId: selectedVoiceId,
          speechModel: speechModel ?? "",
          server,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
  return toVoiceCredential(cred);
}

export async function disconnectVoiceCredential(
  deps: VoiceDeps,
  actor: Actor,
  input: { provider: string },
): Promise<{ ok: true }> {
  const provider = input.provider.trim();
  if (!provider) {
    throw new ORPCError("BAD_REQUEST", { message: "Unknown voice provider." });
  }
  await withSerializableRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        const existing = await tx.userVoiceCredential.findMany({
          where: { userId: actor.userId, provider },
        });
        if (existing.length === 0) return;
        const ids = existing.map((row) => row.id);
        const removed = { userId: actor.userId, credentialId: { in: ids } };
        await tx.userVoicePreference.deleteMany({ where: removed });
        await tx.spaceVoicePreference.deleteMany({ where: removed });
        await tx.userVoiceCredential.deleteMany({
          where: { userId: actor.userId, id: { in: ids } },
        });
        for (const row of existing) {
          await deleteUnreferencedCredentialSecret(tx, {
            credentialKind: "voice",
            credentialId: row.id,
            secretId: row.secretId,
          });
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
  return { ok: true as const };
}

export async function updateVoiceSpeechModel(
  deps: VoiceDeps,
  actor: Actor,
  input: { provider: string; speechModel: string; scope?: SettingsScope },
): Promise<VoiceCredential> {
  if (input.provider !== FISH_AUDIO_PROVIDER) {
    throw new ORPCError("BAD_REQUEST", { message: "Speech model applies to Fish Audio." });
  }
  const speechModel = fishSpeechModelValue(input.speechModel);
  return withSerializableRetry(() =>
    deps.prisma.$transaction(
      async (tx) => {
        const found = await tx.userVoiceCredential.findFirst({
          where: { userId: actor.userId, provider: input.provider },
          orderBy: newestVoiceCredentialOrder,
        });
        if (!found) {
          throw new ORPCError("BAD_REQUEST", { message: "Connect a voice provider first." });
        }
        await lockSpaceSettings(tx, actor);
        const target = await voicePreferenceTarget(tx, actor, input.scope);
        const preference = await findVoicePreference(tx, target, found.id);
        // Remember the model without taking the default. Another provider may already be
        // selected, and a new row still has no voice.
        if (!preference && speechModel === null) {
          return toVoiceCredential({ ...found, isDefault: false, voiceId: "", speechModel: "" });
        }
        const saved = await saveVoicePreference(tx, target, found.id, { speechModel });
        return toVoiceCredential({
          ...found,
          isDefault: saved.isDefault,
          voiceId: saved.voiceId,
          speechModel: saved.speechModel,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
}

export async function prepareVoice(
  deps: VoiceDeps,
  actor: Actor,
  input: { text: string; voiceId?: string; botId?: string; scope?: SettingsScope },
) {
  try {
    await resolveVoiceTarget(deps, actor, input);
  } catch (error) {
    if (error instanceof NoVoiceConfigured) {
      return { ready: false, utterances: [] as string[] };
    }
    throw error;
  }
  return { ready: true, utterances: toUtterances(input.text) };
}

export async function synthesizeVoice(
  deps: VoiceDeps,
  actor: Actor,
  input: {
    text: string;
    voiceId?: string;
    botId?: string;
    scope?: SettingsScope;
    signal?: AbortSignal;
    networkLanguage?: "en" | "es";
    networkProvider?: "antseed";
  },
) {
  if (input.networkLanguage) {
    if (!input.botId || !(await deps.prisma.bot.findFirst({
      where: { id: input.botId, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
      select: { id: true },
    }))) throw new IsolationError();
    let token: string | undefined;
    try {
      token = (await ownedMycelliosConnection(deps, actor.userId))?.saved.apiKey;
    } catch {
      throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Your Mycellios connection could not be read.", data: { voiceCode: "NETWORK_VOICE_CONNECTION_UNAVAILABLE" } });
    }
    if (!token) {
      throw new ORPCError("CONFLICT", { message: "Connect your Mycellios account in Models to use network voice.", data: { voiceCode: "NETWORK_VOICE_NOT_CONNECTED" } });
    }
    const antseedSelected = input.networkProvider === "antseed";
    return renderNetworkSpeech(token, { text: input.text, language: input.networkLanguage, signal: input.signal,
      workerIdentityIds: antseedSelected ? undefined : deps.env?.mycelliosNetworkSpeechIdentityIds,
      preferZonos: !antseedSelected && deps.env?.mycelliosZonosSpeechUserId === actor.userId,
      managedKokoro: antseedSelected || deps.env?.mycelliosAntseedSpeechUserId === actor.userId });
  }
  const target = await resolveVoiceTarget(deps, actor, input);
  const text = input.text.trim();
  if (!text) throw new ORPCError("BAD_REQUEST", { message: "Nothing to speak." });
  if (text.length > MAX_SPEAK_CHARS) {
    throw new ORPCError("BAD_REQUEST", { message: "That utterance is too long to speak." });
  }
  const provider = await voiceProviderFor(deps, actor, target.cred.provider);
  return provider.synthesize(
    {
      text,
      voiceId: target.voiceId,
      apiKey: target.apiKey,
      model: target.cred.speechModel || undefined,
      signal: input.signal,
    },
    voiceContext(actor, input.signal),
  );
}

/**
 * The checks transcribeVoice makes before it sends audio, without audio: dictation runs
 * them when recording starts, so a missing provider or connection is reported before the
 * person speaks. Credentials are not used, so nothing is billed.
 */
export async function checkTranscription(
  deps: VoiceDeps,
  actor: Actor,
  input: { networkAccountId?: string; botId?: string },
) {
  if (input.networkAccountId !== undefined) {
    if (input.networkAccountId !== actor.userId || !input.botId || !(await deps.prisma.bot.findFirst({
      where: { id: input.botId, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null }, select: { id: true },
    }))) throw new IsolationError();
    let token: string | undefined;
    try { token = (await ownedMycelliosConnection(deps, actor.userId))?.saved.apiKey; }
    catch { throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Your Mycellios connection could not be read." }); }
    if (!token) throw new ORPCError("CONFLICT", { message: "Connect your Mycellios account in Models to use network dictation." });
    return;
  }
  const loaded = await loadDefaultVoiceCredential(deps, actor);
  if (!loaded) throw new NoVoiceConfigured("key");
  const provider = await voiceProviderFor(deps, actor, loaded.cred.provider);
  if (!provider.transcribe) {
    throw new ORPCError("BAD_REQUEST", {
      message: "This voice provider does not transcribe audio. Use on-device dictation instead.",
    });
  }
}

export async function transcribeVoice(
  deps: VoiceDeps,
  actor: Actor,
  input: { audio: Uint8Array; mimeType: string; language?: string; signal?: AbortSignal; networkAccountId?: string; botId?: string },
) {
  if (input.networkAccountId !== undefined) {
    if (input.networkAccountId !== actor.userId || !input.botId || !(await deps.prisma.bot.findFirst({
      where: { id: input.botId, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null }, select: { id: true },
    }))) throw new IsolationError();
    if (input.mimeType !== "audio/wav") throw new ORPCError("BAD_REQUEST", { message: "Network dictation requires PCM WAV." });
    let token: string | undefined;
    try { token = (await ownedMycelliosConnection(deps, actor.userId))?.saved.apiKey; }
    catch { throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Your Mycellios connection could not be read." }); }
    if (!token) throw new ORPCError("CONFLICT", { message: "Connect your Mycellios account in Models to use network dictation." });
    return renderNetworkTranscription(token, { audio: input.audio, language: input.language, signal: input.signal,
      workerIdentityIds: deps.env?.mycelliosNetworkTranscriptionIdentityIds });
  }
  const loaded = await loadDefaultVoiceCredential(deps, actor);
  if (!loaded) throw new NoVoiceConfigured("key");
  const provider = await voiceProviderFor(deps, actor, loaded.cred.provider);
  if (!provider.transcribe) {
    throw new ORPCError("BAD_REQUEST", {
      message: "This voice provider does not transcribe audio. Use on-device dictation instead.",
    });
  }
  if (input.audio.byteLength === 0 || input.audio.byteLength > MAX_TRANSCRIBE_BYTES) {
    throw new ORPCError("BAD_REQUEST", { message: "That recording is empty or too large." });
  }
  const vocabulary = await transcriptionHints(deps, actor, input.botId);
  const result = await provider.transcribe(
    {
      audio: input.audio,
      mimeType: input.mimeType || "audio/webm",
      language: input.language,
      apiKey: loaded.apiKey,
      ...(vocabulary.length ? { vocabulary } : {}),
      signal: input.signal,
    },
    voiceContext(actor, input.signal),
  );
  // A model that heard nothing clear can hand back its own hints: that is not the person.
  return isVocabularyEcho(result.text, vocabulary) ? { text: "" } : result;
}

/**
 * Names the person is likely to say: the Mico being dictated to first, then their other Micos
 * in this Space and the product name. Only the caller's own Micos; a failed read hints nothing.
 */
export async function transcriptionHints(deps: VoiceDeps, actor: Actor, botId?: string): Promise<string[]> {
  try {
    const bots = await deps.prisma.bot.findMany({
      where: { userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
      select: { id: true, name: true },
      orderBy: { updatedAt: "desc" },
      take: 40,
    });
    const first = bots.filter((bot) => bot.id === botId);
    const rest = bots.filter((bot) => bot.id !== botId);
    const names = [...first, ...rest].map((bot) => bot.name);
    return transcriptionVocabulary([...names, productBrand.shortName, productBrand.companionName]);
  } catch {
    return [];
  }
}

export function mountVoiceHttpRoutes(
  app: Hono,
  deps: VoiceDeps,
  authenticate: (c: Context) => Promise<Actor | null>,
) {
  app.post("/api/voice/speak", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const raw = await readBoundedBody(c.req.raw, MAX_SPEAK_REQUEST_BYTES);
    if (raw === null) return c.json({ error: "Request body is too large." }, 413);
    const body = parseVoiceRequestBody(raw);
    try {
      const language = body.networkLanguage;
      const networkProvider = body.networkProvider;
      if (language !== undefined && language !== "en" && language !== "es") {
        throw new ORPCError("BAD_REQUEST", { message: "Network voice supports Spanish and English." });
      }
      if (networkProvider !== undefined && (networkProvider !== "antseed" || language === undefined)) {
        throw new ORPCError("BAD_REQUEST", { message: "Choose a supported network voice provider." });
      }
      if (language && c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        return c.json({ error: "Network voice requires a JSON request." }, 415);
      }
      const clip = await runAsTenant(actor, () =>
        synthesizeVoice(deps, actor, {
          text: String((body as { text?: unknown }).text ?? ""),
          voiceId: optionalString((body as { voiceId?: unknown }).voiceId),
          botId: optionalString((body as { botId?: unknown }).botId),
          scope: SettingsScopeSchema.safeParse((body as { scope?: unknown }).scope).data,
          networkLanguage: language,
          networkProvider,
          signal: AbortSignal.any(
            [c.req.raw.signal, AbortSignal.timeout(SPEAK_TIMEOUT_MS)].filter(
              Boolean,
            ) as AbortSignal[],
          ),
        }),
      );
      // Copy into a fresh ArrayBuffer-backed view: DOM-lib BodyInit rejects
      // Uint8Array<ArrayBufferLike> since TS 5.7.
      return new Response(new Uint8Array(clip.bytes), {
        headers: {
          "content-type": clip.mimeType,
          "cache-control": "no-store",
        },
      });
    } catch (error) {
      return voiceHttpError(c, error);
    }
  });

  app.post("/api/voice/transcribe/check", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const raw = await readBoundedBody(c.req.raw, 4 * 1024);
    if (raw === null) return c.json({ error: "Request body is too large." }, 413);
    const body = parseVoiceRequestBody(raw);
    try {
      await runAsTenant(actor, () => checkTranscription(deps, actor, {
        networkAccountId: optionalString(body.networkAccountId),
        botId: optionalString(body.botId),
      }));
      return c.json({ ok: true });
    } catch (error) {
      return voiceHttpError(c, error);
    }
  });

  app.post("/api/voice/transcribe", async (c) => {
    const actor = await authenticate(c);
    if (!actor) return c.json({ error: "Unauthorized" }, 401);
    const raw = await readBoundedBody(c.req.raw, MAX_TRANSCRIBE_REQUEST_BYTES);
    if (raw === null) return c.json({ error: "Request body is too large." }, 413);
    const body = parseVoiceRequestBody(raw);
    if (body.networkAccountId !== undefined && (typeof body.networkAccountId !== "string" || !body.networkAccountId.trim())) return c.json({ error: "Invalid network dictation account." }, 400);
    if (body.networkAccountId !== undefined && c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") return c.json({ error: "Network dictation requires JSON." }, 415);
    const audioBase64 = String((body as { audioBase64?: unknown }).audioBase64 ?? "");
    const language = optionalString((body as { language?: unknown }).language);
    try {
      const audio = decodeAudioBase64(audioBase64);
      const result = await runAsTenant(actor, () =>
        transcribeVoice(deps, actor, {
          audio,
          mimeType: String((body as { mimeType?: unknown }).mimeType ?? "audio/webm"),
          networkAccountId: optionalString(body.networkAccountId),
          botId: optionalString(body.botId),
          language,
          signal: c.req.raw.signal,
        }),
      );
      return c.json({ text: result.text });
    } catch (error) {
      return voiceHttpError(c, error);
    }
  });
}

function parseVoiceRequestBody(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function decodeAudioBase64(value: string): Uint8Array {
  if (!value.trim()) throw new ORPCError("BAD_REQUEST", { message: "Recording is empty." });
  try {
    return new Uint8Array(Buffer.from(value, "base64"));
  } catch {
    throw new ORPCError("BAD_REQUEST", { message: "Recording is not valid audio." });
  }
}

/** Spent credit is 402; a rejected key is 403, never 401, which clients read as a lost session. */
export function voiceAccountErrorStatus(code: VoiceAccountErrorCode) {
  return code === "VOICE_OUT_OF_CREDIT" ? 402 : 403;
}

export function voiceHttpError(c: Context, error: unknown) {
  if (error instanceof IsolationError) {
    return c.json({ error: "Resource not found" }, 404);
  }
  if (error instanceof NoVoiceConfigured) {
    return c.json({ error: error.message }, 409);
  }
  if (error instanceof ORPCError) {
    const code = String(error.code ?? "BAD_REQUEST");
    const status =
      code === "UNAUTHORIZED" ? 401 :
      code === "FORBIDDEN" ? 403 :
      code === "NOT_FOUND" ? 404 :
      code === "CONFLICT" ? 409 :
      code === "PAYMENT_REQUIRED" ? 402 :
      code === "BAD_GATEWAY" ? 502 :
      code === "SERVICE_UNAVAILABLE" ? 503 : 400;
    const voiceCode = error.data && typeof error.data === "object" && "voiceCode" in error.data ? error.data.voiceCode : undefined;
    const httpStatus = code === "TOO_MANY_REQUESTS" ? 429 : code === "GATEWAY_TIMEOUT" ? 504 : status;
    return c.json({ error: error.message, ...(isNetworkVoiceErrorCode(voiceCode) ? { code: voiceCode } : {}) }, httpStatus);
  }
  if (error instanceof VoiceAccountError) {
    getLogger().warn("voice provider account rejected the request", {
      route: c.req.path,
      reason: error.code,
    });
    return c.json({ error: error.message, code: error.code }, voiceAccountErrorStatus(error.code));
  }
  const message = error instanceof Error ? error.message : "Voice request failed.";
  // Message only: request bodies, keys and audio never reach the log.
  getLogger().warn("voice request failed", { route: c.req.path, reason: message });
  return c.json({ error: message }, 502);
}
