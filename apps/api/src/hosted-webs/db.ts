import { ORPCError } from "@orpc/server";
import {
  type Actor,
  type HostedWebDbOrderBy,
  type HostedWebDbWhere,
  hostedWebRoleAtLeast,
} from "@mycellios/contracts";
import { bundleDbRules } from "@mycellios/core/node/hosted-web-bundle";
import {
  HostedWebDbError,
  type HostedWebDbScope,
  hostedWebDocs,
  type PrismaClient,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import { type AppTarget, requireAppCapability } from "./data.js";
import { hostedWebPersonId } from "./view-token.js";

const CODES = {
  not_found: "NOT_FOUND",
  forbidden: "FORBIDDEN",
  conflict: "CONFLICT",
  invalid: "BAD_REQUEST",
  limit: "BAD_REQUEST",
} as const;

/** Maps the document service's refusals to RPC errors; the message is safe to show the page. */
async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HostedWebDbError)
      throw new ORPCError(CODES[error.code], { message: error.message });
    throw error;
  }
}

/**
 * The `db` capability behind the host bridge (specs/hosted-web-platform/spec.md, Design → db).
 * Every call reads again, as system, the viewer's role and the exact revision's grant and rules
 * (the saved draft for owner and editor previews, in their own namespace). People the app knows
 * are in its Space, so their calls run under their own tenant and RLS; public-only visitors may
 * only read shared paths whose read rule is `view`, which runs as system after that check.
 */
export function hostedWebDbService(db: PrismaClient, options: { personSecret?: string } = {}) {
  const docs = hostedWebDocs(db);
  const personSecret = options.personSecret ?? "";
  const resolve = (actor: Actor, target: AppTarget) =>
    runAsTenant(actor, async () => {
      const { site, access, bundle } = await requireAppCapability(db, actor, target, "db");
      const scope: HostedWebDbScope = {
        siteId: site.id,
        spaceId: site.spaceId,
        preview: target.preview,
        rules: bundleDbRules(bundle),
        viewer: { userId: actor.userId, role: access.role, identified: access.identified },
        personId: (userId) => (personSecret ? hostedWebPersonId(personSecret, site.id, userId) : null),
      };
      return scope;
    });
  // Known viewers act under their own tenant; visitors' (already rule-checked) reads as system.
  const run = <T>(actor: Actor, scope: HostedWebDbScope, write: boolean, fn: () => Promise<T>) => {
    if (scope.viewer.identified) return mapped(() => runAsTenant(actor, fn));
    if (write) throw new ORPCError("FORBIDDEN", { message: "Public visitors can only read public data." });
    return mapped(() =>
      runAsSystem("hosted web db: a public visitor reads a shared path whose read rule is view", fn),
    );
  };
  return {
    async get(actor: Actor, input: AppTarget & { path: string; etag?: string }) {
      const scope = await resolve(actor, input);
      return run(actor, scope, false, () => docs.get(scope, input.path, input.etag));
    },
    async set(actor: Actor, input: AppTarget & { path: string; value: Record<string, unknown>; ifVersion?: number }) {
      const scope = await resolve(actor, input);
      return run(actor, scope, true, () => docs.set(scope, input.path, input.value, input.ifVersion));
    },
    async update(actor: Actor, input: AppTarget & { path: string; fields: Record<string, unknown>; ifVersion?: number }) {
      const scope = await resolve(actor, input);
      return run(actor, scope, true, () => docs.update(scope, input.path, input.fields, input.ifVersion));
    },
    async delete(actor: Actor, input: AppTarget & { path: string; ifVersion?: number }) {
      const scope = await resolve(actor, input);
      return run(actor, scope, true, () => docs.delete(scope, input.path, input.ifVersion));
    },
    async query(
      actor: Actor,
      input: AppTarget & {
        path: string;
        where: HostedWebDbWhere[];
        orderBy: HostedWebDbOrderBy[];
        limit: number;
        etag?: string;
      },
    ) {
      const scope = await resolve(actor, input);
      return run(actor, scope, false, () => docs.query(scope, input));
    },
    /** Counts for the owner's and editors' Data disclosure; private paths are never listed. */
    async summary(actor: Actor, input: AppTarget) {
      const scope = await resolve(actor, input);
      if (!scope.viewer.identified || !hostedWebRoleAtLeast(scope.viewer.role, "edit"))
        throw new ORPCError("FORBIDDEN");
      return runAsSystem("hosted web db: count an app's documents for its owner", () =>
        docs.summary(scope),
      );
    },
  };
}
