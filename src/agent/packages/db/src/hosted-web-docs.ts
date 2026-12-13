import { createHash, randomUUID } from "node:crypto";
import {
  compareHostedWebDbValues,
  HOSTED_WEB_DB_LIMITS,
  type HostedWebDbAccessRule,
  type HostedWebDbDoc,
  type HostedWebDbOrderBy,
  type HostedWebDbPath,
  type HostedWebDbRule,
  type HostedWebDbSummary,
  type HostedWebDbWhere,
  hostedWebDbMatches,
  hostedWebDbRuleFor,
  type HostedWebRole,
  hostedWebRoleAtLeast,
  parseHostedWebDbPath,
} from "@mycellios/contracts";
import type { PrismaClient } from "./generated/prisma/client.js";
import { runAsSystemInTransaction } from "./row-security.js";

/**
 * `db` documents of hosted webs (specs/hosted-web-platform/spec.md, Design → db), shared by the
 * page bridge (API) and the Mico tools (worker). Callers resolve who is asking, their current role
 * and the frozen rules first, and run these calls inside runAsTenant (people the app knows) or, for
 * public-only visitors' reads, runAsSystem: row-level security is the second fence, not the first.
 */
export type HostedWebDbErrorCode = "not_found" | "forbidden" | "conflict" | "invalid" | "limit";
export class HostedWebDbError extends Error {
  constructor(
    readonly code: HostedWebDbErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HostedWebDbError";
  }
}

export type HostedWebDbScope = {
  siteId: string;
  /** The app's own Space: shared documents belong to it whoever writes them. */
  spaceId: string;
  preview: boolean;
  /** The frozen rules; null when they are malformed (every path is then denied). */
  rules: readonly HostedWebDbRule[] | undefined | null;
  viewer: {
    userId: string;
    role: HostedWebRole;
    /** False for public-only visitors: they read `view` shared paths and never write. */
    identified: boolean;
  };
  /** The opaque per-app id of a person (`user.id()`), or null when it cannot be derived. */
  personId: (userId: string) => string | null;
};

type Row = {
  id: string;
  path: string;
  docId: string;
  authorUserId: string | null;
  value: unknown;
  version: number;
  bytes: number;
  createdAt: Date;
  updatedAt: Date;
};
type Stored = { v: unknown };
const SELECT = {
  id: true,
  path: true,
  docId: true,
  authorUserId: true,
  value: true,
  version: true,
  bytes: true,
  createdAt: true,
  updatedAt: true,
} as const;

function parse(path: string, kind: HostedWebDbPath["kind"]): HostedWebDbPath {
  const parsed = parseHostedWebDbPath(path);
  if (!parsed) throw new HostedWebDbError("invalid", "Invalid db path.");
  if (parsed.kind !== kind)
    throw new HostedWebDbError(
      "invalid",
      kind === "document"
        ? "A document path has an even number of segments, like tasks/t1."
        : "A collection path has an odd number of segments, like tasks.",
    );
  return parsed;
}

/** The rule for `path`, after the visitor and malformed-rule fences. */
function ruleFor(scope: HostedWebDbScope, path: HostedWebDbPath, access: "read" | "write") {
  const { viewer } = scope;
  if (path.personal && !viewer.identified)
    throw new HostedWebDbError("forbidden", "Private documents need a person the app knows.");
  const rule: HostedWebDbAccessRule | null =
    scope.rules === null ? null : hostedWebDbRuleFor(scope.rules ?? undefined, path);
  if (!rule) throw new HostedWebDbError("forbidden", "No db rule allows this path.");
  if (!viewer.identified && (access === "write" || rule.read !== "view"))
    throw new HostedWebDbError("forbidden", "Public visitors can only read public data.");
  if (!hostedWebRoleAtLeast(viewer.role, rule[access]))
    throw new HostedWebDbError(
      "forbidden",
      access === "read" ? "Your role cannot read this data." : "Your role cannot change this data.",
    );
  return rule;
}

const where = (scope: HostedWebDbScope, path: HostedWebDbPath) => ({
  siteId: scope.siteId,
  spaceId: scope.spaceId,
  preview: scope.preview,
  personUserId: path.personal ? scope.viewer.userId : null,
});
const collectionOf = (path: HostedWebDbPath) => path.segments.slice(0, -1).join("/");
const md5 = (text: string) => createHash("md5").update(text).digest("hex");

