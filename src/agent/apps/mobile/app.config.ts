import type { ConfigContext, ExpoConfig } from "expo/config";

const RELEASE_PROFILES = new Set(["production", "android-apk", "diagnostic", "testflight"]);

export default ({ config }: ConfigContext): ExpoConfig => {
  if (RELEASE_PROFILES.has(process.env.EAS_BUILD_PROFILE ?? "")) {
    const apiUrl = process.env.EXPO_PUBLIC_API_URL;
    if (!apiUrl) {
      throw new Error(
        "EXPO_PUBLIC_API_URL must be set in the EAS production environment before building a release.",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(apiUrl);
    } catch {
      throw new Error("EXPO_PUBLIC_API_URL must be a valid URL.");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("EXPO_PUBLIC_API_URL must use HTTPS for production builds.");
    }
  }

  let result = config as ExpoConfig;
  const rpId = passkeyRpId(process.env.EXPO_PUBLIC_API_URL);
  if (rpId) {
    // Native passkeys only work for domains the binary is associated with, so the app reads the
    // same list at runtime to hide passkeys on other servers.
    result = {
      ...result,
      ios: {
        ...result.ios,
        associatedDomains: [...(result.ios?.associatedDomains ?? []), `webcredentials:${rpId}`],
      },
      extra: { ...result.extra, passkeyRpIds: [rpId] },
    };
  }

  const googleServicesFile = process.env.GOOGLE_SERVICES_JSON;
  if (googleServicesFile) {
    result = { ...result, android: { ...result.android, googleServicesFile } };
  }

  // Live Activities and the watch companion (specs/apple-live-activities/spec.md) add two iOS
  // targets that need their own provisioning, so they stay out of builds unless asked for.
  if (process.env.MYCELLIOS_APPLE_COMPANIONS === "1") {
    const bundleId = result.ios?.bundleIdentifier;
    if (!bundleId) throw new Error("MYCELLIOS_APPLE_COMPANIONS needs ios.bundleIdentifier.");
    const extra = (result.extra ?? {}) as Record<string, unknown>;
    const eas = (extra.eas ?? {}) as Record<string, any>;
    result = {
      ...result,
      plugins: [...(result.plugins ?? []), "./plugins/with-apple-companions"],
      extra: {
        ...extra,
        appleCompanions: true,
        eas: {
          ...eas,
          build: {
            ...eas.build,
            experimental: {
              ...eas.build?.experimental,
              ios: {
                ...eas.build?.experimental?.ios,
                appExtensions: [
                  { targetName: "MycelliosTurnActivity", bundleIdentifier: `${bundleId}.TurnActivity`, entitlements: {} },
                  { targetName: "MycelliosWatch", bundleIdentifier: `${bundleId}.watchkitapp`, entitlements: {} },
                ],
              },
            },
          },
        },
      },
    };
  }

  // Native crash handling autolinks; upload build hooks are optional and require credentials.
  if (process.env.SENTRY_AUTH_TOKEN) {
    result = {
      ...result,
      plugins: [
        ...(result.plugins ?? []),
        [
          "@sentry/react-native/expo",
          {
            organization: process.env.SENTRY_ORG,
            project: process.env.SENTRY_PROJECT,
            url: process.env.SENTRY_URL,
          },
        ],
      ],
    };
  }
  return result;
};

/** The default server's host when native passkeys can use it: HTTPS and a domain name. */
function passkeyRpId(apiUrl: string | undefined): string | null {
  let url: URL;
  try {
    url = new URL(apiUrl ?? "");
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !host.includes(".")) return null;
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return null;
  return host;
}
