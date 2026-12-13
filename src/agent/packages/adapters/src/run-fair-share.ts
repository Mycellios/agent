/**
 * Per-account fairness for direct run dispatch (specs/capacity-and-idle-compaction/spec.md).
 *
 * Every scan offers runnable turns round-robin by account (the paying owner, `runs.userId`),
 * accounts already at their share of live turns last. While the worker is short of capacity
 * (memory admission is declining runs), an account at its share also yields: its new turns stay
 * queued for a later scan while another account has a turn to try, so the capacity that frees up
 * goes to that account first. With capacity to spare, or nobody else waiting, nothing is held.
 * This only orders and defers dispatch: claimMicoRun still admits every run atomically with its
 * unchanged lanes. The share is soft across worker processes (each counts live leases).
 */
export const DEFAULT_ACCOUNT_RUN_SHARE = 8;

/** MYCELLIOS_ACCOUNT_RUN_SHARE: live turns per account before it yields; 0 turns it off. */
export function accountRunShare(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MYCELLIOS_ACCOUNT_RUN_SHARE?.trim();
  if (!raw) return DEFAULT_ACCOUNT_RUN_SHARE;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_ACCOUNT_RUN_SHARE;
}

export interface FairDispatchRow {
  userId: string;
  status: string;
}

/** Accounts that have runnable rows in this batch; fairness needs at least two. */
export function contendingAccounts(rows: readonly FairDispatchRow[]): string[] {
  return [...new Set(rows.map((row) => row.userId))];
}

/**
 * Orders a scan's runnable rows round-robin by account (oldest first within each account), new
 * turns of accounts already at their share last. With `hold`, those turns are left out while
 * another account has a turn to try. Resumptions (anything not `queued`) always keep their place:
 * they already began. Accounts that all reached their share keep their turns, since nobody else
 * is waiting for that capacity.
 */
export function fairDispatchOrder<Row extends FairDispatchRow>(
  rows: readonly Row[],
  live: ReadonlyMap<string, number>,
  share: number,
  hold = true,
): { rows: Row[]; deferred: number } {
  if (share <= 0 || contendingAccounts(rows).length < 2) return { rows: [...rows], deferred: 0 };
  const queues = new Map<string, Row[]>();
  for (const row of rows) {
    const queue = queues.get(row.userId);
    if (queue) queue.push(row);
    else queues.set(row.userId, [row]);
  }
  const counted = new Map(live);
  const admitted: Row[] = [];
  const over: Row[] = [];
  for (let round = 0; admitted.length + over.length < rows.length; round += 1) {
    for (const [account, queue] of queues) {
      const row = queue[round];
      if (!row) continue;
      const running = counted.get(account) ?? 0;
      if (row.status !== "queued" || running < share) {
        admitted.push(row);
        counted.set(account, running + 1);
      } else over.push(row);
    }
  }
  const waitingOthers = (account: string) => admitted.some((row) => row.userId !== account);
  const kept = hold ? over.filter((row) => !waitingOthers(row.userId)) : over;
  return { rows: [...admitted, ...kept], deferred: over.length - kept.length };
}
