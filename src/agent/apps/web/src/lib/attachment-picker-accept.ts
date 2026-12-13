/**
 * The composer admits any file. Attachment preparation and the API still enforce
 * the size and count limits, and previews stay limited to known types.
 */
export function attachmentPickerAccept(_userAgent: string): string {
  return "*/*";
}
