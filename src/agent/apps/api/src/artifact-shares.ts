import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { ArtifactStore } from "@mycellios/adapter-kit";
import type { Actor, ArtifactShare } from "@mycellios/contracts";
import {
  IsolationError,
  type PrismaClient,
  protectedLink,
  reserveLinkAttempt,
  verifiedSnapshot,
  sharedArtifactByToken,
} from "@mycellios/db";
import { requestClientIp } from "./client-ip.js";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";

/**
 * Owner-created share links for artifacts (specs/artifact-share-links). Only the owner, from
 * the Library, creates or revokes one; a link shows the exact version shared.
 */

type Deps = { prisma: PrismaClient };

async function ownedArtifact(deps: Deps, actor: Actor, artifactId: string) {
  const row = await deps.prisma.artifact.findFirst({
    where: { id: artifactId, spaceId: actor.spaceId, userId: actor.userId },
    select: { id: true, rootArtifactId: true },
  });
  if (!row) throw new IsolationError();
  return { id: row.id, rootId: row.rootArtifactId ?? row.id };
}

function toShare(row: {
  token: string;
  artifactId: string;
  updatedAt: Date;
  artifact: { version: number };
}): ArtifactShare {
  return {
    token: row.token,
    artifactId: row.artifactId,
    version: row.artifact.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const shareSelect = {
  token: true,
  artifactId: true,
  updatedAt: true,
  artifact: { select: { version: true } },
} as const;

export async function getArtifactShare(
  deps: Deps,
  actor: Actor,
  artifactId: string,
): Promise<ArtifactShare | null> {
  const { rootId } = await ownedArtifact(deps, actor, artifactId);
  const row = await deps.prisma.artifactShare.findUnique({
    where: { rootArtifactId: rootId },
    select: shareSelect,
  });
  if (row) return { ...toShare(row), protected: false };
  const locked = await deps.prisma.artifactProtectedShare.findUnique({
    where: { rootArtifactId: rootId },
    select: shareSelect,
  });
  return locked ? { ...toShare(locked), protected: true } : null;
}

async function derive(password: string, salt: string) {
  const normalized = password.normalize("NFC");
  if (normalized.length < 8 || normalized.length > 128) throw new IsolationError();
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(normalized, salt, 64, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

// Omitting the password preserves protection. Only explicit null removes it.
export async function shareArtifact(
  deps: Deps,
  actor: Actor,
  artifactId: string,
  password?: string | null,
): Promise<ArtifactShare> {
  const { id, rootId } = await ownedArtifact(deps, actor, artifactId);
  const salt = randomBytes(24).toString("hex");
  const secret =
    typeof password === "string"
      ? { salt, digest: (await derive(password, salt)).toString("hex") }
      : undefined;
  return deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM artifacts WHERE id=${rootId} FOR UPDATE`;
    const where = { rootArtifactId: rootId };
    const locked = await tx.artifactProtectedShare.findUnique({ where, select: shareSelect });
    const open = await tx.artifactShare.findUnique({ where, select: shareSelect });
    const data = {
      ...where,
      id: randomUUID(),
      artifactId: id,
      spaceId: actor.spaceId,
      userId: actor.userId,
      token: locked?.token ?? open?.token ?? randomBytes(32).toString("base64url"),
    };
    if (secret || (locked && password !== null)) {
      if (open) await tx.artifactShare.deleteMany({ where });
      const row = locked
        ? await tx.artifactProtectedShare.update({
            where,
            data: { artifactId: id, ...secret, ...(secret ? { attempts: 0 } : {}) },
            select: shareSelect,
          })
        : await tx.artifactProtectedShare.create({
            data: { ...data, ...secret! },
            select: shareSelect,
          });
      return { ...toShare(row), protected: true };
    }
    if (locked) await tx.artifactProtectedShare.deleteMany({ where });
    return {
      ...toShare(
        await tx.artifactShare.upsert({
          where,
          create: data,
          update: { artifactId: id },
          select: shareSelect,
        }),
      ),
      protected: false,
    };
  });
}

export async function unshareArtifact(deps: Deps, actor: Actor, artifactId: string) {
  const { rootId } = await ownedArtifact(deps, actor, artifactId);
  await deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM artifacts WHERE id=${rootId} FOR UPDATE`;
    const where = { rootArtifactId: rootId };
    await tx.artifactShare.deleteMany({ where });
    await tx.artifactProtectedShare.deleteMany({ where });
  });
  return { ok: true as const };
}

function challenge(status: number, es: boolean) {
  const label = es ? "Contraseña" : "Password";
  const hint =
    status === 429
      ? es
        ? "Vuelve a intentarlo en un minuto."
        : "Try again in a minute."
      : status === 403
        ? es
          ? "Contraseña incorrecta."
          : "Incorrect password."
        : "";
  return new Response(
    `<!doctype html><html lang="${es ? "es" : "en"}"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>Mycellios</title>
    <style>body{font:16px system-ui;color:#283326;background:#faf9f6;margin:15vh auto;max-width:22rem;padding:1rem}input,button{display:block;font:inherit;box-sizing:border-box;width:100%;border:1px solid #ccc;border-radius:10px;padding:.8rem;margin:.6rem 0}button{cursor:pointer;background:#30422c;color:white}</style>
    <form method="post"><label>${label}<input type="password" autocomplete="current-password" name="password" maxlength="512" required></label><p role="alert">${hint}</p><button>${es ? "Abrir enlace" : "Open link"}</button></form></html>`,
    {
      status,
      headers: {
        ...BASE_HEADERS,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      },
    },
  );
}

function clientBudget() {
  const attempts = new Map<string, number>();
  let reset = 0;
  return (ip: string) => {
    if (Date.now() >= reset) {
      reset = Date.now() + 60000;
      attempts.clear();
    }
    const n = attempts.get(ip) ?? 0;
    if (n >= 20 || (!n && attempts.size >= 10000)) return false;
    attempts.set(ip, n + 1);
    return true;
  };
}

/** No network, no forms, an opaque origin: a shared page cannot read the session or send anything. */
export const SHARED_ARTIFACT_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; " +
  "base-uri 'none'; frame-ancestors 'none'";

const BASE_HEADERS = {
  "Content-Security-Policy": SHARED_ARTIFACT_CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "private, no-store",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), clipboard-read=(), clipboard-write=()",
};

/** How a shared file is shown. Everything not listed here is downloaded, never rendered. */
export function sharedContentType(mimeType: string): { type: string; inline: boolean } {
  const base = mimeType.split(";")[0]!.trim().toLowerCase();
  if (base === "text/html") return { type: "text/html; charset=utf-8", inline: true };
  if (base === "application/pdf") return { type: base, inline: true };
  if (
    /^(image\/(png|jpeg|gif|webp|avif|svg\+xml)|video\/(mp4|webm)|audio\/(mpeg|mp4|wav|ogg|webm))$/.test(
      base,
    )
  )
    return { type: base, inline: true };
  if (base.startsWith("text/") || base === "application/json")
    return { type: "text/plain; charset=utf-8", inline: true };
  return { type: "application/octet-stream", inline: false };
}

function disposition(name: string, inline: boolean) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_") || "file";
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function notFound() {
  return new Response("This link is not available.", {
    status: 404,
    headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
  });
}

/** Public, sessionless route. Mounted before CORS and auth, like published webs. */
export function artifactShareHttp(db: PrismaClient, artifacts: ArtifactStore) {
  const app = new Hono();
  app.onError(
    () =>
      new Response("Temporarily unavailable. Try again later.", {
        status: 503,
        headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      }),
  );
  const allow = clientBudget();
  app.use("/api/shared/:token", bodyLimit({ maxSize: 2048, onError: () => notFound() }));
  app.on(["GET", "HEAD", "POST"], "/api/shared/:token", async (c) => {
    const token = c.req.param("token");
    let share = await sharedArtifactByToken(db, token);
    if (!share && (await protectedLink(db, token))) {
      const es = c.req.header("accept-language")?.startsWith("es") ?? false;
      if (c.req.method !== "POST") return challenge(200, es);
      if (!allow(requestClientIp(c) ?? "unknown")) return challenge(429, es);
      if (c.req.header("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
        return challenge(403, es);
      const password =
        new URLSearchParams(await c.req.text()).get("password")?.normalize("NFC") ?? "";
      if (password.length < 8 || password.length > 128) return challenge(403, es);
      const proof = await reserveLinkAttempt(db, token);
      if (!proof) return challenge(429, es);
      if (!timingSafeEqual(await derive(password, proof.salt), Buffer.from(proof.digest, "hex")))
        return challenge(403, es);
      share = await verifiedSnapshot(db, token, proof);
    } else if (c.req.method === "POST") return notFound();
    if (!share || share.artifact.spaceId !== share.spaceId) return notFound();
    const { artifact } = share;
    const bytes = await artifacts.get(artifact.storageKey, {
      operationId: `artifact-share:${artifact.id}`,
      traceId: `artifact-share:${artifact.id}`,
      spaceId: share.spaceId,
      userId: share.userId,
      botId: artifact.botId ?? artifact.groupId ?? artifact.id,
      signal: c.req.raw.signal,
    });
    const content = sharedContentType(artifact.mimeType);
    // The private snapshot header carries the editable tool definition.
    const file = Buffer.from(bytes);
    const panel =
      content.type.startsWith("text/html") &&
      file.subarray(0, 31).toString().startsWith("<!doctype html><!--mico-panel:");
    const end = panel ? file.indexOf("-->") : -1;
    if (panel && end < 0) return notFound();
    const body = panel
      ? Buffer.concat([Buffer.from("<!doctype html>"), file.subarray(end + 3)])
      : file;
    return new Response(c.req.method === "HEAD" ? null : body, {
      headers: {
        ...BASE_HEADERS,
        "Content-Type": content.type,
        "Content-Length": String(body.byteLength),
        "Content-Disposition": disposition(panel ? "report.html" : artifact.name, content.inline),
      },
    });
  });
  return app;
}
