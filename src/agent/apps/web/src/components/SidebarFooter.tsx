import { Trans, useLingui } from "@lingui/react/macro";
import { productBrand } from "@mycellios/contracts";
import { AppMarkStack, Button, buttonVariants, Popover, PopoverContent, PopoverTrigger } from "@mycellios/ui-web";
import {
  Archive,
  Cpu,
  Download,
  Gauge,
  Sparkles,
  LogOut,
  Plug,
  Settings,
  Smartphone,
  SquareKanban,
  UserRound,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { DesktopSidebarUpdate, useSidebarUpdate } from "./DesktopUpdates";
import { IconTooltip } from "./IconTooltip";
import { DesktopDownloadLink } from "./DesktopDownloadLink";
import { MobileInstallOffer } from "./MobileInstallOffer";
import { WebUpdateSlot } from "./web-update-slot";
import { ReleaseNotes } from "./ReleaseNotes";

type Props = {
  accountActions?: React.ReactNode;
  onWhatsNew?: () => void;
  mini?: boolean;
  rail?: boolean;
  showUpdates?: boolean;
  name: string;
  initials: string | null;
  image?: string | null;
  logos?: Array<{ name: string; logo?: string | null }>;
  email?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIntegrations: () => void;
  onBoard?: () => void;
  onArtifacts: () => void;
  onSettings: () => void;
  onUsage: () => void;
  onLogOut: () => void;
  signingOut: boolean;
  logOutError: string | null;
};

// Marks are 24px wide, overlap by 2px, and need 2px for the outer ring.
export function sidebarMarkCount(availableWidth: number) {
  return Math.max(0, Math.min(3, Math.floor((availableWidth - 26) / 22) + 1));
}

export function SidebarFooter({
  accountActions,
  onWhatsNew,
  mini = false,
  rail = false,
  showUpdates = true,
  name,
  initials,
  image,
  logos = [],
  email,
  open,
  onOpenChange,
  onIntegrations,
  onBoard,
  onArtifacts,
  onSettings,
  onUsage,
  onLogOut,
  signingOut,
  logOutError,
}: Props) {
  const { t } = useLingui();
  const update = useSidebarUpdate();
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [markCount, setMarkCount] = useState(3);
  const [mobileHelpOpen, setMobileHelpOpen] = useState(false);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  useLayoutEffect(() => {
    const pill = pillRef.current;
    const label = labelRef.current;
    if (!pill || !label || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const style = getComputedStyle(pill);
      const available =
        pill.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight) -
        label.scrollWidth -
        Number.parseFloat(style.columnGap);
      setMarkCount(sidebarMarkCount(available));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pill);
    observer.observe(label);
    measure();
    return () => observer.disconnect();
  }, [mini, rail]);
  return (
    <>
      <MobileInstallOffer showOffer={false} open={mobileHelpOpen} onOpenChange={setMobileHelpOpen} />
      {!onWhatsNew ? <ReleaseNotes open={releaseNotesOpen} onOpenChange={setReleaseNotesOpen} allowAutomatic={false} /> : null}
      {!mini && showUpdates && <WebUpdateSlot />}
      {!mini && showUpdates && <DesktopSidebarUpdate />}
      <div
        data-testid="sidebar-footer"
        className={`flex shrink-0 items-center bg-transparent ${rail ? "flex-col gap-1" : mini ? "flex-col gap-2 px-1 py-2" : "gap-2 px-2.5 py-3"}`}
      >
        {rail ? (
          <IconTooltip label={t`Connect apps`} side="inline-end">
            <Button
              variant="ghost"
              aria-label={t`Connect apps`}
              onClick={onIntegrations}
              className="app-no-drag h-auto min-h-9 w-9 flex-col gap-1.5 rounded-md px-0 py-1.5"
            >
              {logos.length ? logos.slice(0, 3).map((mark) => (
                <AppMarkStack key={mark.name} marks={[mark]} size={21} ringClassName="ring-transparent" />
              )) : <Plug size={19} aria-hidden="true" />}
            </Button>
          </IconTooltip>
        ) : null}
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverTrigger
            data-testid="user-menu-trigger"
            aria-label={t`Account menu for ${name}`}
            className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full border border-border bg-sidebar-accent text-sm font-medium text-foreground outline-none hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {image && failedImage !== image ? (
              <img
                src={image}
                alt=""
                className="size-full object-cover"
                onError={() => setFailedImage(image)}
              />
            ) : initials ? (
              initials
            ) : (
              <UserRound size={18} aria-hidden="true" />
            )}
          </PopoverTrigger>
          {open ? (
            <PopoverContent
              side={rail ? "inline-end" : "top"}
              sideOffset={8}
              align={rail ? "end" : "start"}
              className="max-h-(--available-height) w-[295px] max-w-[calc(100vw-69px)] gap-0 overflow-y-auto p-1 *:shrink-0 data-closed:animate-none"
            >
              <div
                data-testid="account-menu-header"
                className="mb-1 min-w-0 border-b border-border px-2.5 py-2.5"
              >
                <p className="truncate text-sm font-medium">{name}</p>
                {email && email !== name ? (
                  <p className="truncate text-xs text-muted-foreground">{email}</p>
                ) : null}
              </div>
              {accountActions}
              {mini && !rail ? (
                <Button
                  variant="ghost"
                  className="h-9 w-full justify-start gap-2.5 font-normal"
                  onClick={onIntegrations}
                >
                  <Plug className="text-muted-foreground" strokeWidth={1.75} />
                  <Trans>Connect apps</Trans>
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={onUsage}
              >
                <Gauge className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Usage</Trans>
              </Button>
              {onBoard ? (
                <Button
                  variant="ghost"
                  className="h-9 w-full justify-start gap-2.5 font-normal"
                  onClick={onBoard}
                >
                  <SquareKanban className="text-muted-foreground" strokeWidth={1.75} />
                  <Trans>Board</Trans>
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={onArtifacts}
              >
                <Archive className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Library</Trans>
              </Button>
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                aria-label={t`Settings`}
                onClick={onSettings}
              >
                <Settings className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Settings</Trans>
              </Button>
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={() => {
                  onOpenChange(false);
                  setMobileHelpOpen(true);
                }}
              >
                <Smartphone className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Mycellios on your phone</Trans>
              </Button>
              <DesktopDownloadLink inAccountMenu />
              <a
                href={new URL("/engine", productBrand.apiBaseUrl).href}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({
                  variant: "ghost",
                  className: "h-9 w-full justify-start gap-2.5 font-normal",
                })}
              >
                <Cpu className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                {`${productBrand.shortName} Engine`}
              </a>
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={() => {
                  onOpenChange(false);
                  if (onWhatsNew) onWhatsNew(); else setReleaseNotesOpen(true);
                }}
              >
                <Sparkles className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>What's new</Trans>
              </Button>
              <div className="my-1 border-t border-border" />
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                disabled={signingOut}
                onClick={onLogOut}
              >
                <LogOut className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Log out</Trans>
              </Button>
              {logOutError ? (
                <p role="alert" className="px-2.5 pt-1 pb-2 text-[13px] text-destructive">
                  {logOutError}
                </p>
              ) : null}
            </PopoverContent>
          ) : null}
        </Popover>
        {!mini && !rail ? (
          <Button
            variant="outline"
            ref={pillRef}
            onClick={onIntegrations}
            className="h-9 min-w-0 flex-1 justify-between bg-sidebar-accent hover:border-foreground/30 hover:bg-sidebar-accent dark:hover:bg-sidebar-accent"
          >
            <span ref={labelRef} className="min-w-0 truncate">
              <Trans>Connect apps</Trans>
            </span>
            <AppMarkStack marks={logos.slice(0, markCount)} ringClassName="ring-sidebar-accent" />
          </Button>
        ) : null}
        {mini && update.available ? (
          <IconTooltip label={t`Install update`}>
            <Button
              size="icon-lg"
              className="rounded-full"
              aria-label={t`Install update`}
              disabled={update.busy}
              onClick={update.install}
            >
              <Download aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
      </div>
    </>
  );
}
