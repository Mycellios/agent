import { describe, expect, it } from "vitest";
import {
  HOSTED_WEB_CAPABILITIES,
  HostedWebBundle,
  HostedWebProfilesInput,
  HostedWebSharingSet,
  hostedWebMaxRole,
  hostedWebRoleAtLeast,
} from "./hosted-webs.js";

const files = [{ path: "index.html", base64: "" }];
const id = "00000000-0000-4000-8000-000000000001";

describe("hosted web contracts", () => {
  it("lists user after the earlier capabilities and rejects unknown names", () => {
    expect(HOSTED_WEB_CAPABILITIES).toEqual(["downloads", "storage", "files", "user"]);
    expect(HostedWebBundle.safeParse({ capabilities: ["user"], files }).success).toBe(true);
    expect(HostedWebBundle.safeParse({ capabilities: ["db"], files }).success).toBe(false);
    expect(HostedWebBundle.safeParse({ capabilities: ["allow-same-origin"], files }).success).toBe(false);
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
});
