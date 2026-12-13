import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import type { MessageBlock } from "@mycellios/contracts";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mycellios/ui-web/components/ui/collapsible";
import { Sheet, SheetTrigger } from "@mycellios/ui-web/components/ui/sheet";
import { ChevronRight } from "lucide-react";
import { type ComponentProps, type ReactNode, useState, useSyncExternalStore } from "react";
import { naturalTurnLayout, type NaturalTurnLayout, type TurnActivityHistory } from "../lib/natural-turn";
import { getToolActivityExpanded, subscribeToolActivity } from "../lib/tool-activity-preference";
import { formatToolActivityDuration } from "../lib/tool-activity-view";
import { PlanSteps } from "./PlanDisclosure";
import { TaskActivitySheetContent } from "./TaskActivitySheetContent";
import { LIVE_TOOL_STEP_WINDOW, ToolSteps } from "./ToolActivityDisclosure";

type MentionRenderer = ComponentProps<typeof ChatMarkdown>["renderMention"];

export function turnActivityContent(
  blocks: readonly MessageBlock[],
  turn: NaturalTurnLayout,
  showTools: boolean,
  history?: TurnActivityHistory,
) {
  const priorBlocks = history?.messages.flatMap((message) => message.blocks) ?? [];
  const priorNotes = priorBlocks.flatMap((block) =>
    (block.kind === "text" || (block.kind === "progress" && !block.activity)) && block.text.trim()
      ? [block.text.trim()] : [],
  );
  const plan = blocks.findLast((block) => block.kind === "plan") ??
    priorBlocks.findLast((block) => block.kind === "plan");
  const priorSteps = priorBlocks.filter((block) => block.kind === "steps");
  const steps = priorSteps.length
    ? naturalTurnLayout([...priorSteps, ...(turn.steps ? [turn.steps] : [])], false).steps
    : turn.steps;
  return {
    notes: [...new Set([...priorNotes, ...turn.notes])],
    plan,
    steps: showTools ? steps : null,
    updates: history?.updates ?? [],
  };
}

export function hasTurnActivity(content: ReturnType<typeof turnActivityContent>) {
  return Boolean(content.notes.length || content.plan || content.steps || content.updates.length);
}

export function TurnActivityDetails({
  content,
  live,
  renderMention,
  onOpenPeerMessages,
}: {
  content: ReturnType<typeof turnActivityContent>;
  live: boolean;
  renderMention?: MentionRenderer;
  onOpenPeerMessages?: (peer: { peerBotId: string; peerBotName: string }) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="min-w-0 space-y-2 text-xs text-muted-foreground wrap-anywhere">
      {content.notes.map((note) => (
        <div key={note} data-testid="message-progress-note" dir="auto">
          <ChatMarkdown renderMention={renderMention}>{note}</ChatMarkdown>
        </div>
      ))}
      {content.plan ? (
        <div className="space-y-1">
          <p>{content.plan.explanation || t`Tasks`}</p>
          <PlanSteps block={content.plan} live={live} />
        </div>
      ) : null}
      {content.steps ? (
        <ToolSteps steps={content.steps.steps} limit={live ? LIVE_TOOL_STEP_WINDOW : undefined} wrapLabels />
      ) : null}
      {content.updates.map((update, index) => {
        const peerBotId = update.fromBotId;
        const peer = update.fromBotName;
        const label = t`Update from ${peer}`;
        return (
          <div key={index} dir="auto">
            {onOpenPeerMessages ? (
              <button type="button" className="cursor-pointer rounded-sm py-1 text-start font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onOpenPeerMessages({ peerBotId, peerBotName: peer })}>{label}</button>
            ) : <p className="font-medium">{label}</p>}
            <ChatMarkdown>{update.text}</ChatMarkdown>
          </div>
        );
      })}
    </div>
  );
}

export function TurnActivity({
  label,
  live,
  narrow,
  durationMs,
  toolCount,
  children,
  revealed = false,
}: {
  label?: string;
  live: boolean;
  narrow?: boolean;
  durationMs?: number;
  toolCount: number;
  children: (close?: () => void) => ReactNode;
  revealed?: boolean;
}) {
  const expanded = useSyncExternalStore(subscribeToolActivity, getToolActivityExpanded, () => false) || revealed;
  const duration = formatToolActivityDuration(durationMs);
  const triggerClass = "flex min-h-11 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-start text-xs text-muted-foreground hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring md:min-h-7";
  const summary = (
    <>
      <span className="min-w-0 truncate" dir="auto">{label ?? <Trans>Activity</Trans>}</span>
      {!live && duration ? <span className="shrink-0 tabular-nums">· {duration}</span> : null}
      {!live && toolCount > 0 ? (
        <span className="shrink-0 tabular-nums">· <Plural value={toolCount} one="# step" other="# steps" /></span>
      ) : null}
    </>
  );
  if (narrow && !live && !expanded) {
    return <CompletedActivitySheet triggerClass={triggerClass} summary={summary}>{children}</CompletedActivitySheet>;
  }
  return (
    <Collapsible
      key={`${live}-${expanded}`}
      defaultOpen={expanded}
      data-testid="turn-activity"
      className="max-w-prose"
    >
      <CollapsibleTrigger className={`group/turn-activity ${triggerClass}`}>
        <ChevronRight aria-hidden size={14} className="shrink-0 transition-transform duration-150 group-aria-expanded/turn-activity:rotate-90 motion-reduce:transition-none rtl:-scale-x-100 rtl:group-aria-expanded/turn-activity:-rotate-90" />
        {summary}
      </CollapsibleTrigger>
      <CollapsibleContent hiddenUntilFound>
        <div className="ms-2 mb-2 space-y-2 border-s border-border ps-3">{children()}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function CompletedActivitySheet({ triggerClass, summary, children }: {
  triggerClass: string;
  summary: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="max-w-prose" data-testid="turn-activity">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger className={triggerClass}>
          <ChevronRight aria-hidden size={14} className="shrink-0 rtl:rotate-180" />
          {summary}
        </SheetTrigger>
        <TaskActivitySheetContent>{children(() => setOpen(false))}</TaskActivitySheetContent>
      </Sheet>
    </div>
  );
}
