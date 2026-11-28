import { describe, expect, it } from "vitest";
import { hostedWebAccessRole } from "./hosted-web-access.js";

const site = (visibility: "private" | "space" | "people" | "public", spaceRole = "view" as const) => ({
  userId: "owner",
  spaceId: "space-a",
  visibility,
  spaceRole,
});
const inSpace = { viewerInSpace: true, ownerInSpace: true, memberRole: null };
const owner = { userId: "owner", spaceId: "space-a" };
const member = { userId: "member", spaceId: "space-a" };
const stranger = { userId: "stranger", spaceId: "space-b" };

describe("hosted web access", () => {
  it("always admits the owner in the app's own Space, and nobody else while private", () => {
    for (const visibility of ["private", "space", "people", "public"] as const)
      expect(hostedWebAccessRole(site(visibility), owner, inSpace)).toEqual({
        role: "owner",
        identified: true,
      });
    // The owner from another Space is a stranger there.
    expect(
      hostedWebAccessRole(site("private"), { userId: "owner", spaceId: "space-b" }, { ...inSpace, viewerInSpace: false }),
    ).toBeNull();
    expect(hostedWebAccessRole(site("private"), member, { ...inSpace, memberRole: "edit" })).toBeNull();
    expect(hostedWebAccessRole(site("private"), null, inSpace)).toBeNull();
  });
  it("admits only listed people for people, with their own role", () => {
    expect(hostedWebAccessRole(site("people"), member, inSpace)).toBeNull();
    expect(hostedWebAccessRole(site("people"), member, { ...inSpace, memberRole: "interact" })).toEqual({
      role: "interact",
      identified: true,
    });
    // A listed person who left the Space loses access.
    expect(
      hostedWebAccessRole(site("people"), member, { ...inSpace, viewerInSpace: false, memberRole: "edit" }),
    ).toBeNull();
    expect(hostedWebAccessRole(site("people"), stranger, { ...inSpace, viewerInSpace: false })).toBeNull();
  });
  it("gives every Space member the Space role, or a higher personal one", () => {
    expect(hostedWebAccessRole(site("space", "interact" as never), member, inSpace)).toEqual({
      role: "interact",
      identified: true,
    });
    expect(hostedWebAccessRole(site("space"), member, { ...inSpace, memberRole: "edit" })?.role).toBe("edit");
    expect(
      hostedWebAccessRole(site("space", "interact" as never), member, { ...inSpace, memberRole: "view" })?.role,
    ).toBe("interact");
    expect(hostedWebAccessRole(site("space"), stranger, { ...inSpace, viewerInSpace: false })).toBeNull();
  });
  it("lets anyone view a public app anonymously; listed people keep their role and identity", () => {
    expect(hostedWebAccessRole(site("public"), null, { ...inSpace, viewerInSpace: false })).toEqual({
      role: "view",
      identified: false,
    });
    expect(hostedWebAccessRole(site("public"), stranger, { ...inSpace, viewerInSpace: false })).toEqual({
      role: "view",
      identified: false,
    });
    expect(hostedWebAccessRole(site("public"), member, inSpace)).toEqual({ role: "view", identified: false });
    expect(hostedWebAccessRole(site("public"), member, { ...inSpace, memberRole: "edit" })).toEqual({
      role: "edit",
      identified: true,
    });
  });
  it("closes the app to everyone else when its owner is no longer in the Space", () => {
    const gone = { ...inSpace, ownerInSpace: false, memberRole: "edit" as const };
    for (const visibility of ["space", "people", "public"] as const)
      expect(hostedWebAccessRole(site(visibility), member, gone)).toBeNull();
  });
});
