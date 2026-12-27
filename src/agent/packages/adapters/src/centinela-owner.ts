import type { PrismaClient } from "@mycellios/db";

const ataulaPrefix =
  "Autorizo a Centinela solo a revisar en Boat el ensayo de restauración de la API de Ataula y el registro conjunto de su API y web, sin firmar ni desplegar, hasta ";
const commercialPrefix =
  "Autorizo a Centinela solo a revisar recuperaciones de DualClean web, Hotel Nordic API y PontPay API y web en Boat, sin firmar ni desplegar, hasta ";
const windowMs = 2 * 60 * 60 * 1000;

type Owner = { botId: string; spaceId: string; userId: string };

// Only the latest owner message in the primary chat can opt in. Inspect the
// origin after ordering so later messages (including cancellation) win.
export async function readCentinelaOptIn(
  prisma: PrismaClient,
  scope: Owner,
  project: "commercial" | "ataula" = "commercial",
) {
  if (scope.botId !== "cmy4zjjjfpbqaqn1vlt4ehyxu") return null;
  const thread = await prisma.thread.findFirst({
    where: {
      ...scope,
      taskBotId: null,
      groupId: null,
      externalConversationId: null,
      memberUserId: null,
      archivedAt: null,
      deleteAfter: null,
      bot: { archivedAt: null, userId: scope.userId, spaceId: scope.spaceId },
    },
    select: {
      id: true,
      contextStartSeq: true,
      messages: {
        where: { role: "user" },
        orderBy: { seq: "desc" },
        take: 1,
        select: {
          seq: true,
          createdAt: true,
          blocks: true,
          authorUserId: true,
          browserSessionKey: true,
          sourceRuns: {
            where: { ...scope, trigger: "user", requestedByUserId: null },
            select: { threadId: true },
            take: 1,
          },
        },
      },
    },
  });
  const message = thread?.messages[0];
  if (
    !thread ||
    !message ||
    message.seq < thread.contextStartSeq ||
    !message.browserSessionKey ||
    message.authorUserId !== null ||
    message.sourceRuns[0]?.threadId !== thread.id
  )
    return null;
  const { blocks, createdAt: grantedAt } = message;
  if (!Array.isArray(blocks) || blocks.length !== 1) return null;
  const prefix = project === "ataula" ? ataulaPrefix : commercialPrefix;
  const [block] = blocks;
  if (
    !block ||
    typeof block !== "object" ||
    Array.isArray(block) ||
    block.kind !== "text" ||
    typeof block.text !== "string" ||
    !block.text.startsWith(prefix)
  )
    return null;
  const stamp = block.text.slice(prefix.length);
  const expiresAt = new Date(stamp);
  const now = Date.now();
  if (
    !Number.isFinite(expiresAt.getTime()) ||
    expiresAt.toISOString() !== stamp ||
    grantedAt.getTime() > now ||
    expiresAt.getTime() <= now ||
    expiresAt.getTime() - grantedAt.getTime() > windowMs
  )
    return null;
  return { grantedAt, expiresAt };
}
