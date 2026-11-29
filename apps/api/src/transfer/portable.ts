import { createHash } from "node:crypto";
import type {
  MessageBlock,
  TransferMessage,
  TransferPayload,
  TransferSkill,
  TransferSummary,
} from "@mycellios/contracts";
import { MessageBlock as MessageBlockSchema } from "@mycellios/contracts";

/**
 * Pure mapping between a server's rows and the portable transfer payload. Nothing here
 * reads or writes a database, so the rules are testable on their own.
 */

/** Idempotency: one Mico of one transfer file lands once per Space, whatever the retries. */
export function transferSpawnKey(bundleId: string, micoRef: string): string {
  const digest = createHash("sha256").update(`${bundleId}\n${micoRef}`).digest("hex");
  return `transfer:${digest.slice(0, 40)}`;
}

/**
 * Only text travels. Tool calls, approvals, asks, plans and cards refer to runs, servers and
 * effects of the source server; replaying them elsewhere would show actions that never ran
 * there, or offer approvals for nothing.
 */
export function portableMessage(row: {
  id: string;
  role: string;
  blocks: unknown;
  replyToMessageId: string | null;
  createdAt: Date;
}): TransferMessage | null {
  if (row.role !== "user" && row.role !== "bot") return null;
  const parsed = MessageBlockSchema.array().safeParse(row.blocks);
  if (!parsed.success) return null;
  const texts: string[] = [];
  const attachments: TransferMessage["attachments"] = [];
  for (const block of parsed.data) {
    if (block.kind === "text" && block.text.trim()) texts.push(block.text);
    else if ((block.kind === "image" || block.kind === "file") && attachments.length < 20)
      attachments.push({ name: block.name.slice(0, 500), mimeType: block.mimeType.slice(0, 200) });
  }
  const text = texts.join("\n\n").slice(0, 200_000);
  if (!text && !attachments.length) return null;
  return {
    ref: row.id.slice(0, 64),
    role: row.role,
    text,
    attachments,
    replyToRef: row.replyToMessageId?.slice(0, 64) ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The blocks an imported message is written with; files are named, not linked. */
export function importedBlocks(message: TransferMessage): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  if (message.text) blocks.push({ kind: "text", text: message.text });
  if (message.attachments.length) {
    const names = message.attachments.map((file) => `- ${file.name || "file"}`).join("\n");
    blocks.push({
      kind: "text",
      text: `[Files attached on the original server, not copied:]\n${names}`,
    });
  }
  return blocks;
}

export type SkillPlan =
  | { ref: string; action: "reuse"; skillId: string; name: string }
  | { ref: string; action: "create"; name: string; renamedFrom?: string };

/** The nth name to try: the original, then `name-2`, `name-3`… within `max` characters. */
export function numberedCandidate(value: string, n: number, max: number, extension = ""): string {
  if (n <= 1) return value;
  const hasExtension = Boolean(extension) && value.toLowerCase().endsWith(extension);
  const base = hasExtension ? value.slice(0, -extension.length) : value;
  const tail = `-${n}${hasExtension ? value.slice(-extension.length) : ""}`;
  return `${base.slice(0, Math.max(1, max - tail.length))}${tail}`;
}

/**
 * A skill whose name is free is created; one whose name holds the same content is reused;
 * one whose name holds other content arrives as `name-2`, `name-3`… (its SKILL.md renamed
 * too), and a numbered copy made by an earlier import of the same skill is reused.
 * Names compare case-insensitively, as the database's unique index does.
 */
export function planSkills(
  incoming: TransferSkill[],
  existing: Array<{ id: string; name: string; content: string }>,
  rename: (content: string, name: string) => string,
): SkillPlan[] {
  const byName = new Map(existing.map((row) => [row.name.toLowerCase(), row]));
  const plans: SkillPlan[] = [];
  for (const skill of incoming) {
    for (let n = 1; n < 1000; n += 1) {
      const name = numberedCandidate(skill.name, n, 80);
      const content = n === 1 ? skill.content : rename(skill.content, name);
      const same = byName.get(name.toLowerCase());
      if (same && same.content === content) {
        plans.push({ ref: skill.ref, action: "reuse", skillId: same.id, name: same.name });
        break;
      }
      if (same) continue;
      // Reserve the name so a second incoming skill cannot plan the same one.
      byName.set(name.toLowerCase(), { id: `planned:${skill.ref}`, name, content });
      plans.push(
        n === 1
          ? { ref: skill.ref, action: "create", name }
          : { ref: skill.ref, action: "create", name, renamedFrom: skill.name },
      );
      break;
    }
  }
  return plans;
}

/**
 * Where a note lands: its own path when free, an existing path or numbered copy that already
 * holds the same content (nothing to write), or the first free numbered path.
 */
export function placeMemoryNote(
  path: string,
  content: string,
  used: ReadonlyMap<string, { content: string }>,
): { kind: "same"; path: string } | { kind: "create"; path: string } {
  for (let n = 1; n < 10_000; n += 1) {
    const candidate = numberedCandidate(path, n, 512, ".md");
    const current = used.get(candidate.toLowerCase());
    if (!current) return { kind: "create", path: candidate };
    if (current.content === content) return { kind: "same", path: candidate };
  }
  throw new Error("No free memory path");
}

export function summarizeTransfer(payload: TransferPayload): TransferSummary {
  let conversations = 0;
  let messages = 0;
  let memoryNotes = payload.spaceMemory.length;
  let artifacts = 0;
  let secrets = 0;
  for (const mico of payload.micos) {
    conversations += mico.conversations.length;
    for (const conversation of mico.conversations) messages += conversation.messages.length;
    memoryNotes += mico.memory.length;
    artifacts += mico.artifacts.length;
    secrets += mico.secrets.length;
  }
  return {
    micos: payload.micos.map((mico) => ({ ref: mico.ref, name: mico.settings.name })),
    conversations,
    messages,
    memoryNotes,
    skills: payload.skills.length,
    artifacts,
    secrets,
  };
}

/** A file name with only portable characters. */
export function transferFileName(scope: "mico" | "space", label: string, now: Date): string {
  const slug =
    label
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, 40) || scope;
  return `${slug}-${now.toISOString().slice(0, 10)}.mycellios-transfer`;
}
