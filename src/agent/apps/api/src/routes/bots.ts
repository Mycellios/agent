import { responseLanguageInstruction } from "../response-language.js";
import { initialComputerAssignmentFilter } from "../initial-computer-assignment.js";
import { adoptLocalEngines } from "../local-engine-adoption.js";
import { copyBeforeComputerSwitch } from "../computer-switch.js";
import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { runContinueJob, runJobKey } from "@mycellios/adapter-kit";
import type { getBotSecretMetadata } from "@mycellios/adapters";
import {
  archiveBot,
  BotBrowserBusyError,
  resetBotBrowser,
  cancelComputerRunWork,
  checkpointAndRecordComputerWorkspace,
  discoverNativeEngines,
  nativeHostAccess,
  forgetBotSecret,
  hasActiveComputerControl,
  isMissingPcWorkspaceError,
  listBotSecretMetadata,
  normalizeSecretDestination,
  pageUrlOrigin,
  screenLeaseIdForRun,
  storeBotSecret,
  toComputerRef,
  validateBotModelChange,
} from "@mycellios/adapters";
import type { Actor, Bot, BotSecretMetadata, CreateBotInput } from "@mycellios/contracts";
import { BotSecretAuth, isAcpAgentEngine, StoredNativeCodexConfigSchema, storeNativeCodexConfig } from "@mycellios/contracts";
import { ACTIVE_RUN_STATUSES, agentEngineForProviderSelection, displayName, SidebarFolderError } from "@mycellios/core";
import { Prisma } from "@mycellios/db";
import { isXAgentSpawnKey } from "../../../../../contracts/browser-x.js";
import {
  BotSectionNameConflictError,
  botProfileLabelsChanged,
  ComputerLimitError,
  commitBotUpdate,
  computerKindForMode,
  GroupFolderLimitError,
  InstructionConflictError,
  IsolationError,
  parseComputerMode,
  recordComputerRunEnd,
  restoreBotUnderComputerQuota,
  SpaceDeletionInProgressError,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { AgentImportServices } from "../agent-import.js";
import {
  agentImportInfo,
  agentImportSetupState,
  createImportedBot,
  previewAgentImport,
  undoAgentImport,
} from "../agent-import.js";
import { deleteAgentSecret, listAgentSecrets, putAgentSecret } from "../agent-secrets.js";
import type { RouterDeps } from "../router.js";
import { loadMessagePage } from "../thread-message-pages.js";
import type { RouterContext } from "./context.js";
import { codingEnginesForComputer, computerContext, localEngineForNewMico, modelSetup, THREAD_MESSAGE_PAGE_SIZE } from "./shared.js";

/** Surface a Space deletion race as a retryable conflict instead of a generic failure. */
function mapSpaceLifecycleError(error: unknown): unknown {
  if (error instanceof SpaceDeletionInProgressError) {
    return new ORPCError("CONFLICT", { message: error.message });
  }
  if (error instanceof ComputerLimitError) {
    return new ORPCError("BAD_REQUEST", { message: error.message });
  }
  return error;
}

const BOT_SECRET_INPUT_ERRORS = [
  "Invalid credential destination",
  "Invalid credential length",
  "Credential cannot be used with this authentication method",
  "Remove the existing credential before changing its destination",
  "Credential limit reached",
];

/** A credential the user typed that cannot be stored, as a bad request. Never echoes the value. */
export function mapBotSecretInputError(error: unknown): unknown {
  if (
    error instanceof Error &&
    BOT_SECRET_INPUT_ERRORS.some((prefix) => error.message.startsWith(prefix))
  ) {
    return new ORPCError("BAD_REQUEST", { message: error.message });
  }
  return error;
}

/** Map credential validation failures to a bad request without echoing the submitted value. */
function mapBotSecretStoreError(error: unknown): unknown {
  if (error instanceof ORPCError) return error;
  const mapped = mapBotSecretInputError(error);
  if (mapped !== error) return mapped;
  // Login decoding failures: a JSON parse message can quote the submitted value, so never forward it.
  if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")) {
    return new ORPCError("BAD_REQUEST", {
      message: "A website login needs a username and password",
    });
  }
  return error;
}

function botSecretScope(actor: Actor, botId: string) {
  return { userId: actor.userId, spaceId: actor.spaceId, botId };
}

