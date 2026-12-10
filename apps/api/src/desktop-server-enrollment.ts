import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Actor, ServerEnrollmentClaim } from "@mycellios/contracts";
import { productAppUrl } from "@mycellios/contracts";
import { type PrismaClient, runAsSystem } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { Context, Hono } from "hono";
import { DESKTOP_PLATFORMS, type DesktopPlatform } from "../../../../contracts/desktop-executor.js";
import { desktopDeviceKey } from "../../../packages/adapters/src/desktop-relay.js";
import { minuteRateLimit } from "./hosted-webs/viewer-home.js";
import { readBoundedBody } from "./http-body.js";

export const SERVER_CLAIM_PREFIX = "mcs_claim_";
export const DEVICE_TOKEN_PREFIX = "mcs_dev_";
export const SERVER_CLAIM_TTL_MS = 15 * 60_000;
export const MAX_ACTIVE_CLAIMS_PER_USER = 10;
export const DEFAULT_HOSTED_AGENT_URL = "https://www.mycellios.com/agent";

const CLAIM_RE = /^mcs_claim_[A-Za-z0-9_-]{32,128}$/;
const DEVICE_TOKEN_RE = /^mcs_dev_[A-Za-z0-9_-]{32,128}$/;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const DEVICE_NAME_RE = /^[^\x00-\x1f\x7f]{1,128}$/;
const SAFE_SHELL_URL_RE = /^https?:\/\/[A-Za-z0-9._:/-]+$/;
const LAST_USED_UPDATE_MS = 15 * 60_000;
const REDEEM_MAX_BODY_BYTES = 4_096;

export function hashServerClaim(claim: string): string {
  return createHash("sha256").update("mycellios-server-claim-v1\n").update(claim).digest("hex");
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update("mycellios-server-token-v1\n").update(token).digest("hex");
}

