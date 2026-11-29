import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertLightListen, localServerHosts } from "./desktop-local-server.js";
import { findWorkspaceRoot, readLightConfig } from "./light-server.js";

describe("light server listen rules", () => {
  it("accepts loopback and HTTPS public origins", () => {
    expect(() => assertLightListen({ hostname: "127.0.0.1" })).not.toThrow();
    expect(() =>
      assertLightListen({ hostname: "0.0.0.0", publicOrigin: "https://agent.example.com" }),
    ).not.toThrow();
    expect(() =>
      assertLightListen({ hostname: "0.0.0.0", publicOrigin: "http://127.0.0.1:3100" }),
    ).not.toThrow();
  });

  it("refuses plain HTTP on a network name, paths and credentials", () => {
    expect(() =>
      assertLightListen({ hostname: "0.0.0.0", publicOrigin: "http://agent.lan" }),
    ).toThrow(/HTTPS/);
    expect(() =>
      assertLightListen({ hostname: "0.0.0.0", publicOrigin: "https://agent.example.com/app" }),
    ).toThrow(/bare origin/);
    expect(() =>
      assertLightListen({ hostname: "0.0.0.0", publicOrigin: "https://user:pw@agent.example.com" }),
    ).toThrow(/bare origin/);
    expect(() => assertLightListen({ hostname: "bad host" })).toThrow(/listen address/);
  });

  it("admits only loopback names and the declared public host", () => {
    const hosts = localServerHosts(3100, ["https://agent.example.com"]);
    expect(hosts.has("127.0.0.1:3100")).toBe(true);
    expect(hosts.has("agent.example.com")).toBe(true);
    expect(hosts.has("attacker.example:3100")).toBe(false);
  });
});

describe("light server configuration", () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "mycellios-light-config-"));
    await mkdir(join(root, "packages", "db", "prisma"), { recursive: true });
    await writeFile(join(root, "packages", "db", "prisma", "schema.prisma"), "// fixture");
    await mkdir(join(root, "apps", "web", "dist"), { recursive: true });
    await writeFile(join(root, "apps", "web", "dist", "index.html"), "<!doctype html>");
    await writeFile(join(root, "owner-password"), "a-very-long-owner-password\n");
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it("finds the workspace from a nested module directory", () => {
    expect(findWorkspaceRoot(join(root, "apps", "api", "dist", "cli"))).toBe(root);
  });

  it("defaults to loopback, the built web app and the bundled schema", async () => {
    const config = await readLightConfig({}, root, join(root, "apps", "api", "src"));
    expect(config).toMatchObject({
      port: 3100,
      hostname: "127.0.0.1",
      webRoot: join(root, "apps", "web", "dist"),
      schemaRoot: join(root, "packages", "db", "prisma"),
      dataDir: join(root, "mycellios-light-data"),
      mcpAllowPrivateEndpoint: false,
    });
    expect(config.owner).toBeUndefined();
  });

  it("reads the owner password from a file without its trailing newline", async () => {
    const config = await readLightConfig(
      {
        MYCELLIOS_LIGHT_OWNER_EMAIL: "Owner@Example.test",
        MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE: "owner-password",
      },
      root,
      join(root, "apps", "api", "src"),
    );
    expect(config.owner).toEqual({
      email: "Owner@Example.test",
      password: "a-very-long-owner-password",
    });
  });

  it("rejects a bad port and an insecure public origin", async () => {
    await expect(readLightConfig({ MYCELLIOS_LIGHT_PORT: "70000" }, root, root)).rejects.toThrow(
      /TCP port/,
    );
    await expect(
      readLightConfig(
        { MYCELLIOS_LIGHT_HOST: "0.0.0.0", MYCELLIOS_LIGHT_PUBLIC_ORIGIN: "http://agent.lan" },
        root,
        root,
      ),
    ).rejects.toThrow(/HTTPS/);
  });
});
