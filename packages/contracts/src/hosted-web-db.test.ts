import { describe, expect, it } from "vitest";
import {
  canonicalHostedWebDbRules,
  compareHostedWebDbValues,
  HOSTED_WEB_DB_LIMITS,
  HostedWebDbQueryInput,
  HostedWebDbRule,
  HostedWebDbRules,
  HostedWebDbSetInput,
  hostedWebDbMatches,
  hostedWebDbRuleFor,
  parseHostedWebDbPath,
} from "./hosted-web-db.js";
import { HOSTED_WEB_ROLES, HostedWebBundle } from "./hosted-webs.js";

const path = (value: string) => parseHostedWebDbPath(value)!;
const id = "00000000-0000-4000-8000-000000000001";

describe("hosted web db paths", () => {
  it("tells documents (even segments) from collections (odd)", () => {
    expect(path("tasks")).toEqual({ segments: ["tasks"], kind: "collection", personal: false });
    expect(path("tasks/t1").kind).toBe("document");
    expect(path("boards/b1/cards").kind).toBe("collection");
    expect(path("people/{self}").kind).toBe("document");
    expect(path("people/{self}/notes").personal).toBe(true);
  });
  it("rejects malformed paths, other people's namespaces and {self} anywhere else", () => {
    for (const bad of [
      "",
      "/tasks",
      "tasks/",
      "tasks//t1",
      "tasks/../x",
      "tasks/a.b",
      "people",
      "people/abc/notes",
      "people/{self}/{self}",
      "tasks/{self}",
      "{self}",
      "a/".repeat(4) + "b/c/d/e/f",
      "x".repeat(401),
    ])
      expect(parseHostedWebDbPath(bad), bad).toBeNull();
    expect(parseHostedWebDbPath(42)).toBeNull();
  });
});

describe("hosted web db rules", () => {
  it("uses the same role order as hosted webs", () => {
    expect(HostedWebDbRule.shape.read.options).toEqual([...HOSTED_WEB_ROLES]);
  });
  it("applies read view / write interact without rules, and private paths stay the viewer's", () => {
    expect(hostedWebDbRuleFor(undefined, path("tasks/t1"))).toEqual({ read: "view", write: "interact", self: false });
    expect(hostedWebDbRuleFor([], path("people/{self}/notes/n"))).toEqual({ read: "view", write: "view", self: false });
  });
  it("picks the longest matching prefix and denies paths no declared rule covers", () => {
    const rules = [
      { path: "tasks", read: "view", write: "interact" },
      { path: "tasks/locked", read: "interact", write: "owner" },
      { path: "posts", read: "view", write: "interact", self: true },
    ] as const;
    expect(hostedWebDbRuleFor(rules, path("tasks/t1"))?.write).toBe("interact");
    expect(hostedWebDbRuleFor(rules, path("tasks/locked"))).toEqual({ read: "interact", write: "owner", self: false });
    expect(hostedWebDbRuleFor(rules, path("tasks/locked/sub"))?.read).toBe("interact");
    expect(hostedWebDbRuleFor(rules, path("posts/p1"))?.self).toBe(true);
    expect(hostedWebDbRuleFor(rules, path("other/x"))).toBeNull();
    expect(hostedWebDbRuleFor(rules, path("people/{self}/x/y"))).toBeNull();
  });
  it("validates rules strictly and bounds their count", () => {
    expect(HostedWebDbRules.safeParse([{ path: "tasks", read: "view", write: "edit" }]).success).toBe(true);
    expect(HostedWebDbRules.safeParse([{ path: "tasks", read: "admin", write: "edit" }]).success).toBe(false);
    expect(HostedWebDbRules.safeParse([{ path: "tasks", read: "view", write: "edit", extra: 1 }]).success).toBe(false);
    expect(HostedWebDbRules.safeParse([{ path: "people/x", read: "view", write: "view" }]).success).toBe(false);
    const twice = [{ path: "a", read: "view", write: "view" }, { path: "a", read: "edit", write: "edit" }];
    expect(HostedWebDbRules.safeParse(twice).success).toBe(false);
    const many = Array.from({ length: HOSTED_WEB_DB_LIMITS.rules + 1 }, (_, i) => ({ path: `c${i}`, read: "view", write: "view" }));
    expect(HostedWebDbRules.safeParse(many).success).toBe(false);
  });
  it("orders rules canonically so equal sets compare alike", () => {
    expect(
      canonicalHostedWebDbRules([
        { path: "b", read: "view", write: "edit", self: false },
        { path: "a", read: "view", write: "edit", self: true },
      ]),
    ).toEqual([
      { path: "a", read: "view", write: "edit", self: true },
      { path: "b", read: "view", write: "edit" },
    ]);
  });
  it("lets bundles carry rules beside capabilities", () => {
    const files = [{ path: "index.html", base64: "" }];
    expect(
      HostedWebBundle.safeParse({ capabilities: ["db"], dbRules: [{ path: "t", read: "view", write: "edit" }], files }).success,
    ).toBe(true);
    expect(HostedWebBundle.safeParse({ capabilities: ["db"], dbRules: [{ path: "t/x", read: "x" }], files }).success).toBe(false);
  });
});