export function generateServerClaim(): string {
  return `${SERVER_CLAIM_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function generateDeviceToken(): string {
  return `${DEVICE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function isServerClaimToken(value: unknown): value is string {
  return typeof value === "string" && CLAIM_RE.test(value);
}

export function isDeviceBearerToken(value: unknown): value is string {
  return typeof value === "string" && DEVICE_TOKEN_RE.test(value);
}

/** Extracts an `mcs_dev_*` bearer credential from `Authorization`, or null for other auth schemes. */
export function extractDeviceBearer(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  const token = match?.[1];
  return token && isDeviceBearerToken(token) ? token : null;
}

/**
 * Builds the copyable one-line install command that delivers the claim on stdin so neither
 * `sudo` audit logs nor `ps` argv ever observe it.
 */
export function buildServerInstallCommand(input: {
  claim: string;
  serverUrl: string;
  installUrl: string;
}): string {
  if (!isServerClaimToken(input.claim)) throw new Error("Invalid enrollment claim");
  const serverUrl = input.serverUrl.replace(/\/+$/, "");
  const installUrl = input.installUrl;
  if (!SAFE_SHELL_URL_RE.test(serverUrl) || !SAFE_SHELL_URL_RE.test(installUrl)) {
    throw new Error("Invalid server or installer URL");
  }
  const base = `{ echo MYCELLIOS_CLAIM=${input.claim}; curl -fsSL ${installUrl}; } | sudo bash -s`;
  return serverUrl === DEFAULT_HOSTED_AGENT_URL ? base : `${base} -- --server ${serverUrl}`;
}

export class ServerEnrollmentError extends Error {
  constructor(
    readonly code: "rate_limited" | "invalid_claim" | "invalid_request" | "unavailable",
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 429,
  ) {
    super(message);
  }
}

export interface ServerEnrollmentStore {
  createClaim(input: {
    userId: string;
    spaceId: string;
    claimHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<"ok" | "too_many">;
  redeemClaim(input: {
    claimHash: string;
    deviceKey: string;
    tokenHash: string;
    name: string | null;
    platform: DesktopPlatform;
    now: Date;
  }): Promise<{ credentialId: string; userId: string; spaceId: string; deviceKey: string } | null>;
  authenticateDeviceToken(input: {
    tokenHash: string;
    now: Date;
  }): Promise<{ id: string; userId: string; deviceKey: string } | null>;
  revokeCredentialById(id: string, now: Date): Promise<boolean>;
  revokeDeviceCredentials(userId: string, deviceKey: string, now: Date): Promise<boolean>;
  activeDeviceKeys(userId: string): Promise<ReadonlySet<string>>;
}

export function createPrismaServerEnrollmentStore(prisma: PrismaClient): ServerEnrollmentStore {
  return {
    async createClaim({ userId, spaceId, claimHash, expiresAt, now }) {
      return runAsSystem("create headless server enrollment claim", () =>
        prisma.$transaction(async (tx) => {
          await tx.desktopEnrollmentClaim.deleteMany({
            where: { userId, expiresAt: { lte: now } },
          });
          const active = await tx.desktopEnrollmentClaim.count({
            where: { userId, redeemedAt: null, revokedAt: null, expiresAt: { gt: now } },
          });
          if (active >= MAX_ACTIVE_CLAIMS_PER_USER) return "too_many" as const;
          await tx.desktopEnrollmentClaim.create({
            data: { userId, spaceId, claimHash, expiresAt },
          });
          return "ok" as const;
        }),
      );
    },
    async redeemClaim({ claimHash, deviceKey, tokenHash, name, platform, now }) {
      return runAsSystem("redeem headless server enrollment claim", () =>
        prisma.$transaction(async (tx) => {
          const claim = await tx.desktopEnrollmentClaim.findUnique({
            where: { claimHash },
            select: { id: true, userId: true, spaceId: true, redeemedAt: true, revokedAt: true, expiresAt: true },
          });
          if (!claim || claim.redeemedAt || claim.revokedAt || claim.expiresAt.getTime() <= now.getTime()) {
            return null;
          }
          // Single-use atomic gate: concurrent redeems of the same claim can only succeed once.
          const claimed = await tx.desktopEnrollmentClaim.updateMany({
            where: {
              id: claim.id,
              claimHash,
              redeemedAt: null,
              revokedAt: null,
              expiresAt: { gt: now },
            },
            data: { redeemedAt: now },
          });
          if (claimed.count !== 1) return null;
          const credential = await tx.desktopDeviceCredential.create({
            data: {
              userId: claim.userId,
              deviceKey,
              tokenHash,
              ...(name ? { name } : {}),
              platform,
              lastUsedAt: now,
            },
            select: { id: true },
          });
          await tx.desktopDevice.upsert({
            where: {
              spaceId_userId_deviceKey: {
                spaceId: claim.spaceId,
                userId: claim.userId,
                deviceKey,
              },
            },
            create: {
              spaceId: claim.spaceId,
              userId: claim.userId,
              deviceKey,
              ...(name ? { name } : {}),
              platform,
              lastSeenAt: now,
            },
            update: {
              ...(name ? { name } : {}),
              platform,
              lastSeenAt: now,
            },
          });
          return {
            credentialId: credential.id,
            userId: claim.userId,
            spaceId: claim.spaceId,
            deviceKey,
          };
        }),
      );
    },
    async authenticateDeviceToken({ tokenHash, now }) {
      return runAsSystem("authenticate headless server credential", async () => {
        const credential = await prisma.desktopDeviceCredential.findUnique({
          where: { tokenHash },
          select: { id: true, userId: true, deviceKey: true, revokedAt: true, lastUsedAt: true },
        });
        if (!credential || credential.revokedAt) return null;
        if (!credential.lastUsedAt || now.getTime() - credential.lastUsedAt.getTime() >= LAST_USED_UPDATE_MS) {
          void runAsSystem("touch headless server credential", () =>
            prisma.desktopDeviceCredential.updateMany({
              where: { id: credential.id, revokedAt: null },
              data: { lastUsedAt: now },
            }),
          ).catch(() => undefined);
        }
        return { id: credential.id, userId: credential.userId, deviceKey: credential.deviceKey };
      });
    },
    async revokeCredentialById(id, now) {
      return runAsSystem("revoke headless server credential", async () => {
        const result = await prisma.desktopDeviceCredential.updateMany({
          where: { id, revokedAt: null },
          data: { revokedAt: now },
        });
        return result.count > 0;
      });
    },
    async revokeDeviceCredentials(userId, deviceKey, now) {
      return runAsSystem("revoke headless server device credentials", async () => {
        const result = await prisma.desktopDeviceCredential.updateMany({
          where: { userId, deviceKey, revokedAt: null },
          data: { revokedAt: now },
        });
        return result.count > 0;
      });
    },
    async activeDeviceKeys(userId) {
      return runAsSystem("list active headless server credentials", async () => {
        const rows = await prisma.desktopDeviceCredential.findMany({
          where: { userId, revokedAt: null },
          select: { deviceKey: true },
          take: 64,
        });
        return new Set(rows.map((row) => row.deviceKey));
      });
    },
  };
}

export interface DesktopServerEnrollmentService {
  createClaim(actor: Pick<Actor, "userId" | "spaceId">): Promise<ServerEnrollmentClaim>;
  redeemClaim(
    input: unknown,
    clientIp: string,
  ): Promise<{
    token: string;
    userId: string;
    deviceKey: string;
    name: string | null;
    platform: DesktopPlatform;
  }>;
  authenticateDeviceRequest(request: Request): Promise<{
    credentialId: string;
    userId: string;
    deviceKey: string;
  } | null>;
  revokeCredential(credentialId: string): Promise<boolean>;
  revokeDevice(userId: string, deviceKey: string): Promise<boolean>;
  activeDeviceKeys(userId: string): Promise<ReadonlySet<string>>;
}

export function createDesktopServerEnrollmentService(deps: {
  enabled: boolean;
  webOrigin: string;
  store: ServerEnrollmentStore;
  now?: () => number;
  createPerMinute?: number;
  redeemPerIpPerMinute?: number;
  redeemGlobalPerMinute?: number;
}): DesktopServerEnrollmentService {
  const nowFn = deps.now ?? Date.now;
  const allowCreate = minuteRateLimit(deps.createPerMinute ?? 10, nowFn);
  const allowRedeemIp = minuteRateLimit(deps.redeemPerIpPerMinute ?? 10, nowFn);
  const allowRedeemGlobal = minuteRateLimit(deps.redeemGlobalPerMinute ?? 100, nowFn);
  const serverUrl = deps.webOrigin.replace(/\/+$/, "");
  const installUrl = productAppUrl(deps.webOrigin, "/api/desktop-relay/install-server.sh");

  return {
    async createClaim(actor) {
      if (!deps.enabled) {
        throw new ServerEnrollmentError("unavailable", "Headless server enrollment is unavailable on this server.", 404);
      }
      if (!allowCreate(actor.userId)) {
        throw new ServerEnrollmentError(
          "rate_limited",
          "Too many server setup requests. Wait a minute and try again.",
          429,
        );
      }
      const now = new Date(nowFn());
      const expiresAt = new Date(now.getTime() + SERVER_CLAIM_TTL_MS);
      const claim = generateServerClaim();
      const created = await deps.store.createClaim({
        userId: actor.userId,
        spaceId: actor.spaceId,
        claimHash: hashServerClaim(claim),
        expiresAt,
        now,
      });
      if (created === "too_many") {
        throw new ServerEnrollmentError(
          "rate_limited",
          "Too many pending server setup commands. Wait for an existing one to finish or expire.",
          429,
        );
      }
      const command = buildServerInstallCommand({ claim, serverUrl, installUrl });
      return {
        claim,
        expiresAt: expiresAt.toISOString(),
        serverUrl,
        installUrl,
        command,
      };
    },
    async redeemClaim(rawInput, clientIp) {
      if (!deps.enabled) {
        throw new ServerEnrollmentError("unavailable", "Unavailable", 404);
      }
      const ipKey = clientIp.trim() || "unknown";
      if (!allowRedeemGlobal("global") || !allowRedeemIp(ipKey)) {
        throw new ServerEnrollmentError("rate_limited", "Too many enrollment attempts. Try again later.", 429);
      }
      if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
        throw new ServerEnrollmentError("invalid_request", "Invalid enrollment request.", 400);
      }
      const body = rawInput as Record<string, unknown>;
      const allowedFields = new Set(["claim", "deviceId", "deviceName", "platform"]);
      if (Object.keys(body).some((key) => !allowedFields.has(key))) {
        throw new ServerEnrollmentError("invalid_request", "Invalid enrollment request.", 400);
      }
      if (typeof body.deviceId !== "string" || !UUID_RE.test(body.deviceId)) {
        throw new ServerEnrollmentError("invalid_request", "Invalid device identifier.", 400);
      }
      let name: string | null = null;
      if (body.deviceName !== undefined && body.deviceName !== null) {
        if (typeof body.deviceName !== "string" || !DEVICE_NAME_RE.test(body.deviceName.trim())) {
          throw new ServerEnrollmentError("invalid_request", "Invalid device name.", 400);
        }
        name = body.deviceName.trim();
      }
      let platform: DesktopPlatform = "linux";
      if (body.platform !== undefined) {
        if (typeof body.platform !== "string" || !DESKTOP_PLATFORMS.includes(body.platform as DesktopPlatform)) {
          throw new ServerEnrollmentError("invalid_request", "Invalid device platform.", 400);
        }
        platform = body.platform as DesktopPlatform;
      }
      if (!isServerClaimToken(body.claim)) {
        throw new ServerEnrollmentError("invalid_claim", "Invalid or expired enrollment claim.", 401);
      }
      const deviceKey = desktopDeviceKey(body.deviceId);
      const token = generateDeviceToken();
      const redeemed = await deps.store.redeemClaim({
        claimHash: hashServerClaim(body.claim),
        deviceKey,
        tokenHash: hashDeviceToken(token),
        name,
        platform,
        now: new Date(nowFn()),
      });
      if (!redeemed) {
        throw new ServerEnrollmentError("invalid_claim", "Invalid or expired enrollment claim.", 401);
      }
      getLogger().info("desktop.server.enrolled", {
        "desktop.device_key": deviceKey.slice(0, 12),
        "desktop.platform": platform,
      });
      return {
        token,
        userId: redeemed.userId,
        deviceKey: redeemed.deviceKey,
        name,
        platform,
      };
    },
    async authenticateDeviceRequest(request) {
      if (!deps.enabled) return null;
      const token = extractDeviceBearer(request);
      if (!token) return null;
      const credential = await deps.store.authenticateDeviceToken({
        tokenHash: hashDeviceToken(token),
        now: new Date(nowFn()),
      });
      if (!credential) return null;
      return {
        credentialId: credential.id,
        userId: credential.userId,
        deviceKey: credential.deviceKey,
      };
    },
    revokeCredential(credentialId) {
      return deps.store.revokeCredentialById(credentialId, new Date(nowFn()));
    },
    revokeDevice(userId, deviceKey) {
      return deps.store.revokeDeviceCredentials(userId, deviceKey, new Date(nowFn()));
    },
    activeDeviceKeys(userId) {
      return deps.store.activeDeviceKeys(userId);
    },
  };
}

let cachedInstallScript: Promise<string | null> | undefined;

async function defaultReadInstallScript(): Promise<string | null> {
  if (!cachedInstallScript) {
    cachedInstallScript = (async () => {
      const dir = path.dirname(fileURLToPath(import.meta.url));
      const candidates = [
        path.resolve(dir, "../../../../../deploy/linux/install-server.sh"),
        path.resolve(process.cwd(), "deploy/linux/install-server.sh"),
        path.resolve(process.cwd(), "../../deploy/linux/install-server.sh"),
      ];
      for (const candidate of candidates) {
        try {
          return await readFile(candidate, "utf8");
        } catch {
          // try next candidate
        }
      }
      return null;
    })();
  }
  return cachedInstallScript;
}

/**
 * Mounts the headless server enrollment HTTP endpoints BEFORE `/api/desktop-relay/:action`.
 * Neither route accepts browser origins (claim redemption requires `x-mycellios-desktop: 1`
 * and rejects `Origin` headers).
 */
export function mountDesktopServerEnrollment(
  app: Hono,
  deps: {
    enabled: boolean;
    service: DesktopServerEnrollmentService;
    clientIp(c: Context): string | undefined;
    readInstallScript?: () => Promise<string | null>;
  },
) {
  app.get("/api/desktop-relay/install-server.sh", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return c.text("Unavailable\n", 404);
    const script = await (deps.readInstallScript ?? defaultReadInstallScript)();
    if (!script) return c.text("Installer unavailable\n", 404);
    return c.body(script, 200, {
      "content-type": "text/x-shellscript; charset=utf-8",
      "x-content-type-options": "nosniff",
    });
  });

  app.post("/api/desktop-relay/claim/redeem", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return c.json({ error: "Unavailable" }, 404);
    if (c.req.header("origin") || c.req.header("x-mycellios-desktop") !== "1") {
      return c.json({ error: "Native client required" }, 403);
    }
    const body = await readBoundedBody(c.req.raw, REDEEM_MAX_BODY_BYTES);
    if (body === null) return c.json({ error: "Too large" }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return c.json({ error: "Invalid enrollment request." }, 400);
    }
    try {
      const result = await deps.service.redeemClaim(parsed, deps.clientIp(c) ?? "");
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof ServerEnrollmentError) {
        if (error.status === 429) c.header("retry-after", "60");
        return c.json({ error: error.message, code: error.code }, error.status);
      }
      getLogger().warn("desktop.server.redeem_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return c.json({ error: "Could not enroll server." }, 500);
    }
  });
}
