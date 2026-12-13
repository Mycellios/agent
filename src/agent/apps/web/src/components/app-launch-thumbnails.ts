import { VIDEO_STUDIO_APP_ID } from "@mycellios/contracts";
import { appPath } from "../lib/app-path";

// The declaration can name a thumbnail id, never a path, a video or a remote URL.
// Motion and voice samples are host assets outside Apps v1.
const THUMBNAILS = [
  "2d", "3d", "cartoon", "noir", "synthwave", "galaxy", "glass", "paper", "popart", "vhs", "forest", "rednoir",
].map((look) => `style-${look}`);

export function launchThumbnails(appId: string): Record<string, string> {
  if (appId !== VIDEO_STUDIO_APP_ID) return {};
  return Object.fromEntries(THUMBNAILS.map((id) => [id, appPath(`/app-launch/video-studio/${id}.webp`)]));
}

export type LaunchSample = { src: string; format: "1:1" | "9:16" | "16:9" };

export function launchSample(appId: string, id: string | undefined, format: unknown): LaunchSample | undefined {
  if (appId !== VIDEO_STUDIO_APP_ID || !id || !THUMBNAILS.includes(id)) return undefined;
  if (format !== "1:1" && format !== "9:16" && format !== "16:9") return undefined;
  return { format, src: appPath(`/app-launch/video-studio/${id}-${format.replace(":", "x")}.webm`) };
}

export const VOICE_SAMPLE_CAPTIONS = appPath("/app-launch/video-studio/voice.vtt");

export function launchVoiceSample(appId: string, value: string): string | undefined {
  if (appId !== VIDEO_STUDIO_APP_ID || !["Natural", "Grave", "Suave"].includes(value)) return undefined;
  return appPath(`/app-launch/video-studio/voice-${value.toLowerCase()}.mp3`);
}
