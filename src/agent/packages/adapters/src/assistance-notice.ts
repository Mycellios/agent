import {
  notificationAllowed,
  type NotificationSettings,
} from "@mycellios/contracts";
import { Prisma, withTransactionRetry, type PrismaClient } from "@mycellios/db";
import { journal, recordId, type Owner } from "./assistance-store.js";
import { access } from "./follow-ups.js";

// A single owner journal arbitrates the toast and the delayed web push.
// Opening the list acknowledges only the exact offer in that rendered view.
export async function followUpNotice(
  db: PrismaClient,
  owner: Owner,
  input: { action: "show" | "read" | "push"; id?: string },
  settings: NotificationSettings,
) {
  const { userId, spaceId } = owner;
  return withTransactionRetry(() =>
    db.$transaction(
      async (tx) => {
        const saved = await journal(tx, owner);
        const notice = saved?.data.notice;
        if (!saved || !notice || (input.id && input.id !== notice.id))
          return null;
        const { botId, threadId, data } = saved;
        const now = new Date();
        if (input.action === "read") {
          if (notice.id !== input.id) return null;
          delete data.notice;
        } else {
          if (
            notice.channel &&
            (input.action !== "push" || notice.channel !== "push")
          )
            return null;
          if (
            !data.controls.contact ||
            now.getTime() - notice.at > 300_000 ||
            !notificationAllowed(settings, botId, "completion")
          )
            return null;
          const session = await access(tx, threadId, now);
          if (
            !session?.notify ||
            session.scope.userId !== userId ||
            session.scope.spaceId !== spaceId ||
            session.scope.botId !== botId ||
            !session.selected
          )
            return null;
          const m = await tx.message.findFirst({
            where: {
              id: notice.id,
              threadId,
              botId,
              role: "bot",
              clientNonce: { startsWith: "follow-up:offer:" },
              thread: { unread: true, userId, spaceId, botId },
            },
            select: { seq: true, thread: { select: { lastReadSeq: true } } },
          });
          if (!m || m.seq <= m.thread.lastReadSeq || m.seq < session.start)
            return null;
          if (notice.channel === "push") return { id: notice.id };
          notice.channel = input.action;
        }
        await tx.localMemoryReview.update({
          where: { id: recordId(owner) },
          data: { result: data },
        });
        return { id: notice.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    ),
  );
}
