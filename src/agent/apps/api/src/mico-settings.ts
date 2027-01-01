import {
  type Actor,
  MicoOverrides,
  type MicoSettingsState,
  type MicoSettingsUpdate,
  readMicoDefaults,
  readMicoOverrides,
} from "@mycellios/contracts";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { appendEventInTransaction, withTransactionRetry } from "@mycellios/db";
import { ORPCError } from "@orpc/server";

type Store = Pick<Prisma.TransactionClient, "user" | "bot">;
export async function micoSettingsState(db: Store, actor: Actor): Promise<MicoSettingsState> {
  const [user, bots] = await Promise.all([
    db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: {
        micoDefaults: true,
        automaticModel: true,
        autoContinue: true,
        micoSettingsVersion: true,
      },
    }),
    db.bot.findMany({
      where: { userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
      select: { id: true, micoPreferences: true, autoContinue: true },
    }),
  ]);
  return {
    ownerId: actor.userId,
    spaceId: actor.spaceId,
    revision: user.micoSettingsVersion,
    defaults: {
      ...readMicoDefaults(user.micoDefaults),
      automaticModel: user.automaticModel,
      autoContinue: user.autoContinue,
    },
    bots: bots.map((bot) => {
      const preferences = readMicoOverrides(bot.micoPreferences);
      if (bot.autoContinue == null) delete preferences.autoContinue;
      else preferences.autoContinue = bot.autoContinue;
      return { id: bot.id, preferences };
    }),
  };
}

/** Owner settings are never part of update_bot or a model-facing tool. */
export function updateMicoSettings(db: PrismaClient, actor: Actor, input: MicoSettingsUpdate) {
  return db.$transaction(async (tx) => {
    const locked = await tx.user.updateMany({
      where: { id: actor.userId, micoSettingsVersion: input.revision },
      data: { micoSettingsVersion: { increment: 1 } },
    });
    if (locked.count !== 1)
      throw new ORPCError("CONFLICT", {
        message: "Preferences changed elsewhere. Reload and try again.",
      });
    if (input.kind === "defaults") {
      const { planAutoStartSeconds, automaticModel, autoContinue, ...patch } = input.patch;
      const modes = {
        ...(automaticModel === undefined ? {} : { automaticModel }),
        ...(autoContinue === undefined ? {} : { autoContinue }),
      };
      if (
        Object.keys(modes).length &&
        planAutoStartSeconds === undefined &&
        !Object.keys(patch).length
      ) {
        // Switching modes never rewrites the strict JSON read by older servers.
        await tx.user.update({ where: { id: actor.userId }, data: modes });
        return micoSettingsState(tx, actor);
      }
      const user = await tx.user.findUniqueOrThrow({
        where: { id: actor.userId },
        select: { micoDefaults: true },
      });
      const {
        planAutoStartSeconds: savedWait,
        paidBackup,
        autoContinue: _mode,
        ...defaults
      } = { ...readMicoDefaults(user.micoDefaults), ...patch };
      if (patch.followUps)
        defaults.followUpProfileAt = Math.max(Date.now(), (defaults.followUpProfileAt ?? 0) + 1);
      // 0 is "start at once", the unset default: never store it, so older servers can read the row.
      const wait =
        planAutoStartSeconds === undefined
          ? savedWait
          : planAutoStartSeconds === 0
            ? undefined
            : planAutoStartSeconds;
      await tx.user.update({
        where: { id: actor.userId },
        data: {
          ...modes,
          micoDefaults: {
            ...defaults,
            ...(wait !== undefined ? { planAutoStartSeconds: wait } : {}),
            ...(paidBackup ? { paidBackup: true } : {}),
          },
        },
      });
    } else {
      const bots = await tx.bot.findMany({
        where: {
          userId: actor.userId,
          spaceId: actor.spaceId,
          archivedAt: null,
          ...(input.kind === "bot" ? { id: input.botId } : {}),
        },
        select: { id: true, micoPreferences: true },
        // Rows are locked in id order, as the morning brief locks them, so two writers never cross.
        orderBy: { id: "asc" },
      });
      if (input.kind === "bot" && bots.length !== 1) throw new ORPCError("NOT_FOUND");
      for (const bot of bots) {
        if (input.key === "autoContinue") {
          await tx.bot.update({
            where: { id: bot.id, userId: actor.userId, spaceId: actor.spaceId },
            data: { autoContinue: input.value },
          });
          continue;
        }
        // Same row lock as the pending-review record, so a concurrent writer is not overwritten
        // by this read of the whole preferences object.
        await tx.$queryRaw`SELECT id FROM bots WHERE id = ${bot.id} FOR UPDATE`;
        const fresh = await tx.bot.findUniqueOrThrow({
          where: { id: bot.id },
          select: { micoPreferences: true },
        });
        // Preferences this server cannot read are never rewritten: that would erase the person's other settings.
        const readable =
          fresh.micoPreferences == null
            ? { success: true as const, data: {} as MicoOverrides }
            : MicoOverrides.safeParse(fresh.micoPreferences);
        if (!readable.success) {
          if (input.kind === "bot")
            throw new ORPCError("CONFLICT", {
              message:
                "This Mico's preferences were saved by a newer version. Update the app and try again.",
            });
          continue;
        }
        const preferences = readable.data;
        if (input.value === null) delete preferences[input.key];
        else preferences[input.key] = input.value;
        await tx.bot.update({
          where: { id: bot.id, userId: actor.userId, spaceId: actor.spaceId },
          data: { micoPreferences: preferences },
        });
      }
    }
    return micoSettingsState(tx, actor);
  });
}

/** One field, all owned Micos in the selected Space; no instruction/profile replacement. */
export async function applyMicoBusyMode(
  db: PrismaClient,
  actor: Actor,
  mode: "queue" | "steer" | null,
  notify: (threadId: string, seq: number) => Promise<unknown>,
) {
  const changes = await withTransactionRetry(() =>
    db.$transaction(async (tx) => {
      const bots = await tx.bot.findMany({
        where: { userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
        select: {
          id: true,
          name: true,
          title: true,
          description: true,
          thread: { select: { id: true } },
        },
        orderBy: { id: "asc" },
      });
      // Follow the normal bot-update lock order: thread before bot.
      for (const bot of bots)
        if (bot.thread)
          await tx.thread.update({
            where: { id: bot.thread.id, userId: actor.userId, spaceId: actor.spaceId },
            data: { nextMessageSeq: { increment: 0 } },
            select: { id: true },
          });
      const events: { threadId: string; seq: number }[] = [];
      for (const bot of bots) {
        await tx.bot.update({
          where: { id: bot.id, userId: actor.userId, spaceId: actor.spaceId },
          data: { busyMessageMode: mode },
        });
        if (bot.thread) {
          const event = await appendEventInTransaction(tx, {
            spaceId: actor.spaceId,
            threadId: bot.thread.id,
            botId: bot.id,
            type: "bot.updated",
            payload: {
              botId: bot.id,
              name: bot.name,
              title: bot.title,
              description: bot.description,
            },
          });
          events.push({ threadId: bot.thread.id, seq: event.seq });
        }
      }
      return events;
    }),
  );
  await Promise.all(
    changes.map((change) => notify(change.threadId, change.seq).catch(() => undefined)),
  );
  return { ok: true as const };
}
