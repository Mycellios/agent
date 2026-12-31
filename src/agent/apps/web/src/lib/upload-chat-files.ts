import { t } from "@lingui/core/macro";
import { attachmentSizeLabel } from "@mycellios/contracts";
import { inferAttachmentMimeType } from "@mycellios/core";
import type { PendingAttachment } from "../pages/shell/chat-shared";
import type { ArtifactTarget } from "./artifact-open";
import { readFileAsBase64 } from "./pending-attachments";
import { prepareImage } from "./prepare-image";
import type { RpcClient } from "./rpc";

/** Upload only on Send. An unchanged retry must reuse each successful upload. */
export async function uploadChatFiles(
  client: Pick<RpcClient, "artifacts">,
  target: ArtifactTarget,
  attachments: readonly PendingAttachment[],
  clientNonce: string,
  maxBytes: number,
): Promise<string[]> {
  const ids: string[] = [];
  for (const item of attachments) {
    const file = await prepareImage(item.file, maxBytes);
    if (file.size > maxBytes) {
      throw new Error(t`${file.name} (over ${attachmentSizeLabel(maxBytes)})`);
    }
    const artifact = await client.artifacts.create({
      ...target,
      name: item.file.name,
      mimeType: inferAttachmentMimeType(item.file.name, item.file.type),
      contentBase64: await readFileAsBase64(file),
      clientNonce: `attachment:${clientNonce}:${item.id}`,
    });
    ids.push(artifact.id);
  }
  return ids;
}
