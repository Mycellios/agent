// Linux PRE only. Share the personal account's nc-boat lock, guard and daily job ledger.
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

export async function reservePreBoat(
  state: string,
  qaRunId: string,
  expires: number,
  currentLimits: () => Promise<unknown>,
) {
  const lock = await open(
    join(state, "lock"),
    constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await lock.stat()).isFile()) throw new Error();
    // flock on the inherited open file description lasts until the parent closes its handle.
    execFileSync("/usr/bin/flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "ignore", lock.fd],
      env: {},
    });
    const seconds = Math.ceil((expires - Date.now()) / 1000);
    if (seconds <= 0 || seconds > 480) throw new Error();
    async function check() {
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
    return {
      seconds,
      check,
      async close(stopped: boolean) {
        try {
          if (stopped) await writeFile(join(job, "stopped"), "", { flag: "wx", mode: 0o600 });
        } finally {
          await lock.close();
        }
      },
    };
  } catch (error) {
    await lock.close();
    throw error;
  }
}
