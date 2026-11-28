import { describe, expect, it } from "vitest";
import { admitStaticBundle, bundleCapabilities, STATIC_WEB_CSP, staticResponse } from "./bundle.js";
import { hostedWebHttp } from "./http.js";
import { createWebPreview } from "./preview.js";
import { signHostedWebView } from "./view-token.js";

/** One row of resolveHostedWebAccess: an app and the facts about one viewer. */
const accessRow = (over: Record<string, unknown> = {}) => ({
  id: "site",
  slug: "synthetic-site",
  userId: "owner",
  spaceId: "space",
  visibility: "private",
  spaceRole: "view",
  liveRevisionId: REVISION,
  viewerInSpace: true,
  ownerInSpace: true,
  memberRole: null,
  ...over,
});

const html = { path: "index.html", base64: Buffer.from("<!doctype html>").toString("base64") };
const REVISION = "00000000-0000-4000-8000-000000000001";
const versioned = `http://localhost/api/published-webs/synthetic-site/_versions/${REVISION}/index.html`;
const BASE_PERMISSIONS = staticResponse(null, "text/plain").headers.get("permissions-policy");
const site = (bundle: unknown) =>
  hostedWebHttp(
    { $queryRaw: async () => [{ siteId: "site", id: REVISION, bundle }] } as never,
    "synthetic-test-secret",
    () => undefined,
  );

describe("hosted web capabilities", () => {
  it("keeps bundles without grants unchanged so existing digests stay stable", () => {
    const plain = admitStaticBundle({ files: [html] });
    expect(plain.bundle).toEqual({ files: [html] });
    expect(admitStaticBundle({ capabilities: [], files: [html] }).digest).toBe(plain.digest);
  });
  it("freezes grants into the digest and rejects unknown or repeated names", () => {
    const granted = admitStaticBundle({ capabilities: ["downloads"], files: [html] });
    expect(granted.bundle.capabilities).toEqual(["downloads"]);
    expect(granted.digest).not.toBe(admitStaticBundle({ files: [html] }).digest);
    for (const capabilities of [
      ["screen-capture"],
      ["allow-same-origin"],
      ["downloads", "downloads"],
    ])
      expect(() => admitStaticBundle({ capabilities, files: [html] })).toThrow();
    expect(bundleCapabilities({ capabilities: ["downloads", "allow-same-origin"] })).toEqual([
      "downloads",
    ]);
    expect(bundleCapabilities({ capabilities: "downloads" })).toEqual([]);
  });
  it("adds only allow-downloads and keeps every other boundary", () => {
    expect(staticResponse(null, "text/html").headers.get("content-security-policy")).toBe(
      STATIC_WEB_CSP,
    );
    const response = staticResponse(null, "text/html", 200, ["downloads"]);
    const csp = response.headers.get("content-security-policy")!;
    expect(csp).toContain("sandbox allow-scripts allow-downloads;");
    expect(csp.replace(" allow-downloads", "")).toBe(STATIC_WEB_CSP);
    expect(csp).not.toMatch(/allow-same-origin|allow-forms|allow-popups|allow-top-navigation/);
    expect(response.headers.get("permissions-policy")).toBe(BASE_PERMISSIONS);
  });
  it("serves each frozen revision with its own grant, never through the stable redirect", async () => {
    const granted = await site({ capabilities: ["downloads"], files: [html] }).request(versioned);
    expect(granted.status).toBe(200);
    expect(granted.headers.get("content-security-policy")).toContain("allow-downloads");
    const stable = await site({ capabilities: ["downloads"], files: [html] }).request(
      "http://localhost/api/published-webs/synthetic-site/",
    );
    expect(stable.status).toBe(302);
    expect(stable.headers.get("content-security-policy")).toBe(STATIC_WEB_CSP);
    const plain = await site({ files: [html] }).request(versioned);
    expect(plain.headers.get("content-security-policy")).toBe(STATIC_WEB_CSP);
  });
  it("previews a draft with its pending grant", async () => {
    const preview = createWebPreview(
      { userId: "synthetic", spaceId: "space" } as never,
      "site",
      1,
      { capabilities: ["downloads"], files: [html] },
    );
    const db = {
      $queryRaw: async () => [accessRow({ userId: "synthetic", spaceId: "space" })],
      hostedWeb: { findFirst: async () => ({ id: "site" }) },
    };
    const response = await hostedWebHttp(db as never, "s", () => undefined).request(
      `http://localhost${preview.path}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("allow-downloads");
  });
  it("freezes the user grant after the existing ones, so earlier digests stay the same", () => {
    const storage = admitStaticBundle({ capabilities: ["storage"], files: [html] });
    const withUser = admitStaticBundle({ capabilities: ["user", "storage"], files: [html] });
    expect(withUser.bundle.capabilities).toEqual(["storage", "user"]);
    expect(withUser.digest).not.toBe(storage.digest);
    // A bundle that never declared user keeps its digest byte for byte.
    expect(admitStaticBundle({ capabilities: ["storage"], files: [html] }).digest).toBe(storage.digest);
    expect(bundleCapabilities({ capabilities: ["user", "unknown"] })).toEqual(["user"]);
  });
  it("refuses an editor preview once the person no longer may edit", async () => {
    const preview = createWebPreview(
      { userId: "member", spaceId: "space" } as never,
      "site",
      1,
      { files: [html] },
    );
    const db = (memberRole: string | null) => ({
      $queryRaw: async () => [accessRow({ visibility: "people", memberRole })],
      hostedWeb: { findFirst: async () => ({ id: "site" }) },
    });
    const editor = await hostedWebHttp(db("edit") as never, "s", () => undefined).request(
      `http://localhost${preview.path}`,
    );
    expect(editor.status).toBe(200);
    const viewer = await hostedWebHttp(db("view") as never, "s", () => undefined).request(
      `http://localhost${preview.path}`,
    );
    expect(viewer.status).toBe(404);
  });
});

