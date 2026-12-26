import { useGeneralPreferences } from "../lib/general-preferences";
import { memo, type ReactNode } from "react";

export const MessageTime = memo(function MessageTime({ createdAt, locale }: { createdAt: string; locale: string }) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums" dateTime={createdAt}>
      {date.toLocaleTimeString(locale || "en", { hour: "numeric", minute: "2-digit" })}
    </time>
  );
});

export function MessageHoverMetadata({
  side,
  pinned = false,
  children,
}: {
  side: "start" | "end";
  pinned?: boolean;
  children: ReactNode;
}) {
  const { compactMessageActions } = useGeneralPreferences();
  if (!compactMessageActions) return <div data-testid="message-inline-rail" className={`mt-1 flex w-full flex-wrap items-center gap-x-2 ${side === "start" ? "justify-end" : "justify-start"}`}>{children}</div>;
  // Touch shows the rail in-flow below the bubble; hover-capable pointers reveal it beside the bubble on demand.
  const reveal = pinned
    ? "pointer-events-auto opacity-100"
    : "pointer-events-auto opacity-100 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:focus-within:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:focus-within:opacity-100";

  return (
    <div
      data-testid="message-hover-rail"
      data-message-side={side}
      className={`rk-message-hover-rail absolute top-1/2 z-10 flex -translate-y-1/2 items-center transition-opacity ${reveal} ${
        side === "end" ? "start-full ms-1" : "end-full me-1"
      } [@media(hover:none)]:static [@media(hover:none)]:flex-wrap [@media(hover:none)]:mt-1 [@media(hover:none)]:w-full [@media(hover:none)]:translate-y-0 ${
        side === "end"
          ? "[@media(hover:none)]:ms-0 [@media(hover:none)]:justify-start"
          : "[@media(hover:none)]:me-0 [@media(hover:none)]:justify-end"
      }`}
    >
      {children}
    </div>
  );
}
