// Linux PRE only. Share the personal account's nc-boat lock, guard and daily job ledger.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const starts = z.object({ remaining: z.int().min(2) });
const limits = z.object({
  ok: z.literal(true),
  activeSandboxPlanKey: z.literal("box_20"),
  subscriptionStatus: z.enum(["trialing", "active"]),
  subscriptionCurrentPeriodEnd: z.iso.datetime({ offset: true }),
  canStart: z.literal(true),
  activeSandboxes: z.literal(0),
  wallet: z.object({ balanceDollars: z.literal(0) }),
  keepGoing: z.object({ mode: z.literal("fail") }),
  nextStartDollars: z.literal(0),
  starts: z.object({ minute: starts, hour: starts, day: starts }),
  subscriptionQuotaSeconds: z.int().positive().max(2_000_000),
  subscriptionRemainingSeconds: z.int().positive(),
  trialComputeCapSeconds: z.int().nonnegative().nullish(),
  trialComputeUsedSeconds: z.int().nonnegative().nullish(),
});

const machineId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const bindingSchema = z
  .strictObject({
    apiKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
    operation: z.enum(["create", "snapshot", "resume", "recover"]),
    sandboxId: machineId.optional(),
  })
  .refine(
    (b) => (b.operation === "resume" || b.operation === "recover") === (b.sandboxId !== undefined),
  );
export type PreBoatBinding = z.infer<typeof bindingSchema>;
export interface PreBoatLease {
  readonly seconds: number;
  check(): Promise<void>;
  close(stopped: boolean): Promise<void>;
}
type Reservation = {
  state: string;
  qaRunId: string;
  expires: number;
  binding: PreBoatBinding;
  claimed: boolean;
  uncertain: boolean;
  closed: AbortController;
  verifyLock(): Promise<void>;
};
const leases = new WeakMap<PreBoatLease, Reservation>();

export async function reservePreBoat(
  state: string,
  qaRunId: string,
  expires: number,
  currentLimits: () => Promise<unknown>,
  binding?: PreBoatBinding,
): Promise<PreBoatLease> {
  const target = binding === undefined ? undefined : bindingSchema.parse(binding);
  if (!Number.isSafeInteger(expires)) throw new Error();
  const closed = new AbortController();
  const lock = await open(
    join(state, "lock"),
    constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const inode = await lock.stat();
    if (!inode.isFile()) throw new Error();
    async function verifyLock() {
      closed.signal.throwIfAborted();
      const current = await stat(join(state, "lock"));
      if (current.ino !== inode.ino || current.dev !== inode.dev) throw new Error();
      closed.signal.throwIfAborted();
    }
    // flock on the inherited open file description lasts until the parent closes its handle.
    execFileSync("/usr/bin/flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "ignore", lock.fd],
      env: {},
    });
    const seconds = Math.ceil((expires - Date.now()) / 1000);
    if (seconds <= 0 || seconds > 480) throw new Error();
    async function check() {
      await verifyLock();
      const guard = z
        .object({ blocked: z.literal(false), time: z.number(), remaining: z.number() })
        .parse(JSON.parse(await readFile(join(state, "guard.json"), "utf8")));
      const started = Date.now();
      const live = limits.parse(await currentLimits());
      const now = Date.now();
      const trial = live.subscriptionStatus === "trialing";
      if (
        now >= expires ||
        now < started ||
        now - started > 10_000 ||
        guard.time * 1000 > now ||
        now - guard.time * 1000 >= 150_000 ||
        guard.remaining < seconds + (trial ? 18_000 : 72_000) ||
        live.subscriptionRemainingSeconds < 72_000 + seconds ||
        live.subscriptionRemainingSeconds > live.subscriptionQuotaSeconds ||
        Date.parse(live.subscriptionCurrentPeriodEnd) <= expires + 600_000 ||
        (trial &&
          (live.trialComputeCapSeconds == null ||
            live.trialComputeUsedSeconds == null ||
            live.trialComputeCapSeconds - live.trialComputeUsedSeconds < 18_000 + seconds))
      )
        throw new Error();
    }
    let recent = 0;
    for (const dir of await readdir(state, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^[0-9].*-/.test(dir.name)) continue;
      const age = Date.now() - (await stat(join(state, dir.name))).ctimeMs;
      if (age < 86_400_000 && ++recent >= 6) throw new Error();
      if (age < 900_000 && !(await stat(join(state, dir.name, "stopped"))).isFile())
        throw new Error();
    }
    await check();
    // Never retry this assignment after a restart or an ambiguous provider response.
    await mkdir(join(state, `qa-${z.uuid().parse(qaRunId).toLowerCase()}`), { mode: 0o700 });
    const job = join(state, `${Math.floor(Date.now() / 1000)}-centinela`);
    await mkdir(job, { mode: 0o700 });
    const directory = await open(state, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    const lease: PreBoatLease = Object.freeze({
      seconds,
      check,
      async close(stopped: boolean) {
        closed.signal.throwIfAborted();
        const record = leases.get(lease);
        closed.abort();
        leases.delete(lease);
        try {
          if (stopped && record?.uncertain) throw new Error("Boat stop unconfirmed");
          if (stopped) await writeFile(join(job, "stopped"), "", { flag: "wx", mode: 0o600 });
        } finally {
          await lock.close();
        }
      },
    });
    if (target)
      leases.set(lease, {
        state,
        qaRunId,
        expires,
        binding: target,
        claimed: false,
        uncertain: false,
        closed,
        verifyLock,
      });
    return lease;
  } catch (error) {
    await lock.close();
    throw error;
  }
}

