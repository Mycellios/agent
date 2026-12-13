import { useLingui } from "@lingui/react/macro";
import {
  LEARNED_SKILL_BODY_MAX,
  LEARNED_SKILL_DESCRIPTION_MAX,
  LEARNED_SKILL_NAME_MAX,
  type LearnedSkillBlock,
  LearnedSkillDraft,
} from "@mycellios/contracts";
import { Button, Input, Label, Textarea } from "@mycellios/ui-web";
import { BookOpen } from "lucide-react";
import { useId, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/** The body is a preview until the person opens it or edits the skill. */
const PREVIEW_CHARS = 480;

/**
 * A skill the Mico learned from a reviewed conversation (specs/agent-learned-skills/spec.md).
 * Pending cards wait for Save, Edit or Dismiss; nothing is saved before. A saved or automatic
 * skill becomes one short line that opens it in the Skills library.
 */
export function LearnedSkillCard({
  messageId,
  block,
}: {
  messageId: string;
  block: LearnedSkillBlock;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [params, setParams] = useSearchParams();
  const ids = useId();
  // The server's answer wins over the stored block until the message itself updates.
  const [decided, setDecided] = useState<{
    status: "saved" | "dismissed";
    skillId?: string;
    name: string;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState({
    name: block.name,
    description: block.description,
    body: block.body,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = decided?.status ?? block.status;
  const name = decided?.name ?? block.name;
  const skillId = decided?.skillId ?? block.savedSkillId;

  function openSkill() {
    if (!skillId) return;
    const next = new URLSearchParams(params);
    next.set("view", "marketplace");
    next.set("market", "skills");
    next.set("skill", skillId);
    next.delete("task");
    setParams(next);
  }

  async function decide(action: "save" | "dismiss") {
    if (busy) return;
    let edited: LearnedSkillDraft | undefined;
    if (action === "save" && editing) {
      const parsed = LearnedSkillDraft.safeParse(draft);
      if (!parsed.success) {
        setError(t`Give the skill a one-line name and description, and steps without --- lines.`);
        return;
      }
      edited = parsed.data;
    }
    setBusy(true);
    setError("");
    try {
      const result =
        action === "save"
          ? await rpc.agentSkills.saveLearned({ messageId, ...(edited ? { edited } : {}) })
          : await rpc.agentSkills.dismissLearned({ messageId });
      setDecided(result);
      setEditing(false);
    } catch (cause) {
      setError(errorText(cause, t`Could not save the skill. Try again.`));
    } finally {
      setBusy(false);
    }
  }

  if (status !== "pending") {
    return (
      <div
        data-testid="learned-skill-note"
        data-status={status}
        className="flex justify-center py-1"
      >
        <div className="flex max-w-xl flex-wrap items-center gap-2 text-[13.5px] text-muted-foreground">
          <BookOpen size={15} aria-hidden="true" className="shrink-0" />
          <span dir="auto">
            {status === "saved"
              ? block.automatic && !decided
                ? t`Learned the skill ${name}`
                : block.action === "update"
                  ? t`Updated the skill ${name}`
                  : t`Saved the skill ${name}`
              : t`Skill suggestion dismissed`}
          </span>
          {status === "saved" && skillId ? (
            <Button size="sm" variant="ghost" onClick={openSkill}>
              {t`Open skill`}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  const long = block.body.length > PREVIEW_CHARS;
  const preview =
    expanded || !long ? block.body : `${block.body.slice(0, PREVIEW_CHARS).trimEnd()}…`;
  return (
    <section
      data-testid="learned-skill-card"
      aria-label={block.action === "update" ? t`Suggested skill update` : t`Suggested skill`}
      className="grid w-[520px] max-w-full gap-2 rounded-[20px] border border-border p-4 text-sm"
    >
      <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <BookOpen size={15} aria-hidden="true" />
        <span>
          {block.reason === "correction"
            ? t`Learned from your correction`
            : t`Learned from a method that worked`}
        </span>
      </div>
      {editing ? (
        <div className="grid gap-2">
          <Label
            htmlFor={`${ids}-name`}
            className="text-[13px] font-normal text-muted-foreground"
          >{t`Name`}</Label>
          <Input
            id={`${ids}-name`}
            value={draft.name}
            maxLength={LEARNED_SKILL_NAME_MAX}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <Label
            htmlFor={`${ids}-description`}
            className="text-[13px] font-normal text-muted-foreground"
          >{t`When to use it`}</Label>
          <Input
            id={`${ids}-description`}
            value={draft.description}
            maxLength={LEARNED_SKILL_DESCRIPTION_MAX}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
          <Label
            htmlFor={`${ids}-body`}
            className="text-[13px] font-normal text-muted-foreground"
          >{t`Steps`}</Label>
          <Textarea
            id={`${ids}-body`}
            rows={8}
            value={draft.body}
            maxLength={LEARNED_SKILL_BODY_MAX}
            onChange={(event) => setDraft({ ...draft, body: event.target.value })}
          />
        </div>
      ) : (
        <>
          <h3 dir="auto" className="font-medium text-foreground">
            {block.action === "update" ? t`Update the skill ${name}` : name}
          </h3>
          <p dir="auto" className="text-muted-foreground">
            {block.description}
          </p>
          <pre
            dir="auto"
            className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-[14px] bg-muted px-3 py-2 font-sans text-[13.5px] text-foreground"
          >
            {preview}
          </pre>
          {long ? (
            <Button
              size="sm"
              variant="ghost"
              className="justify-self-start"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t`Show less` : t`Show all`}
            </Button>
          ) : null}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void decide("save")}>
          {busy ? t`Saving…` : t`Save skill`}
        </Button>
        {editing ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setDraft({ name: block.name, description: block.description, body: block.body });
              setError("");
            }}
          >
            {t`Cancel`}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
            {t`Edit`}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide("dismiss")}>
          {t`Dismiss`}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