describe("viewer-bound document route", () => {
  const token = (secret: string, over: Record<string, unknown> = {}) =>
    signHostedWebView(secret, {
      siteId: "site",
      revisionId: REVISION,
      userId: "member",
      spaceId: "space",
      expiresAt: Date.now() + 60_000,
      ...over,
    } as never);
  const server = (row: Record<string, unknown> | null, bundle: unknown = { capabilities: ["storage"], files: [html] }) =>
    hostedWebHttp(
      {
        $queryRaw: async () => (row ? [accessRow(row)] : []),
        hostedWebRevision: { findFirst: async () => ({ bundle }) },
      } as never,
      "view-secret",
      () => undefined,
    );
  it("serves a shared app to an admitted viewer, sandboxed, and rechecks access on every file", async () => {
    const path = `http://localhost/api/web-view/${token("view-secret")}/`;
    const ok = await server({ visibility: "people", memberRole: "view" }).request(path);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    expect(ok.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(ok.headers.get("set-cookie")).toBeNull();
    // Removing the person, making the app private or withdrawing it closes it at the next file.
    for (const row of [
      { visibility: "people", memberRole: null },
      { visibility: "private", memberRole: "edit" },
      { visibility: "people", memberRole: "view", liveRevisionId: null },
      null,
    ])
      expect((await server(row).request(path)).status).toBe(404);
  });
  it("rejects forged, foreign and expired addresses", async () => {
    const admitted = { visibility: "space" };
    for (const value of [
      token("other-secret"),
      token("view-secret", { expiresAt: Date.now() - 1 }),
      "not-a-token",
    ])
      expect(
        (await server(admitted).request(`http://localhost/api/web-view/${value}/index.html`)).status,
      ).toBe(404);
  });
  it("answers a page under an expired address with a sandboxed notice the host renews from", async () => {
    const expired = token("view-secret", { expiresAt: Date.now() - 1 });
    const page = await server({ visibility: "space" }).request(
      `http://localhost/api/web-view/${expired}/notes/list.html?tab=2`,
    );
    expect(page.status).toBe(404);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toBe(STATIC_WEB_CSP);
    expect(page.headers.get("set-cookie")).toBeNull();
    const body = await page.text();
    expect(body).toContain("mycellios:view-expired");
    expect(body).not.toContain(expired);
    // The notice script recovers the requested page from its own address.
    const script = body.match(/<script>([\s\S]*)<\/script>/)![1]!;
    const posted: unknown[] = [];
    new Function("location", "parent", script)(
      { pathname: `/agent/api/web-view/${expired}/notes/list.html`, search: "?tab=2" },
      { postMessage: (message: unknown) => posted.push(message) },
    );
    expect(posted).toEqual([{ type: "mycellios:view-expired", path: "notes/list.html?tab=2" }]);
    const asset = await server({ visibility: "space" }).request(
      `http://localhost/api/web-view/${expired}/app.js`,
    );
    expect(asset.status).toBe(404);
    expect(asset.headers.get("content-type")).toContain("text/plain");
  });
});

describe("public document route", () => {
  it("serves only apps whose visibility is public", async () => {
    let sql = "";
    const db = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        sql = strings.join("?");
        return [];
      },
    };
    const response = await hostedWebHttp(db as never, "s", () => undefined).request(versioned);
    expect(response.status).toBe(404);
    // Only public apps have publishedRevisionId; shared ones keep theirs in sharedRevisionId.
    expect(sql).toContain('w."publishedRevisionId" IS NOT NULL');
    expect(sql).not.toContain("w.visibility");
  });
});