function botSecretMetadataDto(row: {
  name: string;
  origin: string;
  auth: unknown;
  createdAt: Date;
  updatedAt: Date;
}): BotSecretMetadata {
  // Unreadable or no-longer-storable destinations become auth:null so the owner UI stays remove-only.
  const parsed = BotSecretAuth.safeParse(row.auth);
  let auth: BotSecretMetadata["auth"] = null;
  if (parsed.success) {
    try {
      normalizeSecretDestination({ name: row.name, origin: row.origin, auth: parsed.data });
      auth = parsed.data;
    } catch {
      auth = null;
    }
  }
  return {
    name: row.name,
    origin: row.origin,
    auth,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The welcome turn's hidden prompt. The reply is one question card that says who the Mico is
 * and offers three first tasks for its role, so a new chat never starts empty. It names only
 * the tools this bot still has.
 */
export function botIntroPrompt(input: {
  responseLocale?: string;
  userName: string;
  spaceName: string | null;
  disabledBuiltinTools: readonly string[];
  /** The teammate that created this Mico, when another Mico made it. */
  createdBy?: string | null;
}): string {
  const canAsk = !input.disabledBuiltinTools.includes("ask_user");
  const canUpdate = !input.disabledBuiltinTools.includes("update_bot");
  const tasks =
    "three short first tasks that fit your role, each written the way they would ask for it, with a one-line description";
  const context = [
    input.createdBy
      ? `Your teammate ${input.createdBy} just created you${input.userName ? ` for ${input.userName}` : ""}.`
      : `You were just created${input.userName ? ` by ${input.userName}` : ""}.`,
    input.spaceName ? `Their team space is called "${input.spaceName}".` : undefined,
    "The user does not see this message. Your profile is your role.",
  ];
  return [
    responseLanguageInstruction(input.responseLocale) ??
      "Write in the language of your profile; if it has none, write in English.",
    context.filter(Boolean).join(" "),
    // Text streamed before ask_user is not kept once the run pauses, so the welcome
    // goes in the question itself.
    canAsk
      ? [
          "Welcome them with one ask_user call, made right away with no text before it: the question is the welcome.",
          "- question: one or two warm sentences that greet them by first name, say who you are and how you can help, then ask briefly where to start. No feature lists or setup questions.",
          `- options: ${tasks}. Single choice; they can also type their own answer.`,
          "If your profile does not say what you are for yet, ask what they want you for instead, with three short example roles as the options.",
        ].join("\n")
      : `Welcome them in one or two warm sentences that say who you are, suggest ${tasks}, and ask where to start.`,
    "When they answer, do what they chose or wrote. If they skip it, reply with one short, friendly sentence saying they can message you whenever they are ready, without mentioning the question.",
    canUpdate
      ? "If your profile had no role and their answer gives you one, use update_bot to set your title to a short role and your description to one line. Keep your name and look."
      : undefined,
    "Before they answer, do not call other tools, start work or mention these instructions.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Queue one hidden-prompt turn (like a routine or skill test run) that welcomes the user with a
 * question. The executor limits the "created" trigger to that question and the bot's own profile
 * (see executor.ts), and answering resumes the run as the user's turn. A Mico gets at most one,
 * and none after any earlier run, conversation message or import, so a used or imported Mico
 * stays as it is.
 */
export async function enqueueBotIntroRun(deps: RouterDeps, actor: Actor, bot: Bot, responseLocale?: string): Promise<boolean> {
  const threadId = bot.threadId;
  if (!threadId) return false;
  // The X Mico's template never asks questions: it waits for the first post the extension sends.
  if (isXAgentSpawnKey(bot.spawnKey)) return false;
  // Scripted is the deterministic test/eval runtime, not a real deployment: an
  // extra automatic run there competes with whatever response a test or eval
  // harness queued next, for a bot it doesn't otherwise get to opt out of.
  if (deps.env.agentRuntime === "scripted") return false;
  const hasNativeEngine = bot.agentEngine && bot.agentEngine !== "pi";
  if (!hasNativeEngine && !(bot.modelProvider && bot.modelId) && (await modelSetup(deps, actor)).needsModel) return false;
  const [user, space, parent] = await Promise.all([
    deps.prisma.user.findUnique({ where: { id: actor.userId }, select: { name: true } }),
    deps.prisma.space.findUnique({
      where: { id: actor.spaceId },
      select: { name: true, isDefault: true },
    }),
    bot.parentBotId
      ? deps.prisma.bot.findFirst({
          where: { id: bot.parentBotId, spaceId: actor.spaceId, userId: actor.userId },
          select: { name: true },
        })
      : null,
  ]);
  const prompt = botIntroPrompt({
    responseLocale,
    userName: displayName(user?.name, ""),
    spaceName: space && !space.isDefault ? space.name.trim() || null : null,
    disabledBuiltinTools: bot.disabledBuiltinTools ?? [],
    createdBy: parent?.name.trim() || null,
  });
  const run = await deps.prisma.$transaction(async (tx) => {
    // An idempotent create (spawnKey) returns the bot it already made; it gets one intro.
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${threadId} FOR UPDATE`;
    if (await tx.run.findFirst({ where: { botId: bot.id }, select: { id: true } })) return null;
    // A chat someone already used, or one already asking, keeps its history as it is.
    if (await tx.message.findFirst({
      where: { threadId, role: { in: ["user", "bot"] } },
      select: { id: true },
    })) return null;
    // An imported agent starts inert, also when an import races a first-Mico create for its key.
    if (await tx.agentImport.findFirst({ where: { botId: bot.id }, select: { id: true } })) return null;
    const task = await tx.task.create({
      data: {
        spaceId: actor.spaceId,
        botId: bot.id,
        threadId,
        userId: actor.userId,
        prompt,
        status: "queued",
      },
    });
    return tx.run.create({
      data: {
        spaceId: actor.spaceId,
        botId: bot.id,
        threadId,
        taskId: task.id,
        userId: actor.userId,
        status: "queued",
        trigger: "created",
      },
      select: { id: true },
    });
  });
  if (!run) return false;
  await deps.jobs.enqueue(runContinueJob(run.id));
  return true;
}

async function requireNativeEngine(deps: RouterDeps, actor: Actor, engine: string) {
  if (!(await nativeHostAccess(deps.dataDir, actor))) {
    // The turn can also execute on a connected desktop host, which brings its own
    // engines. Accept the choice there; the host still refuses an engine it lacks.
    if (engine !== "pi" && deps.desktopAgentAvailable?.(actor)) return;
    throw new ORPCError("FORBIDDEN");
  }
  const engines = await discoverNativeEngines(deps.dataDir);
  if (!engines.some((candidate) => candidate.id === engine && candidate.available)) {
    if (deps.desktopAgentAvailable?.(actor)) return;
    throw new ORPCError("BAD_REQUEST", {
      message: engine === "opencode"
        ? "Install OpenCode on the computer running this server."
        : "Install and sign in to this agent on the server computer first.",
    });
  }
}

export function botsRoutes(ctx: RouterContext) {
  const { deps, repos, botModelValidation, removeBot, agentImportServices, groupRepos, authed } =
    ctx;
  async function createMico(context: { actor: Actor; requestHeaders?: Headers }, input: CreateBotInput, intro: boolean) {
    const { model, ...profile } = input;
    if (profile.agentEngine) {
      if (model) throw new ORPCError("BAD_REQUEST", { message: "Choose a model or an installed agent." });
      await requireNativeEngine(deps, context.actor, profile.agentEngine);
    } else {
      profile.agentEngine = undefined;
    }
    if (model) {
      const result = await validateBotModelChange(botModelValidation(context.actor), {
        userId: context.actor.userId,
        spaceId: context.actor.spaceId,
        provider: model.provider,
        model: model.modelId,
        thinkingLevel: model.thinkingLevel,
      });
      if (!result.ok) throw new ORPCError("BAD_REQUEST", { message: result.error });
    }
    let bot: Bot;
    try {
      bot = await repos.createBot(context.actor, {
        ...profile,
        modelProvider: model?.provider,
        modelId: model?.modelId,
        thinkingLevel: model?.thinkingLevel,
      });
    } catch (error) {
      throw mapSpaceLifecycleError(error);
    }
    // A new This PC Mico with no chosen model or engine starts on a CLI already signed in on that
    // PC. The general model stays its server fallback. Idempotent creates keep what they made.
    if (!profile.agentEngine && !model && !profile.spawnKey && bot.computerMode === "dedicated" &&
        deps.desktopAgentAvailable?.(context.actor)) {
      const engine = await localEngineForNewMico(deps, context.actor, bot.id).catch(() => undefined);
      if (engine) {
        const updated = await deps.prisma.bot.updateMany({
          where: { id: bot.id, userId: context.actor.userId, spaceId: context.actor.spaceId, agentEngine: bot.agentEngine ?? "pi" },
          data: { agentEngine: engine },
        });
        if (updated.count === 1) bot = { ...bot, agentEngine: engine };
      }
    }
    if (intro) {
      await enqueueBotIntroRun(deps, context.actor, bot, context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined).catch((error) => {
        getLogger().error("bot intro run enqueue", error);
      });
    }
    return bot;
  }
  return {
    bots: {
      list: authed.bots.list.handler(async ({ context }) => repos.listBots(context.actor)),
      listArchived: authed.bots.listArchived.handler(async ({ context }) =>
        repos.listBots(context.actor, { archived: true }),
      ),
      get: authed.bots.get.handler(async ({ context, input }) => {
        const found = (await repos.listBots(context.actor)).find((bot) => bot.id === input.botId);
        if (!found) throw new IsolationError();
        return found;
      }),
      create: authed.bots.create.handler(({ context, input }) => createMico(context, input, true)),
      createProfile: authed.bots.createProfile.handler(({ context, input }) => {
        const { expectedUserId, ...profile } = input;
        if (expectedUserId !== context.actor.userId) throw new ORPCError("FORBIDDEN");
        return createMico(context, profile, false);
      }),
      welcome: authed.bots.welcome.handler(async ({ context, input }) => {
        const bot = (await repos.listBots(context.actor)).find((candidate) => candidate.id === input.botId);
        if (!bot) throw new IsolationError();
        const locale = context.requestHeaders?.get("x-mycellios-ui-locale") ?? undefined;
        return { queued: await enqueueBotIntroRun(deps, context.actor, bot, locale) };
      }),
      adoptLocalEngine: authed.bots.adoptLocalEngine.handler(async ({ context }) => {
        // Only a connected Desktop can confirm a CLI sign-in; without one nothing moves.
        if (!deps.desktopAgentAvailable?.(context.actor)) return { adopted: [] };
        return {
          adopted: await adoptLocalEngines(deps.prisma, context.actor,
            (botId) => localEngineForNewMico(deps, context.actor, botId, context.signal)),
        };
      }),
      importPreview: authed.bots.importPreview.handler(async ({ context, input }) =>
        previewAgentImport(agentImportServices as AgentImportServices, context.actor, input),
      ),
      importCreate: authed.bots.importCreate.handler(async ({ context, input }) => {
        let bot: Bot;
        try {
          bot = await createImportedBot(agentImportServices, context.actor, input, context.signal);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        // An imported bot starts inert: no intro run, paused routines, unapproved servers.
        return bot;
      }),
      importInfo: authed.bots.importInfo.handler(async ({ context, input }) =>
        agentImportInfo(agentImportServices as AgentImportServices, context.actor, input.botId),
      ),
      importSetupState: authed.bots.importSetupState.handler(async ({ context, input }) =>
        agentImportSetupState(agentImportServices as AgentImportServices, context.actor, input),
      ),
      importUndo: authed.bots.importUndo.handler(async ({ context, input }) =>
        undoAgentImport(agentImportServices as AgentImportServices, context.actor, input),
      ),
      duplicate: authed.bots.duplicate.handler(async ({ context, input }) => {
        const source = await repos.getBot(context.actor, input.botId);
        const duplicate = await repos
          .createBot(context.actor, {
            name: duplicateBotName(source.name),
            title: source.title,
            description: source.description,
            instructions: source.instructions,
            agentEngine: source.agentEngine,
            notifyOnFinish: source.notifyOnFinish,
            busyMessageMode: source.busyMessageMode,
            color: source.color,
            computerMode: source.computer ? parseComputerMode(source.computer.scope) : "isolated",
            modelProvider: source.modelProvider,
            modelId: source.modelId,
            thinkingLevel: source.thinkingLevel,
            disabledBuiltinTools: source.disabledBuiltinTools,
          })
          .catch((error: unknown) => {
            throw mapSpaceLifecycleError(error);
          });
        const assignments = await deps.prisma.botMcpServer.findMany({
          where: {
            botId: source.id,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        if (assignments.length) {
          await deps.prisma.botMcpServer.createMany({
            data: assignments.map((assignment) => ({
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              botId: duplicate.id,
              serverId: assignment.serverId,
              allowAllTools: assignment.allowAllTools,
              allowedTools: assignment.allowedTools as Prisma.InputJsonValue,
            })),
          });
        }
        return duplicate;
      }),
      reorder: authed.bots.reorder.handler(async ({ context, input }) => {
        await repos.reorderBots(context.actor, input.botIds);
        return { ok: true as const };
      }),
      update: authed.bots.update.handler(async ({ context, input }) => {
        const existing = await repos.getBot(context.actor, input.botId);
        if (input.sectionId) {
          const section = await deps.prisma.botSection.findFirst({
            where: {
              id: input.sectionId,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
            select: { id: true },
          });
          if (!section) throw new IsolationError();
        }
        const selectedEngine = agentEngineForProviderSelection(input);
        const configEngine = selectedEngine ?? existing.agentEngine;
        const acpEngine = isAcpAgentEngine(configEngine);
        if (input.nativeConfig && configEngine !== "codex" && configEngine !== "claude" && configEngine !== "opencode" && !acpEngine) {
          throw new ORPCError("BAD_REQUEST", { message: "Model preferences require Codex, Claude Code, OpenCode or an ACP CLI." });
        }
        // An ACP CLI (Gemini CLI, Cursor, Kimi Code) takes only a model its session listed; it checks the id itself.
        if (input.nativeConfig && acpEngine && (input.nativeConfig.thinkingLevel || input.nativeConfig.fastMode ||
          input.nativeConfig.userSettings || (input.nativeConfig.modelId && /\s/.test(input.nativeConfig.modelId)))) {
          throw new ORPCError("BAD_REQUEST", { message: "This CLI takes only a model from its own list." });
        }
        // OpenCode takes only a model, named as its catalog lists it (provider/model).
        if (input.nativeConfig && configEngine === "opencode" && (input.nativeConfig.thinkingLevel ||
          input.nativeConfig.fastMode || input.nativeConfig.userSettings ||
          (input.nativeConfig.modelId && !/^[^/\s]+\/\S+$/.test(input.nativeConfig.modelId)))) {
          throw new ORPCError("BAD_REQUEST", { message: "OpenCode takes only a model named provider/model." });
        }
        if (input.nativeConfig?.fastMode && configEngine !== "codex") {
          throw new ORPCError("BAD_REQUEST", { message: "Fast mode requires Codex." });
        }
        if (input.nativeConfig?.thinkingLevel === "persistent" && configEngine !== "codex") {
          throw new ORPCError("BAD_REQUEST", { message: "Persistent effort requires Codex." });
        }
        const modelChange = await validateBotModelChange(botModelValidation(context.actor), {
          userId: context.actor.userId,
          spaceId: context.actor.spaceId,
          provider:
            input.modelProvider !== undefined ? input.modelProvider : existing.modelProvider,
          model: input.modelId !== undefined ? input.modelId : existing.modelId,
          thinkingLevel: input.thinkingLevel,
          current: { provider: existing.modelProvider, model: existing.modelId },
        });
        if (!modelChange.ok) throw new ORPCError("BAD_REQUEST", { message: modelChange.error });
        if (input.agentEngine && input.agentEngine !== "pi") {
          if (input.agentEngine === "acp" || input.agentEngine === existing.agentEngine) {
            await requireNativeEngine(deps, context.actor, input.agentEngine);
          } else {
            const available = await codingEnginesForComputer(deps, context.actor, existing, context.signal);
            if (!available.engines.includes(input.agentEngine))
              throw new ORPCError("BAD_REQUEST", { message: "This coding engine is unavailable on the selected computer." });
            if ((available.signedOut as string[]).includes(input.agentEngine))
              throw new ORPCError("BAD_REQUEST", { message: "Sign in to this coding engine on the selected computer first." });
          }
        }
        const thinkingLevel = input.thinkingLevel;
        const clearPersistent = input.nativeConfig === undefined && selectedEngine && selectedEngine !== "codex" &&
          StoredNativeCodexConfigSchema.safeParse(existing.nativeConfig).data?.thinkingLevel === "persistent";
        if (!existing.thread) throw new IsolationError();
        await commitBotUpdate({
          prisma: deps.prisma,
          notify: (threadId, seq) => deps.events.notify(threadId, seq),
          spaceId: context.actor.spaceId,
          threadId: existing.thread.id,
          botId: input.botId,
          emitBotUpdated: botProfileLabelsChanged(input) || input.busyMessageMode !== undefined,
          expectedInstructions: input.expectedInstructions,
          data: {
            name: input.name,
            title: input.title,
            description: input.description,
            instructions: input.instructions,
            selfUpdateInstructions: input.selfUpdateInstructions,
            agentEngine: selectedEngine,
            ...(input.nativeConfig !== undefined || clearPersistent
              ? { nativeConfig: storeNativeCodexConfig(input.nativeConfig) ?? Prisma.JsonNull } : {}),
            notifyOnFinish: input.notifyOnFinish,
            ...(input.busyMessageMode !== undefined ? { busyMessageMode: input.busyMessageMode } : {}),
            color: input.color,
            pinned: input.pinned,
            memoryScope: input.memoryScope,
            sectionId: input.sectionId,
            voiceId: input.voiceId,
            autoSpeak: input.autoSpeak,
            ...(input.modelProvider !== undefined
              ? { modelProvider: input.modelProvider, modelId: input.modelId ?? null }
              : {}),
            ...(input.thinkingLevel !== undefined ? { thinkingLevel } : {}),
            ...(input.teamChatAmbientEnabled !== undefined
              ? { teamChatAmbientEnabled: input.teamChatAmbientEnabled }
              : {}),
            ...(input.teamChatRules !== undefined ? { teamChatRules: input.teamChatRules } : {}),
            ...(input.crossSpaceCommunication !== undefined
              ? { crossSpaceCommunication: input.crossSpaceCommunication }
              : {}),
            ...(input.fleetManagement !== undefined
              ? { fleetManagement: input.fleetManagement }
              : {}),
            ...(input.disabledBuiltinTools !== undefined
              ? { disabledBuiltinTools: input.disabledBuiltinTools }
              : {}),
          },
        }).catch((error) => {
          if (!(error instanceof InstructionConflictError)) throw error;
          throw new ORPCError("CONFLICT", { message: error.message });
        });
        const bots = await repos.listBots(context.actor);
        const bot = bots.find((b) => b.id === input.botId);
        if (!bot) throw new IsolationError();
        return bot;
      }),
      restoreInstructions: authed.bots.restoreInstructions.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread) throw new IsolationError();
        try {
          await commitBotUpdate({
            prisma: deps.prisma,
            notify: (threadId, seq) => deps.events.notify(threadId, seq),
            spaceId: context.actor.spaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            data: {},
            emitBotUpdated: true,
            expectedInstructions: input.expectedInstructions,
            instructionRestore: { versionId: input.versionId, undo: input.undo },
          });
        } catch (error) {
          if (!(error instanceof InstructionConflictError)) throw error;
          throw new ORPCError("CONFLICT", { message: error.message });
        }
        return (await repos.listBots(context.actor)).find((bot) => bot.id === input.botId)!;
      }),
      setComputer: authed.bots.setComputer.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.computer) throw new IsolationError();
        const currentMode = parseComputerMode(bot.computer.scope);
        const isolatedKind = deps.sandbox.describe().id;
        let targetKind = computerKindForMode(input.mode, isolatedKind);
        // A relay can supply This PC even when the server has no isolated computer.
        // Only an owned, connected Desktop probe may upgrade that assignment.
        if (input.mode === "dedicated" && (isolatedKind === "docker" || isolatedKind === "none")) {
          const probe = computerContext(context.actor, bot.id, "computer.verify");
          const provisionKind = await (deps.sandbox.provisionKind
            ? deps.sandbox.provisionKind(probe).catch(() => undefined)
            : Promise.resolve(undefined));
          if (provisionKind === "desktop") {
            targetKind = "desktop";
          } else if (isolatedKind === "docker" || bot.computer.kind === "desktop") {
            throw new ORPCError("BAD_REQUEST", {
              message:
                "This PC is not connected. Open Mycellios Desktop on that computer, allow local access, then try again.",
            });
          }
        }
        if (
          currentMode === input.mode &&
          !(input.mode === "dedicated" && targetKind === "desktop" && bot.computer.kind !== "desktop")
        ) {
          try {
            return await repos.setBotComputer(context.actor, bot.id, input.mode, targetKind);
          } catch (error) {
            throw mapSpaceLifecycleError(error);
          }
        }
        const claimed = await deps.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM computers WHERE id = ${bot.computerId} FOR UPDATE`;
          return tx.bot.updateMany({
            where: { id: bot.id, computerSwitching: false, computer: { maintenanceId: null } },
            data: { computerSwitching: true },
          });
        });
        if (claimed.count !== 1) throw new ORPCError("CONFLICT");
        try {
          const active = await deps.prisma.run.findFirst({
            where: { botId: bot.id, status: { in: [...ACTIVE_RUN_STATUSES] }, ...initialComputerAssignmentFilter(bot.computer, input.mode) },
            select: { id: true },
          });
          if (active) {
            throw new ORPCError("BAD_REQUEST", { message: "Stop the bot first" });
          }
          if (bot.computer.controlBotId === bot.id && hasActiveComputerControl(bot.computer)) {
            throw new ORPCError("BAD_REQUEST", { message: "Release the computer first" });
          }
          if (bot.computer.scope !== "team" && bot.computer.providerRef) {
            const ctx = computerContext(context.actor, bot.id, "computer.switch");
            const ref = toComputerRef(bot.computer);
            if (bot.computer.state === "running") {
              const computer = bot.computer;
              await copyBeforeComputerSwitch(computer.kind, async () => {
                try {
                  await checkpointAndRecordComputerWorkspace(deps, computer, ref, ctx);
                } catch (error) {
                  // The PC that answered has no folder for this Mico (another PC made it, or it
                  // was removed): there is nothing to save, so keep the last saved copy and switch.
                  if (ref.kind !== "desktop" || !isMissingPcWorkspaceError(error)) throw error;
                  getLogger().warn("computer.switch.pc_workspace_missing", {
                    "computer.id": computer.id,
                  });
                }
                await deps.sandbox.stop(ref, ctx);
              });
            }
            await deps.prisma.computerExecutionLease.deleteMany({
              where: { computerId: bot.computer.id, botId: bot.id },
            });
            await deps.prisma.computer.update({
              where: { id: bot.computer.id },
              data: {
                state: "stopped",
                controlHolder: "none",
                controlLeaseId: null,
                controlLeaseExpiresAt: null,
                controlBotId: null,
                controlRunId: null,
                executionRunId: null,
                executionBotId: null,
                executionLeaseExpiresAt: null,
              },
            });
            await recordComputerRunEnd(deps.prisma, bot.computer, "stopped");
          }
          return await repos.setBotComputer(context.actor, bot.id, input.mode, targetKind);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        } finally {
          await deps.prisma.bot.updateMany({
            where: { id: bot.id },
            data: { computerSwitching: false },
          });
        }
      }),
      archive: authed.bots.archive.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        await archiveBot(
          {
            prisma: deps.prisma,
            sandbox: deps.sandbox,
            home: deps.home,
            jobs: deps.jobs,
            artifacts: deps.artifacts,
            dataDir: deps.dataDir,
          },
          bot,
          computerContext(context.actor, bot.id, "archive"),
        );
        return { ok: true as const };
      }),
      resetBrowser: authed.bots.resetBrowser.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        try {
          const result = await resetBotBrowser(
            { prisma: deps.prisma, sandbox: deps.sandbox, home: deps.home, dataDir: deps.dataDir },
            bot,
            computerContext(context.actor, bot.id, "reset-browser"),
          );
          return { ok: true as const, computerOff: result.computerOff };
        } catch (error) {
          if (error instanceof BotBrowserBusyError) throw new ORPCError("CONFLICT", { message: error.message });
          throw error;
        }
      }),
      restore: authed.bots.restore.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId, { includeArchived: true });
        if (!bot.archivedAt) return { ok: true as const };
        try {
          if (bot.computer) {
            await restoreBotUnderComputerQuota(deps.prisma, {
              userId: context.actor.userId,
              botId: bot.id,
              computerId: bot.computer.id,
            });
          } else {
            await deps.prisma.bot.update({ where: { id: bot.id }, data: { archivedAt: null } });
          }
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        return { ok: true as const };
      }),
      remove: authed.bots.remove.handler(async ({ context, input }) => {
        await removeBot(context.actor, input.botId, { deleteMemories: input.deleteMemories });
        return { ok: true as const };
      }),
      rotateWebhookSecret: authed.bots.rotateWebhookSecret.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const plaintext = randomBytes(32).toString("base64url");
        const stored = await deps.secrets.put(plaintext, {
          operationId: "bots.rotateWebhookSecret",
          traceId: "bots.rotateWebhookSecret",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: context.signal ?? new AbortController().signal,
        });
        await deps.prisma.$transaction(async (tx) => {
          const previousSecretId = bot.webhookSecretId;
          await tx.secret.create({
            data: {
              id: stored.id,
              userId: context.actor.userId,
              spaceId: context.actor.spaceId,
              kind: "webhook",
              ciphertext: stored.ciphertext,
            },
          });
          await tx.bot.update({
            where: { id: bot.id },
            data: { webhookSecretId: stored.id },
          });
          if (previousSecretId) {
            await tx.secret.deleteMany({
              where: {
                id: previousSecretId,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
                kind: "webhook",
              },
            });
          }
        });
        return {
          secret: plaintext,
          path: `/api/v1/bots/${bot.id}/webhook`,
          webhookConfigured: true as const,
        };
      }),
    },
    groups: {
      create: authed.groups.create.handler(async ({ context, input }) => {
        try {
          return await groupRepos.createGroup(context.actor, input);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
      }),
      list: authed.groups.list.handler(async ({ context }) => groupRepos.listGroups(context.actor)),
      listArchived: authed.groups.listArchived.handler(async ({ context }) =>
        groupRepos.listGroups(context.actor, { archived: true }),
      ),
      get: authed.groups.get.handler(async ({ context, input }) => {
        const group = await groupRepos.getGroup(context.actor, input.groupId);
        return {
          ...groupRepos.mapGroup(group),
          messages: (
            await loadMessagePage(
              deps.prisma,
              group.thread!.id,
              undefined,
              THREAD_MESSAGE_PAGE_SIZE,
            )
          ).messages,
        };
      }),
      duplicate: authed.groups.duplicate.handler(async ({ context, input }) => {
        const source = await groupRepos.getGroup(context.actor, input.groupId);
        try {
          const botIds = source.members.map((member) => member.bot.id);
          return await groupRepos.createGroup(context.actor, {
            name: duplicateBotName(source.name),
            botIds,
            ...(source.purpose ? { purpose: source.purpose } : {}),
            ...(source.leadBotId && botIds.includes(source.leadBotId) ? { leadBotId: source.leadBotId } : {}),
          });
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
      }),
      update: authed.groups.update.handler(async ({ context, input }) => {
        if (input.sectionId) {
          const section = await deps.prisma.botSection.findFirst({
            where: {
              id: input.sectionId,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
            select: { id: true },
          });
          if (!section) throw new IsolationError();
        }
        const updated = await groupRepos.updateGroup(context.actor, input);
        await Promise.all(
          updated.cancelledRunIds.map((runId) =>
            deps.jobs.cancel(runJobKey(runId)).catch(() => undefined),
          ),
        );
        return updated.group;
      }),
      archive: authed.groups.archive.handler(async ({ context, input }) => {
        const archived = await groupRepos.archiveGroup(context.actor, input.groupId);
        await Promise.all(
          archived.cancelledRunIds.map((runId) =>
            deps.jobs.cancel(runJobKey(runId)).catch(() => undefined),
          ),
        );
        await Promise.all(
          archived.computers.map(async (computer) => {
            if (!computer.providerRef) return;
            const adapterContext = {
              operationId: "stop",
              traceId: "stop",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              botId: computer.botId,
              runId: computer.runId,
              screenLeaseId: screenLeaseIdForRun(
                { runId: computer.runId, fence: computer.fence },
                computer.runId,
              ),
              cancelRunWork: true,
              signal: new AbortController().signal,
            };
            const ref = toComputerRef(computer);
            await cancelComputerRunWork(
              deps.sandbox,
              ref,
              computer.id,
              computer.runId,
              adapterContext,
            );
            await deps.sandbox.releaseScreen?.(ref, adapterContext).catch(() => undefined);
          }),
        );
        // Expire the leases only after teardown: while they were live, no other run could claim
        // these screens.
        await groupRepos.releaseArchivedRunLeases(archived.cancelledRunIds);
        return { ok: true as const };
      }),
      restore: authed.groups.restore.handler(async ({ context, input }) => {
        try {
          await groupRepos.restoreGroup(context.actor, input.groupId);
        } catch (error) {
          throw mapSpaceLifecycleError(error);
        }
        return { ok: true as const };
      }),
      remove: authed.groups.remove.handler(async ({ context, input }) => {
        const removed = await groupRepos.removeGroup(context.actor, input.groupId);
        const cleanup = await Promise.allSettled(
          removed.artifactStorageKeys.map((storageKey) =>
            deps.artifacts.remove(
              storageKey,
              computerContext(context.actor, removed.contextBotId, `group-remove:${input.groupId}`),
            ),
          ),
        );
        for (const result of cleanup) {
          if (result.status === "rejected")
            getLogger().error("group artifact cleanup", result.reason);
        }
        return { ok: true as const };
      }),
      folders: authed.groups.folders.handler(async ({ context, input }) =>
        groupRepos.listGroupFolders(context.actor, input.groupId),
      ),
      addFolder: authed.groups.addFolder.handler(async ({ context, input }) => {
        try {
          return await groupRepos.addGroupFolder(context.actor, input);
        } catch (error) {
          if (error instanceof GroupFolderLimitError)
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          throw error;
        }
      }),
      removeFolder: authed.groups.removeFolder.handler(async ({ context, input }) => {
        await groupRepos.removeGroupFolder(context.actor, input);
        return { ok: true as const };
      }),
    },
    botSections: {
      list: authed.botSections.list.handler(async ({ context }) =>
        repos.listBotSections(context.actor),
      ),
      create: authed.botSections.create.handler(async ({ context, input }) => {
        try { return await repos.createBotSection(context.actor, input); }
        catch (error) {
          if (error instanceof SidebarFolderError) throw new ORPCError("BAD_REQUEST", { message: error.message });
          if (error instanceof BotSectionNameConflictError) throw new ORPCError("CONFLICT", { message: error.message });
          throw error;
        }
      }),
      update: authed.botSections.update.handler(async ({ context, input }) => {
        try {
          return await repos.updateBotSection(context.actor, input);
        } catch (error) {
          if (error instanceof SidebarFolderError) throw new ORPCError("BAD_REQUEST", { message: error.message });
          if (error instanceof BotSectionNameConflictError) {
            throw new ORPCError("CONFLICT", { message: error.message });
          }
          throw error;
        }
      }),
      remove: authed.botSections.remove.handler(async ({ context, input }) =>
        repos.deleteBotSection(context.actor, input),
      ),
    },
    agentSecrets: {
      list: authed.agentSecrets.list.handler(async ({ context }) =>
        listAgentSecrets({ prisma: deps.prisma, secrets: deps.secrets }, context.actor),
      ),
      put: authed.agentSecrets.put.handler(async ({ context, input, signal }) =>
        putAgentSecret(
          { prisma: deps.prisma, secrets: deps.secrets },
          context.actor,
          input,
          signal,
        ),
      ),
      remove: authed.agentSecrets.remove.handler(async ({ context, input }) =>
        deleteAgentSecret({ prisma: deps.prisma, secrets: deps.secrets }, context.actor, input.id),
      ),
    },
    botSecrets: {
      list: authed.botSecrets.list.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const rows = await listBotSecretMetadata(
          deps.prisma,
          botSecretScope(context.actor, bot.id),
        );
        return rows.map(botSecretMetadataDto);
      }),
      put: authed.botSecrets.put.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        const scope = botSecretScope(context.actor, bot.id);
        // A pasted page URL is saved under its site. One with a username or password is left
        // as typed, so the origin rule turns it down and the person can fix it.
        const site = pageUrlOrigin(input.destination.origin, {
          allowUserinfo: false,
          maxLength: 2048,
        });
        let row: Awaited<ReturnType<typeof getBotSecretMetadata>>;
        try {
          row = await storeBotSecret({
            prisma: deps.prisma,
            secretStore: deps.secrets,
            scope,
            destination: site ? { ...input.destination, origin: site } : input.destination,
            plaintext: input.value,
          });
        } catch (error) {
          throw mapBotSecretStoreError(error);
        }
        if (!row) throw new ORPCError("CONFLICT", { message: "Credential was not saved" });
        return botSecretMetadataDto(row);
      }),
      remove: authed.botSecrets.remove.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        await forgetBotSecret(deps.prisma, botSecretScope(context.actor, bot.id), input.name);
        return { ok: true as const };
      }),
    },
  };
}

function duplicateBotName(name: string) {
  const label = displayName(name, "");
  return label ? `${label.slice(0, 75)} copy` : "";
}