describe("hosted web db queries", () => {
  it("bounds filters, sorting and the limit", () => {
    expect(HostedWebDbQueryInput.parse({ id, preview: false, path: "tasks" })).toMatchObject({ where: [], orderBy: [], limit: 50 });
    expect(HostedWebDbQueryInput.safeParse({ id, preview: false, path: "tasks", limit: 201 }).success).toBe(false);
    expect(HostedWebDbQueryInput.safeParse({ id, preview: false, path: "tasks/t1" }).success).toBe(false);
    const clause = { field: "done", op: "==", value: false };
    expect(HostedWebDbQueryInput.safeParse({ id, preview: false, path: "tasks", where: Array(6).fill(clause) }).success).toBe(false);
    expect(
      HostedWebDbQueryInput.safeParse({ id, preview: false, path: "tasks", where: [{ field: "a.b", op: "==", value: 1 }] }).success,
    ).toBe(false);
    expect(HostedWebDbQueryInput.safeParse({ id, preview: false, path: "tasks", where: [{ field: "a", op: "in", value: 1 }] }).success).toBe(false);
  });
  it("matches same-type comparisons only and never a missing field", () => {
    const value = { n: 3, s: "b", done: false, none: null };
    expect(hostedWebDbMatches(value, { field: "n", op: ">", value: 2 })).toBe(true);
    expect(hostedWebDbMatches(value, { field: "n", op: ">", value: "2" })).toBe(false);
    expect(hostedWebDbMatches(value, { field: "s", op: "<=", value: "b" })).toBe(true);
    expect(hostedWebDbMatches(value, { field: "done", op: "==", value: false })).toBe(true);
    expect(hostedWebDbMatches(value, { field: "none", op: "==", value: null })).toBe(true);
    expect(hostedWebDbMatches(value, { field: "missing", op: "!=", value: 1 })).toBe(false);
  });
  it("sorts missing < booleans < numbers < strings", () => {
    // Array#sort always puts undefined last, so the missing case uses null (ranked alike).
    const sorted = ["x", 2, true, null, 1].sort(compareHostedWebDbValues);
    expect(sorted).toEqual([null, true, 1, 2, "x"]);
    expect(compareHostedWebDbValues(undefined, false)).toBeLessThan(0);
  });
  it("accepts only JSON objects as documents and versions from 0", () => {
    expect(HostedWebDbSetInput.safeParse({ id, preview: false, path: "t/1", value: [1] }).success).toBe(false);
    expect(HostedWebDbSetInput.safeParse({ id, preview: false, path: "t/1", value: { a: 1 }, ifVersion: 0 }).success).toBe(true);
    expect(HostedWebDbSetInput.safeParse({ id, preview: false, path: "t", value: {} }).success).toBe(false);
  });
});
