import * as z from "zod";
import { Id } from "./ids.js";

/**
 * Skills a Mico learns by itself (specs/agent-learned-skills/spec.md at the repository root).
 * The background memory review may propose one skill when the reviewed turns hold a person's
 * correction or a method that clearly worked. The proposal is untrusted model output: these
 * bounds are tighter than skill_create's, and the card or the automatic save still goes through
 * the ordinary skill service.
 */
export const LEARNED_SKILL_NAME_MAX = 80;
export const LEARNED_SKILL_DESCRIPTION_MAX = 400;
export const LEARNED_SKILL_BODY_MAX = 4000;

/** automatic saves new skills by itself, ask shows a card first, off proposes nothing. */
export const SkillLearningMode = z.enum(["automatic", "ask", "off"]);
export type SkillLearningMode = z.infer<typeof SkillLearningMode>;
/** Nothing is saved without the person until they choose Automatic. */
export const DEFAULT_SKILL_LEARNING_MODE: SkillLearningMode = "ask";

export function readSkillLearningMode(value: unknown): SkillLearningMode {
  const parsed = SkillLearningMode.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_SKILL_LEARNING_MODE;
}

const SingleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
      "Use one line without control characters.",
    );

/** The editable part of a learned skill, as the card saves it. */
export const LearnedSkillDraft = z
  .object({
    name: SingleLine(LEARNED_SKILL_NAME_MAX),
    description: SingleLine(LEARNED_SKILL_DESCRIPTION_MAX),
    body: z
      .string()
      .trim()
      .min(1)
      .max(LEARNED_SKILL_BODY_MAX)
      // A body never carries its own frontmatter or a second document fence.
      .refine((value) => !/^---\s*$/m.test(value), "The skill body cannot contain a --- line."),
  })
  .strict();
export type LearnedSkillDraft = z.infer<typeof LearnedSkillDraft>;

/** What the review model may return under `skill`; anything else drops the proposal. */
export const LearnedSkillProposal = LearnedSkillDraft.extend({
  reason: z.enum(["correction", "method"]),
  /** The person's message that corrected the Mico or confirmed the method. */
  sourceMessageId: z.string().min(1).max(200),
  /** Exact name of an existing skill of this person to improve, instead of a new one. */
  updates: SingleLine(LEARNED_SKILL_NAME_MAX).optional(),
}).strict();
export type LearnedSkillProposal = z.infer<typeof LearnedSkillProposal>;

/** Card in the Mico's main chat; `status` stays queryable when message blocks are sealed. */
export const LearnedSkillBlockSchema = z.object({
  kind: z.literal("learned_skill"),
  /** The memory review that proposed it. */
  proposalId: Id,
  action: z.enum(["create", "update"]),
  /** The person's skill an update proposal improves. */
  targetSkillId: Id.optional(),
  name: z.string().max(LEARNED_SKILL_NAME_MAX),
  description: z.string().max(LEARNED_SKILL_DESCRIPTION_MAX),
  body: z.string().max(LEARNED_SKILL_BODY_MAX),
  reason: z.enum(["correction", "method"]),
  status: z.enum(["pending", "saved", "dismissed"]),
  /** The skill that was created or updated, once saved. */
  savedSkillId: Id.optional(),
  /** Saved without a card, because learning was set to Automatic. */
  automatic: z.literal(true).optional(),
});
export type LearnedSkillBlock = z.infer<typeof LearnedSkillBlockSchema>;

export const LearnedSkillSaveInput = z
  .object({ messageId: Id, edited: LearnedSkillDraft.optional() })
  .strict();
export const LearnedSkillDismissInput = z.object({ messageId: Id }).strict();
export const LearnedSkillDecision = z.object({
  status: z.enum(["saved", "dismissed"]),
  skillId: Id.optional(),
  name: z.string(),
});
