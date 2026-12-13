import { splitDiscordMessage } from "../discord/format.js";

/** WhatsApp rejects a text message longer than this. */
export const WHATSAPP_AGENT_TEXT_LIMIT = 4096;
/** A media caption may not exceed this. */
export const WHATSAPP_AGENT_CAPTION_LIMIT = 1024;

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const BULLET = /^(\s*)[*+]\s+/;
const IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;
const CODE_SPAN = /(`+)([^`\n]|[^`\n][^\n]*?[^`\n])\1(?!`)/g;
const BOLD_MARK = "\u0002";
const HOLD = "\u0003";

/**
 * Rewrite Markdown into what WhatsApp renders: `*bold*`, `_italic_`, `~strike~`, code, lists and
 * quotes stay; headings become bold, links become `text (url)`, images become their link,
 * tables become code blocks and horizontal rules disappear. Code is left untouched.
 */
export function toWhatsAppAgentText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  let fence: string | null = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      output.push(line);
      if (fenceMatch && closes(fence, fenceMatch)) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      output.push(line);
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_DIVIDER.test(lines[index + 1] ?? "")) {
      index++;
      const table = [line, lines[index]!];
      while (index + 1 < lines.length && TABLE_ROW.test(lines[index + 1]!)) {
        index++;
        table.push(lines[index]!);
      }
      output.push("```", ...table.map((row) => row.trim()), "```");
      continue;
    }
    if (RULE.test(line)) {
      output.push("");
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      output.push(`*${inline(heading[1]!).replaceAll("*", "")}*`);
      continue;
    }
    output.push(inline(line.replace(BULLET, (_match, indent: string) => `${indent}- `)));
  }
  return output.join("\n").trim();
}

/** Emphasis, links and images in one line, leaving code spans and URLs alone. */
function inline(line: string): string {
  const held: string[] = [];
  const hold = (text: string) => {
    held.push(text);
    return `${HOLD}${held.length - 1}${HOLD}`;
  };
  let text = line.replace(CODE_SPAN, (span) => hold(span));
  text = text
    .replace(IMAGE, (_match, alt: string, url: string) =>
      hold(alt.trim() ? `${alt.trim()} (${url})` : url),
    )
    .replace(LINK, (_match, label: string, url: string) =>
      hold(label.trim() === url ? url : `${label.trim()} (${url})`),
    )
    .replace(/https?:\/\/[^\s<>()]+/g, (url) => hold(url));
  text = text
    .replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, `${BOLD_MARK}$1${BOLD_MARK}`)
    .replace(/__(?!\s)(.+?)(?<!\s)__/g, `${BOLD_MARK}$1${BOLD_MARK}`)
    .replace(/(?<![*\w])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![*\w])/g, "_$1_")
    .replace(/~~(?!\s)(.+?)(?<!\s)~~/g, "~$1~")
    .replaceAll(BOLD_MARK, "*");
  // Held pieces can nest (a link label that holds a URL), so restore until none is left.
  const marker = new RegExp(`${HOLD}(\\d+)${HOLD}`, "g");
  for (let pass = 0; pass < 4; pass++) {
    const restored = text.replace(marker, (_match, at: string) => held[Number(at)] ?? "");
    if (restored === text) break;
    text = restored;
  }
  return text;
}

function closes(marker: string, match: RegExpExecArray): boolean {
  const candidate = match[1]!;
  return (
    candidate[0] === marker[0] && candidate.length >= marker.length && !match[2]!.trim().length
  );
}

/** Adapt and split one outbound reply before it is queued; never splits a surrogate pair. */
export function whatsappAgentOutboundParts(body: string): string[] {
  return splitDiscordMessage(toWhatsAppAgentText(body), WHATSAPP_AGENT_TEXT_LIMIT);
}
