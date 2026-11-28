/** Discord rejects message content longer than this. */
export const DISCORD_MESSAGE_LIMIT = 2000;

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const DEEP_HEADING = /^\s{0,3}#{4,6}\s+(.+?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const IMAGE = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;

/**
 * Keep Markdown where Discord renders it (emphasis, code, `#`–`###` headings,
 * lists, quotes, links) and rewrite the rest so it does not show as noise:
 * deeper headings become bold, tables become code blocks, images become links
 * and horizontal rules disappear. Code blocks are left untouched.
 */
export function toDiscordMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];
  let fence: string | null = null;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      output.push(line);
      if (fenceMatch && closesFence(fence, fenceMatch)) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      output.push(line);
      continue;
    }
    // A Markdown table: header row, divider, then rows.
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
    const heading = DEEP_HEADING.exec(line);
    if (heading) {
      output.push(`**${heading[1]}**`);
      continue;
    }
    if (RULE.test(line)) {
      output.push("");
      continue;
    }
    output.push(
      line.replace(IMAGE, (_match, alt: string, url: string) =>
        alt.trim() ? `[${alt.trim()}](${url})` : url,
      ),
    );
  }
  return output.join("\n").trim();
}

/**
 * Split adapted text into Discord-sized parts: paragraph, line, then word
 * boundaries; never between the halves of a surrogate pair; a code block cut
 * in two is closed at the end of one part and reopened at the start of the next.
 */
export function splitDiscordMessage(text: string, limit = DISCORD_MESSAGE_LIMIT): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  // Room for the "\n```" that closes a code block cut at the end of a part.
  const budget = limit - 4;
  while (rest.length > limit) {
    let cut = boundary(rest, budget);
    let open = openFenceAt(rest.slice(0, cut));
    let reopen = "";
    if (open) {
      reopen = `${open.line}\n`;
      // The reopened fence must leave room for progress in the next part.
      if (cut <= open.line.length + 1) {
        cut = safeCut(rest, budget);
        open = openFenceAt(rest.slice(0, cut));
        reopen = open ? `${open.line}\n` : "";
      }
    }
    let part = rest.slice(0, cut).replace(/\s+$/, "");
    if (open) part += `\n${open.marker}`;
    if (part.trim()) parts.push(part);
    rest = reopen + rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

function boundary(text: string, budget: number): number {
  const window = text.slice(0, budget + 1);
  const minimum = Math.floor(budget / 2);
  for (const separator of ["\n\n", "\n", " "]) {
    const at = window.lastIndexOf(separator);
    if (at >= minimum) return at + separator.length;
  }
  return safeCut(text, budget);
}

/** A hard cut that never separates a surrogate pair. */
function safeCut(text: string, at: number): number {
  return /[\uD800-\uDBFF]/.test(text[at - 1] ?? "") ? at - 1 : at;
}

function openFenceAt(text: string): { marker: string; line: string } | null {
  let open: { marker: string; line: string } | null = null;
  for (const line of text.split("\n")) {
    const match = FENCE.exec(line);
    if (!match) continue;
    if (open) {
      if (closesFence(open.marker, match)) open = null;
    } else {
      open = { marker: match[1]!, line: line.trim() };
    }
  }
  return open;
}

function closesFence(marker: string, match: RegExpExecArray): boolean {
  const candidate = match[1]!;
  return (
    candidate[0] === marker[0] && candidate.length >= marker.length && !match[2]!.trim().length
  );
}

/** Adapt and split one outbound reply before it is queued. */
export function discordOutboundParts(body: string): string[] {
  return splitDiscordMessage(toDiscordMarkdown(body));
}
