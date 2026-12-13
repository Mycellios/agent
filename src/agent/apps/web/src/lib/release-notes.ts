import { DESKTOP_VERSION_PATTERN, isBelowDesktopMinimum } from "@mycellios/contracts";
import { compareBuilds, isBuildId } from "@mycellios/contracts/client-build";
import { desktopReleasesFromChangelog, type ChangeKind } from "../../../../../../src/contracts/marketing-changelog";
import changelog from "virtual:agent-changelog";
import { version as desktopVersion } from "../../../desktop/package.json";

export type ReleaseGroupType = "added" | "changed" | "fixed";

const GROUP_TYPE: Record<ChangeKind, ReleaseGroupType> = {
  New: "added", Improved: "changed", Fixed: "fixed", Removed: "changed", Security: "fixed",
};

export const PRODUCT_VERSION = desktopVersion;
export const RELEASES = desktopReleasesFromChangelog(changelog)
  .filter(release => DESKTOP_VERSION_PATTERN.test(release.version));
export type Release = typeof RELEASES[number];

/** A hosted bundle can arrive before its matching native installation, or vice versa. */
export function releaseVersionForClient(nativeVersion?: string | null): string | null {
  if (nativeVersion === undefined) return PRODUCT_VERSION;
  if (!nativeVersion || !DESKTOP_VERSION_PATTERN.test(nativeVersion)) return null;
  return isBelowDesktopMinimum(nativeVersion, PRODUCT_VERSION) ? nativeVersion : PRODUCT_VERSION;
}

export function selectReleases(current: string, previous: string | null): Release[] {
  const visible = RELEASES.filter(release => !isBelowDesktopMinimum(current, release.version));
  return previous === null
    ? visible.filter(release => release.version === current)
    : visible.filter(release => isBelowDesktopMinimum(previous, release.version));
}

/** One list per group across releases when someone installed several updates at once. */
export function summarizeReleases(releases: readonly Release[]) {
  const order: readonly ReleaseGroupType[] = ["added", "changed", "fixed"];
  const groups = releases.flatMap(release => release.groups);
  return order.map(type => ({
    type,
    items: [...new Set(groups.filter(group => GROUP_TYPE[group.kind] === type).flatMap(group => group.items))],
  })).filter(group => group.items.length > 0);
}

/** The first sentence is the headline; the rest is detail. */
export function releaseEntry(text: string) {
  const match = /^(.+?[.!?。！？])\s+(\S.*)$/su.exec(text.trim());
  return match ? { headline: match[1]!, detail: match[2]! } : { headline: text.trim(), detail: "" };
}

const LEGACY_BUILD = "mycellios.release-notes.last-build.v1";
const OBSERVED = "mycellios.release-notes.observed.v2";
const ACKNOWLEDGED = "mycellios.release-notes.acknowledged.v1";
const UPDATE_ATTEMPT = "rk:client-update-attempt";
type StorageAccess = Pick<Storage, "getItem" | "setItem"> | null;
type ObservationState = { version: string; previousVersion?: string; previousBuild?: string };
const memoryAcknowledged = new Set<string>();

function read(storage: StorageAccess, key: string) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: StorageAccess, key: string, value: string) {
  try {
    storage?.setItem(key, value);
  } catch {
    /* Storage cannot block the app. */
  }
}

function readState(storage: StorageAccess): ObservationState | null {
  try {
    const value = JSON.parse(read(storage, OBSERVED) ?? "null") as Partial<ObservationState> | null;
    if (typeof value?.version !== "string" || !DESKTOP_VERSION_PATTERN.test(value.version)) return null;
    return {
      version: value.version,
      previousVersion: typeof value.previousVersion === "string" && isBelowDesktopMinimum(value.previousVersion, value.version)
        ? value.previousVersion : undefined,
      previousBuild: isBuildId(value.previousBuild) ? value.previousBuild : undefined,
    };
  } catch {
    return null;
  }
}

function legacyBuild(build: string, storage: StorageAccess, session: StorageAccess): string | undefined {
  const last = read(storage, LEGACY_BUILD);
  if (isBuildId(last)) return compareBuilds(last, build)! <= 0 ? last : undefined;
  try {
    const attempt = JSON.parse(read(session, UPDATE_ATTEMPT) ?? "null") as { from?: unknown; to?: unknown } | null;
    if (isBuildId(attempt?.from) && isBuildId(attempt?.to) &&
        compareBuilds(attempt.from, attempt.to)! < 0 && compareBuilds(attempt.to, build)! <= 0) return attempt.from;
  } catch {
    /* An invalid marker does not establish a previous visit. */
  }
}

function acknowledged(storage: StorageAccess, version: string): boolean {
  const stored = read(storage, ACKNOWLEDGED);
  return memoryAcknowledged.has(version) || stored === version || (stored !== null && isBelowDesktopMinimum(version, stored));
}

/** Observe the actually running release. A deferred announcement survives reload until acknowledged. */
export function observeRelease(version: string, build: string, storage: StorageAccess, session: StorageAccess) {
  if (!isBuildId(build) || !DESKTOP_VERSION_PATTERN.test(version)) return null;
  let state = readState(storage);
  if (state && isBelowDesktopMinimum(version, state.version)) return { version, previousVersion: null, releases: [], show: false };
  if (!state) {
    state = { version, previousBuild: legacyBuild(build, storage, session) };
    write(storage, OBSERVED, JSON.stringify(state));
  } else if (isBelowDesktopMinimum(state.version, version)) {
    const pending = !acknowledged(storage, state.version);
    const previousVersion = pending && state.previousVersion ? state.previousVersion : state.version;
    state = pending && state.previousBuild ? { version, previousBuild: state.previousBuild } : { version, previousVersion };
    write(storage, OBSERVED, JSON.stringify(state));
  }
  const previousVersion = state.previousVersion ?? null;
  const migrationDay = state.previousBuild?.slice(0, 8);
  const releases = previousVersion ? selectReleases(version, previousVersion) :
    migrationDay ? RELEASES.filter(release => !isBelowDesktopMinimum(version, release.version) &&
      release.date.replaceAll("-", "") >= migrationDay) : [];
  return { version, previousVersion, releases, show: releases.length > 0 && !acknowledged(storage, version) };
}

export function acknowledgeRelease(storage: StorageAccess, version: string) {
  if (!DESKTOP_VERSION_PATTERN.test(version) || acknowledged(storage, version)) return;
  memoryAcknowledged.add(version);
  write(storage, ACKNOWLEDGED, version);
}

export function browserStorage(kind: "localStorage" | "sessionStorage"): StorageAccess {
  try {
    return window[kind];
  } catch {
    return null;
  }
}
