import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { ChevronDown, Coins } from "lucide-react";
import { useId, useState } from "react";
import { MycelliosCredits } from "./MycelliosCredits";
import { SidebarContribution } from "./SidebarContribution";

export function SidebarCredits({ ownerId, onConnect }: { ownerId: string; onConnect?: () => void }) {
  const { t } = useLingui();
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <div className="rk-wallet-card mx-3 mb-2 mt-1 flex shrink-0 flex-col" data-open={open} data-testid="sidebar-credits">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="rk-wallet-coin" aria-hidden><Coins size={15} strokeWidth={1.8} /></span>
        <MycelliosCredits key={ownerId} ownerId={ownerId} onConnect={onConnect} />
        <Button type="button" variant="ghost" size="icon" className="rk-wallet-toggle size-7 shrink-0 text-muted-foreground"
          aria-label={t`Contribution controls`} title={t`Contribution controls`} aria-controls={id} aria-expanded={open}
          onClick={() => setOpen(value => !value)}>
          {/* The card sits at the bottom of the sidebar and grows upwards: closed points up, open points down. */}
          <ChevronDown aria-hidden size={15} className={`transition-transform motion-reduce:transition-none ${open ? "" : "rotate-180"}`} />
        </Button>
      </div>
      {/* Keep the contributor mounted so closing the card leaves its status checks and setup running. */}
      {/* Closed, it collapses to zero height (animated through grid rows) and leaves the tab order. */}
      <div id={id} className="rk-wallet-drawer" data-open={open} aria-hidden={!open} inert={!open}>
        <div className="rk-wallet-drawer-inner">
          <SidebarContribution />
        </div>
      </div>
    </div>
  );
}
