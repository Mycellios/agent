import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { admitStaticBundle, bundleCapabilities, bundleConnectorAllowlist } from "./bundle.js";

const files = [{ path: "index.html", base64: Buffer.from("<p>hi</p>").toString("base64") }];
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("hosted web connector allowlist admission (phase 6)", () => {
  it("keeps the digest of bundles without the new capabilities", () => {
    expect(admitStaticBundle({ files }).digest).toBe(sha({ files }));
    const storage = admitStaticBundle({ capabilities: ["user", "storage"], files });
    expect(storage.bundle).toEqual({ capabilities: ["storage", "user"], files });
    expect(storage.digest).toBe(sha({ capabilities: ["storage", "user"], files }));
  });
  it("orders capabilities with the new names last and freezes a canonical allowlist", () => {
    const a = admitStaticBundle({
      capabilities: ["model", "connectors", "storage"],
      connectors: [
        { server: "mcp:notes", tools: ["search", "add"] },
        { server: "composio:github", tools: ["GITHUB_LIST_ISSUES"] },
      ],
      files,
    });
    const b = admitStaticBundle({
      capabilities: ["storage", "connectors", "model"],
      connectors: [
        { server: "composio:github", tools: ["GITHUB_LIST_ISSUES"] },
        { server: "mcp:notes", tools: ["add", "search"] },
      ],
      files,
    });
    expect(a.digest).toBe(b.digest);
    expect(Object.keys(a.bundle)).toEqual(["capabilities", "connectors", "files"]);
    expect(a.bundle.capabilities).toEqual(["storage", "connectors", "model"]);
    expect(a.bundle.connectors).toEqual([
      { server: "composio:github", tools: ["GITHUB_LIST_ISSUES"] },
      { server: "mcp:notes", tools: ["add", "search"] },
    ]);
    expect(bundleConnectorAllowlist(a.bundle)).toEqual(a.bundle.connectors);
  });
  it("needs an allowlist with connectors and refuses one without it", () => {
    expect(() => admitStaticBundle({ capabilities: ["connectors"], files })).toThrow(/allowlist/);
    expect(() =>
      admitStaticBundle({ connectors: [{ server: "mcp:notes", tools: ["search"] }], files }),
    ).toThrow(/capability/);
    expect(() =>
      admitStaticBundle({ capabilities: ["connectors"], connectors: [], files }),
    ).toThrow();
  });
  it("refuses duplicates, unknown names and Composio meta tools", () => {
    const admit = (connectors: unknown) => () =>
      admitStaticBundle({ capabilities: ["connectors"], connectors, files });
    expect(
      admit([
        { server: "mcp:notes", tools: ["a"] },
        { server: "mcp:notes", tools: ["b"] },
      ]),
    ).toThrow(/Duplicate/);
    expect(admit([{ server: "mcp:notes", tools: ["a", "a"] }])).toThrow(/Duplicate/);
    expect(admit([{ server: "composio:github", tools: ["COMPOSIO_MULTI_EXECUTE_TOOL"] }])).toThrow(
      /meta/,
    );
    expect(() =>
      admitStaticBundle({ capabilities: ["connectors", "telepathy"], connectors: [], files }),
    ).toThrow();
  });
  it("grants nothing from a stored allowlist without the capability or with a malformed one", () => {
    expect(
      bundleConnectorAllowlist({ capabilities: ["storage"], connectors: [{ server: "mcp:x", tools: ["t"] }] }),
    ).toEqual([]);
    expect(bundleConnectorAllowlist({ capabilities: ["connectors"], connectors: "all" })).toEqual([]);
    expect(bundleCapabilities({ capabilities: ["connectors", "model", "sudo"] })).toEqual([
      "connectors",
      "model",
    ]);
  });
});
