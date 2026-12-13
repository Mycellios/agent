import * as z from "zod";

// The role order of hosted-webs.ts (`HOSTED_WEB_ROLES`), repeated here because the bundle schema
// there embeds these rules; hosted-web-db.test.ts keeps both lists equal.
const RoleSchema = z.enum(["view", "interact", "edit", "owner"]);
type HostedWebRole = z.infer<typeof RoleSchema>;

/**
 * The `db` capability of hosted webs (specs/hosted-web-platform/spec.md, Design → db): documents
 * and collections addressed by path, shared per (app, Space) or private per viewer under
 * `people/{self}/…`, guarded by rules the author declares in the bundle and frozen with it.
 *
 * A path is `/`-separated segments; an even count names a document (`tasks/t1`), an odd count a
 * collection (`tasks`). `{self}` is only valid as the second segment after `people`: the host
 * resolves it to the viewer, so the page never learns an account id and nobody reads another
 * person's private documents.
 */
export const HOSTED_WEB_DB_LIMITS = {
  /** Serialized JSON bytes of one document. */
  docBytes: 1024 * 1024,
  /** Documents and bytes per app namespace (published or owner preview), private ones included. */
  docs: 10_000,
  totalBytes: 50 * 1024 * 1024,
  /** Private documents and bytes per person under `people/{self}`. */
  personDocs: 1_000,
  personBytes: 5 * 1024 * 1024,
  rules: 32,
  segments: 8,
  pathLength: 400,
  queryLimit: 200,
  queryDefault: 50,
  where: 5,
  orderBy: 2,
  /** Filtered or sorted queries read at most this many documents of one collection. */
  queryScan: 2_000,
  /** Live updates poll at this interval while the page is visible. */
  pollMs: 4_000,
  subscriptions: 20,
} as const;

export const HOSTED_WEB_DB_SELF = "{self}";
export const HOSTED_WEB_DB_PEOPLE = "people";
const SEGMENT = /^[A-Za-z0-9_-]{1,100}$/;

export type HostedWebDbPath = {
  segments: string[];
  kind: "document" | "collection";
  /** Under `people/{self}`: private to the viewer. */
  personal: boolean;
};

/** Parses a page path, or null when it is malformed. `{self}` only as `people/{self}`. */
export function parseHostedWebDbPath(path: unknown): HostedWebDbPath | null {
  if (typeof path !== "string" || !path || path.length > HOSTED_WEB_DB_LIMITS.pathLength) return null;
  const segments = path.split("/");
  if (segments.length > HOSTED_WEB_DB_LIMITS.segments) return null;
  for (const [index, segment] of segments.entries()) {
    if (segment === HOSTED_WEB_DB_SELF) {
      if (index !== 1 || segments[0] !== HOSTED_WEB_DB_PEOPLE) return null;
    } else if (!SEGMENT.test(segment)) return null;
  }
  const personal = segments[0] === HOSTED_WEB_DB_PEOPLE;
  // `people/<anyone>` is never addressable: only the viewer's own `{self}`.
  if (personal && segments.length > 1 && segments[1] !== HOSTED_WEB_DB_SELF) return null;
  // The bare `people` collection would list everyone's private namespaces.
  if (personal && segments.length < 2) return null;
  return { segments, kind: segments.length % 2 === 0 ? "document" : "collection", personal };
}

export const HostedWebDbPathString = z
  .string()
  .max(HOSTED_WEB_DB_LIMITS.pathLength)
  .refine((path) => parseHostedWebDbPath(path) !== null, { message: "Invalid db path." });
export const HostedWebDbDocPath = HostedWebDbPathString.refine(
  (path) => parseHostedWebDbPath(path)?.kind === "document",
  { message: "A document path has an even number of segments." },
);
export const HostedWebDbCollectionPath = HostedWebDbPathString.refine(
  (path) => parseHostedWebDbPath(path)?.kind === "collection",
  { message: "A collection path has an odd number of segments." },
);

/**
 * One author rule: the minimum role to read and to write documents under a path prefix
 * (`tasks`, `boards/b1/cards`, `people/{self}`). `self: true` lets only a document's author
 * change or delete it; anyone with `write` may still create new documents there.
 */
