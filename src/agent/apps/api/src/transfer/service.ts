import type { SecretStore } from "@mycellios/adapter-kit";
import { storeBotSecret } from "@mycellios/adapters";
import type {
  Actor,
  TransferExportInput,
  TransferExportOutput,
  TransferImportOutput,
  TransferMemoryNote,
  TransferMico,
  TransferPayload,
  TransferPreviewOutput,
  TransferSecret,
  TransferSkill,
} from "@mycellios/contracts";
import {
  MEMORY_INDEX_PATH,
  TRANSFER_FORMAT,
  TRANSFER_MAX_CONVERSATIONS_PER_MICO,
  TRANSFER_MAX_MESSAGES_PER_CONVERSATION,
  TRANSFER_MAX_MICOS,
  TRANSFER_VERSION,
} from "@mycellios/contracts";
import { renameSkillMd } from "@mycellios/core";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { createRowId } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { newBundleId, openTransfer, sealTransfer } from "./codec.js";
import {
  importedBlocks,
  placeMemoryNote,
  planSkills,
  portableMessage,
  summarizeTransfer,
  transferFileName,
  transferSpawnKey,
} from "./portable.js";

export class TransferRequestError extends Error {
  constructor(
    readonly reason: "not_found" | "confirmation_mismatch" | "too_many",
    message: string,
  ) {
    super(message);
  }
}

type CreateBot = (
  actor: Actor,
  input: {
    name: string;
    title: string;
    description: string;
    instructions: string;
    notifyOnFinish: boolean;
    color?: string;
    spawnKey: string;
    modelProvider: string | null;
    modelId: string | null;
    thinkingLevel: string | null;
    disabledBuiltinTools: string[];
    busyMessageMode?: string | null;
    seed: (tx: Prisma.TransactionClient, botId: string) => Promise<void>;
  },
) => Promise<{ id: string; name: string }>;

export type TransferServiceDeps = {
  prisma: PrismaClient;
  secrets: SecretStore;
  /** The bots router's own create path (computer, thread, MEMORY.md, avatar, idempotent spawn key). */
  createBot: CreateBot;
  /** Whether this server accepts the model for a new Mico of this owner. */
  modelUsable: (actor: Actor, provider: string, modelId: string) => Promise<boolean>;
  /** This server's public address, recorded as the file's source. */
  serverOrigin: string;
  /** Wakes clients after messages are written. */
  notifyThread?: (threadId: string, seq: number) => Promise<void>;
  now?: () => Date;
};

const MESSAGE_PAGE = 500;

