import { Trans, useLingui } from "@lingui/react/macro";
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogTitle } from "@mycellios/ui-web";
import { ChevronDown, ExternalLink, type LucideIcon, Sparkles, TrendingUp, TriangleAlert, Wrench, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { getSnapshot as activeCall } from "../lib/call-session";
import { CLIENT_BUILD } from "../lib/client-build";
import { dictation } from "../lib/dictation";
import {
  acknowledgeRelease,
  browserStorage,
  LATEST_RELEASE,
  observeRelease,
  type Release,
  type ReleaseGroupType,
  releaseEntry,
  releaseForBuild,
  selectReleases,
  summarizeReleases,
} from "../lib/release-notes";
import { AuthMushroomMark } from "./AuthMushroom";

export const CHANGELOG_URL = "https://www.mycellios.com/changelog";
/** A longer fix list starts closed, so the new features stay in view. */
const OPEN_FIX_LIMIT = 3;
const GROUP_ICON: Record<ReleaseGroupType, LucideIcon> = { added: Sparkles, changed: TrendingUp, fixed: Wrench };
/** Sections rise in one after another; reduced motion shows them at once. */
const ENTER = "animate-in fade-in slide-in-from-bottom-2 duration-500 fill-mode-both motion-reduce:animate-none";
const enterDelay = (index: number) => ({ animationDelay: `${200 + index * 90}ms` });

/** Each group's accent, shared by its title, dot, count and item markers. */
const GROUP_TONE: Record<ReleaseGroupType, string> = {
  added: "[--release-tone:var(--color-violet-600)] dark:[--release-tone:var(--color-violet-400)]",
  changed: "[--release-tone:var(--color-sky-600)] dark:[--release-tone:var(--color-sky-400)]",
  fixed: "[--release-tone:var(--color-emerald-600)] dark:[--release-tone:var(--color-emerald-400)]",
};

/**
 * The notes of the versions since the last one this device ran, after an update.
 * Mounted with the signed-in sidebar, never on login or before the new bundle
 * loads. It never blocks the app: Escape, the overlay and "Got it" close it.
 */
export function ReleaseNotes({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const observed = useRef<ReturnType<typeof observeRelease> | undefined>(undefined);
  const [automatic, setAutomatic] = useState<{ releases: Release[]; previousBuild: string | null } | null>(null);
  useEffect(() => {
    observed.current ??= observeRelease(
      CLIENT_BUILD,
      browserStorage("localStorage"),
      browserStorage("sessionStorage"),
    );
    const observation = observed.current;
    if (!observation?.show) return;
    setAutomatic({ releases: observation.releases, previousBuild: observation.previousBuild });
    // Don't stack the announcement over another modal or an active recording.
    const show = () => {
      if (!observation.show) return true;
      if (
        document.visibilityState === "hidden" ||
        activeCall() ||
        dictation.state.status !== "idle" ||
        document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')
      )
        return false;
      onOpenChange(true);
      return true;
    };
    if (show()) return;
    const timer = setInterval(() => {
      if (show()) clearInterval(timer);
    }, 1500);
    return () => clearInterval(timer);
  }, [onOpenChange]);

  // Opened by hand (Help > What's new): the notes of the version that runs now.
  const manual = CLIENT_BUILD ? selectReleases(CLIENT_BUILD, null) : [LATEST_RELEASE];
  const pending = observed.current?.show ? automatic : null;
  const releases = pending?.releases ?? manual;
  const from = pending ? releaseForBuild(pending.previousBuild) : null;

  function close(value: boolean) {
    if (!value) {
      acknowledgeRelease(browserStorage("localStorage"), releases[0]?.version);
      if (observed.current) observed.current.show = false;
    }
    onOpenChange(value);
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[min(640px,calc(100dvh-1.5rem))] w-[min(480px,calc(100dvw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
        data-testid="release-notes-dialog"
      >
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute end-3 top-3 z-10 text-muted-foreground"
          onClick={() => close(false)}
        >
          <X aria-hidden="true" />
          <span className="sr-only">
            <Trans>Close</Trans>
          </span>
        </Button>
        <header className="relative flex shrink-0 flex-col items-center gap-1 overflow-hidden px-4 pb-5 pt-9 text-center sm:px-6">
          <HeaderMycelium />
          <span className="relative mb-3 animate-in fade-in zoom-in-75 duration-500 fill-mode-both motion-reduce:animate-none" aria-hidden="true">
            <span className="absolute inset-0 -z-10 scale-150 rounded-full bg-primary/35 blur-2xl" />
            <span className="flex size-16 rotate-[-4deg] items-center justify-center rounded-[20px] bg-white shadow-lg ring-1 ring-black/5">
              <AuthMushroomMark size={46} />
            </span>
          </span>
          <DialogTitle className="relative text-2xl font-bold leading-tight tracking-tight animate-in fade-in slide-in-from-bottom-1 delay-100 duration-500 fill-mode-both motion-reduce:animate-none">
            <Trans>What's new in Mycellios</Trans>
          </DialogTitle>
          <DialogDescription className="relative mt-1 inline-block rounded-full border border-border bg-background/60 px-3 py-1 text-center text-xs font-medium text-muted-foreground backdrop-blur-sm animate-in fade-in delay-150 duration-500 fill-mode-both motion-reduce:animate-none">
            <VersionLine to={releases[0] ?? null} from={from} />
          </DialogDescription>
        </header>
        <ScrollFadeBody>
          <ReleaseBody releases={releases} />
        </ScrollFadeBody>
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-3">
          <Button variant="ghost" nativeButton={false} render={<a href={CHANGELOG_URL} target="_blank" rel="noreferrer" />}>
            <Trans>Full changelog</Trans>
            <ExternalLink aria-hidden="true" />
          </Button>
          <Button onClick={() => close(false)} autoFocus>
            <Trans>Got it</Trans>
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/** Decorative hyphae behind the header: flat strokes and nodes, never data. */
function HeaderMycelium() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 480 180"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 size-full text-primary opacity-30 animate-in fade-in duration-700 fill-mode-both motion-reduce:animate-none"
    >
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.2" opacity="0.45">
        <path d="M240 70 C200 60 170 30 120 26 S40 40 0 20" />
        <path d="M240 70 C190 84 150 110 100 112 S30 140 -10 150" />
        <path d="M240 70 C280 58 310 28 362 24 S440 36 490 16" />
        <path d="M240 70 C292 86 330 116 382 118 S450 144 490 156" />
        <path d="M120 26 C110 10 96 4 80 -6" />
        <path d="M100 112 C86 128 84 150 70 176" />
        <path d="M362 24 C374 8 390 2 404 -8" />
        <path d="M382 118 C398 132 400 154 414 178" />
        <path d="M170 40 C160 54 140 60 128 72" />
        <path d="M312 98 C324 86 344 82 356 70" />
      </g>
      <g fill="currentColor" opacity="0.7">
        <circle cx="120" cy="26" r="2.5" />
        <circle cx="100" cy="112" r="2.5" />
        <circle cx="362" cy="24" r="2.5" />
        <circle cx="382" cy="118" r="2.5" />
        <circle cx="128" cy="72" r="1.8" />
        <circle cx="356" cy="70" r="1.8" />
        <circle cx="40" cy="34" r="1.5" />
        <circle cx="446" cy="30" r="1.5" />
        <circle cx="36" cy="140" r="1.5" />
        <circle cx="452" cy="146" r="1.5" />
      </g>
    </svg>
  );
}

/** Scrolling notes: a top rule once scrolled and a bottom fade while more remains. */
function ScrollFadeBody({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState({ top: false, bottom: false });
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const top = element.scrollTop > 2;
    const bottom = element.scrollHeight - element.scrollTop - element.clientHeight > 2;
    setFades((value) => (value.top === top && value.bottom === bottom ? value : { top, bottom }));
  }, []);
  useEffect(() => {
    const element = ref.current;
    measure();
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <div
      ref={ref}
      onScroll={measure}
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain border-t px-4 pb-6 pt-2 sm:px-6",
        fades.top ? "border-border" : "border-transparent",
        fades.bottom && "[mask-image:linear-gradient(to_bottom,#000_calc(100%-32px),transparent)]",
      )}
      data-testid="release-notes-content"
    >
      <div className="flex flex-col gap-6">{children}</div>
    </div>
  );
}

function VersionLine({ to, from }: { to: Release | null; from: Release | null }) {
  const { i18n } = useLingui();
  if (!to) return null;
  const date = new Intl.DateTimeFormat(i18n?.locale || "en", { dateStyle: "long", timeZone: "UTC" }).format(
    new Date(to.date + "T12:00:00Z"),
  );
  const toVersion = to.version;
  const fromVersion = from?.version;
  return (
    <>
      {fromVersion && fromVersion !== toVersion ? (
        <Trans>Updated from {fromVersion} to {toVersion}</Trans>
      ) : (
        <Trans>Version {toVersion}</Trans>
      )}
      <span aria-hidden="true"> · </span>
      <time dateTime={to.date}>{date}</time>
    </>
  );
}

export function ReleaseBody({ releases }: { releases: readonly Release[] }) {
  const { i18n } = useLingui();
  const summary = summarizeReleases(releases);
  if (summary.notices.length === 0 && summary.groups.length === 0)
    return (
      <div className="py-6 text-center">
        <h3 className="font-medium">
          <Trans>No new features in this version</Trans>
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>This version has no notes to show here. The full changelog shows all changes.</Trans>
        </p>
      </div>
    );
  return (
    <>
      {summary.notices.length > 0 ? (
        <section
          className={cn(
            "rounded-2xl bg-amber-500/10 px-4 pb-4 pt-3.5 ring-1 ring-inset ring-amber-500/25 [--release-tone:var(--color-amber-600)] dark:[--release-tone:var(--color-amber-400)]",
            ENTER,
          )}
          style={enterDelay(0)}
          data-testid="release-notes-notices"
        >
          <h3 className="mb-3 flex items-center gap-2.5 text-sm font-semibold text-[var(--release-tone)]">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15" aria-hidden="true">
              <TriangleAlert className="size-4" />
            </span>
            <Trans>Do this after the update</Trans>
          </h3>
          <ReleaseList items={summary.notices.map((item) => i18n._(item))} />
        </section>
      ) : null}
      {summary.groups.map((group, index) => (
        <ReleaseGroupSection
          key={group.type}
          type={group.type}
          items={group.items.map((item) => i18n._(item))}
          order={index + (summary.notices.length > 0 ? 1 : 0)}
        />
      ))}
    </>
  );
}

function ReleaseGroupSection({ type, items, order }: { type: ReleaseGroupType; items: string[]; order: number }) {
  const { t } = useLingui();
  const collapsible = type === "fixed" && items.length > OPEN_FIX_LIMIT;
  const [expanded, setExpanded] = useState(false);
  const label = type === "added" ? t`New` : type === "changed" ? t`Improved` : t`Fixed`;
  const count = items.length;
  const Icon = GROUP_ICON[type];
  return (
    <section data-release-group={type} className={cn("flex flex-col gap-3", GROUP_TONE[type], ENTER)} style={enterDelay(order)}>
      <h3 className="flex items-center gap-2.5 text-xs font-semibold uppercase tracking-[0.1em] text-[var(--release-tone)]">
        <span
          aria-hidden="true"
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--release-tone)_14%,transparent)] shadow-[0_0_16px_color-mix(in_srgb,var(--release-tone)_25%,transparent)]"
        >
          <Icon className="size-4" />
        </span>
        {label}
        <span
          aria-hidden="true"
          className="rounded-full bg-[color-mix(in_srgb,var(--release-tone)_12%,transparent)] px-2 py-0.5 font-mono text-[11px] font-medium tracking-normal tabular-nums"
        >
          {count}
        </span>
      </h3>
      {!collapsible || expanded ? (
        <div className="rounded-2xl bg-muted/40 px-4 py-3.5 ring-1 ring-inset ring-border/60">
          <ReleaseList items={items} />
        </div>
      ) : null}
      {collapsible ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ms-2 self-start text-muted-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <Trans>Hide fixes</Trans> : <Trans>Show {count} fixes</Trans>}
          <ChevronDown
            className={cn("transition-transform motion-reduce:transition-none", expanded && "rotate-180")}
            aria-hidden="true"
          />
        </Button>
      ) : null}
    </section>
  );
}

function ReleaseList({ items }: { items: string[] }) {
  return (
    <ul className="m-0 grid w-full list-none gap-3 p-0">
      {items.map((item) => {
        const { headline, detail } = releaseEntry(item);
        return (
          <li
            key={item}
            className="relative ps-5 text-[15px] leading-6 text-pretty text-muted-foreground before:absolute before:start-0.5 before:top-[0.6em] before:size-1.5 before:rounded-full before:bg-[var(--release-tone)] before:shadow-[0_0_0_3px_color-mix(in_srgb,var(--release-tone)_18%,transparent)] before:content-['']"
          >
            <span className="block font-medium text-foreground">{headline}</span>
            {detail ? <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">{detail}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