function project(scope: HostedWebDbScope, row: Row): HostedWebDbDoc {
  return {
    id: row.docId,
    path: row.path,
    value: ((row.value as Stored | null)?.v ?? {}) as HostedWebDbDoc["value"],
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    author:
      scope.viewer.identified && row.authorUserId ? scope.personId(row.authorUserId) : null,
  };
}

function valueBytes(value: unknown) {
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes > HOSTED_WEB_DB_LIMITS.docBytes)
    throw new HostedWebDbError("limit", "A document holds at most 1 MB.");
  return bytes;
}

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export function hostedWebDocs(db: PrismaClient) {
  const find = (client: PrismaClient | Tx, scope: HostedWebDbScope, path: HostedWebDbPath) =>
    client.hostedWebDoc.findFirst({
      where: { ...where(scope, path), path: path.segments.join("/") },
      select: SELECT,
    }) as Promise<Row | null>;

  /**
   * One write, serialized per app namespace so the quotas cannot race and versions stay exact.
   * `next` returns the new value, or null to delete.
   */
  async function write(
    scope: HostedWebDbScope,
    rawPath: string,
    ifVersion: number | undefined,
    next: (current: Row | null) => Record<string, unknown> | null,
  ) {
    const path = parse(rawPath, "document");
    const rule = ruleFor(scope, path, "write");
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`web-docs:${scope.siteId}:${scope.preview}`}, 0))::text`;
      const current = await find(tx, scope, path);
      if (ifVersion !== undefined && (current?.version ?? 0) !== ifVersion)
        throw new HostedWebDbError(
          "conflict",
          `This document changed: it is at version ${current?.version ?? 0}.`,
        );
      // `self`: a document someone else created stays theirs to change.
      if (rule.self && current && current.authorUserId !== scope.viewer.userId)
        throw new HostedWebDbError("forbidden", "Only the author can change this document.");
      const value = next(current);
      const pathText = path.segments.join("/");
      if (value === null) {
        if (!current) return { path: pathText, version: 0 };
        await tx.hostedWebDoc.deleteMany({ where: { id: current.id } });
        return { path: pathText, version: 0 };
      }
      const bytes = valueBytes(value);
      const namespace = { siteId: scope.siteId, preview: scope.preview };
      // Every person's private rows count toward the app quota, and RLS hides them from the writer.
      const total = await runAsSystemInTransaction(
        tx,
        "hosted web db: count an app's documents for its quota",
        () =>
          tx.hostedWebDoc.aggregate({
            where: namespace,
            _count: { _all: true },
            _sum: { bytes: true },
          }),
      );
      const docs = total._count._all + (current ? 0 : 1);
      const used = (total._sum.bytes ?? 0) - (current?.bytes ?? 0) + bytes;
      if (docs > HOSTED_WEB_DB_LIMITS.docs)
        throw new HostedWebDbError("limit", "This app already keeps 10,000 documents.");
      if (used > HOSTED_WEB_DB_LIMITS.totalBytes)
        throw new HostedWebDbError("limit", "This app already uses its 50 MB of data.");
      if (path.personal) {
        const mine = await tx.hostedWebDoc.aggregate({
          where: { ...namespace, personUserId: scope.viewer.userId },
          _count: { _all: true },
          _sum: { bytes: true },
        });
        if (mine._count._all + (current ? 0 : 1) > HOSTED_WEB_DB_LIMITS.personDocs)
          throw new HostedWebDbError("limit", "You already keep 1,000 private documents here.");
        if ((mine._sum.bytes ?? 0) - (current?.bytes ?? 0) + bytes > HOSTED_WEB_DB_LIMITS.personBytes)
          throw new HostedWebDbError("limit", "Your private data here already uses 5 MB.");
      }
      // Replace instead of update: each sealed value gets a fresh row id and AAD.
      if (current) await tx.hostedWebDoc.deleteMany({ where: { id: current.id } });
      const version = (current?.version ?? 0) + 1;
      await tx.hostedWebDoc.create({
        data: {
          id: randomUUID(),
          ...where(scope, path),
          path: pathText,
          collection: collectionOf(path),
          docId: path.segments.at(-1)!,
          authorUserId: current ? current.authorUserId : scope.viewer.userId,
          value: { v: value } as never,
          bytes,
          version,
          createdAt: current?.createdAt ?? new Date(),
          updatedAt: new Date(),
        },
      });
      return { path: pathText, version };
    });
  }

  return {
    async get(scope: HostedWebDbScope, rawPath: string, etag?: string) {
      const path = parse(rawPath, "document");
      ruleFor(scope, path, "read");
      const meta = await db.hostedWebDoc.findFirst({
        where: { ...where(scope, path), path: path.segments.join("/") },
        select: { version: true },
      });
      const tag = md5(`doc:${meta ? meta.version : 0}:${rawPath}`);
      if (etag === tag) return { etag: tag, unchanged: true };
      const row = meta ? await find(db, scope, path) : null;
      return { etag: tag, doc: row ? project(scope, row) : null };
    },

    set: (scope: HostedWebDbScope, path: string, value: Record<string, unknown>, ifVersion?: number) =>
      write(scope, path, ifVersion, () => value),

    update: (scope: HostedWebDbScope, path: string, fields: Record<string, unknown>, ifVersion?: number) =>
      write(scope, path, ifVersion, (current) => {
        if (!current) throw new HostedWebDbError("not_found", "This document does not exist.");
        const previous = (current.value as Stored | null)?.v;
        return { ...(previous && typeof previous === "object" ? previous : {}), ...fields };
      }),

    delete: (scope: HostedWebDbScope, path: string, ifVersion?: number) =>
      write(scope, path, ifVersion, () => null),

    async query(
      scope: HostedWebDbScope,
      input: {
        path: string;
        where: readonly HostedWebDbWhere[];
        orderBy: readonly HostedWebDbOrderBy[];
        limit: number;
        etag?: string;
      },
    ) {
      const path = parse(input.path, "collection");
      ruleFor(scope, path, "read");
      const base = { ...where(scope, path), collection: path.segments.join("/") };
      // Metadata only: an unchanged collection answers without decrypting anything.
      const meta = await db.hostedWebDoc.findMany({
        where: base,
        select: { docId: true, version: true },
        orderBy: { docId: "asc" },
        take: HOSTED_WEB_DB_LIMITS.queryScan + 1,
      });
      const filtered = input.where.length > 0 || input.orderBy.length > 0;
      if (filtered && meta.length > HOSTED_WEB_DB_LIMITS.queryScan)
        throw new HostedWebDbError(
          "limit",
          "This collection is too large to filter or sort; query it without where/orderBy.",
        );
      const tag = md5(
        `query:${JSON.stringify([input.path, input.where, input.orderBy, input.limit])}:${meta
          .map((row) => `${row.docId}@${row.version}`)
          .join(",")}`,
      );
      if (input.etag === tag) return { etag: tag, unchanged: true };
      const rows = (await db.hostedWebDoc.findMany({
        where: base,
        select: SELECT,
        orderBy: { docId: "asc" },
        take: filtered ? HOSTED_WEB_DB_LIMITS.queryScan : input.limit,
      })) as Row[];
      let docs = rows.map((row) => project(scope, row));
      if (filtered) {
        docs = docs.filter((doc) =>
          input.where.every((clause) =>
            hostedWebDbMatches(doc.value as Record<string, unknown>, clause),
          ),
        );
        if (input.orderBy.length)
          docs.sort((a, b) => {
            for (const order of input.orderBy) {
              const difference = compareHostedWebDbValues(
                (a.value as Record<string, unknown>)[order.field],
                (b.value as Record<string, unknown>)[order.field],
              );
              if (difference) return order.direction === "desc" ? -difference : difference;
            }
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
          });
        docs = docs.slice(0, input.limit);
      }
      return { etag: tag, docs };
    },

    /** For the owner's Data disclosure: shared collections and counts, no values, no people. */
    async summary(scope: { siteId: string; spaceId: string; preview: boolean }): Promise<HostedWebDbSummary> {
      const namespace = { siteId: scope.siteId, spaceId: scope.spaceId, preview: scope.preview };
      const [total, collections, personal] = await Promise.all([
        db.hostedWebDoc.aggregate({ where: namespace, _count: { _all: true }, _sum: { bytes: true } }),
        db.hostedWebDoc.groupBy({
          by: ["collection"],
          where: { ...namespace, personUserId: null },
          _count: { _all: true },
          orderBy: { collection: "asc" },
          take: 200,
        }),
        db.hostedWebDoc.count({ where: { ...namespace, personUserId: { not: null } } }),
      ]);
      return {
        docs: total._count._all,
        bytes: total._sum.bytes ?? 0,
        collections: collections.map((row) => ({ path: row.collection, docs: row._count._all })),
        personalDocs: personal,
      };
    },
  };
}
