import { SandboxRateLimitError } from "@mycellios/adapter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSandboxProvider } from "./sandbox-factory.js";
import { resolveSandboxProvider, sandboxProviderOptionsFromEnv } from "./sandbox-provider-env.js";

describe("resolveSandboxProvider", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([undefined, " box_20 ", "", "unexpected"])(
    "preserves explicit Boat budget policy %j through the provider factory",
    async (policy) => {
      const opts = sandboxProviderOptionsFromEnv({
        BOAT_API_KEY: "test-key",
        BOAT_BUDGET_POLICY: policy,
      });
      const provider = createSandboxProvider("boat", opts);
      const network = vi.fn<typeof fetch>().mockRejectedValue(new Error("unavailable"));
      vi.stubGlobal("fetch", network);
      const check = provider.checkReplacement?.(
        { id: "id", providerRef: "id", botId: "bot", kind: "boat" },
        {
          operationId: "test",
          traceId: "test",
          spaceId: "s",
          userId: "u",
          signal: new AbortController().signal,
        },
      );
      if (policy === undefined) await expect(check).resolves.toBeUndefined();
      else await expect(check).rejects.toBeInstanceOf(SandboxRateLimitError);
      expect(network).toHaveBeenCalledTimes(policy?.trim() === "box_20" ? 1 : 0);
    },
  );

  it("defaults to docker", () => {
    expect(resolveSandboxProvider({})).toBe("docker");
  });

  it("keeps explicit none", () => {
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "none" })).toBe("none");
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "" })).toBe("none");
  });

  it("falls back to none when a remote provider key is missing", () => {
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "e2b" })).toBe("none");
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "daytona" })).toBe("none");
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "createos" })).toBe("none");
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "boat" })).toBe("none");
  });

  it("requires both Railway credentials and an environment", () => {
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "railway" })).toBe("none");
    expect(resolveSandboxProvider({ SANDBOX_PROVIDER: "railway", RAILWAY_API_TOKEN: "test" })).toBe(
      "none",
    );
    const env = {
      SANDBOX_PROVIDER: "railway",
      RAILWAY_API_TOKEN: "test",
      RAILWAY_ENVIRONMENT_ID: "environment",
      RAILWAY_MAX_WORKSPACE_FILE_BYTES: "1024",
    };
    expect(resolveSandboxProvider(env)).toBe("railway");
    expect(sandboxProviderOptionsFromEnv(env)).toMatchObject({
      railwayApiToken: "test",
      railwayEnvironmentId: "environment",
      railwayMaxWorkspaceFileBytes: "1024",
    });
  });

  it("keeps CreateOS when its API key is set", () => {
    expect(
      resolveSandboxProvider({
        SANDBOX_PROVIDER: "createos",
        CREATEOS_SANDBOX_API_KEY: "test-createos-key",
      }),
    ).toBe("createos");
  });

  it("falls back to none in production when Docker has no supervisor token", () => {
    expect(
      resolveSandboxProvider({
        NODE_ENV: "production",
        SANDBOX_PROVIDER: "docker",
      }),
    ).toBe("none");
  });

  it("keeps docker in production when a supervisor token is set", () => {
    expect(
      resolveSandboxProvider({
        NODE_ENV: "production",
        SANDBOX_PROVIDER: "docker",
        SANDBOX_SUPERVISOR_TOKEN: "prod-supervisor-token-with-enough-length",
      }),
    ).toBe("docker");
  });
});

describe("sandboxProviderOptionsFromEnv", () => {
  it("loads CreateOS settings from the shared env contract", () => {
    expect(
      sandboxProviderOptionsFromEnv({
        CREATEOS_SANDBOX_API_KEY: "test-createos-key",
        CREATEOS_SANDBOX_BASE_URL: "https://api.example.test",
        CREATEOS_SANDBOX_SHAPE: "s-4vcpu-8gb",
        CREATEOS_SANDBOX_ROOTFS: "desktop:2",
      }),
    ).toMatchObject({
      createosApiKey: "test-createos-key",
      createosBaseUrl: "https://api.example.test",
      createosShape: "s-4vcpu-8gb",
      createosRootfs: "desktop:2",
    });
  });

  it("loads the Railway sandbox region", () => {
    expect(
      sandboxProviderOptionsFromEnv({ RAILWAY_SANDBOX_REGION: "asia-southeast1-eqsg3a" }),
    ).toMatchObject({ railwaySandboxRegion: "asia-southeast1-eqsg3a" });
  });

  it.each(["", "  "])("leaves a blank Railway sandbox region unset: %j", (region) => {
    expect(
      sandboxProviderOptionsFromEnv({ RAILWAY_SANDBOX_REGION: region }).railwaySandboxRegion,
    ).toBeUndefined();
  });
});
