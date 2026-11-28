import type { HostedWebCard } from "@mycellios/contracts";
import { useRef } from "react";
import { useQueryUserId } from "../../lib/query";
import type { createSpaceRpc } from "../../lib/rpc";
import { useAppStorageBridge } from "./app-storage-bridge";
import { useHostedAppConsent } from "./hosted-app-consent";
import { hostedFrameAttributes, publishedWebPath } from "./hosted-web-files";

type WebsClient = Pick<ReturnType<typeof createSpaceRpc>["webs"], "data" | "files">;

/**
 * The published revision of one app in its opaque sandbox, with the host capability bridge
 * and its consent prompt. Shared by the Hifa Store page and the chrome-free run route, so
 * both answer exactly the iframe they render and grant only the frozen revision's rights.
 */
export function HostedAppFrame({
  site,
  client,
  className = "hw-site-frame",
}: {
  site: Pick<HostedWebCard, "id" | "slug" | "title" | "capabilities">;
  client: WebsClient;
  className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const userId = useQueryUserId();
  const capabilities = site.capabilities ?? [];
  const { consent, dialog } = useHostedAppConsent(site.id, userId, site.title);
  useAppStorageBridge(
    frame,
    {
      id: site.id,
      preview: false,
      storage: capabilities.includes("storage"),
      files: capabilities.includes("files"),
      downloads: capabilities.includes("downloads"),
    },
    client,
    consent,
  );
  return (
    <>
      <iframe
        ref={frame}
        className={className}
        title={site.title}
        src={publishedWebPath(site.slug)}
        {...hostedFrameAttributes(capabilities)}
        referrerPolicy="no-referrer"
      />
      {dialog}
    </>
  );
}
