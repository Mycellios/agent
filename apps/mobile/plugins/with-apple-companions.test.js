import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACTIVITY_TARGET,
  addCompanionTargets,
  applyCompanionInfoPlist,
  companionAppExtensions,
  copyTargetSources,
  WATCH_TARGET,
} from "./with-apple-companions.js";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const expoTemplateTgz = join(dirname(require.resolve("expo/package.json")), "template.tgz");
// The xcode parser Expo's own config plugins use, resolved through them.
const xcode = createRequire(require.resolve("@expo/config-plugins")).call(null, "xcode");
/** One file from the pinned Expo prebuild template (plain ustar; no system tar, so Windows works). */
function templateFile(name) {
  const archive = gunzipSync(readFileSync(expoTemplateTgz));
  for (let offset = 0; offset + 512 <= archive.length; ) {
    const header = archive.subarray(offset, offset + 512);
    const entry = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    if (!entry) break;
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
    const size = Number.parseInt(
      header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0",
      8,
    );
    const body = offset + 512;
    if ((prefix ? `${prefix}/${entry}` : entry) === name)
      return archive.subarray(body, body + size).toString("utf8");
    offset = body + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} is not in the Expo template`);
}
const TEMPLATE = templateFile("package/ios/HelloWorld.xcodeproj/project.pbxproj");

const folders = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function parse(text) {
  const folder = mkdtempSync(join(tmpdir(), "apple-companions-"));
  folders.push(folder);
  const file = join(folder, "project.pbxproj");
  writeFileSync(file, text);
  const project = xcode.project(file);
  project.parseSync();
  return project;
}

const unquote = (value) => String(value).replace(/^"(.*)"$/, "$1");
function target(project, name) {
  return Object.values(project.pbxNativeTargetSection()).find(
    (entry) => typeof entry === "object" && unquote(entry.name) === name,
  );
}
function settingsOf(project, entry) {
  const list = project.pbxXCConfigurationList()[entry.buildConfigurationList];
  return list.buildConfigurations.map(
    (ref) => project.pbxXCBuildConfigurationSection()[ref.value].buildSettings,
  );
}

describe("addCompanionTargets", () => {
  it("adds an embedded widget extension and watch app to the Expo template", () => {
    const project = addCompanionTargets(parse(TEMPLATE), { bundleId: "com.mycellios.agent" });
    const widget = target(project, ACTIVITY_TARGET);
    const watch = target(project, WATCH_TARGET);
    expect(unquote(widget.productType)).toBe("com.apple.product-type.app-extension");
    expect(unquote(watch.productType)).toBe("com.apple.product-type.application");
    for (const settings of settingsOf(project, widget)) {
      expect(unquote(settings.PRODUCT_BUNDLE_IDENTIFIER)).toBe("com.mycellios.agent.TurnActivity");
      expect(unquote(settings.INFOPLIST_FILE)).toBe("MycelliosTurnActivity/Info.plist");
      expect(settings.IPHONEOS_DEPLOYMENT_TARGET).toBe("16.4");
    }
    for (const settings of settingsOf(project, watch)) {
      expect(unquote(settings.PRODUCT_BUNDLE_IDENTIFIER)).toBe("com.mycellios.agent.watchkitapp");
      expect(settings.SDKROOT).toBe("watchos");
      expect(settings.MYCELLIOS_COMPANION_BUNDLE_ID).toBe("com.mycellios.agent");
    }
    const products = project.pbxFileReferenceSection();
    expect(unquote(products[widget.productReference].path)).toBe("MycelliosTurnActivity.appex");
    expect(unquote(products[watch.productReference].path)).toBe("MycelliosWatch.app");

    const written = project.writeSync();
    // Both products are copied into the app: extensions into PlugIns, the watch app into Watch.
    expect(written).toMatch(/dstSubfolderSpec = 13;/);
    expect(written).toContain("$(CONTENTS_FOLDER_PATH)/Watch");
    expect(written).toContain("MycelliosWatch.app in Embed Watch Content");
    expect(written).toContain("TurnActivityWidget.swift in Sources");
    expect(written).toContain("MycelliosWatchApp.swift in Sources");
    expect(written).not.toMatch(/= undefined;/);
    // The app target now depends on both.
    const app = target(project, "HelloWorld");
    expect(app.dependencies.length).toBe(2);
  });

  it("is idempotent and survives a write and reparse", () => {
    const once = addCompanionTargets(parse(TEMPLATE), {
      bundleId: "com.mycellios.agent",
    }).writeSync();
    const twice = addCompanionTargets(parse(once), { bundleId: "com.mycellios.agent" }).writeSync();
    expect(twice).toBe(once);
  });

  it("leaves the default project untouched when the plugin is not applied", () => {
    expect(parse(TEMPLATE).writeSync()).not.toContain(ACTIVITY_TARGET);
  });
});

describe("plugin metadata", () => {
  it("declares Live Activities in the app's Info.plist", () => {
    expect(applyCompanionInfoPlist({ CFBundleName: "x" })).toEqual({
      CFBundleName: "x",
      NSSupportsLiveActivities: true,
      NSSupportsLiveActivitiesFrequentUpdates: true,
      MycelliosAppleCompanions: true,
    });
  });

  it("tells EAS which extra targets need provisioning", () => {
    expect(
      companionAppExtensions("com.mycellios.agent").map((item) => item.bundleIdentifier),
    ).toEqual(["com.mycellios.agent.TurnActivity", "com.mycellios.agent.watchkitapp"]);
  });

  it("copies the target sources into the generated ios folder", () => {
    const ios = mkdtempSync(join(tmpdir(), "apple-companions-ios-"));
    folders.push(ios);
    copyTargetSources(join(here, ".."), ios);
    expect(readFileSync(join(ios, ACTIVITY_TARGET, "TurnActivityWidget.swift"), "utf8")).toContain(
      "ActivityConfiguration",
    );
    expect(readFileSync(join(ios, WATCH_TARGET, "Info.plist"), "utf8")).toContain(
      "WKCompanionAppBundleIdentifier",
    );
  });

  it("keeps one definition of the activity attributes in the app and the extension", () => {
    const widget = readFileSync(
      join(here, "..", "targets", "turn-activity", "TurnActivityAttributes.swift"),
      "utf8",
    );
    const module = readFileSync(
      join(here, "..", "modules", "mycellios-live-activity", "ios", "TurnActivityAttributes.swift"),
      "utf8",
    );
    expect(module).toBe(widget);
    // The server's content-state keys (packages/adapters/src/live-activity-push.ts).
    for (const key of ["phase", "line", "startedAt", "askId", "runId", "actions", "taskThread"])
      expect(widget).toContain(`var ${key}:`);
  });

  it("keeps one Live Activity answer intent in the app and the extension", () => {
    const read = (...path) => readFileSync(join(here, "..", ...path), "utf8");
    const widget = read("targets", "turn-activity", "TurnActivityIntent.swift");
    expect(read("modules", "mycellios-live-activity", "ios", "TurnActivityIntent.swift")).toBe(widget);
    expect(widget).toContain("LiveActivityIntent");
    // The app relays the posted answer; it never holds a credential in the extension.
    expect(read("modules", "mycellios-live-activity", "ios", "MycelliosLiveActivityModule.swift")).toContain(
      "turnActivityAnswerNotification",
    );
  });
});
