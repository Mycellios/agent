import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runAsSystem } from "@mycellios/db";
import { assertLightListen, startDesktopLocalServer } from "./desktop-local-server.js";
import { parseLocalDataKey } from "./local-identity-protection.js";
import { bootstrapOwnerAccount } from "./owner-bootstrap.js";

/**
 * Light self-hosted server (specs/light-self-host/spec.md): one process runs the API, the job
 * worker (in-process wakeups) and the web app over an embedded PostgreSQL, for one owner.
 * It reuses Desktop's local server, so both profiles keep one tested startup path.
 */
export interface LightServerConfig {
  dataDir: string;
  port: number;
  hostname: string;
  publicOrigin?: string;
  webRoot: string;
  schemaRoot: string;
  build: string;
  owner?: { email: string; password?: string };
  dataKey?: Buffer;
  mcpAllowPrivateEndpoint: boolean;
}

const DEFAULT_PORT = 3100;

/** The workspace root: the nearest parent holding the Prisma schema (source or image layout). */
export function findWorkspaceRoot(start: string): string | null {
  let current = resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "packages", "db", "prisma", "schema.prisma"))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

type Env = Record<string, string | undefined>;

/** Reads the light profile from MYCELLIOS_LIGHT_* variables. Pure apart from reading files. */
export async function readLightConfig(
  env: Env,
  cwd: string,
  moduleDir: string,
): Promise<LightServerConfig> {
  const absolute = (value: string) => (isAbsolute(value) ? value : resolve(cwd, value));
  const root = findWorkspaceRoot(moduleDir) ?? findWorkspaceRoot(cwd);
  const port = Number(env.MYCELLIOS_LIGHT_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error("MYCELLIOS_LIGHT_PORT must be a TCP port");
  const hostname = env.MYCELLIOS_LIGHT_HOST?.trim() || "127.0.0.1";
  const publicOrigin = env.MYCELLIOS_LIGHT_PUBLIC_ORIGIN?.trim() || undefined;
  assertLightListen({ hostname, publicOrigin });
  const schemaRoot = env.MYCELLIOS_LIGHT_SCHEMA_DIR
    ? absolute(env.MYCELLIOS_LIGHT_SCHEMA_DIR)
    : root
      ? join(root, "packages", "db", "prisma")
      : "";
  if (!schemaRoot || !existsSync(join(schemaRoot, "schema.prisma")))
    throw new Error("Could not find the database schema; set MYCELLIOS_LIGHT_SCHEMA_DIR");
  const webRoot = env.MYCELLIOS_LIGHT_WEB_ROOT
    ? absolute(env.MYCELLIOS_LIGHT_WEB_ROOT)
    : root
      ? join(root, "apps", "web", "dist")
      : "";
  if (!webRoot || !existsSync(join(webRoot, "index.html")))
    throw new Error(
      "Could not find the built web app; run the web build or set MYCELLIOS_LIGHT_WEB_ROOT",
    );
  const passwordFile = env.MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE;
  const password = passwordFile
    ? (await readFile(absolute(passwordFile), "utf8")).replace(/\r?\n$/, "")
    : env.MYCELLIOS_LIGHT_OWNER_PASSWORD;
  const email = env.MYCELLIOS_LIGHT_OWNER_EMAIL?.trim();
  return {
    dataDir: absolute(env.MYCELLIOS_LIGHT_DATA_DIR || "mycellios-light-data"),
    port,
    hostname,
    publicOrigin,
    webRoot,
    schemaRoot,
    build: env.MYCELLIOS_LIGHT_BUILD || "light",
    owner: email ? { email, password } : undefined,
    dataKey: env.MYCELLIOS_LIGHT_DATA_KEY
      ? parseLocalDataKey(env.MYCELLIOS_LIGHT_DATA_KEY)
      : undefined,
    mcpAllowPrivateEndpoint: env.MYCELLIOS_LIGHT_MCP_PRIVATE_ENDPOINTS === "1",
  };
}

export function lightModuleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Prisma reads its schema and migrations from this generated config, outside the source tree. */
async function writeMigrationConfig(dataDir: string, schemaRoot: string): Promise<string> {
  const root = join(dataDir, "schema");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const config = `export default { schema: ${JSON.stringify(join(schemaRoot, "schema.prisma"))}, migrations: { path: ${JSON.stringify(join(schemaRoot, "migrations"))} }, datasource: { url: process.env.DATABASE_MIGRATION_URL } };\n`;
  await writeFile(join(root, "prisma.config.mjs"), config, { mode: 0o600 });
  return root;
}

export async function startLightServer(config: LightServerConfig) {
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  const migrationsRoot = await writeMigrationConfig(config.dataDir, config.schemaRoot);
  const server = await startDesktopLocalServer(
    {
      dataDir: config.dataDir,
      webRoot: config.webRoot,
      migrationsRoot,
      port: config.port,
      token: "",
      build: config.build,
      light: {
        hostname: config.hostname,
        publicOrigin: config.publicOrigin,
        mcpAllowPrivateEndpoint: config.mcpAllowPrivateEndpoint,
      },
    },
    config.dataKey,
  );
  try {
    const owner = await runAsSystem("light server owner", async () => {
      if (config.owner) {
        await bootstrapOwnerAccount(server.prisma, {
          email: config.owner.email,
          password: config.owner.password,
          baseURL: process.env.BETTER_AUTH_URL ?? server.origin,
          secret: process.env.BETTER_AUTH_SECRET ?? "",
        });
      }
      return server.prisma.user.findFirst({ where: { emailVerified: true }, select: { id: true } });
    });
    // Signups are closed, so a server without an owner could never be used; say why instead.
    if (!owner)
      throw new Error(
        "No owner account yet: set MYCELLIOS_LIGHT_OWNER_EMAIL and MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE for the first start",
      );
  } catch (error) {
    await server.close().catch(() => undefined);
    throw error;
  }
  return server;
}
