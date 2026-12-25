import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Columns2 } from "lucide-react";
import { openParallelChat } from "../lib/parallel-chats";
import { isClosedConversation, type ConversationRow } from "../lib/thread-tabs";

export function recentTasks(rows: readonly ConversationRow[]) {
  const tasks = rows.filter(row => !isClosedConversation(row) &&
    (row.kind === "delegation" || row.startedBy === "agent" || row.startedBy === "delegation"));
  const summary = tasks.filter(row => row.state === "running" || row.state === "queued" || row.state === "waiting").slice(0, 3);
  const completed = tasks.filter(row => row.state === "idle" && row.outcome === "completed")
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? "").localeCompare(a.updatedAt ?? a.createdAt ?? ""));
  // Keep the latest result accessible even when all three active slots are occupied.
  summary.push(...completed.slice(0, Math.max(1, 3 - summary.length)));
  return summary;
}

export function ParallelTasks({ botId, rows }: { botId: string; rows: readonly ConversationRow[] }) {
  const { t } = useLingui();
  return <div className="divide-y">{rows.map(row => {
    const done = row.state === "idle";
    const label = done ? t`Completed` : row.state === "waiting" ? t`Needs you` : row.state === "queued" ? t`Queued` : t`Working`;
    return <Button key={row.threadId} variant="ghost" className="w-full justify-start gap-2 rounded-none text-sm" onClick={() => openParallelChat(botId, row.threadId)}>
      <span className={done ? "size-2 rounded-full bg-success" : "size-2 rounded-full bg-warning"}/>
      <span className="min-w-0 flex-1 truncate text-start">{row.title}</span>
      <span className="text-xs text-muted-foreground">{label}</span><Columns2 size={14}/>
    </Button>;
  })}</div>;
}
