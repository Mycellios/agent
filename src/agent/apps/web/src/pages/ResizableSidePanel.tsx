import { t } from "@lingui/core/macro";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useBotsSidebarWidth } from "./shell/sidebar-layout";

const STORAGE_KEY = "mycellios:right-panel-width";
const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 384;
const ABSOLUTE_MAX = 1000;
const MIN_CHAT_WIDTH = 320;

function maximumWidth(reservedLeadingPx: number, viewportWidth = window.innerWidth) {
  return Math.max(
    MIN_WIDTH,
    Math.min(ABSOLUTE_MAX, viewportWidth - reservedLeadingPx - MIN_CHAT_WIDTH),
  );
}

function readPreferredWidth(key: string, fallback: number) {
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved >= MIN_WIDTH) return Math.min(ABSOLUTE_MAX, saved);
  } catch {
    /* Storage may be disabled. */
  }
  return fallback;
}

export function ResizableSidePanel({
  open,
  panel,
  children,
  expanded = false,
  reservedExtra = 0,
}: {
  open: boolean;
  panel: string;
  children: ReactNode;
  expanded?: boolean;
  reservedExtra?: number;
}) {
  const sidebarWidth = useBotsSidebarWidth();
  const dashboard = panel === "dashboard-chat";
  const reservedLeadingPx = (dashboard ? 0 : sidebarWidth) + reservedExtra;
  const storageKey = dashboard ? `${STORAGE_KEY}:dashboard` : panel === "review" ? `${STORAGE_KEY}:browser` : STORAGE_KEY;
  const [preferredWidth, setPreferredWidth] = useState(() =>
    readPreferredWidth(storageKey, panel === "review" ? 640 : DEFAULT_WIDTH),
  );
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const maxWidth = maximumWidth(reservedLeadingPx, viewportWidth);
  const overlay = viewportWidth - reservedLeadingPx < MIN_CHAT_WIDTH + MIN_WIDTH;
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; width: number; direction: number } | null>(null);
  const width = expanded ? Math.max(MIN_WIDTH, viewportWidth - reservedLeadingPx - 52) : Math.max(MIN_WIDTH, Math.min(maxWidth, preferredWidth));

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(preferredWidth));
    } catch {
      /* Storage may be disabled. */
    }
  }, [preferredWidth, storageKey]);

  useEffect(() => {
    function syncMax() {
      setViewportWidth(window.innerWidth);
    }
    syncMax();
    window.addEventListener("resize", syncMax);
    return () => window.removeEventListener("resize", syncMax);
  }, []);

  function stopDrag(event: PointerEvent<HTMLHRElement>) {
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function setWidthFromUser(next: number) {
    setPreferredWidth(Math.max(MIN_WIDTH, Math.min(maximumWidth(reservedLeadingPx), next)));
  }

  return (
    <aside
      inert={!open || undefined}
      data-testid="side-panel"
      data-panel={panel}
      data-expanded={expanded || undefined}
      data-panel-open={open || undefined}
      data-overlay={overlay || undefined}
      style={{ "--panel-width": `${width}px` } as CSSProperties}
      className={`absolute inset-y-0 end-0 ${panel === "side-question" ? "z-40" : "z-20"} flex min-h-0 shrink-0 flex-col overflow-hidden bg-background ${overlay || expanded ? "md:absolute" : "md:relative"} ${dragging ? "" : panel === "review" ? "md:motion-safe:transition-[width] md:duration-150 md:ease-out" : "transition-[width] duration-150 ease-out motion-reduce:transition-none"} ${open ? `w-full ${(panel === "review" || panel === "side-question" || panel === "settings" || dashboard) ? "md:border-s" : "max-w-[384px] border-s"} border-sidebar-border md:w-(--panel-width) md:max-w-none` : "pointer-events-none w-0"}`}
    >
      {open && !expanded ? (
        <hr
          tabIndex={0}
          aria-label={t`Resize panel`}
          aria-orientation="vertical"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuenow={Math.round(width)}
          className={`absolute inset-y-0 start-0 z-30 m-0 hidden h-full w-2 touch-none cursor-col-resize border-0 bg-transparent hover:bg-border focus-visible:bg-border focus-visible:outline-none ${overlay ? "" : "md:block"}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = {
              x: event.clientX,
              width,
              direction: document.documentElement.dir === "rtl" ? -1 : 1,
            };
            setDragging(true);
          }}
          onPointerMove={(event) => {
            if (drag.current)
              setWidthFromUser(
                drag.current.width + (drag.current.x - event.clientX) * drag.current.direction,
              );
          }}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
          onLostPointerCapture={() => {
            drag.current = null;
            setDragging(false);
          }}
          onKeyDown={(event) => {
            const direction = document.documentElement.dir === "rtl" ? -1 : 1;
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              setWidthFromUser(width + (event.key === "ArrowLeft" ? 32 : -32) * direction);
            } else if (event.key === "Home") {
              event.preventDefault();
              setWidthFromUser(MIN_WIDTH);
            } else if (event.key === "End") {
              event.preventDefault();
              setWidthFromUser(maximumWidth(reservedLeadingPx));
            }
          }}
        />
      ) : null}
      {children}
    </aside>
  );
}
