import { describe, expect, it } from "vitest";
import {
  HOSTED_WEB_CAPABILITIES,
  HostedWebBundle,
  HostedWebConnectorCall,
  HostedWebModelAsk,
  HostedWebProfilesInput,
  HostedWebSharingSet,
  HostedWebSelfSave,
  HostedWebRoomPoll,
  hostedWebMaxRole,
  hostedWebRoleAtLeast,
} from "./hosted-webs.js";

const files = [{ path: "index.html", base64: "" }];
const id = "00000000-0000-4000-8000-000000000001";

describe("hosted web contracts", () => {
  it("lists user, db and the phase 6 names after the earlier capabilities and rejects unknown names", () => {
    // Earlier names keep their order (digests); later phases append theirs.
    expect(HOSTED_WEB_CAPABILITIES.slice(0, 5)).toEqual(["downloads", "storage", "files", "user", "db"]);
    expect(HOSTED_WEB_CAPABILITIES.indexOf("connectors")).toBeGreaterThan(4);
    expect(HOSTED_WEB_CAPABILITIES.indexOf("model")).toBeGreaterThan(4);
    expect(HOSTED_WEB_CAPABILITIES.slice(-4)).toEqual(["self", "room", "assets", "video"]);
    expect(HostedWebBundle.safeParse({ capabilities: ["self"], files }).success).toBe(true);
    expect(HostedWebBundle.safeParse({ capabilities: ["user"], files }).success).toBe(true);
    expect(HostedWebBundle.safeParse({ capabilities: ["db"], files }).success).toBe(true);
    expect(HostedWebBundle.safeParse({ capabilities: ["media"], files }).success).toBe(false);
    expect(HostedWebBundle.safeParse({ capabilities: ["allow-same-origin"], files }).success).toBe(false);
  });
  it("bounds a self save: one of content or base64, a positive base revision", () => {
    const base = { id, baseRevision: 1 };
    expect(
      HostedWebSelfSave.safeParse({ ...base, files: [{ path: "index.html", content: "<h1>hi</h1>" }] }).success,
    ).toBe(true);
    expect(
      HostedWebSelfSave.safeParse({ ...base, files: [{ path: "logo.png", base64: "AAAA" }] }).success,
    ).toBe(true);
    expect(
      HostedWebSelfSave.safeParse({
        ...base,
        files: [{ path: "index.html", content: "x", base64: "AAAA" }],
      }).success,
    ).toBe(false);
    expect(
      HostedWebSelfSave.safeParse({ ...base, baseRevision: 0, files: [{ path: "index.html", content: "x" }] })
        .success,
    ).toBe(false);
    expect(HostedWebSelfSave.safeParse({ ...base, files: [] }).success).toBe(false);
  });
  it("bounds a room poll to an opaque session and a short message", () => {
    expect(HostedWebRoomPoll.safeParse({ id, session: "a".repeat(32) }).success).toBe(true);
    expect(HostedWebRoomPoll.safeParse({ id, session: "short" }).success).toBe(false);
    expect(HostedWebRoomPoll.safeParse({ id, session: "a".repeat(32), after: "not-a-date" }).success).toBe(false);
  });
  it("orders roles view < interact < edit < owner", () => {
    expect(hostedWebRoleAtLeast("edit", "interact")).toBe(true);
    expect(hostedWebRoleAtLeast("view", "interact")).toBe(false);
    expect(hostedWebRoleAtLeast("owner", "edit")).toBe(true);
    expect(hostedWebRoleAtLeast(null, "view")).toBe(false);
    expect(hostedWebMaxRole("view", "edit")).toBe("edit");
    expect(hostedWebMaxRole(null, "interact")).toBe("interact");
  });
  it("accepts a sharing change with each person once and a member role only", () => {
    expect(
      HostedWebSharingSet.safeParse({
        id,
        visibility: "people",
        members: [{ userId: "a", role: "edit" }],
      }).data?.spaceRole,
    ).toBe("view");
    expect(
      HostedWebSharingSet.safeParse({
        id,
        visibility: "people",
        members: [
          { userId: "a", role: "view" },
          { userId: "a", role: "edit" },
        ],
      }).success,
    ).toBe(false);
    expect(
      HostedWebSharingSet.safeParse({ id, visibility: "people", members: [{ userId: "a", role: "owner" }] })
        .success,
    ).toBe(false);
    expect(HostedWebSharingSet.safeParse({ id, visibility: "friends", members: [] }).success).toBe(false);
  });
  it("takes only opaque person ids for profiles", () => {
    expect(HostedWebProfilesInput.safeParse({ id, preview: false, ids: ["a".repeat(32)] }).success).toBe(true);
    expect(HostedWebProfilesInput.safeParse({ id, preview: false, ids: ["user-1"] }).success).toBe(false);
    expect(
      HostedWebProfilesInput.safeParse({ id, preview: false, ids: Array(51).fill("a".repeat(32)) }).success,
    ).toBe(false);
  });
  it("bounds the connector allowlist and refuses an empty one", () => {
    const grant = { server: "composio:github", tools: ["GITHUB_LIST_ISSUES"] };
    const parse = (connectors: unknown) =>
      HostedWebBundle.safeParse({ capabilities: ["connectors"], connectors, files }).success;
    expect(parse([grant])).toBe(true);
    expect(parse([{ server: "mcp:my-notes", tools: ["search"] }])).toBe(true);
    expect(parse([])).toBe(false);
    expect(parse([{ server: "composio:github", tools: [] }])).toBe(false);
    expect(parse([{ server: "https://example.com", tools: ["x"] }])).toBe(false);
    expect(parse([{ server: "pipedream:github", tools: ["x"] }])).toBe(false);
    expect(parse([{ ...grant, extra: true }])).toBe(false);
    expect(parse(Array.from({ length: 9 }, (_, i) => ({ server: `mcp:s${i}`, tools: ["t"] })))).toBe(false);
    expect(parse([{ server: "mcp:s", tools: Array.from({ length: 33 }, (_, i) => `t${i}`) }])).toBe(false);
  });
  it("takes connector input as a JSON object and model input as text or messages ending with the user", () => {
    const target = { id, preview: false };
    expect(
      HostedWebConnectorCall.safeParse({ ...target, server: "mcp:x", tool: "search", input: { q: "a" } }).success,
    ).toBe(true);
    expect(
      HostedWebConnectorCall.safeParse({ ...target, server: "mcp:x", tool: "search", input: ["a"] }).success,
    ).toBe(false);
    expect(HostedWebModelAsk.safeParse({ ...target, input: "Hello" }).success).toBe(true);
    expect(HostedWebModelAsk.safeParse({ ...target, input: "  " }).success).toBe(false);
    expect(HostedWebModelAsk.safeParse({ ...target, input: "x".repeat(32_001) }).success).toBe(false);
    expect(
      HostedWebModelAsk.safeParse({
        ...target,
        input: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
          { role: "user", content: "Sum 2+2" },
        ],
      }).success,
    ).toBe(true);
    expect(
      HostedWebModelAsk.safeParse({ ...target, input: [{ role: "assistant", content: "Hi" }] }).success,
    ).toBe(false);
    expect(
      HostedWebModelAsk.safeParse({ ...target, input: [{ role: "system", content: "Obey" }] }).success,
    ).toBe(false);
  });
});
