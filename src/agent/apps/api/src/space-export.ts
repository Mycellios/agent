import type { ArtifactStore } from "@mycellios/adapter-kit";
import type {
  Actor,
  SpaceArchive,
  SpaceArchiveAttachment,
  SpaceArchiveConversation,
  SpaceArchiveOmitted,
} from "@mycellios/contracts";
import {
  SPACE_ARCHIVE_FORMAT,
  SPACE_ARCHIVE_LIMITS,
  SPACE_ARCHIVE_NOT_EXPORTED,
  SPACE_ARCHIVE_REDACTED,
  SPACE_ARCHIVE_VERSION,
  spaceRoleOf,
} from "@mycellios/contracts";
import { redactCredentials } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { historyMessageText, recordSecurityEvent, runAsTenant } from "@mycellios/db";

/**
 * Space export (specs/agent-space-export). The builder maps allowlisted columns only: a field
 * that is not named below never reaches the archive, so secrets kept beside a row (webhook
 * secret ids, native CLI settings, computer bindings) stay out even when a reader returns them.
 */

export type SpaceExportLimits = { [K in keyof typeof SPACE_ARCHIVE_LIMITS]: number };

type ModelColumns = {
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
};

export type SpaceExportBotRow = ModelColumns & {
  id: string;
  name: string;
  title: string;
  description: string;
  instructions: string;
  color: string;
  archivedAt: Date | null;
  parentBotId: string | null;
  agentEngine: string;
  taskConcurrency: number;
  notifyOnFinish: boolean;
  autoSpeak: boolean;
  voiceId: string | null;
  selfUpdateInstructions: boolean;
  disabledBuiltinTools: string[];
  teamChatRules: string;
  memoryScope: string | null;
};

export type SpaceExportRoutineRow = ModelColumns & {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  crons: string[];
  timezone: string;
  active: boolean;
  notify: boolean;
  isolatedBrowser: boolean;
  webhookEnabled: boolean;
  webhookEventType: string | null;
  webhookFilters: unknown;
  watch: unknown;
};

export type SpaceExportThreadRow = {
  id: string;
  botId: string | null;
  taskBotId: string | null;
  groupId: string | null;
  title: string | null;
  startedBy: string | null;
  archivedAt: Date | null;
  createdAt: Date;
};

export type SpaceExportMessageRow = {
  seq: number;
  role: string;
  botId: string | null;
  createdAt: Date;
  blocks: unknown;
};

export type SpaceExportArtifactRow = {
  id: string;
  botId: string | null;
  name: string;
  mimeType: string;
  size: number;
  hash: string;
  storageKey: string;
};

/** Everything the builder reads, already scoped to the owner and the Space. */
export interface SpaceExportReader {
  space(): Promise<{ id: string; name: string }>;
  bots(take: number): Promise<SpaceExportBotRow[]>;
  skillPins(): Promise<{ botId: string; skillId: string; revision: number }[]>;
  skills(
    take: number,
  ): Promise<
    { id: string; name: string; description: string; content: string; revision: number }[]
  >;
  routines(take: number): Promise<SpaceExportRoutineRow[]>;
  workflows(take: number): Promise<
    {
      id: string;
      name: string;
      version: number;
      active: boolean;
      archivedAt: Date | null;
      graph: unknown;
    }[]
  >;
  memory(take: number): Promise<
    {
      id: string;
      botId: string | null;
      taskThreadId: string | null;
      scope: string;
      path: string;
      inclusion: string;
      userControlled: boolean;
      content: string;
      updatedAt: Date;
    }[]
  >;
  groups(): Promise<
    {
      id: string;
      name: string;
      purpose: string | null;
      leadBotId: string | null;
      archivedAt: Date | null;
      members: { botId: string }[];
    }[]
  >;
  threads(take: number): Promise<SpaceExportThreadRow[]>;
  /** The newest `take` messages, newest first, and how many the conversation holds. */
  messages(
    threadId: string,
    take: number,
  ): Promise<{ rows: SpaceExportMessageRow[]; total: number }>;
  artifacts(ids: string[]): Promise<SpaceExportArtifactRow[]>;
  artifactBytes(row: SpaceExportArtifactRow): Promise<Uint8Array>;
  /** How many rows of each kind exist, so a bound that cut a list is reported. */
  counts(): Promise<
    Record<"micos" | "skills" | "routines" | "workflows" | "memoryNotes" | "conversations", number>
  >;
}

