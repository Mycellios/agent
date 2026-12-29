import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { crc32 } from "node:zlib";
import type { ArtifactStore } from "@mycellios/adapter-kit";
import { MessageBlock } from "@mycellios/contracts";
import { lockRequestOfRecipientRun, type PrismaClient } from "@mycellios/db";

const CHUNK = 7 * 1024 * 1024;
const MAX_ARCHIVE = 8 * 1024 * 1024;
const MAX_VIDEO = 20 * 1024 * 1024;

type Policy = Readonly<{ spaceId: string; userId: string; senderId: string; recipientId: string }>;
type ActiveRun = Readonly<{
  id: string;
  threadId: string;
  sourceMessageId: string;
  leaseOwner: string;
  leaseFence: number;
}>;

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("private_reel_rejected");
}

// Only the one-member ZIP_STORED layout emitted by nereo-transfer.py pack.
// Check both directories and the exact end offset. No decompressor or filesystem.
function readPart(raw: Buffer, size: number, total: number, sha256: string) {
  const nameLength = `part-1-of-${total}-${sha256}.bin`.length;
  const start = 30 + nameLength;
  const end = raw.length - 22;
  const central = end - 46 - nameLength;
  requireValid(central > start && raw.length <= MAX_ARCHIVE);
  const index = raw[30 + "part-".length]! - 48;
  const name = Buffer.from(`part-${index}-of-${total}-${sha256}.bin`);
  const chunk = raw.subarray(start, central);
  const u16 = (offset: number) => raw.readUInt16LE(offset);
  const u32 = (offset: number) => raw.readUInt32LE(offset);
  requireValid(
    index >= 1 &&
      index <= total &&
      chunk.length === Math.min(CHUNK, size - (index - 1) * CHUNK) &&
      u32(0) === 0x04034b50 &&
      u32(6) === 0 && // no flags or compression
      u32(14) === crc32(chunk) &&
      u32(18) === chunk.length &&
      u32(22) === chunk.length &&
      u16(26) === nameLength &&
      u16(28) === 0 &&
      raw.subarray(30, start).equals(name) &&
      u32(central) === 0x02014b50 &&
      raw.subarray(central + 6, central + 32).equals(raw.subarray(4, 30)) &&
      u16(central + 32) === 0 &&
      u16(central + 34) === 0 &&
      u32(central + 42) === 0 &&
      raw.subarray(central + 46, end).equals(name) &&
      u32(end) === 0x06054b50 &&
      u32(end + 4) === 0 &&
      u16(end + 8) === 1 &&
      u16(end + 10) === 1 &&
      u32(end + 12) === end - central &&
      u32(end + 16) === central &&
      u16(end + 20) === 0,
  );
  return { index, chunk };
}

