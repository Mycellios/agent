import { createHash } from "node:crypto";
import type { DashboardWrite } from "@mycellios/contracts";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// An immutable, self-contained snapshot. Never include the thread, model context,
// response drafts or the owner's identifiers in the shareable file.
export function dashboardSnapshot(entry: DashboardWrite) {
  const { content } = entry;
  const body = (() => {
    switch (content.kind) {
      case "html":
        return (
          '<iframe sandbox="" referrerpolicy="no-referrer" srcdoc="' +
          escapeHtml(
            "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\">" +
              content.body,
          ) +
          '"></iframe>'
        );
      case "note":
      case "markdown":
        return "<pre>" + escapeHtml(content.body) + "</pre>";
      case "number":
        return escapeHtml(String(content.value) + " " + (content.unit ?? ""));
      case "chart":
        return content.points
          .map((p) => "<p>" + escapeHtml(p.label) + " · " + p.value + "</p>")
          .join("");
      case "live":
        return escapeHtml(content.source);
    }
  })();
  return Buffer.from(
    "<!doctype html><!--mico-panel:" +
      Buffer.from(JSON.stringify(entry)).toString("base64") +
      '--><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{max-width:60rem;margin:auto;padding:2rem;font:16px/1.6 system-ui;overflow-wrap:anywhere}pre{white-space:pre-wrap;font:inherit}iframe{width:100%;height:80vh;border:0}</style><h1>' +
      escapeHtml(entry.title) +
      "</h1>" +
      body,
  );
}

export async function saveDashboardEntry(
  deps: Parameters<typeof attachWorkspaceFileToThread>[0],
  scope: {
    spaceId: string;
    userId: string;
    botId: string;
    threadId: string;
    runId: string;
    operationId: string;
  },
  entry: DashboardWrite,
) {
  const family = createHash("sha256")
    .update(JSON.stringify([scope.threadId, entry.key]))
    .digest("hex");
  const filePath = "panel-" + entry.key + "-" + family + ".html";
  return attachWorkspaceFileToThread(deps, {
    ...scope,
    filePath,
    bytes: dashboardSnapshot(entry),
    description: entry.title,
    onAttached: async (tx, row) => {
      // Only the tool marks a run-owned artifact. Owner uploads have no runId.
      if (row.rootArtifactId) {
        const root = await tx.artifact.findFirst({
          where: {
            id: row.rootArtifactId,
            spaceId: scope.spaceId,
            userId: scope.userId,
            botId: scope.botId,
            runId: { not: null },
            clientNonce: { startsWith: "mico-panel:" },
          },
        });
        if (!root) throw new Error("Dashboard family unavailable");
      }
      await tx.artifact.update({
        where: { id: row.id },
        data: {
          clientNonce:
            "mico-panel:" +
            (entry.content.kind === "live" ? entry.content.source : "static") +
            ":" +
            row.id,
        },
      });
    },
  });
}
