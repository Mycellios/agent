import { createHash } from "node:crypto";
import type { AdapterContext, ManagedConnectorProvider } from "@mycellios/adapter-kit";
import type { Actor, Connection, ConnectionIdentity } from "@mycellios/contracts";
import type { Prisma, PrismaClient } from "@mycellios/db";

export type RevisionRow = Pick<
  Prisma.ConnectionGetPayload<true>,
  | "id"
  | "connectorId"
  | "provider"
  | "status"
  | "displayName"
  | "providerRef"
  | "createdAt"
  | "updatedAt"
>;

// The provider reference stays server-side. updatedAt also covers reuse of a slug-only row.
export function revokeRevision(row: RevisionRow) {
  const fields = [
    row.id,
    row.connectorId,
    row.provider,
    row.status,
    row.displayName,
    row.providerRef,
    row.createdAt,
    row.updatedAt,
  ];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function connectionSummary(row: RevisionRow): Connection {
  return {
    id: row.id,
    connectorId: row.connectorId,
    provider: row.provider,
    displayName: row.displayName,
    status: row.status as Connection["status"],
    capabilities: [],
    createdAt: row.createdAt.toISOString(),
    revokeRevision: revokeRevision(row),
  };
}

export async function connectionAccountDetails(
  prisma: PrismaClient,
  owner: Pick<Actor, "userId" | "spaceId">,
  input: { connectorId: string; provider: string },
  provider: ManagedConnectorProvider | undefined,
  context: AdapterContext,
): Promise<Connection[]> {
  const query = {
    where: {
      userId: owner.userId,
      spaceId: owner.spaceId,
      connectorId: input.connectorId,
      provider: input.provider,
      status: { in: ["connected", "pending"] },
    },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
  };
  const rows = await prisma.connection.findMany(query);
  const identities = new Map<string, { revision: string; identity: ConnectionIdentity | null }>();
  let cursor = 0;
  if (provider?.describeConnection) {
    await Promise.all(
      Array.from({ length: Math.min(rows.length, 4) }, async () => {
        while (cursor < rows.length) {
          const row = rows[cursor++]!;
          if (context.signal?.aborted) return;
          if (row.status !== "connected" || !row.providerRef || row.providerRef === row.provider)
            continue;
          const identity = await Promise.resolve()
            .then(() =>
              provider.describeConnection!(
                { provider: row.provider, connectionRef: row.providerRef! },
                context,
              ),
            )
            .catch(() => null);
          identities.set(row.id, { revision: revokeRevision(row), identity });
        }
      }),
    );
  }
  // A revoke or reconnect during profile lookup must not resurrect or relabel the old grant.
  const current = await prisma.connection.findMany(query);
  return current.map((row) => {
    const found = identities.get(row.id);
    const summary = connectionSummary(row);
    return {
      ...summary,
      identity:
        found && row.status === "connected" && summary.revokeRevision === found.revision
          ? found.identity
          : null,
    };
  });
}
