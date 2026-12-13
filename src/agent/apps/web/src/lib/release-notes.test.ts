import { beforeEach, expect, it, vi } from "vitest";
import { PRODUCT_VERSION, RELEASES, releaseEntry, releaseVersionForClient, selectReleases, summarizeReleases } from "./release-notes";

// The app loads a bounded window. Replay historical upgrades from the actual
// archive even after those releases roll out of the production window.
vi.mock("virtual:agent-changelog", async () => {
  const { readFileSync } = await import("node:fs");
  return { default: readFileSync(new URL("../../../../CHANGELOG.md", import.meta.url), "utf8") };
});

it("ships the current release in the bounded production window", async () => {
  const { default: window } = await vi.importActual<typeof import("virtual:agent-changelog")>("virtual:agent-changelog");
  expect(window.startsWith(`## [${PRODUCT_VERSION}] - `)).toBe(true);
  expect(window).not.toContain("## [Unreleased]");
  expect(window.length).toBeLessThanOrEqual(30_000);
});

beforeEach(() => vi.resetModules());
const build = "20261206112000";
const previousBuild = "20261206092943";
const previousVersion = "0.71.0";

function store() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

it("reads the released versions and fixes from the same changelog used for publication", () => {
  expect(selectReleases(PRODUCT_VERSION, null)[0]?.version).toBe(PRODUCT_VERSION);
  const release = RELEASES.find(item => item.version === "0.73.0");
  expect(release?.groups.find(group => group.kind === "Fixed")?.items)
    .toContain("Prevent Windows updates from aborting while the previous app is closing.");
  expect(RELEASES.some(release => release.version === "Unreleased")).toBe(false);
});

it("limits notes to the release actually available in the bundle and native app", () => {
  expect(releaseVersionForClient()).toBe(PRODUCT_VERSION);
  expect(releaseVersionForClient(null)).toBeNull();
  expect(releaseVersionForClient(previousVersion)).toBe(previousVersion);
  expect(releaseVersionForClient("999.0.0")).toBe(PRODUCT_VERSION);
  expect(selectReleases(previousVersion, null)[0]?.version).toBe(previousVersion);
});

it("includes skipped versions in release order and groups their changes", () => {
  const releases = selectReleases("0.73.0", previousVersion);
  expect(releases.map(release => release.version)).toEqual(["0.73.0", "0.72.0", "0.71.1"]);
  const groups = summarizeReleases(releases);
  expect(groups.map(group => group.type)).toEqual(["changed", "fixed"]);
  expect(groups.flatMap(group => group.items)).toContain("Center the credits card in the sidebar.");
});

it("splits a note into a headline and detail", () => {
  expect(releaseEntry("Create Mico teams. Micos in a team work together.")).toEqual({
    headline: "Create Mico teams.", detail: "Micos in a team work together.",
  });
  expect(releaseEntry("Create Mico teams.")).toEqual({ headline: "Create Mico teams.", detail: "" });
});

it("records a first visit and same-version rebuild silently", async () => {
  const { observeRelease } = await import("./release-notes");
  const storage = store();
  expect(observeRelease("0.73.0", previousBuild, storage, null)?.show).toBe(false);
  expect(observeRelease("0.73.0", build, storage, null)?.show).toBe(false);
});

it("keeps pending notes across reloads and a second upgrade, then respects dismissal", async () => {
  const { acknowledgeRelease, observeRelease } = await import("./release-notes");
  const storage = store();
  observeRelease(previousVersion, previousBuild, storage, null);
  expect(observeRelease("0.72.0", build, storage, null)?.show).toBe(true);
  expect(observeRelease("0.73.0", build, storage, null)).toMatchObject({ show: true, previousVersion });
  expect(observeRelease("0.73.0", build, storage, null)?.releases.map(release => release.version))
    .toEqual(["0.73.0", "0.72.0", "0.71.1"]);
  acknowledgeRelease(storage, "0.73.0");
  expect(observeRelease("0.73.0", build, storage, null)?.show).toBe(false);
});

it("does not display notes or rewind state during a rollback", async () => {
  const { observeRelease } = await import("./release-notes");
  const storage = store();
  observeRelease("0.73.0", build, storage, null);
  expect(observeRelease(previousVersion, previousBuild, storage, null)?.show).toBe(false);
  expect(observeRelease("0.73.0", build, storage, null)?.show).toBe(false);
});

it("recovers the missing 0.73.0 announcement for users of the old build observer", async () => {
  const { observeRelease } = await import("./release-notes");
  const storage = store();
  storage.setItem("mycellios.release-notes.last-build.v1", previousBuild);
  const notes = observeRelease(PRODUCT_VERSION, build, storage, null);
  expect(notes).toMatchObject({ show: true, previousVersion: null });
  expect(notes?.releases.some(release => release.version === "0.73.0")).toBe(true);
});

it("migrates a guarded upgrade marker only after the target bundle loads", async () => {
  const { observeRelease } = await import("./release-notes");
  const session = store();
  session.setItem("rk:client-update-attempt", JSON.stringify({ from: previousBuild, to: build }));
  expect(observeRelease("0.73.0", previousBuild, store(), session)?.show).toBe(false);
  expect(observeRelease("0.73.0", build, store(), session)?.show).toBe(true);
});

it("does not break development or denied storage", async () => {
  const { observeRelease } = await import("./release-notes");
  const denied = {
    getItem: () => { throw Error("denied"); },
    setItem: () => { throw Error("denied"); },
  };
  expect(observeRelease(PRODUCT_VERSION, "", denied, denied)).toBeNull();
  expect(() => observeRelease(PRODUCT_VERSION, build, denied, denied)).not.toThrow();
});