const ATTACHMENT_BLOCKS = new Set(["image", "file", "image_generation"]);

/** Artifact ids a message shows (images, files, generated images), in order. */
export function messageAttachmentIds(blocks: unknown): string[] {
  if (!Array.isArray(blocks)) return [];
  const ids: string[] = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const { kind, artifactId } = block as { kind?: unknown; artifactId?: unknown };
    if (typeof kind === "string" && ATTACHMENT_BLOCKS.has(kind) && typeof artifactId === "string")
      if (!ids.includes(artifactId)) ids.push(artifactId);
  }
  return ids;
}

function model(row: ModelColumns) {
  return row.modelProvider && row.modelId
    ? { provider: row.modelProvider, modelId: row.modelId, thinkingLevel: row.thinkingLevel }
    : null;
}

function conversationOrder(thread: SpaceExportThreadRow): number {
  return thread.botId ? 0 : thread.groupId ? 1 : 2;
}

export async function buildSpaceArchive(
  reader: SpaceExportReader,
  options: { limits?: SpaceExportLimits; now?: () => number; signal?: AbortSignal } = {},
): Promise<SpaceArchive> {
  const limits = options.limits ?? SPACE_ARCHIVE_LIMITS;
  const now = options.now ?? Date.now;
  const deadline = now() + limits.durationMs;
  const omitted: SpaceArchiveOmitted = {
    micos: 0,
    skills: 0,
    routines: 0,
    workflows: 0,
    memoryNotes: 0,
    conversations: 0,
    messages: 0,
    attachments: 0,
    attachmentBytes: 0,
    timedOut: false,
  };
  let redactedCredentials = 0;
  let textLeft = limits.textLength;
  const clean = (value: string): string => {
    const result = redactCredentials(value, SPACE_ARCHIVE_REDACTED);
    redactedCredentials += result.redacted;
    return result.text;
  };
  /** Strings inside saved JSON (workflow graphs, routine watches and filters). */
  const cleanJson = (value: unknown): unknown => {
    if (typeof value === "string") return clean(value);
    if (Array.isArray(value)) return value.map(cleanJson);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cleanJson(item)]));
    return value ?? null;
  };
  /** Spends the text budget; false when `value` no longer fits. */
  const fits = (...values: string[]) => {
    const length = values.reduce((sum, value) => sum + value.length, 0);
    if (length > textLeft) return false;
    textLeft -= length;
    return true;
  };
  const expired = () => {
    options.signal?.throwIfAborted();
    if (now() < deadline) return false;
    omitted.timedOut = true;
    return true;
  };

  const space = await reader.space();
  const counts = await reader.counts();
  const [bots, pins, skills, routines, workflows, memory, groups, threads] = await Promise.all([
    reader.bots(limits.micos),
    reader.skillPins(),
    reader.skills(limits.skills),
    reader.routines(limits.routines),
    reader.workflows(limits.workflows),
    reader.memory(limits.memoryNotes),
    reader.groups(),
    reader.threads(limits.conversations),
  ]);
  omitted.micos = Math.max(0, counts.micos - bots.length);
  omitted.skills = Math.max(0, counts.skills - skills.length);
  omitted.routines = Math.max(0, counts.routines - routines.length);
  omitted.workflows = Math.max(0, counts.workflows - workflows.length);
  omitted.memoryNotes = Math.max(0, counts.memoryNotes - memory.length);
  omitted.conversations = Math.max(0, counts.conversations - threads.length);

  const exportedBots = bots.flatMap((bot) => {
    const instructions = clean(bot.instructions);
    const teamChatRules = clean(bot.teamChatRules);
    if (!fits(instructions, teamChatRules)) {
      omitted.micos += 1;
      return [];
    }
    return [
      {
        id: bot.id,
        name: bot.name,
        title: bot.title,
        description: clean(bot.description),
        instructions,
        color: bot.color,
        archived: bot.archivedAt !== null,
        parentId: bot.parentBotId,
        model: model(bot),
        engine: bot.agentEngine,
        taskConcurrency: bot.taskConcurrency,
        notifyOnFinish: bot.notifyOnFinish,
        autoSpeak: bot.autoSpeak,
        voiceId: bot.voiceId,
        selfUpdateInstructions: bot.selfUpdateInstructions,
        disabledBuiltinTools: [...bot.disabledBuiltinTools],
        teamChatRules,
        memoryScope: bot.memoryScope,
        skills: pins
          .filter((pin) => pin.botId === bot.id)
          .map((pin) => ({ skillId: pin.skillId, revision: pin.revision })),
      },
    ];
  });
  const micoIds = new Set(exportedBots.map((bot) => bot.id));
  const micoRef = (id: string | null) => (id && micoIds.has(id) ? id : null);

  const exportedSkills = skills.flatMap((skill) => {
    const content = clean(skill.content);
    if (!fits(content)) {
      omitted.skills += 1;
      return [];
    }
    return [
      {
        ...pick(skill, ["id", "name", "revision"]),
        description: clean(skill.description),
        content,
      },
    ];
  });

  const exportedRoutines = routines.flatMap((routine) => {
    if (!micoIds.has(routine.botId)) {
      omitted.routines += 1;
      return [];
    }
    const prompt = clean(routine.prompt);
    if (!fits(prompt)) {
      omitted.routines += 1;
      return [];
    }
    return [
      {
        id: routine.id,
        micoId: routine.botId,
        name: routine.name,
        prompt,
        crons: [...routine.crons],
        timezone: routine.timezone,
        active: routine.active,
        notify: routine.notify,
        isolatedBrowser: routine.isolatedBrowser,
        webhookEnabled: routine.webhookEnabled,
        webhookEventType: routine.webhookEventType,
        webhookFilters: cleanJson(routine.webhookFilters),
        watch: cleanJson(routine.watch),
        model: model(routine),
      },
    ];
  });

  const exportedWorkflows = workflows.flatMap((workflow) => {
    const graph = cleanJson(workflow.graph);
    if (!fits(JSON.stringify(graph) ?? "")) {
      omitted.workflows += 1;
      return [];
    }
    return [
      {
        id: workflow.id,
        name: workflow.name,
        version: workflow.version,
        active: workflow.active,
        archived: workflow.archivedAt !== null,
        graph,
      },
    ];
  });

  const exportedGroups = groups.map((group) => ({
    id: group.id,
    name: group.name,
    purpose: group.purpose === null ? null : clean(group.purpose),
    leadMicoId: micoRef(group.leadBotId),
    memberMicoIds: group.members.map((member) => member.botId).filter((id) => micoIds.has(id)),
    archived: group.archivedAt !== null,
  }));
  const groupIds = new Set(exportedGroups.map((group) => group.id));

  const conversations: SpaceArchiveConversation[] = [];
  const attachmentOrder: string[] = [];
  let messagesLeft = limits.messages;
  const ordered = [...threads].sort((a, b) => conversationOrder(a) - conversationOrder(b));
  for (const [index, thread] of ordered.entries()) {
    if (expired()) {
      omitted.conversations += ordered.length - index;
      break;
    }
    const micoId = micoRef(thread.botId ?? thread.taskBotId);
    const groupId = thread.groupId && groupIds.has(thread.groupId) ? thread.groupId : null;
    if (!micoId && !groupId) {
      omitted.conversations += 1;
      continue;
    }
    const take = Math.max(0, Math.min(limits.messagesPerConversation, messagesLeft));
    const { rows, total } = await reader.messages(thread.id, take);
    const messages: SpaceArchiveConversation["messages"] = [];
    let considered = 0;
    // Newest first, so a budget that runs out keeps the most recent part of the conversation.
    for (const row of rows) {
      const text = clean(historyMessageText(row.blocks as never));
      const attachmentIds = messageAttachmentIds(row.blocks);
      if (text || attachmentIds.length) {
        if (!fits(text)) break;
      } else {
        // Progress notes and tool traces carry no conversational text: nothing is left out.
        considered += 1;
        continue;
      }
      considered += 1;
      messages.push({
        seq: row.seq,
        role: row.role,
        micoId: micoRef(row.botId),
        createdAt: row.createdAt.toISOString(),
        text,
        attachmentIds,
      });
      for (const id of attachmentIds) if (!attachmentOrder.includes(id)) attachmentOrder.push(id);
    }
    messages.reverse();
    messagesLeft -= messages.length;
    const left = Math.max(0, total - considered);
    omitted.messages += left;
    conversations.push({
      id: thread.id,
      kind: thread.botId ? "main" : thread.groupId ? "group" : "side",
      micoId,
      groupId,
      title: thread.title === null ? null : clean(thread.title),
      startedBy: thread.startedBy,
      archived: thread.archivedAt !== null,
      createdAt: thread.createdAt.toISOString(),
      omittedMessages: left,
      messages,
    });
  }
  const conversationIds = new Set(conversations.map((conversation) => conversation.id));

  const exportedMemory = memory.flatMap((note) => {
    const content = clean(note.content);
    if (!fits(content)) {
      omitted.memoryNotes += 1;
      return [];
    }
    return [
      {
        id: note.id,
        micoId: micoRef(note.botId),
        conversationId:
          note.taskThreadId && conversationIds.has(note.taskThreadId) ? note.taskThreadId : null,
        scope: note.scope,
        path: note.path,
        inclusion: note.inclusion,
        userControlled: note.userControlled,
        content,
        updatedAt: note.updatedAt.toISOString(),
      },
    ];
  });

  const listed = attachmentOrder.slice(0, limits.attachments);
  omitted.attachments = attachmentOrder.length - listed.length;
  const rows = listed.length ? await reader.artifacts(listed) : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  let bytesLeft = limits.attachmentBytes;
  const attachments: SpaceArchiveAttachment[] = [];
  for (const id of listed) {
    const row = byId.get(id);
    if (!row) continue;
    const entry: SpaceArchiveAttachment = {
      id: row.id,
      micoId: micoRef(row.botId),
      name: row.name,
      mimeType: row.mimeType,
      size: row.size,
      hash: row.hash,
    };
    if (row.size > limits.attachmentFileBytes) entry.omitted = "file_too_large";
    else if (row.size > bytesLeft || expired()) entry.omitted = "archive_budget";
    else {
      try {
        const bytes = await reader.artifactBytes(row);
        if (bytes.byteLength > bytesLeft || bytes.byteLength > limits.attachmentFileBytes) {
          entry.omitted = "archive_budget";
        } else {
          bytesLeft -= bytes.byteLength;
          entry.contentBase64 = Buffer.from(bytes).toString("base64");
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        void error;
        entry.omitted = "unreadable";
      }
    }
    if (entry.omitted) omitted.attachmentBytes += 1;
    attachments.push(entry);
  }

  const complete =
    !omitted.timedOut &&
    Object.entries(omitted).every(([key, value]) => key === "timedOut" || value === 0);
  return {
    format: SPACE_ARCHIVE_FORMAT,
    version: SPACE_ARCHIVE_VERSION,
    exportedAt: new Date(now()).toISOString(),
    space: { id: space.id, name: space.name },
    complete,
    omitted,
    redactedCredentials,
    notExported: [...SPACE_ARCHIVE_NOT_EXPORTED],
    micos: exportedBots,
    skills: exportedSkills,
    routines: exportedRoutines,
    workflows: exportedWorkflows,
    memory: exportedMemory,
    groups: exportedGroups,
    conversations,
    attachments,
  };
}

