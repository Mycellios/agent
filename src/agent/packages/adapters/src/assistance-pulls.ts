import { z } from "zod";
import type { Read } from "./assistance-sources.js";
import { fingerprint } from "./assistance-store.js";
import type { Source } from "./follow-up-policy.js";
const week = 7 * 86400000;
type Watch = {
  id: string;
  source: string;
  hash: string;
  threadId: string;
  until: number;
  stopped: boolean;
  next: number;
  failure?: string;
  error?: boolean;
  closed?: boolean;
};
export function watches(messages: Source[], threads: Map<string, string>, prior: Watch[], now: number) {
  const byId = new Map(prior.map((w) => [w.id, w]));
  const hashes = new Map(messages.map((m) => [m.id, fingerprint(m)]));
  const found = new Map<string, Watch>();
  for (const message of [...messages].reverse()) {
    for (const link of message.text.matchAll(
      /(?:^|[\s(<])https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100})\/pull\/([1-9]\d{0,8})(?=$|[\s)>?#,]|\.(?:\s|$))/gi,
    )) {
      const repo = link[1]!.toLowerCase();
      if (/\/\.{1,2}$/.test(repo)) continue;
      const id = repo + "#" + link[2];
      if (found.has(id)) continue;
      const old = byId.get(id);
      if (old && hashes.get(old.source) === old.hash) {
        if (old.until > now) found.set(id, old);
        continue;
      }
      if (Date.parse(message.at) + week <= now) continue;
      found.set(id, {
        id,
        source: message.id,
        hash: hashes.get(message.id)!,
        threadId: threads.get(message.id)!,
        until: Date.parse(message.at) + week,
        stopped: old?.stopped ?? false,
        ...(old?.closed ? { closed: true } : {}),
        next: 0,
      });
    }
  }
  const rows = [...found.values()];
  // Keep closed ids until expiry so a refresh cannot rediscover the same link.
  return [
    ...rows.filter((w) => !w.closed && !w.stopped).slice(0, 5),
    ...rows.filter((w) => !w.closed && w.stopped).sort((a, b) => b.until - a.until),
    ...rows.filter((w) => w.closed),
  ];
}
const pull = z.object({
  number: z.number(),
  state: z.enum(["open", "closed"]),
  merged: z.boolean(),
  base: z.object({ repo: z.object({ full_name: z.string() }) }),
  head: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }),
});
const suites = z.object({
  total_count: z.number().int().nonnegative(),
  check_suites: z
    .array(
      z.object({
        head_sha: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
    )
    .max(100),
});
async function status(read: Read, id: string) {
  const [owner, repo, n] = id.split(/[/#]/);
  const details = z
    .object({ data: pull })
    .parse(await read("GITHUB_GET_A_PULL_REQUEST", { owner, repo, pull_number: Number(n) })).data;
  if (details.number !== Number(n) || details.base.repo.full_name.toLowerCase() !== owner + "/" + repo)
    throw Error("Wrong pull");
  if (details.state !== "open" || details.merged) return { closed: true };
  const ref = details.head.sha;
  const checks = z
    .object({ data: suites })
    .parse(
      await read("GITHUB_LIST_CHECK_SUITES_FOR_A_GIT_REFERENCE", { owner, repo, ref, per_page: 100 }),
    ).data;
  if (checks.total_count !== checks.check_suites.length) throw Error("Incomplete checks");
  return {
    closed: false,
    failure: checks.check_suites.some(
      (c) =>
        c.head_sha === ref &&
        c.status === "completed" &&
        ["failure", "timed_out", "action_required", "startup_failure"].includes(c.conclusion ?? ""),
    )
      ? ref
      : undefined,
  };
}
export async function checkPull(read: Read, w: Watch, now: number): Promise<Watch> {
  const { failure, error, closed, ...rest } = w;
  try {
    const first = await status(read, w.id);
    const last = first.failure ? await status(read, w.id) : first;
    return {
      ...rest,
      next: now + 3600000,
      closed: last.closed,
      ...(first.failure && first.failure === last.failure ? { failure: first.failure } : {}),
    };
  } catch {
    return {
      ...rest,
      ...(failure ? { failure } : {}),
      next: now + 5 * 60_000,
      error: true,
    };
  }
}
