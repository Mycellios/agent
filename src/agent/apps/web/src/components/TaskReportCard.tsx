import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@mycellios/chat-ui/web";
import type { MessageBlock } from "@mycellios/contracts";
import { BotAvatar } from "@mycellios/ui-web";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ActivityRow } from "./ai/ActivityRow";

type TaskReportBlock = Extract<MessageBlock, { kind: "task_report" }>;

/**
 * A finished turn of a conversation the Mico opened, folded in its main chat: the Mico's
 * next answer gives the result, so the report itself stays one click away, with a link to
 * the conversation it came from inside the expanded content.
 */
export function TaskReportCard({ block, color }: { block: TaskReportBlock; color: string }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const name = block.fromBotName;
  const title = block.title;
  return (
    <ActivityRow
      testId="task-report-toggle"
      ariaLabel={expanded ? t`Hide the result from ${name}` : t`Show the result from ${name}`}
      expanded={expanded}
      onToggle={() => setExpanded((value) => !value)}
      truncateLabel
      avatar={<BotAvatar color={color} identity={block.fromBotId} size={20} />}
      label={t`Result from ${name} · ${title}`}
    >
      <div
        data-testid="task-report-body"
        className="max-w-xl text-sm text-foreground"
      >
        <div dir="auto" className="mb-1 truncate font-medium text-muted-foreground">
          {title}
        </div>
        <div dir="auto" className="wrap-anywhere">
          <ChatMarkdown>{block.text}</ChatMarkdown>
        </div>
        <Link
          data-testid="task-report-open"
          to={{
            pathname: `/app/${encodeURIComponent(block.fromBotId)}`,
            search: `?task=${encodeURIComponent(block.taskId)}`,
          }}
          className="mt-1.5 inline-flex min-h-11 items-center font-medium text-foreground underline-offset-4 hover:underline"
        >
          <Trans>Open conversation</Trans>
        </Link>
      </div>
    </ActivityRow>
  );
}