async function bind(prisma: PrismaClient, policy: Policy, run: ActiveRun) {
  const { spaceId, userId, senderId, recipientId } = policy;
  const scope = { spaceId, userId };
  const privateThread = (botId: string) => ({
    ...scope,
    botId,
    groupId: null,
    memberUserId: null,
    externalConversationId: null,
    archivedAt: null,
    deleteAfter: null,
    channelMembers: { none: {} },
    bot: { ...scope, archivedAt: null },
  });
  return prisma.$transaction(async (tx) => {
    const locked = await lockRequestOfRecipientRun(tx, run.id);
    requireValid(locked);
    const { request, recipientId: rowId } = locked;
    const [recipient] = request.recipients;
    requireValid(
      request.spaceId === spaceId &&
        request.userId === userId &&
        request.senderBotId === senderId &&
        !request.groupId &&
        !request.settledAt &&
        !request.resumeRunId &&
        request.recipients.length === 1 &&
        recipient?.id === rowId &&
        recipient.botId === recipientId &&
        recipient.runId === run.id &&
        recipient.state === "asked" &&
        !recipient.answerMessageId,
    );
    const active = await tx.run.findFirst({
      where: {
        ...scope,
        id: run.id,
        botId: recipientId,
        threadId: run.threadId,
        trigger: "bot_message",
        status: "running",
        requestedByUserId: null,
        botOutcomeReturnedAt: null,
        leaseOwner: run.leaseOwner,
        leaseFence: run.leaseFence,
        leaseExpiresAt: { gt: new Date() },
        thread: privateThread(recipientId),
        sourceMessageId: run.sourceMessageId,
        botMessageRecipient: { ...scope, id: rowId, settledAt: null },
      },
      select: { sourceMessageId: true },
    });
    requireValid(active?.sourceMessageId);
    const incoming = await tx.message.findFirst({
      where: {
        id: active.sourceMessageId,
        threadId: run.threadId,
        runId: run.id,
        role: "user",
        botId: null,
        authorUserId: null,
        replyToMessageId: null,
      },
      select: { blocks: true },
    });
    requireValid(Array.isArray(incoming?.blocks) && incoming.blocks.length <= 4);
    const [received, ...files] = incoming.blocks.map((block) => MessageBlock.parse(block));
    requireValid(
      received?.kind === "bot_message_received" &&
        received.fromBotId === senderId &&
        received.intent === "request" &&
        received.hop === 1 &&
        received.recipientCount === undefined &&
        received.returnToMessageId,
    );
    const match = /^FINAL_REEL SOLO_PRUEBA\nbytes=([1-9][0-9]{0,7})\nsha256=([0-9a-f]{64})$/.exec(
      received.text,
    );
    requireValid(match);
    const bytes = Number(match[1]);
    const sha256 = match[2]!;
    const total = Math.ceil(bytes / CHUNK);
    requireValid(bytes <= MAX_VIDEO && files.length === total);

    const origin = await tx.botMessageRequest.findUnique({
      where: { id: request.id },
      select: { senderRunId: true },
    });
    const senderRunId = origin?.senderRunId;
    requireValid(senderRunId);
    const sender = await tx.run.findFirst({
      where: {
        ...scope,
        id: senderRunId,
        botId: senderId,
        threadId: request.senderThreadId,
        thread: privateThread(senderId),
        requestedByUserId: null,
        trigger: "user",
        status: { in: ["running", "completed"] },
      },
      select: { id: true },
    });
    requireValid(sender);
    const outgoing = await tx.message.findFirst({
      where: {
        id: received.returnToMessageId,
        threadId: request.senderThreadId,
        role: "bot",
        runId: sender.id,
        botId: senderId,
        replyToMessageId: null,
        authorUserId: null,
      },
      select: { blocks: true },
    });
    requireValid(
      Array.isArray(outgoing?.blocks) &&
        isDeepStrictEqual(outgoing.blocks.slice(1), incoming.blocks.slice(1)),
    );
    const sent = MessageBlock.parse(outgoing.blocks[0]);
    requireValid(
      sent.kind === "bot_message_sent" &&
        sent.toBotId === recipientId &&
        sent.intent === "request" &&
        sent.recipients === undefined &&
        sent.text === received.text,
    );
    const ids = files.map((file) => {
      requireValid(
        file.kind === "file" &&
          file.mimeType === "application/zip" &&
          file.size > 0 &&
          file.size <= MAX_ARCHIVE,
      );
      return file.artifactId;
    });
    const artifacts = await tx.artifact.findMany({
      where: {
        ...scope,
        id: { in: ids },
        botId: senderId,
        runId: sender.id,
        groupId: null,
        memberUserId: null,
      },
      select: { id: true, storageKey: true, name: true, mimeType: true, size: true, hash: true },
      orderBy: { id: "asc" },
    });
    requireValid(
      artifacts.length === total && new Set(artifacts.map((a) => a.storageKey)).size === total,
    );
    for (const artifact of artifacts) {
      const file = files[ids.indexOf(artifact.id)];
      requireValid(
        file?.kind === "file" &&
          file.size === artifact.size &&
          file.name === artifact.name &&
          file.mimeType === artifact.mimeType &&
          /^(?:object:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
            artifact.storageKey,
          ),
      );
    }
    return {
      requestId: request.id,
      senderRunId,
      outboundId: received.returnToMessageId,
      bytes,
      sha256,
      artifacts,
    };
  });
}

/**
 * Test host only, deliberately absent from executor, package exports and tools.
 * No settlement here. The normal result path would queue a new turn for the sender.
 * A repeated inspection returns the same measurement without sending anything.
 */
export async function inspectPrivateReel(
  host: { prisma: PrismaClient; artifacts: Pick<ArtifactStore, "getBounded">; testPolicy?: Policy },
  activeRun: ActiveRun,
) {
  const { prisma, artifacts, testPolicy } = host;
  if (!testPolicy) return null;
  try {
    const policy = { ...testPolicy };
    const run = { ...activeRun };
    const { spaceId, userId, senderId, recipientId } = policy;
    requireValid(
      process.env.NODE_ENV === "test" &&
        artifacts.getBounded &&
        senderId !== recipientId &&
        [
          spaceId,
          userId,
          senderId,
          recipientId,
          run.id,
          run.threadId,
          run.sourceMessageId,
          run.leaseOwner,
        ].every(
          (id) => typeof id === "string" && id.length > 0 && id.length <= 256 && id.trim() === id,
        ) &&
        Number.isSafeInteger(run.leaseFence) &&
        run.leaseFence > 0,
    );
    const bound = await bind(prisma, policy, run);
    const { bytes, sha256 } = bound;
    const parts = new Map<number, Buffer>();
    for (const artifact of bound.artifacts) {
      const data = await artifacts.getBounded(
        artifact.storageKey,
        {
          spaceId,
          userId,
          botId: senderId,
          runId: bound.senderRunId,
          operationId: artifact.id,
          traceId: run.id,
          signal: AbortSignal.timeout(10_000),
        },
        artifact.size,
      );
      requireValid(data.byteLength === artifact.size);
      const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      requireValid(createHash("sha256").update(raw).digest("hex") === artifact.hash);
      const { index, chunk } = readPart(raw, bytes, bound.artifacts.length, sha256);
      requireValid(!parts.has(index));
      parts.set(index, chunk);
    }
    requireValid(parts.get(1)?.subarray(4, 8).equals(Buffer.from("ftyp")));
    const hash = createHash("sha256");
    let measured = 0;
    for (let i = 1; i <= parts.size; i++) {
      const chunk = parts.get(i)!;
      measured += chunk.length;
      hash.update(chunk);
    }
    const digest = hash.digest("hex");
    requireValid(measured === bytes && digest === sha256);
    // Do not hold the request lock across storage I/O. Recovery can move the
    // source message and recipient together to a new run during that window.
    requireValid(isDeepStrictEqual(bound, await bind(prisma, policy, run)));
    return { mode: "SOLO_PRUEBA" as const, bytes: measured, sha256: digest };
  } catch {
    return null;
  }
}
