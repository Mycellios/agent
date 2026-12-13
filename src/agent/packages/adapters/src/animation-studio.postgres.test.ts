import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageBlock, OPENAI_COMPATIBLE_PROVIDER_ID, productBrand } from "@mycellios/contracts";
import {
  asSystem, createDb, createThreadEvents, LocalKeyProvider, provisionMessagingIdentity, runAsSystem, runAsTenant,
} from "@mycellios/db";
import { MarkdownMemoryStore } from "@mycellios/memory";
import { CapturingNotificationProvider, LocalArtifactStore } from "./artifacts.js";
import { builtinAgentTools } from "./builtin-tools.js";
import { createConnectorStack } from "./composio-connector.js";
import { createRunExecutor } from "./executor.js";
import { LocalAgentHomeStore } from "./home.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";
import { SpaceMemoryProviderResolver } from "./memory-provider-factory.js";
import { PiAgentRuntime } from "./pi-runtime.js";
import { EncryptedSecretStore } from "./secrets.js";
import { InMemoryJobQueue } from "./wakeup.js";

const url = process.env.DATABASE_URL;
const postgres = process.env.VERIFY_DATABASE === "1" && url ? describe.sequential : describe.skip;

// Use the real executor and encrypted answers. Replace only model decisions and the
// external provider, and forbid outbound traffic even when a developer has API keys.
postgres("Video Studio approvals in a private chat", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("keeps the local card, the price request and the actual purchase separate across resumes", async () => {
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", undefined);
    vi.stubEnv("MYCELLIOS_ANIMATION_ENGINE_DIR", undefined);
    // A configured shared provider must not take precedence over the owner.
    vi.stubEnv("MEDIA_GENERATION_PROVIDER", "fake");
    vi.stubEnv("MYCELLIOS_MEDIA_STUDIO_ENABLED", "true");
    vi.stubEnv("PI_DEFAULT_PROVIDER", "openrouter");
    vi.stubEnv("PI_DEFAULT_MODEL", "qwen/qwen3-30b-a3b-instruct-2507");
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    const root = await mkdtemp(join(tmpdir(), "video-studio-"));
    const key = randomBytes(32);
    const db = createDb(url!, { encryptContent: true, keyProvider: new LocalKeyProvider([{ id: "fixture", key }]) });
    const { prisma } = db;
    const system = asSystem(prisma);
    const events = createThreadEvents(prisma);
    const jobs = new InMemoryJobQueue();
    const token = randomBytes(32).toString("hex");
    const renderer = vi.fn(async () => ({ failure: "unavailable" }));
    const pc = await startHostComputerServer({ root, token, hostname: "127.0.0.1", renderAnimation: renderer });
    pc.setEnabled(true);
    const origin = "http://127.0.0.1:" + pc.port;
    const address = "studio-" + randomUUID() + "@mycellios.test";
    const calls: string[] = [];
    const purchases: unknown[] = [];
    const network = globalThis.fetch;
    const id = "mycellios/media/vid";
    const price = 40_000;
    const apiKey = randomUUID();
    const remote = vi.fn<typeof fetch>(async (input, init) => {
      const dest = new URL(input instanceof Request ? input.url : input);
      if (dest.origin === origin) return network(input, init);
      const path = dest.pathname.split("/").pop()!;
      calls.push(path);
      if (dest.origin !== new URL(productBrand.apiBaseUrl).origin ||
          new Headers(init?.headers).get("authorization") !== "Bearer " + apiKey)
        throw new Error("Only the fixture owner's managed account is allowed");
      switch (path) {
        case "models": return Response.json({ data: [
          { id, name: "Video", modality: "video", durations: [4, 8], maximumCreditsMicrounits: price },
        ] });
        case "economy": return Response.json({
          object: "economic_account", asset: "MYC_MICROCREDITS",
          balanceMicrounits: 100_000, lifetimeMicrounits: 100_000, settledJobs: 0,
        });
        case "quote": return Response.json({ maximumMicrounits: price, token: "test.quote", expiresAt: Date.now() + 60_000 });
        case "execute":
          purchases.push({ ...JSON.parse(String(init?.body)), key: new Headers(init?.headers).get("idempotency-key") });
          return Response.json({ status: "not_submitted", code: "insufficient_contribution_credits" });
        default: throw new Error("Unexpected external request");
      }
    });
    vi.stubGlobal("fetch", remote);
    const secretStore = new EncryptedSecretStore(key.toString("hex"));
    const connector = createConnectorStack(undefined).connector;
    const runtime = new PiAgentRuntime();
    let modelCalls = 0;
    const results: unknown[] = [];
    runtime.run = async function* (request) {
      modelCalls++;
      // The model attempts to replace the approved input and supply its own ceiling.
      results.push(await request.executeTool!("generate_video", {
        prompt: "unreviewed", mediaApproval: { model: id, duration: 8, maximumMicrounits: 999_999 },
      }, randomUUID()));
      yield { type: "done", text: "Finished." };
    };
    let owner: { userId: string; spaceId: string } | undefined;
    try {
      const { userId, spaceId, threadId, botId } = await runAsSystem("studio fixture", () =>
        provisionMessagingIdentity(prisma, { provider: "email", address }, { signupsEnabled: undefined, signupAllowlist: undefined }));
      owner = { userId, spaceId };
      const identity = { userId, spaceId, threadId, botId };
      const secret = await secretStore.put(JSON.stringify({ kind: "openai_compatible", apiKey, baseUrl: productBrand.apiBaseUrl }),
        { ...identity, operationId: "fixture", traceId: "fixture", signal: AbortSignal.timeout(15_000) });
      await system.secret.create({ data: { userId, kind: "model", id: secret.id, ciphertext: secret.ciphertext } });
      await system.userModelCredential.create({ data: { userId, label: "Test", provider: OPENAI_COMPATIBLE_PROVIDER_ID, secretId: secret.id } });
      const bot = await system.bot.findUniqueOrThrow({ where: { id: botId } });
      await system.computer.update({ where: { id: bot.computerId! }, data: {
        kind: "desktop", scope: "dedicated", providerRef: "host:" + botId,
      } });
      await system.bot.update({ where: { id: botId }, data: {
        agentEngine: "pi", notifyOnFinish: false,
        disabledBuiltinTools: builtinAgentTools.map(t => t.name).filter(name => !["offer_app", "render_animation", "generate_video"].includes(name)),
      } });
      await system.desktopExecutionPreference.upsert({
        where: { spaceId_userId: owner }, create: { ...owner, enabled: true }, update: { enabled: true },
      });
      const executor = createRunExecutor({
        prisma, events, runtime, sandbox: new HostComputerSandbox(origin, token),
        home: new LocalAgentHomeStore(join(root, "homes")), memory: new MarkdownMemoryStore(prisma),
        memoryProviders: new SpaceMemoryProviderResolver(prisma, secretStore),
        connector, connectors: connector, secretStore, secrets: [], jobs, dataDir: root,
        artifacts: new LocalArtifactStore(join(root, "artifacts")), notifications: new CapturingNotificationProvider(),
        deploymentModelConfigured: true, deploymentModelKey: "test-only",
      });
      const topic = "A lunar eclipse";
      const prompt = "/video " + topic;
      const sent = await runAsTenant(identity, () => events.sendUserMessage({
        ...identity, blocks: [{ kind: "text", text: prompt }], prompt, clientNonce: randomUUID(), trigger: "user",
      }));
      const runId = sent.runId!;
      const resume = () => runAsSystem("studio worker", () => executor.continueRun(runId, randomUUID()));
      async function card() {
        const messages = await system.message.findMany({ where: { runId, role: "bot" }, orderBy: { seq: "desc" } });
        for (const message of messages) {
          for (const block of MessageBlock.array().parse(message.blocks)) {
            if (block.kind === "ask" && block.status === "pending") return { ...block, messageId: message.id };
          }
        }
        throw new Error("Expected an unanswered card");
      }
      const answer = (messageId: string, value: object) => runAsTenant(identity, () => events.answerRunInput({
        threadId, runId, spaceId, messageId, answeredByUserId: userId, answer: JSON.stringify(value),
      }));
      await resume();
      const launch = await card();
      expect(launch.appLaunch).toMatchObject({ engine: "local-animation", creditVideo: true, suggestions: { topic } });
      expect(modelCalls).toBe(0);
      expect(calls).toEqual(["models"]);
      const values = { topic, style: "Noir", seconds: 30, format: "9:16", voice: "Grave", music: false, subtitles: true, finish: true };
      expect(await answer(launch.messageId, { appLaunch: { values, requestVideoQuote: true, maximumMicrounits: 0 } })).toBe(true);
      await resume();
      const priced = await card();
      expect(modelCalls).toBe(0);
      const approvedPrompt = topic + "\nVisual style: Noir";
      expect(priced.media).toMatchObject({ kind: "video", prompt: approvedPrompt, model: id, duration: 4, quote: { maximumMicrounits: price } });
      expect(calls).not.toContain("execute");
      const decision = { media: { model: id, duration: 4, maximumMicrounits: price } };
      expect(await answer(priced.messageId, { media: { ...decision.media, duration: 29 } })).toBe(false);
      expect(await answer(priced.messageId, decision)).toBe(true);
      expect(await answer(priced.messageId, decision)).toBe(false);
      await resume();
      expect(purchases).toEqual([{
        request: { model: id, kind: "video", prompt: approvedPrompt, duration: 4 },
        quoteToken: "test.quote", key: expect.stringMatching(/^mico-media-/),
      }]);
      expect(JSON.stringify(results.at(-1))).toMatch(/credit/i);
      expect(renderer).not.toHaveBeenCalled();
    } finally {
      await pc.close();
      await jobs.close();
      if (owner) {
        await system.messagingIdentity.deleteMany({ where: { address } });
        await system.organization.deleteMany({ where: { id: owner.spaceId } });
        await system.user.deleteMany({ where: { id: owner.userId } });
      }
      await prisma.$disconnect();
      await db.pool.end();
      await rm(root, { recursive: true, force: true });
    }
  }, 45_000);
});
