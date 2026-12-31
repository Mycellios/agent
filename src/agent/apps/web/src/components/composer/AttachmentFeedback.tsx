import { useLingui } from "@lingui/react/macro";
import { ARTIFACT_NAME_MAX_LENGTH, attachmentSizeLabel } from "@mycellios/contracts";
import type { AttachmentNotice } from "../../lib/attachment-selection";

export function AttachmentFeedback({ notice }: { notice: AttachmentNotice | null }) {
  const { t, i18n } = useLingui();
  if (!notice) return null;
  const { accepted, skipped, maxBytes, maxCount } = notice;
  const total = accepted + skipped.length;
  const descriptions = skipped.map((item) => {
    // Isolate mixed-direction names from the localized reason and its numeric limit.
    const file = {
      name: !item.name
        ? t`File`
        : i18n?.locale === "he" || /\p{Script=Hebrew}|\p{Script=Arabic}/u.test(item.name)
          ? `\u2068${item.name}\u2069`
          : item.name,
    };
    switch (item.reason) {
      case "upload":
        return t`${file.name} (not uploaded)`;
      case "empty":
        return t`${file.name} (empty file)`;
      case "name":
        return t`${file.name} (use a name of 1 to ${ARTIFACT_NAME_MAX_LENGTH} characters)`;
      case "size":
        return t`${file.name} (over ${attachmentSizeLabel(maxBytes)})`;
    }
    return t`${file.name} (max ${maxCount} attachments)`;
  });
  return (
    <div
      role={accepted ? "status" : "alert"}
      aria-atomic="true"
      className={`mb-2 max-h-[min(8rem,20dvh)] overflow-y-auto rounded-[14px] px-3 py-2 text-[13px] [overflow-wrap:anywhere] ${
        accepted ? "bg-warning/10 text-warning-text" : "bg-destructive/10 text-destructive"
      }`}
    >
      {accepted ? `${t`Added ${accepted} of ${total}.`} ` : null}
      {descriptions.length === 1 ? (
        t`Skipped ${descriptions[0]}`
      ) : (
        <>
          {t`These files were skipped`}
          <ul className="list-disc ps-5">
            {descriptions.map((description, index) => (
              <li key={`${index}-${description}`}>{description}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
