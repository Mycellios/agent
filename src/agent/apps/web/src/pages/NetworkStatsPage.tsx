import { useLingui } from "@lingui/react/macro";

/** The public Mycellios network page (live globe and stats), shown inside the app as one of its own pages. */
// In development the site runs locally (`npm run dev` at the repository root); production refuses other framers.
export const NETWORK_STATS_URL = import.meta.env.VITE_NETWORK_STATS_URL
  || (import.meta.env.DEV ? "http://127.0.0.1:5173/network" : "https://www.mycellios.com/network");

export function NetworkStatsPage(_props: { onExit: () => void }) {
  const { t } = useLingui();
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-testid="network-stats">
      <iframe title={t`Network stats`} src={NETWORK_STATS_URL} className="min-h-0 w-full flex-1 border-0" referrerPolicy="strict-origin-when-cross-origin" />
    </section>
  );
}
