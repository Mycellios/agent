import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Menu } from "lucide-react";

/** The public Mycellios network page (live globe and stats), shown inside the app as one of its own pages. */
// In development the site runs locally (`npm run dev` at the repository root); production refuses other framers.
export const NETWORK_STATS_URL = import.meta.env.VITE_NETWORK_STATS_URL
  || (import.meta.env.DEV ? "http://127.0.0.1:5173/network" : "https://www.mycellios.com/network");

export function NetworkStatsPage({ onOpenNavigation }: { onOpenNavigation: () => void }) {
  const { t } = useLingui();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="network-stats">
      {/* A phone has no rail, so the page needs its own way back to the rest of the app. */}
      <header className="flex items-center gap-2 border-b border-border px-4 py-3 md:hidden">
        <Button variant="ghost" size="icon" aria-label={t`Open navigation`} onClick={onOpenNavigation}><Menu aria-hidden /></Button>
        <h1 className="min-w-0 truncate text-heading2 font-semibold">{t`Network stats`}</h1>
      </header>
      <iframe title={t`Network stats`} src={NETWORK_STATS_URL} className="min-h-0 w-full flex-1 border-0" referrerPolicy="strict-origin-when-cross-origin" />
    </section>
  );
}
