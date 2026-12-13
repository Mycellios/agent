// Adds the Live Activity widget extension and the watchOS companion app to the iOS project.
// Applied only when MYCELLIOS_APPLE_COMPANIONS=1 (app.config.ts); without it the generated
// project is unchanged. Sources live in targets/; see specs/apple-live-activities/spec.md.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

const ACTIVITY_TARGET = "MycelliosTurnActivity";
const WATCH_TARGET = "MycelliosWatch";
const IOS_DEPLOYMENT_TARGET = "16.4";
const WATCH_DEPLOYMENT_TARGET = "9.0";

const TARGETS = {
  [ACTIVITY_TARGET]: {
    source: "turn-activity",
    swift: ["TurnActivityAttributes.swift", "TurnActivityIntent.swift", "TurnActivityWidget.swift"],
  },
  [WATCH_TARGET]: { source: "watch", swift: ["MycelliosWatchApp.swift"] },
};

function companionBundleIds(bundleId) {
  return { activity: `${bundleId}.TurnActivity`, watch: `${bundleId}.watchkitapp` };
}

/** What EAS needs to create provisioning profiles for the extra targets. */
function companionAppExtensions(bundleId) {
  const ids = companionBundleIds(bundleId);
  return [
    { targetName: ACTIVITY_TARGET, bundleIdentifier: ids.activity, entitlements: {} },
    { targetName: WATCH_TARGET, bundleIdentifier: ids.watch, entitlements: {} },
  ];
}

function applyCompanionInfoPlist(plist) {
  return {
    ...plist,
    NSSupportsLiveActivities: true,
    NSSupportsLiveActivitiesFrequentUpdates: true,
    // Read by modules/mycellios-live-activity; without it the module stays inert.
    MycelliosAppleCompanions: true,
  };
}

const unquote = (value) => (typeof value === "string" ? value.replace(/^"(.*)"$/, "$1") : value);
const quote = (value) => `"${value}"`;

function findTarget(project, name) {
  const section = project.pbxNativeTargetSection();
  for (const [uuid, target] of Object.entries(section)) {
    if (typeof target === "object" && unquote(target.name) === name) return { uuid, target };
  }
  return null;
}

function targetConfigurations(project, target) {
  const lists = project.pbxXCConfigurationList();
  const list = lists[target.buildConfigurationList];
  const section = project.pbxXCBuildConfigurationSection();
  return (list?.buildConfigurations ?? []).map((entry) => section[entry.value]).filter(Boolean);
}

function buildFileFor(project, fileRef) {
  const section = project.pbxBuildFileSection();
  for (const [uuid, file] of Object.entries(section)) {
    if (typeof file === "object" && file.fileRef === fileRef) return uuid;
  }
  return null;
}

/** Marketing version, build number and team follow the app so the bundles match at upload. */
function inheritedSettings(project) {
  const main = project.getFirstTarget().firstTarget;
  const settings = targetConfigurations(project, main)[0]?.buildSettings ?? {};
  const inherited = {};
  for (const key of ["MARKETING_VERSION", "CURRENT_PROJECT_VERSION", "DEVELOPMENT_TEAM"]) {
    if (settings[key] !== undefined) inherited[key] = settings[key];
  }
  return inherited;
}

function addSwiftTarget(project, { name, type, bundleId, extension, settings }) {
  const spec = TARGETS[name];
  const created = project.addTarget(name, type, name, bundleId);
  const native = created.pbxNativeTarget;
  // The library names the product without its extension; Xcode needs `Name.appex` / `Name.app`.
  const products = project.pbxFileReferenceSection();
  const product = products[native.productReference];
  if (product) {
    product.path = quote(`${name}.${extension}`);
    product.name = quote(`${name}.${extension}`);
  }
  const group = project.addPbxGroup([...spec.swift, "Info.plist"], name, name);
  project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
  project.addBuildPhase(spec.swift, "PBXSourcesBuildPhase", "Sources", created.uuid);
  project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", created.uuid);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", created.uuid);
  for (const configuration of targetConfigurations(project, native)) {
    Object.assign(configuration.buildSettings, {
      INFOPLIST_FILE: quote(`${name}/Info.plist`),
      GENERATE_INFOPLIST_FILE: "NO",
      SWIFT_VERSION: "5.0",
      CODE_SIGN_STYLE: "Automatic",
      CLANG_ENABLE_MODULES: "YES",
      ...inheritedSettings(project),
      ...settings,
    });
  }
  return created;
}