export const HostedWebDbRule = z
  .object({
    path: HostedWebDbPathString,
    read: RoleSchema,
    write: RoleSchema,
    self: z.boolean().optional(),
  })
  .strict();
export type HostedWebDbRule = z.infer<typeof HostedWebDbRule>;
export const HostedWebDbRules = z
  .array(HostedWebDbRule)
  .max(HOSTED_WEB_DB_LIMITS.rules)
  .refine((rules) => new Set(rules.map((rule) => rule.path)).size === rules.length, {
    message: "Each db rule path appears once.",
  });

/** Canonical order (by path, `self` omitted when false) so equal rule sets compare and hash alike. */
export function canonicalHostedWebDbRules(rules: readonly HostedWebDbRule[]): HostedWebDbRule[] {
  return [...rules]
    .map((rule) => ({
      path: rule.path,
      read: rule.read,
      write: rule.write,
      ...(rule.self ? { self: true } : {}),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export type HostedWebDbAccessRule = { read: HostedWebRole; write: HostedWebRole; self: boolean };
/** `db` declared without rules: everyone who may open the app reads, `interact` writes. */
export const HOSTED_WEB_DB_DEFAULT_RULE: HostedWebDbAccessRule = {
  read: "view",
  write: "interact",
  self: false,
};
/** Without rules each viewer keeps private documents under `people/{self}`, as with `storage`. */
export const HOSTED_WEB_DB_DEFAULT_PERSONAL_RULE: HostedWebDbAccessRule = {
  read: "view",
  write: "view",
  self: false,
};

/**
 * The rule for one path: the longest declared prefix wins. Declared rules deny every path none
 * of them covers; no rules at all apply the defaults above.
 */
export function hostedWebDbRuleFor(
  rules: readonly HostedWebDbRule[] | undefined,
  path: HostedWebDbPath,
): HostedWebDbAccessRule | null {
  if (!rules?.length)
    return path.personal ? HOSTED_WEB_DB_DEFAULT_PERSONAL_RULE : HOSTED_WEB_DB_DEFAULT_RULE;
  let best: HostedWebDbRule | null = null;
  let depth = -1;
  for (const rule of rules) {
    const prefix = rule.path.split("/");
    if (prefix.length > path.segments.length || prefix.length <= depth) continue;
    if (prefix.every((segment, index) => path.segments[index] === segment)) {
      best = rule;
      depth = prefix.length;
    }
  }
  return best ? { read: best.read, write: best.write, self: best.self === true } : null;
}

/** A top-level document field a query may filter or sort on. */
export const HostedWebDbField = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
export const HostedWebDbScalar = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
export const HOSTED_WEB_DB_OPERATORS = ["==", "!=", "<", "<=", ">", ">="] as const;
export const HostedWebDbWhere = z
  .object({ field: HostedWebDbField, op: z.enum(HOSTED_WEB_DB_OPERATORS), value: HostedWebDbScalar })
  .strict();
export type HostedWebDbWhere = z.infer<typeof HostedWebDbWhere>;
export const HostedWebDbOrderBy = z
  .object({ field: HostedWebDbField, direction: z.enum(["asc", "desc"]).default("asc") })
  .strict();
export type HostedWebDbOrderBy = z.infer<typeof HostedWebDbOrderBy>;
/** A document value: a JSON object, so queries can address its top-level fields. */
export const HostedWebDbValue = z.record(z.string().max(200), z.json());
export type HostedWebDbValue = z.infer<typeof HostedWebDbValue>;

const target = { id: z.string().uuid(), preview: z.boolean() };
/** An opaque fingerprint of the last answer; an unchanged result answers `unchanged: true`. */
const Etag = z.string().regex(/^[0-9a-f]{32}$/);
export const HostedWebDbGetInput = z
  .object({ ...target, path: HostedWebDbDocPath, etag: Etag.optional() })
  .strict();
export const HostedWebDbSetInput = z
  .object({
    ...target,
    path: HostedWebDbDocPath,
    value: HostedWebDbValue,
    /** 0: only if the document does not exist; n: only while it is at version n. */
    ifVersion: z.number().int().nonnegative().optional(),
  })
  .strict();
export const HostedWebDbUpdateInput = z
  .object({
    ...target,
    path: HostedWebDbDocPath,
    fields: HostedWebDbValue,
    ifVersion: z.number().int().positive().optional(),
  })
  .strict();
export const HostedWebDbDeleteInput = z
  .object({ ...target, path: HostedWebDbDocPath, ifVersion: z.number().int().positive().optional() })
  .strict();
export const HostedWebDbQueryInput = z
  .object({
    ...target,
    path: HostedWebDbCollectionPath,
    where: z.array(HostedWebDbWhere).max(HOSTED_WEB_DB_LIMITS.where).default([]),
    orderBy: z.array(HostedWebDbOrderBy).max(HOSTED_WEB_DB_LIMITS.orderBy).default([]),
    limit: z.number().int().min(1).max(HOSTED_WEB_DB_LIMITS.queryLimit).default(HOSTED_WEB_DB_LIMITS.queryDefault),
    etag: Etag.optional(),
  })
  .strict();
export type HostedWebDbQueryInput = z.infer<typeof HostedWebDbQueryInput>;

export const HostedWebDbDoc = z.object({
  /** The last path segment. */
  id: z.string(),
  path: z.string(),
  value: z.json(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The author's opaque per-app person id, as `user.id()` answers; null for public visitors. */
  author: z.string().nullable(),
});
export type HostedWebDbDoc = z.infer<typeof HostedWebDbDoc>;
export const HostedWebDbGetResult = z.object({
  etag: z.string(),
  unchanged: z.boolean().optional(),
  doc: HostedWebDbDoc.nullable().optional(),
});
export type HostedWebDbGetResult = z.infer<typeof HostedWebDbGetResult>;
export const HostedWebDbQueryResult = z.object({
  etag: z.string(),
  unchanged: z.boolean().optional(),
  docs: z.array(HostedWebDbDoc).optional(),
});
export type HostedWebDbQueryResult = z.infer<typeof HostedWebDbQueryResult>;
export const HostedWebDbWriteResult = z.object({
  path: z.string(),
  /** The document's new version; 0 after a delete. */
  version: z.number().int().nonnegative(),
});
export type HostedWebDbWriteResult = z.infer<typeof HostedWebDbWriteResult>;
/** For the owner's Data disclosure: collections with document counts, no values. */
export const HostedWebDbSummary = z.object({
  docs: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  collections: z
    .array(z.object({ path: z.string(), docs: z.number().int().nonnegative() }))
    .max(200),
  /** Private documents of all viewers together; their paths are never listed. */
  personalDocs: z.number().int().nonnegative(),
});
export type HostedWebDbSummary = z.infer<typeof HostedWebDbSummary>;

type Scalar = string | number | boolean | null;
const rank = (value: unknown) =>
  value === undefined || value === null
    ? 0
    : typeof value === "boolean"
      ? 1
      : typeof value === "number"
        ? 2
        : typeof value === "string"
          ? 3
          : 4;
/** Total order for sorting: missing/null < booleans < numbers < strings < objects. */
export function compareHostedWebDbValues(a: unknown, b: unknown): number {
  const difference = rank(a) - rank(b);
  if (difference) return difference;
  if (typeof a === "number" || typeof a === "boolean") return Number(a) - Number(b as number);
  if (typeof a === "string") return a < (b as string) ? -1 : a > (b as string) ? 1 : 0;
  return 0;
}
/** One where clause. Comparisons only match values of the same type; missing never matches. */
export function hostedWebDbMatches(value: Record<string, unknown>, clause: HostedWebDbWhere): boolean {
  if (!Object.prototype.hasOwnProperty.call(value, clause.field)) return false;
  const field = value[clause.field] as unknown;
  const wanted: Scalar = clause.value;
  if (clause.op === "==") return field === wanted;
  if (clause.op === "!=") return field !== wanted;
  if (field === null || wanted === null || typeof field !== typeof wanted) return false;
  if (typeof field !== "number" && typeof field !== "string") return false;
  const order = compareHostedWebDbValues(field, wanted);
  return clause.op === "<" ? order < 0 : clause.op === "<=" ? order <= 0 : clause.op === ">" ? order > 0 : order >= 0;
}