// PRE never instantiates the general-purpose provider: it retries starts, can
// auto-build snapshots, and can run arbitrary commands. This surface cannot.
export function createPreBoatProvider({
  apiKey,
  state,
  qaRunId,
  lease,
}: {
  apiKey: string;
  state: string;
  qaRunId: string;
  lease: PreBoatLease;
}) {
  const record = leases.get(lease);
  if (
    !record ||
    record.state !== state ||
    record.qaRunId !== qaRunId ||
    record.claimed ||
    !apiKey ||
    createHash("sha256").update(apiKey).digest("hex") !== record.binding.apiKeySha256
  )
    throw new Error("Missing or mismatched PRE Boat reservation");
  const { operation, sandboxId } = record.binding;
  let started: string | undefined;
  let dispatched = false;
  let stopping = false;
  async function request(path: string, signal: AbortSignal, body?: object) {
    signal.throwIfAborted();
    const response = await fetch(`https://boat.dev/api/v1/sandboxes${path}`, {
      signal,
      redirect: "error",
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "X-Boat-Org": "personal",
        "Content-Type": "application/json",
        ...(path === "" ? { "Idempotency-Key": qaRunId } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error("Boat request unconfirmed");
    return response.json() as Promise<unknown>;
  }
  return Object.freeze({
    async start(signal: AbortSignal) {
      if (record.claimed || record.closed.signal.aborted || Date.now() >= record.expires)
        throw new Error();
      record.claimed = true;
      const active = AbortSignal.any([
        signal,
        record.closed.signal,
        AbortSignal.timeout(Math.max(1, record.expires - Date.now())),
      ]);
      if (sandboxId) {
        const { sandbox } = z
          .object({
            sandbox: z.object({
              id: z.literal(sandboxId),
              access: z.literal("owner"),
              holdsCreatorLogins: z.literal(false),
              visibility: z.null(),
              state: z.literal(operation === "recover" ? "error" : "archived"),
              billingMultiplier: z.number().positive().max(1),
              archiveAfter: z.iso.datetime({ offset: true }).nullable(),
            }),
          })
          .parse(await request(`/${sandboxId}`, active));
        if (
          operation === "recover" &&
          (!sandbox.archiveAfter ||
            Date.parse(sandbox.archiveAfter) > record.expires ||
            Date.parse(sandbox.archiveAfter) <= Date.now())
        )
          throw new Error();
      }
      await lease.check();
      await record.verifyLock();
      const ttlSeconds = Math.floor((record.expires - Date.now()) / 1000);
      if (ttlSeconds < 1 || ttlSeconds > lease.seconds) throw new Error();
      active.throwIfAborted();
      record.uncertain = true;
      dispatched = true;
      const body = { ttlSeconds, noEnv: true, type: "default" };
      if (!sandboxId) {
        started = z
          .object({ sandbox: z.object({ id: machineId }) })
          .parse(await request("", active, body)).sandbox.id;
      } else if (operation === "resume") {
        z.object({ ok: z.literal(true), id: z.literal(sandboxId) }).parse(
          await request(`/${sandboxId}/resume`, active, body),
        );
        started = sandboxId;
      } else {
        z.object({ ok: z.literal(true), status: z.literal("recovering") }).parse(
          await request(`/${sandboxId}/recover`, active, {}),
        );
        started = sandboxId;
      }
      active.throwIfAborted();
      return { sandboxId: started, operation };
    },
    async stop(signal: AbortSignal) {
      const confirmedStart = started !== undefined;
      const id = started ?? (dispatched ? sandboxId : undefined);
      if (!id || stopping) throw new Error("Boat stop unconfirmed");
      stopping = true;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
      const operation = z.object({
        id: z.string().min(1),
        status: z.enum(["pending", "failing", "completed"]),
      });
      const accepted = z
        .object({ ok: z.literal(true), id: z.literal(id), stop: operation.optional() })
        .parse(await request(`/${id}/stop`, deadline, {}));
      let operationId = accepted.stop?.id;
      for (;;) {
        const { sandbox } = z
          .object({
            sandbox: z.object({
              id: z.literal(id),
              state: z.string(),
              stop: operation,
            }),
          })
          .parse(await request(`/${id}`, deadline));
        deadline.throwIfAborted();
        operationId ??= sandbox.stop.id;
        if (sandbox.stop.id !== operationId) throw new Error("Boat stop replaced");
        if (sandbox.stop.status === "completed" && sandbox.state === "archived") break;
        await delay(200, undefined, { signal: deadline });
      }
      // A lost resume/recovery reply still requires cleanup, but cannot attest the start.
      if (!confirmedStart) throw new Error("Boat start unconfirmed");
      record.uncertain = false;
      return { sandboxId: id, stopped: true as const };
    },
  });
}