/** Adds both targets once; a second run (prebuild without --clean) changes nothing. */
function addCompanionTargets(project, { bundleId }) {
  const ids = companionBundleIds(bundleId);
  // The library records target dependencies only when these sections exist; Expo's
  // single-target template has neither, so the app would build without its extensions.
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  if (!findTarget(project, ACTIVITY_TARGET)) {
    addSwiftTarget(project, {
      name: ACTIVITY_TARGET,
      type: "app_extension",
      bundleId: ids.activity,
      extension: "appex",
      settings: {
        IPHONEOS_DEPLOYMENT_TARGET: IOS_DEPLOYMENT_TARGET,
        TARGETED_DEVICE_FAMILY: quote("1,2"),
        APPLICATION_EXTENSION_API_ONLY: "YES",
        SKIP_INSTALL: "YES",
      },
    });
  }
  if (!findTarget(project, WATCH_TARGET)) {
    const watch = addSwiftTarget(project, {
      name: WATCH_TARGET,
      type: "application",
      bundleId: ids.watch,
      extension: "app",
      settings: {
        SDKROOT: "watchos",
        WATCHOS_DEPLOYMENT_TARGET: WATCH_DEPLOYMENT_TARGET,
        TARGETED_DEVICE_FAMILY: "4",
        SKIP_INSTALL: "YES",
        LD_RUNPATH_SEARCH_PATHS: quote("$(inherited) @executable_path/Frameworks"),
        MYCELLIOS_COMPANION_BUNDLE_ID: bundleId,
      },
    });
    // A single-target SwiftUI watch app (watchOS 7+), embedded under the app's Watch folder.
    watch.pbxNativeTarget.productType = quote("com.apple.product-type.application");
    const main = project.getFirstTarget();
    const phase = project.addBuildPhase(
      [],
      "PBXCopyFilesBuildPhase",
      "Embed Watch Content",
      main.uuid,
      "watch2_app",
      quote("$(CONTENTS_FOLDER_PATH)/Watch"),
    );
    const buildFile = buildFileFor(project, watch.pbxNativeTarget.productReference);
    if (!buildFile) throw new Error("with-apple-companions: the watch product has no build file");
    phase.buildPhase.files.push({
      value: buildFile,
      comment: `${WATCH_TARGET}.app in Embed Watch Content`,
    });
  }
  // The library would print unset file fields as the literal word `undefined`.
  for (const reference of Object.values(project.pbxFileReferenceSection())) {
    if (typeof reference !== "object") continue;
    for (const key of Object.keys(reference))
      if (reference[key] === undefined) delete reference[key];
  }
  return project;
}

function copyTargetSources(projectRoot, iosRoot) {
  for (const [name, spec] of Object.entries(TARGETS)) {
    const from = path.join(projectRoot, "targets", spec.source);
    const to = path.join(iosRoot, name);
    fs.mkdirSync(to, { recursive: true });
    for (const file of [...spec.swift, "Info.plist"]) {
      fs.copyFileSync(path.join(from, file), path.join(to, file));
    }
  }
}

function withAppleCompanions(config) {
  const bundleId = config.ios?.bundleIdentifier;
  if (!bundleId) throw new Error("with-apple-companions: ios.bundleIdentifier is required");
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults = applyCompanionInfoPlist(cfg.modResults);
    return cfg;
  });
  config = withXcodeProject(config, (cfg) => {
    addCompanionTargets(cfg.modResults, { bundleId });
    return cfg;
  });
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      copyTargetSources(cfg.modRequest.projectRoot, cfg.modRequest.platformProjectRoot);
      return cfg;
    },
  ]);
}

module.exports = withAppleCompanions;
module.exports.ACTIVITY_TARGET = ACTIVITY_TARGET;
module.exports.WATCH_TARGET = WATCH_TARGET;
module.exports.addCompanionTargets = addCompanionTargets;
module.exports.applyCompanionInfoPlist = applyCompanionInfoPlist;
module.exports.companionAppExtensions = companionAppExtensions;
module.exports.companionBundleIds = companionBundleIds;
module.exports.copyTargetSources = copyTargetSources;
