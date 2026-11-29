import { readBoundedJsonResponse } from "@mycellios/core";
import { acpRegistryEngine } from "@mycellios/contracts";
import { z } from "zod";

const registryUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const entry = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,128}$/),
  name: z.string().min(1).max(160),
  version: z.string().min(1).max(80),
  description: z.string().max(2000).optional(),
});
const index = z.object({ agents: z.array(z.unknown()).max(256) });
type Listed = z.infer<typeof entry> & { engine?: ReturnType<typeof acpRegistryEngine>; install: "verified" | "manual" };

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * Whether an entry names a download a PC can check by itself (specs/native-engines/spec.md phase 5):
 * an exact npm package version (its tarball has an integrity) or a binary with a published SHA-256.
 * The PC decides for its own computer; this only tells the person which entries cannot install
 * automatically.
 */
export function registryInstall(candidate: unknown): "verified" | "manual" {
  const distribution = fields(fields(candidate).distribution);
  const npx = fields(distribution.npx);
  if (typeof npx.package === "string" && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(npx.package))
    return "verified";
  const binary = Object.values(fields(distribution.binary)).map(fields);
  return binary.some(build => typeof build.sha256 === "string" && /^[a-f0-9]{64}$/i.test(build.sha256)) ? "verified" : "manual";
}

/**
 * Registry metadata is public and never supplies executable commands to the application: the
 * server keeps only names, versions, descriptions, the Mycellios engine that runs an entry and
 * whether its download is verifiable. A PC reads the registry itself before it installs anything.
 */
export function createAcpRegistry(fetcher: typeof fetch = fetch) {
  let cached: { data: Listed[]; expiresAt: number } | undefined;
  let loading: Promise<Listed[]> | undefined;
  async function load() {
    const signal = AbortSignal.timeout(8000);
    const response = await fetcher(registryUrl, { redirect: "error", credentials: "omit", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("ACP registry unavailable");
    }
    const body = index.parse(await readBoundedJsonResponse<unknown>(response, 512 * 1024, signal));
    const agents = new Map<string, Listed>();
    for (const candidate of body.agents) {
      const result = entry.safeParse(candidate);
      if (!result.success) continue;
      const engine = acpRegistryEngine(result.data.id);
      agents.set(result.data.id, { ...result.data, ...(engine ? { engine } : {}), install: registryInstall(candidate) });
    }
    const data = [...agents.values()];
    cached = { data, expiresAt: Date.now() + 5 * 60_000 };
    return data;
  }
  return async () => {
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    loading ??= load().finally(() => { loading = undefined; });
    return loading;
  };
}
