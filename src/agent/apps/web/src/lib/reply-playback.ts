import type { ThreadMessage } from "@mycellios/contracts";
import type { GeneralPreferences } from "./general-preferences";

/** Same choices as Voice settings. A missing device voice must not activate a provider. */
export function replyVoiceSource(
  engine: GeneralPreferences["speechEngine"],
  { native, device, provider }: { native: boolean; device: boolean; provider: boolean },
) {
  if (engine === "local" && native) return "local";
  if (engine !== "device" && provider) return "provider";
  return device ? "device" : null;
}

export interface ReplyPlayback {
  speakingMessageId: string | null;
  provider: boolean;
  speak: (message: ThreadMessage, text: string) => void;
}

/** Never read an annotation, a hidden intermediate step, a request or a tool's payload. */
export function readableReplyText(message: ThreadMessage): string {
  if (message.role !== "bot" || message.progress || message.id.includes(":")) return "";
  const { blocks } = message;
  const lastStep = blocks.findLastIndex((block) => block.kind === "steps");
  return blocks
    .slice(lastStep + 1)
    .flatMap((block) =>
      block.kind === "text" && block.text.trim() && block.text.trim() !== "∅" ? [block.text] : [],
    )
    .join("\n");
}