export function createTransferService(deps: TransferServiceDeps) {
  const { prisma } = deps;
  const now = () => deps.now?.() ?? new Date();
  const owner = (actor: Actor) => ({ spaceId: actor.spaceId, userId: actor.userId });

  async function loadMessages(threadId: string) {
    // Newest first, then reversed: a very long chat keeps its most recent part.
    const rows: Array<{
      id: string;
      role: string;
      blocks: unknown;
      replyToMessageId: string | null;
      createdAt: Date;
      seq: number;
    }> = [];
    let before: number | undefined;
    while (rows.length < TRANSFER_MAX_MESSAGES_PER_CONVERSATION * 2) {
      const page = await prisma.message.findMany({
        where: {
          threadId,
          ...(before === undefined ? {} : { seq: { lt: before } }),
          role: { in: ["user", "bot"] },
        },
        orderBy: { seq: "desc" },
        take: MESSAGE_PAGE,
        select: {
          id: true,
          role: true,
          blocks: true,
          replyToMessageId: true,
          createdAt: true,
          seq: true,
        },
      });
      rows.push(...page);
      if (page.length < MESSAGE_PAGE) break;
      before = page.at(-1)!.seq;
    }
    const portable = rows
      .reverse()
      .map(portableMessage)
      .filter((message) => message !== null);
    return portable.slice(-TRANSFER_MAX_MESSAGES_PER_CONVERSATION);
  }

  async function exportMico(
    actor: Actor,
    bot: {
      id: string;
      name: string;
      title: string;
      description: string;
      instructions: string;
      color: string;
      notifyOnFinish: boolean;
      modelProvider: string | null;
      modelId: string | null;
      thinkingLevel: string | null;
      disabledBuiltinTools: string[];
      autoSpeak: boolean;
      busyMessageMode: string | null;
      micoPreferences: Prisma.JsonValue;
      thread: { id: string } | null;
    },
    input: TransferExportInput,
  ): Promise<TransferMico> {
    const conversations: TransferMico["conversations"] = [];
    if (input.includeConversations) {
      if (bot.thread) {
        conversations.push({
          ref: bot.thread.id,
          kind: "main",
          title: null,
          archived: false,
          messages: await loadMessages(bot.thread.id),
        });
      }
      const tasks = await prisma.thread.findMany({
        where: { ...owner(actor), taskBotId: bot.id, deleteAfter: null, memberUserId: null },
        orderBy: { createdAt: "desc" },
        take: TRANSFER_MAX_CONVERSATIONS_PER_MICO - conversations.length,
        select: { id: true, title: true, archivedAt: true },
      });
      for (const task of tasks.reverse()) {
        const messages = await loadMessages(task.id);
        if (!messages.length) continue;
        conversations.push({
          ref: task.id,
          kind: "task",
          title: task.title?.slice(0, 240) ?? null,
          archived: Boolean(task.archivedAt),
          messages,
        });
      }
    }
    const [memory, pins, artifacts] = await Promise.all([
      prisma.memoryDocument.findMany({
        where: { ...owner(actor), scope: "bot", botId: bot.id, taskThreadId: null },
        orderBy: { path: "asc" },
        select: { path: true, content: true, inclusion: true },
      }),
      prisma.botSkillPin.findMany({
        where: { ...owner(actor), botId: bot.id },
        select: { skillId: true },
      }),
      prisma.artifact.findMany({
        where: { spaceId: actor.spaceId, userId: actor.userId, botId: bot.id, memberUserId: null },
        orderBy: { createdAt: "desc" },
        take: 5000,
        select: {
          id: true,
          name: true,
          description: true,
          mimeType: true,
          size: true,
          hash: true,
          version: true,
          createdAt: true,
        },
      }),
    ]);
    const wanted = input.includeSecrets
      .filter((item) => item.botId === bot.id)
      .map((item) => item.name);
    const secrets: TransferSecret[] = [];
    if (wanted.length) {
      const rows = await prisma.botSecret.findMany({
        where: { ...owner(actor), botId: bot.id, name: { in: wanted } },
      });
      if (rows.length !== new Set(wanted).size)
        throw new TransferRequestError("not_found", "A chosen credential no longer exists.");
      for (const row of rows) {
        secrets.push({
          name: row.name,
          origin: row.origin,
          auth: row.auth as TransferSecret["auth"],
          value: await deps.secrets.load(row.ciphertext, { recordId: row.id }),
        });
      }
    }
    return {
      ref: bot.id,
      settings: {
        name: bot.name,
        title: bot.title,
        description: bot.description,
        instructions: bot.instructions,
        color: bot.color,
        notifyOnFinish: bot.notifyOnFinish,
        modelProvider: bot.modelProvider,
        modelId: bot.modelId,
        thinkingLevel: bot.thinkingLevel,
        disabledBuiltinTools: bot.disabledBuiltinTools,
        autoSpeak: bot.autoSpeak,
        busyMessageMode: bot.busyMessageMode,
        micoPreferences:
          bot.micoPreferences &&
          typeof bot.micoPreferences === "object" &&
          !Array.isArray(bot.micoPreferences)
            ? (bot.micoPreferences as Record<string, unknown>)
            : {},
      },
      conversations,
      memory: memory.map((note) => ({
        path: note.path,
        content: note.content,
        inclusion: note.inclusion === "essential" ? "essential" : "searchable",
      })),
      pinnedSkillRefs: pins.map((pin) => pin.skillId),
      artifacts: artifacts.map((file) => ({
        ref: file.id,
        name: file.name.slice(0, 500),
        description: file.description?.slice(0, 4000) ?? null,
        mimeType: file.mimeType.slice(0, 200),
        size: file.size,
        hash: file.hash.slice(0, 200),
        version: file.version,
        createdAt: file.createdAt.toISOString(),
      })),
      secrets,
    };
  }

  const botSelect = {
    id: true,
    name: true,
    title: true,
    description: true,
    instructions: true,
    color: true,
    notifyOnFinish: true,
    modelProvider: true,
    modelId: true,
    thinkingLevel: true,
    disabledBuiltinTools: true,
    autoSpeak: true,
    busyMessageMode: true,
    micoPreferences: true,
    thread: { select: { id: true } },
  } as const;

  async function exportTransfer(
    actor: Actor,
    input: TransferExportInput,
  ): Promise<TransferExportOutput> {
    const stamp = now();
    const bots = await prisma.bot.findMany({
      where: {
        ...owner(actor),
        archivedAt: null,
        ...(input.scope === "mico" ? { id: input.botId } : {}),
      },
      orderBy: { position: "asc" },
      take: TRANSFER_MAX_MICOS + 1,
      select: botSelect,
    });
    if (input.scope === "mico" && !bots.length)
      throw new TransferRequestError("not_found", "That Mico is not yours or no longer exists.");
    if (bots.length > TRANSFER_MAX_MICOS)
      throw new TransferRequestError(
        "too_many",
        `A transfer holds at most ${TRANSFER_MAX_MICOS} Micos.`,
      );
    const strays = input.includeSecrets.filter(
      (item) => !bots.some((bot) => bot.id === item.botId),
    );
    if (strays.length)
      throw new TransferRequestError(
        "not_found",
        "A chosen credential belongs to a Mico outside this export.",
      );
    const micos: TransferMico[] = [];
    for (const bot of bots) micos.push(await exportMico(actor, bot, input));
    const [skills, spaceMemory, space] = await Promise.all([
      prisma.agentSkill.findMany({
        where: { ...owner(actor), source: "user" },
        orderBy: { name: "asc" },
        take: 500,
        select: { id: true, name: true, description: true, content: true },
      }),
      input.scope === "space"
        ? prisma.memoryDocument.findMany({
            where: { ...owner(actor), scope: "user", botId: null, taskThreadId: null },
            orderBy: { path: "asc" },
            select: { path: true, content: true, inclusion: true },
          })
        : Promise.resolve([]),
      prisma.space.findFirst({ where: { id: actor.spaceId }, select: { name: true } }),
    ]);
    const payload: TransferPayload = {
      format: TRANSFER_FORMAT,
      version: TRANSFER_VERSION,
      bundleId: newBundleId(),
      scope: input.scope,
      source: {
        server: deps.serverOrigin.slice(0, 2048),
        spaceName: (space?.name ?? "").slice(0, 120),
        exportedAt: stamp.toISOString(),
      },
      micos,
      spaceMemory: spaceMemory.map(
        (note): TransferMemoryNote => ({
          path: note.path,
          content: note.content,
          inclusion: note.inclusion === "essential" ? "essential" : "searchable",
        }),
      ),
      skills: skills
        .filter((skill) => skill.description.trim() && skill.content.trim())
        .map(
          (skill): TransferSkill => ({
            ref: skill.id,
            name: skill.name.slice(0, 80),
            description: skill.description.slice(0, 2000),
            content: skill.content,
          }),
        ),
    };
    const envelope = await sealTransfer(payload, input.passphrase, { now: stamp });
    const label = input.scope === "mico" ? (bots[0]?.name ?? "mico") : (space?.name ?? "space");
    getLogger().info("transfer exported", {
      "transfer.scope": input.scope,
      "transfer.micos": micos.length,
      "transfer.secrets": micos.reduce((sum, mico) => sum + mico.secrets.length, 0),
    });
    return {
      fileName: transferFileName(input.scope, label, stamp),
      envelope,
      summary: summarizeTransfer(payload),
    };
  }

  async function existingSkills(actor: Actor) {
    return prisma.agentSkill.findMany({
      where: owner(actor),
      select: { id: true, name: true, content: true, revision: true },
    });
  }

  function skillPlan(
    payload: TransferPayload,
    existing: Awaited<ReturnType<typeof existingSkills>>,
  ) {
    return planSkills(payload.skills, existing, renameSkillMd);
  }

  async function importedAlready(actor: Actor, payload: TransferPayload) {
    const keys = new Map(
      payload.micos.map((mico) => [transferSpawnKey(payload.bundleId, mico.ref), mico.ref]),
    );
    if (!keys.size) return [];
    const rows = await prisma.bot.findMany({
      where: { spaceId: actor.spaceId, spawnKey: { in: [...keys.keys()] } },
      select: { id: true, spawnKey: true, userId: true },
    });
    return rows
      .filter((row) => row.userId === actor.userId && row.spawnKey)
      .map((row) => ({ ref: keys.get(row.spawnKey!)!, botId: row.id }));
  }

  async function previewTransfer(
    actor: Actor,
    input: { envelope: string; passphrase: string },
  ): Promise<TransferPreviewOutput> {
    const { payload, digest } = await openTransfer(input.envelope, input.passphrase);
    const plans = skillPlan(payload, await existingSkills(actor));
    const modelsToChoose: TransferPreviewOutput["modelsToChoose"] = [];
    for (const mico of payload.micos) {
      const { modelProvider, modelId } = mico.settings;
      if (modelProvider && modelId && !(await deps.modelUsable(actor, modelProvider, modelId)))
        modelsToChoose.push({ ref: mico.ref, provider: modelProvider, modelId });
    }
    return {
      bundleId: payload.bundleId,
      scope: payload.scope,
      confirmation: digest,
      source: payload.source,
      summary: summarizeTransfer(payload),
      alreadyImported: await importedAlready(actor, payload),
      renamedSkills: plans.flatMap((plan) =>
        plan.action === "create" && plan.renamedFrom
          ? [{ from: plan.renamedFrom, to: plan.name }]
          : [],
      ),
      modelsToChoose,
    };
  }

  /** Writes a note once: a note already holding the same content (or its numbered copy) is kept. */
  async function placeNote(
    tx: Prisma.TransactionClient,
    where: { spaceId: string; userId: string; scope: "bot" | "user"; botId: string | null },
    note: TransferMemoryNote,
    used: Map<string, { id: string; content: string; revision: number; replaced?: boolean }>,
  ): Promise<boolean> {
    const starter = used.get(MEMORY_INDEX_PATH.toLowerCase());
    // A new Mico's starter MEMORY.md is replaced, as an agent import replaces it.
    if (where.scope === "bot" && note.path === MEMORY_INDEX_PATH && starter && !starter.replaced) {
      starter.replaced = true;
      if (starter.content === note.content) return false;
      const updated = await tx.memoryDocument.update({
        where: { id: starter.id },
        data: { content: note.content, inclusion: note.inclusion },
      });
      await tx.memoryRevision.create({
        data: { documentId: updated.id, revision: updated.revision, content: note.content },
      });
      starter.content = note.content;
      return true;
    }
    const place = placeMemoryNote(note.path, note.content, used);
    if (place.kind === "same") return false;
    const created = await tx.memoryDocument.create({
      data: { ...where, path: place.path, content: note.content, inclusion: note.inclusion },
    });
    await tx.memoryRevision.create({
      data: { documentId: created.id, revision: created.revision, content: note.content },
    });
    used.set(place.path.toLowerCase(), {
      id: created.id,
      content: note.content,
      revision: created.revision,
    });
    return true;
  }

  async function writeConversation(
    tx: Prisma.TransactionClient,
    actor: Actor,
    botId: string,
    conversation: TransferMico["conversations"][number],
    mainThreadId: string,
  ): Promise<{ threadId: string; seq: number } | null> {
    const count = conversation.messages.length;
    let threadId: string;
    if (conversation.kind === "main") {
      // The select names the Space and owner, so the content encryption seals the messages
      // below with this Space's key before the transaction commits.
      const thread = await tx.thread.update({
        where: { id: mainThreadId },
        data: { nextMessageSeq: count, lastReadSeq: count - 1, unread: false },
        select: { id: true, spaceId: true, userId: true },
      });
      threadId = thread.id;
    } else {
      const thread = await tx.thread.create({
        data: {
          id: createRowId(),
          ...owner(actor),
          taskBotId: botId,
          projectKey: `mico:${botId}`,
          taskKey: `mico-task:${botId}:transfer:${conversation.ref}`,
          title: conversation.title,
          titleSource: conversation.title ? "user" : "auto",
          startedBy: "user",
          archivedAt: conversation.archived ? now() : null,
          nextMessageSeq: count,
          lastReadSeq: count - 1,
          unread: false,
        },
        select: { id: true, spaceId: true, userId: true },
      });
      threadId = thread.id;
    }
    if (!count) return null;
    const ids = new Map(conversation.messages.map((message) => [message.ref, createRowId()]));
    await tx.message.createMany({
      data: conversation.messages.map(
        (message, seq): Prisma.MessageCreateManyInput => ({
          id: ids.get(message.ref)!,
          threadId,
          seq,
          role: message.role,
          botId: message.role === "bot" ? botId : null,
          blocks: importedBlocks(message) as unknown as Prisma.InputJsonValue,
          replyToMessageId: message.replyToRef ? (ids.get(message.replyToRef) ?? null) : null,
          createdAt: new Date(message.createdAt),
        }),
      ),
    });
    return { threadId, seq: count - 1 };
  }

  function filesNote(payload: TransferPayload, mico: TransferMico): TransferMemoryNote | null {
    if (!mico.artifacts.length) return null;
    const lines = mico.artifacts.map(
      (file) =>
        `- ${file.name} (${file.mimeType}, ${file.size} bytes, version ${file.version}, ${file.createdAt.slice(0, 10)})${file.description ? `: ${file.description}` : ""}`,
    );
    return {
      path: "transfer/files.md",
      inclusion: "searchable",
      content: `# Files on the previous server\n\nThese files were listed when this Mico moved from ${payload.source.server || "another server"} on ${payload.source.exportedAt.slice(0, 10)}. Their contents were not copied; ask the owner to upload any you need.\n\n${lines.join("\n")}\n`,
    };
  }

  async function importTransfer(
    actor: Actor,
    input: { envelope: string; passphrase: string; confirmation: string },
  ): Promise<TransferImportOutput> {
    const { payload, digest } = await openTransfer(input.envelope, input.passphrase);
    if (digest !== input.confirmation)
      throw new TransferRequestError(
        "confirmation_mismatch",
        "This file is not the one you reviewed. Preview it again before importing.",
      );

    // Skills first: they are Space-wide and Micos pin them.
    const skillIds = new Map<string, { id: string; revision: number }>();
    let created = 0;
    let reused = 0;
    await prisma.$transaction(async (tx) => {
      const existing = await tx.agentSkill.findMany({
        where: owner(actor),
        select: { id: true, name: true, content: true, revision: true },
      });
      const byId = new Map(existing.map((row) => [row.id, row]));
      for (const plan of planSkills(payload.skills, existing, renameSkillMd)) {
        const skill = payload.skills.find((item) => item.ref === plan.ref)!;
        if (plan.action === "reuse") {
          reused += 1;
          skillIds.set(plan.ref, {
            id: plan.skillId,
            revision: byId.get(plan.skillId)?.revision ?? 1,
          });
          continue;
        }
        const row = await tx.agentSkill.create({
          data: {
            ...owner(actor),
            name: plan.name,
            description: skill.description,
            content: plan.renamedFrom ? renameSkillMd(skill.content, plan.name) : skill.content,
            source: "user",
          },
          select: { id: true, revision: true },
        });
        created += 1;
        skillIds.set(plan.ref, row);
      }
    });

    let spaceMemory = 0;
    if (payload.spaceMemory.length) {
      await prisma.$transaction(async (tx) => {
        const rows = await tx.memoryDocument.findMany({
          where: { ...owner(actor), scope: "user", botId: null, taskThreadId: null },
          select: { id: true, path: true, content: true, revision: true },
        });
        const used = new Map(rows.map((row) => [row.path.toLowerCase(), row]));
        for (const note of payload.spaceMemory) {
          if (await placeNote(tx, { ...owner(actor), scope: "user", botId: null }, note, used))
            spaceMemory += 1;
        }
      });
    }

    const imported: TransferImportOutput["imported"] = [];
    const secretsSkipped: TransferImportOutput["secretsSkipped"] = [];
    const wake: Array<{ threadId: string; seq: number }> = [];
    for (const mico of payload.micos) {
      const { settings } = mico;
      const model =
        settings.modelProvider &&
        settings.modelId &&
        (await deps.modelUsable(actor, settings.modelProvider, settings.modelId))
          ? { provider: settings.modelProvider, id: settings.modelId }
          : null;
      let seeded = false;
      const written: Array<{ threadId: string; seq: number }> = [];
      const bot = await deps.createBot(actor, {
        name: settings.name,
        title: settings.title,
        description: settings.description,
        instructions: settings.instructions,
        notifyOnFinish: settings.notifyOnFinish,
        ...(settings.color ? { color: settings.color } : {}),
        spawnKey: transferSpawnKey(payload.bundleId, mico.ref),
        modelProvider: model?.provider ?? null,
        modelId: model?.id ?? null,
        thinkingLevel: model ? settings.thinkingLevel : null,
        disabledBuiltinTools: settings.disabledBuiltinTools,
        busyMessageMode: settings.busyMessageMode,
        seed: async (tx, botId) => {
          written.length = 0;
          await tx.bot.update({
            where: { id: botId },
            data: {
              autoSpeak: settings.autoSpeak,
              micoPreferences: settings.micoPreferences as Prisma.InputJsonValue,
            },
          });
          const main = await tx.thread.findFirstOrThrow({
            where: { ...owner(actor), botId },
            select: { id: true },
          });
          for (const conversation of mico.conversations) {
            const result = await writeConversation(tx, actor, botId, conversation, main.id);
            if (result) written.push(result);
          }
          const rows = await tx.memoryDocument.findMany({
            where: { ...owner(actor), scope: "bot", botId },
            select: { id: true, path: true, content: true, revision: true },
          });
          const used = new Map(rows.map((row) => [row.path.toLowerCase(), row]));
          const notes = [
            ...mico.memory,
            ...[filesNote(payload, mico)].filter((note) => note !== null),
          ];
          for (const note of notes)
            await placeNote(tx, { ...owner(actor), scope: "bot", botId }, note, used);
          for (const ref of new Set(mico.pinnedSkillRefs)) {
            const skill = skillIds.get(ref);
            if (!skill) continue;
            await tx.botSkillPin.create({
              data: { botId, skillId: skill.id, revision: skill.revision, ...owner(actor) },
            });
          }
          seeded = true;
        },
      });
      imported.push({ ref: mico.ref, botId: bot.id, name: bot.name, replayed: !seeded });
      if (!seeded) continue;
      wake.push(...written);
      // Credentials are stored after the Mico exists, through the same checks as a manual save.
      for (const secret of mico.secrets) {
        try {
          await storeBotSecret({
            prisma,
            secretStore: deps.secrets,
            scope: { ...owner(actor), botId: bot.id },
            destination: { name: secret.name, origin: secret.origin, auth: secret.auth },
            plaintext: secret.value,
          });
        } catch {
          // The error can quote the destination; record only which one was skipped.
          secretsSkipped.push({ ref: mico.ref, name: secret.name });
        }
      }
    }
    for (const item of wake)
      await deps.notifyThread?.(item.threadId, item.seq).catch(() => undefined);
    getLogger().info("transfer imported", {
      "transfer.scope": payload.scope,
      "transfer.micos": imported.length,
      "transfer.replayed": imported.filter((item) => item.replayed).length,
    });
    return { imported, skills: { created, reused }, spaceMemory, secretsSkipped };
  }

  return { exportTransfer, previewTransfer, importTransfer };
}

export type TransferService = ReturnType<typeof createTransferService>;