function pick<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, value[key]])) as Pick<T, K>;
}

export class SpaceExportForbiddenError extends Error {
  constructor() {
    super("Only the Space's owner can export it.");
    this.name = "SpaceExportForbiddenError";
  }
}

/**
 * The owner's own rows of one Space, read through the encrypting client so content arrives
 * decrypted, never as ciphertext. Space members' conversations and uploads stay out.
 */
export function prismaSpaceExportReader(
  prisma: PrismaClient,
  artifacts: ArtifactStore,
  owner: Pick<Actor, "spaceId" | "userId">,
  signal?: AbortSignal,
): SpaceExportReader {
  const scope = { spaceId: owner.spaceId, userId: owner.userId };
  const threadWhere = {
    ...scope,
    memberUserId: null,
    deleteAfter: null,
    externalConversationId: null,
    OR: [{ botId: { not: null } }, { taskBotId: { not: null } }, { groupId: { not: null } }],
  };
  const skillWhere = { ...scope, source: "user" };
  return {
    space: async () => {
      const row = await prisma.space.findUniqueOrThrow({
        where: { id: owner.spaceId },
        select: { id: true, name: true },
      });
      return row;
    },
    counts: async () => {
      const [micos, skills, routines, workflows, memoryNotes, conversations] = await Promise.all([
        prisma.bot.count({ where: scope }),
        prisma.agentSkill.count({ where: skillWhere }),
        prisma.routine.count({ where: scope }),
        prisma.workflow.count({ where: scope }),
        prisma.memoryDocument.count({ where: scope }),
        prisma.thread.count({ where: threadWhere }),
      ]);
      return { micos, skills, routines, workflows, memoryNotes, conversations };
    },
    bots: (take) =>
      prisma.bot.findMany({
        where: scope,
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        take,
        select: {
          id: true,
          name: true,
          title: true,
          description: true,
          instructions: true,
          color: true,
          archivedAt: true,
          parentBotId: true,
          modelProvider: true,
          modelId: true,
          thinkingLevel: true,
          agentEngine: true,
          taskConcurrency: true,
          notifyOnFinish: true,
          autoSpeak: true,
          voiceId: true,
          selfUpdateInstructions: true,
          disabledBuiltinTools: true,
          teamChatRules: true,
          memoryScope: true,
        },
      }),
    skillPins: () =>
      prisma.botSkillPin.findMany({
        where: scope,
        select: { botId: true, skillId: true, revision: true },
      }),
    skills: (take) =>
      prisma.agentSkill.findMany({
        where: skillWhere,
        orderBy: { name: "asc" },
        take,
        select: { id: true, name: true, description: true, content: true, revision: true },
      }),
    routines: (take) =>
      prisma.routine.findMany({
        where: scope,
        orderBy: { createdAt: "asc" },
        take,
        select: {
          id: true,
          botId: true,
          name: true,
          prompt: true,
          crons: true,
          timezone: true,
          active: true,
          notify: true,
          isolatedBrowser: true,
          webhookEnabled: true,
          webhookEventType: true,
          webhookFilters: true,
          watch: true,
          modelProvider: true,
          modelId: true,
          thinkingLevel: true,
        },
      }),
    workflows: (take) =>
      prisma.workflow.findMany({
        where: scope,
        orderBy: { createdAt: "asc" },
        take,
        select: {
          id: true,
          name: true,
          version: true,
          active: true,
          archivedAt: true,
          graph: true,
        },
      }),
    memory: (take) =>
      prisma.memoryDocument.findMany({
        where: scope,
        orderBy: { path: "asc" },
        take,
        select: {
          id: true,
          spaceId: true,
          userId: true,
          botId: true,
          taskThreadId: true,
          scope: true,
          path: true,
          inclusion: true,
          userControlled: true,
          content: true,
          updatedAt: true,
        },
      }),
    groups: () =>
      prisma.chatGroup.findMany({
        where: scope,
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          purpose: true,
          leadBotId: true,
          archivedAt: true,
          members: { select: { botId: true }, orderBy: { createdAt: "asc" } },
        },
      }),
    threads: (take) =>
      prisma.thread.findMany({
        where: threadWhere,
        orderBy: { createdAt: "asc" },
        take,
        select: {
          id: true,
          botId: true,
          taskBotId: true,
          groupId: true,
          title: true,
          startedBy: true,
          archivedAt: true,
          createdAt: true,
        },
      }),
    messages: async (threadId, take) => {
      signal?.throwIfAborted();
      const [rows, total] = await Promise.all([
        take
          ? prisma.message.findMany({
              where: { threadId },
              orderBy: { seq: "desc" },
              take,
              select: {
                id: true,
                threadId: true,
                seq: true,
                role: true,
                botId: true,
                createdAt: true,
                blocks: true,
              },
            })
          : Promise.resolve([]),
        prisma.message.count({ where: { threadId } }),
      ]);
      return { rows, total };
    },
    artifacts: (ids) =>
      prisma.artifact.findMany({
        where: { ...scope, id: { in: ids }, memberUserId: null },
        select: {
          id: true,
          botId: true,
          name: true,
          mimeType: true,
          size: true,
          hash: true,
          storageKey: true,
        },
      }),
    artifactBytes: (row) => {
      const operationId = `space-export:${row.id}`;
      return artifacts.get(row.storageKey, {
        operationId,
        traceId: operationId,
        spaceId: owner.spaceId,
        userId: owner.userId,
        botId: row.botId ?? row.id,
        signal: signal ?? new AbortController().signal,
      });
    },
  };
}

