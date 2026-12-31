import { ARTIFACT_NAME_MAX_LENGTH, ATTACHMENT_MAX_COUNT } from "@mycellios/contracts";
import { canPrepareImage } from "./prepare-image";

type SkippedAttachment = { name: string; reason: "name" | "empty" | "size" | "count" | "upload" };

export type AttachmentNotice = {
  accepted: number;
  skipped: SkippedAttachment[];
  maxBytes: number;
  maxCount: number;
};

/** Keep the input order. A rejected file must never use up a slot or hide the next file. */
export function selectAttachments(
  files: FileList | readonly File[],
  existingCount: number,
  maxBytes: number,
  { maxCount = ATTACHMENT_MAX_COUNT, prepareImages = true } = {},
): { accepted: File[]; notice: AttachmentNotice | null } {
  const accepted: File[] = [];
  const skipped: SkippedAttachment[] = [];
  for (const file of Array.from(files)) {
    const { name, size } = file;
    if (!name || name.length > ARTIFACT_NAME_MAX_LENGTH) {
      skipped.push({ name, reason: "name" });
    } else if (!size) {
      skipped.push({ name, reason: "empty" });
    } else if (size > maxBytes && !(prepareImages && canPrepareImage(file))) {
      skipped.push({ name, reason: "size" });
    } else if (existingCount + accepted.length >= maxCount) {
      skipped.push({ name, reason: "count" });
    } else {
      // Unknown file types are stored as opaque downloads. They are valid attachments.
      accepted.push(file);
    }
  }
  return {
    accepted,
    notice: skipped.length ? { accepted: accepted.length, skipped, maxBytes, maxCount } : null,
  };
}
