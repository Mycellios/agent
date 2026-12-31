import {
  ATTACHMENT_IMAGE_MAX_EDGE,
  ATTACHMENT_IMAGE_QUALITY,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
} from "@mycellios/contracts";
import { inferAttachmentMimeType } from "@mycellios/core";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import type * as ImageManipulatorModule from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { DroppedFile } from "./file-drop";
import { releaseDroppedFile } from "./file-drop";
import type { PickedAttachment, PickSkip } from "./pick-attachments-filter.js";
import {
  attachmentCountSkipReason,
  attachmentSkipReason,
  pickedAttachment,
} from "./pick-attachments-filter.js";

export type { PickedAttachment, PickSkip } from "./pick-attachments-filter.js";

let imageManipulator: typeof ImageManipulatorModule | null | undefined;

function loadImageManipulator() {
  if (imageManipulator !== undefined) return imageManipulator;
  imageManipulator = null;
  try {
    if (requireOptionalNativeModule("ExpoImageManipulator")) {
      imageManipulator = require("expo-image-manipulator") as typeof ImageManipulatorModule;
    }
  } catch {
    // Older binaries may not be able to load the package.
  }
  return imageManipulator;
}

function compressedImageName(name: string, format: ImageManipulatorModule.SaveFormat): string {
  const extension = format === "png" ? ".png" : ".jpg";
  return `${name.replace(/\.[^./\\]+$/, "") || "photo"}${extension}`;
}

async function prepareImage(
  uri: string,
  name: string,
  sourceMimeType: string | null | undefined,
  width: number | undefined,
  height: number | undefined,
) {
  const mimeType = inferAttachmentMimeType(name, sourceMimeType ?? undefined);
  // Preserve animation and transparency in GIF and WebP images.
  if (mimeType === "image/gif" || mimeType === "image/webp") return { uri, name, mimeType };
  if (!width || !height || Math.max(width, height) <= ATTACHMENT_IMAGE_MAX_EDGE) {
    return { uri, name, mimeType };
  }
  const manipulator = loadImageManipulator();
  if (!manipulator) return { uri, name, mimeType };
  const format =
    mimeType === "image/png" ? manipulator.SaveFormat.PNG : manipulator.SaveFormat.JPEG;
  try {
    const context = manipulator.ImageManipulator.manipulate(uri);
    context.resize(
      width >= height
        ? { width: ATTACHMENT_IMAGE_MAX_EDGE }
        : { height: ATTACHMENT_IMAGE_MAX_EDGE },
    );
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: ATTACHMENT_IMAGE_QUALITY, format });
    return {
      uri: saved.uri,
      name: compressedImageName(name, format),
      mimeType: format === "png" ? "image/png" : "image/jpeg",
    };
  } catch {
    // An unreadable or unsupported image should not block the whole picker.
    return { uri, name, mimeType };
  }
}

async function readUriAsBase64(
  uri: string,
  maxBytes: number,
): Promise<{ contentBase64: string; size: number }> {
  const file = new File(uri);
  const knownSize = file.info().size;
  if (typeof knownSize === "number" && knownSize > maxBytes) {
    return { contentBase64: "", size: knownSize };
  }
  const contentBase64 = await file.base64();
  const padding = contentBase64.endsWith("==") ? 2 : contentBase64.endsWith("=") ? 1 : 0;
  const decoded = Math.floor((contentBase64.length * 3) / 4) - padding;
  const size = contentBase64 ? Math.max(knownSize ?? 0, decoded) : 0;
  return { contentBase64, size };
}

type Selection = { attachments: PickedAttachment[]; skipped: PickSkip[] };
type Source = { uri?: string; name: string; mimeType: string | null; size?: number };

/** Read one file at a time. Failed reads do not consume a slot or reject the rest of a batch. */
async function addFile(
  batch: Selection,
  source: Source,
  existingCount: number,
  maxBytes: number,
  preview?: "image" | "drop",
) {
  const { name, mimeType, uri } = source;
  const index = existingCount + batch.attachments.length;
  const reason = attachmentSkipReason(source, existingCount, batch.attachments.length, maxBytes);
  if (reason) {
    batch.skipped.push({ name, reason });
    return;
  }
  const read = uri ? await readUriAsBase64(uri, maxBytes).catch(() => null) : null;
  if (!read) {
    batch.skipped.push({ name, reason: "read failed" });
    return;
  }
  const file = { name, mimeType, ...read };
  const actual = attachmentSkipReason(file, existingCount, batch.attachments.length, maxBytes);
  if (actual) {
    batch.skipped.push({ name, reason: actual });
    return;
  }
  let previewUri: string | undefined;
  if (preview === "image") previewUri = uri;
  if (preview === "drop" && mimeType?.startsWith("image/")) {
    previewUri = `data:${mimeType};base64,${read.contentBase64}`;
  }
  batch.attachments.push(pickedAttachment({ ...file, previewUri }, index));
}

async function readPhotos(
  assets: ImagePicker.ImagePickerAsset[],
  existingCount: number,
  maxBytes: number,
): Promise<Selection> {
  const batch: Selection = { attachments: [], skipped: [] };
  for (const asset of assets) {
    const name = asset.fileName ?? `photo-${asset.assetId ?? Date.now()}.jpg`;
    if (existingCount + batch.attachments.length >= ATTACHMENT_MAX_COUNT) {
      batch.skipped.push({ name, reason: attachmentCountSkipReason() });
      continue;
    }
    const image = await prepareImage(asset.uri, name, asset.mimeType, asset.width, asset.height);
    await addFile(batch, image, existingCount, maxBytes, "image");
  }
  return batch;
}

export async function pickFromLibrary(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
): Promise<Selection> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    quality: 1,
  });
  return readPhotos(result.assets ?? [], existingCount, maxBytes);
}

export async function takePhoto(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
): Promise<Selection> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    return { attachments: [], skipped: [{ name: "camera", reason: "permission denied" }] };
  }
  const result = await ImagePicker.launchCameraAsync({ quality: 1 });
  return readPhotos(result.assets ?? [], existingCount, maxBytes);
}

export async function pickDocuments(
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
): Promise<Selection> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  const batch: Selection = { attachments: [], skipped: [] };
  for (const asset of result.assets ?? []) {
    const name = asset.name ?? "file";
    const mimeType = inferAttachmentMimeType(name, asset.mimeType ?? undefined);
    await addFile(
      batch,
      { name, mimeType, uri: asset.uri, size: asset.size },
      existingCount,
      maxBytes,
    );
  }
  return batch;
}

export async function readDroppedFiles(
  files: DroppedFile[],
  existingCount = 0,
  maxBytes = ATTACHMENT_MAX_BYTES,
  notCopied: readonly string[] = [],
): Promise<Selection> {
  const batch: Selection = {
    attachments: [],
    skipped: notCopied.map((name) => ({ name, reason: attachmentCountSkipReason() })),
  };
  try {
    for (const file of files) {
      const mimeType = inferAttachmentMimeType(file.name, file.mimeType || undefined);
      // Some sharing providers cannot give a size until the copy has been read.
      const source = { ...file, mimeType, size: file.size || undefined };
      await addFile(batch, source, existingCount, maxBytes, "drop");
    }
  } finally {
    await Promise.allSettled(
      files.flatMap((file) => (file.uri ? [releaseDroppedFile(file.uri)] : [])),
    );
  }
  return batch;
}
