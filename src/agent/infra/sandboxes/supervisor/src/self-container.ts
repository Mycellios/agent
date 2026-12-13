import type Docker from "dockerode";

/**
 * Finds the supervisor's own container. HOSTNAME normally is its short id, but a release that
 * recreates the container can keep the old container's hostname, so `getContainer(HOSTNAME)` finds
 * nothing. Then match the one running container that carries that hostname; an ambiguous or
 * missing match stays undefined rather than guessing.
 */
export async function inspectSelfContainer(
  docker: Pick<Docker, "getContainer" | "listContainers">,
  hostname: string | undefined,
): Promise<Docker.ContainerInspectInfo | undefined> {
  if (!hostname) return undefined;
  try {
    return await docker.getContainer(hostname).inspect();
  } catch {
    // Fall through to the hostname match below.
  }
  try {
    const running = await docker.listContainers();
    const inspected = await Promise.all(
      running.map(async (summary) => {
        try {
          return await docker.getContainer(summary.Id).inspect();
        } catch {
          return undefined;
        }
      }),
    );
    const matches = inspected.filter(
      (info): info is Docker.ContainerInspectInfo => info?.Config?.Hostname === hostname,
    );
    return matches.length === 1 ? matches[0] : undefined;
  } catch {
    return undefined;
  }
}
