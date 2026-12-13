import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../../../..");
const workflow = readFileSync(path.join(root, ".github/workflows/ios-testflight.yml"), "utf8");
const easConfig = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../eas.json"), "utf8")) as {
  build: Record<string, { distribution?: string; environment?: string; ios?: { simulator?: boolean } }>;
  submit: Record<string, { ios?: Record<string, string> }>;
};
const app = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../app.json"), "utf8")) as {
  expo: {
    name: string;
    scheme: string[];
    updates: { enabled: boolean };
    ios: { bundleIdentifier: string; config: { usesNonExemptEncryption: boolean } };
  };
};

describe("iOS TestFlight release", () => {
  it("builds the current Expo app for the App Store without committed store identifiers", () => {
    expect(app.expo.name).toBe("Mycellios Agent");
    expect(app.expo.scheme).toContain("mycellios");
    expect(app.expo.ios.bundleIdentifier).toBe("com.mycellios.agent");
    expect(app.expo.ios.config.usesNonExemptEncryption).toBe(false);
    expect(easConfig.build.testflight).toMatchObject({
      distribution: "store",
      environment: "production",
      ios: { simulator: false },
    });
    expect(easConfig.submit.testflight?.ios).toEqual({});
    expect(JSON.stringify(easConfig)).not.toMatch(/ascAppId|ascApiKey|appleTeamId|BEGIN PRIVATE/);
  });

  it("stays inert until the owner opts in and supplies Apple and Expo secrets", () => {
    const triggers = /\non:\n([\s\S]*?)\n\S/.exec(workflow)?.[1] ?? "";
    expect(triggers.trim()).toBe("workflow_dispatch:");
    expect(workflow).toContain("if: github.ref == 'refs/heads/main' && vars.MYCELLIOS_IOS_TESTFLIGHT == 'true'");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toMatch(/EAS_CLI_VERSION: \d+\.\d+\.\d+\n/);
    expect(workflow).toContain("--profile testflight");
    expect(workflow).not.toMatch(/eas-cli@latest|set -x|echo "\$ASC|echo "\$EXPO/);
    for (const name of ["EXPO_TOKEN", "ASC_APP_ID", "ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_PRIVATE_KEY"]) {
      expect(workflow).toContain(`${name}: \${{ secrets.${name} }}`);
    }
    const actions = [...workflow.matchAll(/uses:\s+([^\s#]+)/g)].map((match) => match[1]);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) expect(action, action).toMatch(/@[0-9a-f]{40}$/);
  });
});
