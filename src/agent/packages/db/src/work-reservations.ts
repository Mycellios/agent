import { ANY_PC_MACHINE, type WorkReservation } from "@mycellios/core";
import type { Prisma } from "./client.js";

/**
 * Delegated work reservations (specs/mico-progress/spec.md, Reservations): where each task runs
 * and which running tasks hold theirs. Read by the work reconciler and by the delegated-work list.
 */
type Scope = { spaceId: string; userId: string };

/** Dispatch and admission of a returning PC both use this transaction lock. */
export async function lockWorkReservations(tx: Prisma.TransactionClient, scope: Scope) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`work:${scope.spaceId}:${scope.userId}`}, 0))`;
}


/** The task columns a reservation reads. */
export type ReservationTask = { id: string; botId: string; resources: string[]; delegatedRunId: string | null; returnRunId: string | null };
export const RESERVATION_TASK_SELECT = { id: true, botId: true, resources: true, delegatedRunId: true, returnRunId: true } as const;
export type ReservationDb = Pick<Prisma.TransactionClient, "bot" | "desktopBotDevice" | "run">;
export type HeldReservation = WorkReservation & { id: string };

/**
 * A delegated task's first turn that waits for its away PC and has not begun (specs/pc-away-work):
 * queued, or claimed but not admitted yet, with runs.waitingForDevice still set.
 */
const PARKED_FIRST_TURN = {
  trigger: "delegated_task", startedAt: null, waitingForDevice: { not: null }, status: { in: ["queued", "leased", "running"] },
} satisfies Prisma.RunWhereInput;

/**
 * A delegated task whose current turn stopped to ask its owner (a question, a plan or an approval)
 * and waits for the answer. Nothing of it runs and the answer may take hours, so it holds no
 * reservation either: the same rule as a task parked for its away PC. Its next turn takes them
 * again before it goes on (holdResumedWorkRun). `waiting_takeover` is not here: the person is
 * using the machine's browser or screen, so the reservation is really in use.
 */
const ASKING_TURN = { status: "waiting_input" } satisfies Prisma.RunWhereInput;

/**
 * Where each Mico's delegated work runs, for its machine-local reservations: its server computer
 * (`computer:<id>`, shared by the Micos of a Team computer), its home PC (`pc:<device key>`) or,
 * for a This PC Mico without a home, any of its owner's PCs. A Mico without a computer is left
 * out: unknown, so its reservations conflict as before.
 */
export async function workMachines(db: ReservationDb, scope: Scope, botIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(botIds)];
  if (!ids.length) return new Map();
  const [bots, homes] = await Promise.all([
    db.bot.findMany({ where: { ...scope, id: { in: ids } }, select: { id: true, computer: { select: { id: true, kind: true } } } }),
    db.desktopBotDevice.findMany({ where: { ...scope, botId: { in: ids } }, select: { botId: true, deviceKey: true } }),
  ]);
  const home = new Map(homes.map(row => [row.botId, row.deviceKey]));
  return new Map(bots.flatMap(bot => {
    if (!bot.computer) return [];
    if (bot.computer.kind !== "desktop") return [[bot.id, `computer:${bot.computer.id}`] as const];
    const device = home.get(bot.id);
    return [[bot.id, device ? `pc:${device}` : ANY_PC_MACHINE] as const];
  }));
}

/**
 * The tasks among these that hold no reservation although they are running: the current turn is
 * a first turn parked for an away PC (nothing of it runs and the PC may stay away for days; it
 * takes its reservations again before that turn starts, admitParkedWorkRun) or it waits for an
 * answer from the person (ASKING_TURN; it takes them again when it resumes, holdResumedWorkRun).
 */
export async function parkedWorkTasks(db: Pick<Prisma.TransactionClient, "run">, scope: Scope,
  tasks: ReadonlyArray<Pick<ReservationTask, "id" | "delegatedRunId" | "returnRunId">>): Promise<Set<string>> {
  const current = new Map(tasks.flatMap(task => {
    const runId = task.delegatedRunId ?? task.returnRunId;
    return runId ? [[runId, task.id] as const] : [];
  }));
  if (!current.size) return new Set();
  const parked = await db.run.findMany({ where: { ...scope, id: { in: [...current.keys()] }, OR: [PARKED_FIRST_TURN, ASKING_TURN] }, select: { id: true } });
  return new Set(parked.map(run => current.get(run.id)!));
}

/** The reservations running tasks hold: their resources on their machines, except parked first turns. */
export async function heldReservations(db: ReservationDb, scope: Scope, running: readonly ReservationTask[],
  machines: ReadonlyMap<string, string>): Promise<HeldReservation[]> {
  const parked = await parkedWorkTasks(db, scope, running);
  return running.filter(task => !parked.has(task.id))
    .map(task => ({ id: task.id, resources: task.resources, machine: machines.get(task.botId) }));
}