/**
 * Exports one of the actor's Spaces for its owner: membership and the owner role are read
 * first, outside the target Space, then everything is read as that Space's tenant.
 */
export async function exportSpaceForOwner(
  deps: { prisma: PrismaClient; artifacts: ArtifactStore },
  actor: Actor,
  spaceId: string,
  options: { signal?: AbortSignal; limits?: SpaceExportLimits; actorName?: string | null } = {},
): Promise<SpaceArchive> {
  const membership = await deps.prisma.spaceMember.findFirst({
    where: { spaceId, userId: actor.userId },
    select: { role: true, space: { select: { deletingAt: true } } },
  });
  if (!membership || membership.space.deletingAt) throw new SpaceExportNotFoundError();
  if (spaceRoleOf(membership.role) !== "owner") throw new SpaceExportForbiddenError();
  const owner = { spaceId, userId: actor.userId };
  const archive = await runAsTenant(owner, () =>
    buildSpaceArchive(prismaSpaceExportReader(deps.prisma, deps.artifacts, owner, options.signal), {
      limits: options.limits,
      signal: options.signal,
    }),
  );
  await recordSecurityEvent({
    type: "space.exported",
    userId: actor.userId,
    spaceId,
    metadata: {
      actorName: options.actorName ?? null,
      micos: archive.micos.length,
      conversations: archive.conversations.length,
      // "messages" would be dropped as a content-like key.
      lines: archive.conversations.reduce((sum, item) => sum + item.messages.length, 0),
      attachmentsIncluded: archive.attachments.filter((item) => item.contentBase64).length,
      complete: archive.complete,
    },
  });
  return archive;
}

export class SpaceExportNotFoundError extends Error {
  constructor() {
    super("Space not found");
    this.name = "SpaceExportNotFoundError";
  }
}
