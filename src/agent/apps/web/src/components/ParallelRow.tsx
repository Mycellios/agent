import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Columns2 } from "lucide-react";
import type { ReactNode } from "react";
import { PARALLEL_EVENT, type ParallelTarget } from "../lib/parallel-chats";

export function ParallelRow({ target, children }: {target?: ParallelTarget; children: ReactNode}) {
  const { t } = useLingui();
  if (!target) return <>{children}</>;
  return <div className="group/parallel relative min-w-0" draggable onDragStart={e=>{
    e.stopPropagation();
    e.dataTransfer.setData("application/x-mycellios-parallel", JSON.stringify(target));
    e.dataTransfer.effectAllowed="copy";
  }}>
    {children}
    <Button size="icon-xs" variant="ghost" aria-label={t`Open beside the chat`} title={t`Open beside the chat`}
      className="absolute end-1 top-1/2 -translate-y-1/2 bg-sidebar-accent opacity-0 hover:bg-sidebar-accent group-hover/parallel:opacity-100 group-focus-within/parallel:opacity-100"
      onClick={()=>window.dispatchEvent(new CustomEvent(PARALLEL_EVENT,{detail:target}))}><Columns2 size={14}/></Button>
  </div>;
}
