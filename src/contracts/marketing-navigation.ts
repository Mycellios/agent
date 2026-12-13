export const MARKETING_AGENT_URL = "https://www.mycellios.com/agent";
export const SOURCE_URL = "https://github.com/Mycellios/mycellios";

export const MARKETING_PRIMARY_LINKS = [
  { id: "agent", label: "Agent", href: MARKETING_AGENT_URL },
  { id: "earn", label: "Earn", href: "/earn" },
  { id: "pricing", label: "Pricing", href: "/pricing" },
] as const;

export const MARKETING_EXPLORE_LINKS = [
  { id: "guides", label: "Guides", href: "/guides" },
  { id: "api", label: "Build with the API", href: "/#build-api" },
  { id: "compare", label: "Compare agents", href: "/compare" },
  { id: "docs", label: "Documentation", href: "/docs" },
  { id: "journal", label: "Journal", href: "/blog" },
  { id: "changelog", label: "Changelog", href: "/changelog" },
  { id: "staking", label: "Staking", href: "/spore" },
  { id: "rewards", label: "Rewards", href: "/spore/rewards" },
] as const;

export const MARKETING_FOOTER_GROUPS = [
  { title: "Product", links: [{ label: "Open Mycellios", href: MARKETING_AGENT_URL }, { label: "Download", href: "/downloads/desktop" }, { label: "Credits & pricing", href: "/pricing" }, { label: "Earn AI Credits", href: "/earn" }, { label: "Network status", href: "/network" }] },
  { title: "Resources", links: [{ label: "Documentation", href: "/docs" }, { label: "Journal", href: "/blog" }, { label: "Changelog", href: "/changelog" }, { label: "Integrations", href: "/integrations" }, { label: "Source code", href: SOURCE_URL }, { label: "Implementation status", href: `${SOURCE_URL}/blob/main/docs/STATUS_AND_EVIDENCE.md` }, { label: "For AI assistants", href: "/llms.txt" }] },
  { title: "Learn", links: [{ label: "Your first Mico", href: "/guides/get-started" }, { label: "Models & providers", href: "/guides/models-and-credits" }, { label: "Contribute compute", href: "/guides/contribute-compute" }, { label: "English guides", href: "/guides" }, { label: "Guías en español", href: "/es/guias" }] },
  { title: "Compare", links: [{ label: "Mycellios vs OpenClaw", href: "/compare/openclaw" }, { label: "Mycellios vs Hermes Agent", href: "/compare/hermes-agent" }, { label: "Mycellios vs Claude Cowork", href: "/compare/claude-cowork" }, { label: "Choose an AI agent", href: "/compare/best-ai-agent-apps" }, { label: "All comparisons", href: "/compare" }] },
] as const;

/** Legal links shown in every marketing footer, React and server-rendered alike. */
export const MARKETING_LEGAL_LINKS = [
  { label: "Terms", href: "/terms" },
  { label: "Privacy", href: "/privacy" },
] as const;

export const MARKETING_FOOTER_LINKS = [
  { label: "Journal", href: "/blog" },
  { label: "Changelog", href: "/changelog" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" },
  { label: "Compare", href: "/compare" },
  { label: "Rewards", href: "/spore/rewards" },
  { label: "Download", href: "/downloads/desktop" },
  { label: "Agent", href: MARKETING_AGENT_URL },
] as const;

export const MARKETING_SOCIAL_LINKS = [
  { icon: "github", label: "Mycellios on GitHub", href: SOURCE_URL },
  { icon: "telegram", label: "Mycellios on Telegram", href: "https://t.me/mycellios" },
  { icon: "x", label: "Mycellios on X", href: "https://x.com/mycellios" },
] as const;

export type MarketingActivePage = "network" | "stats" | typeof MARKETING_PRIMARY_LINKS[number]["id"] | typeof MARKETING_EXPLORE_LINKS[number]["id"];

export function marketingDestination(href: string, hostname = ""): string {
  return href.startsWith("/") && ["stats.mycellios.com", "stats.localhost"].includes(hostname) ? `https://www.mycellios.com${href}` : href;
}

export const MARKETING_BRAND_PATHS = {
  github: "M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.05-.02-2.06-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.21.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5.99.11-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.8 5.63-5.48 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.89-.01 3.29 0 .32.22.7.83.58A12.01 12.01 0 0 0 24 12.5C24 5.87 18.63.5 12 .5Z",
  x: "M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.22-6.82-5.96 6.82H1.68l7.73-8.84L1.25 2.25h6.82l4.71 6.23 5.46-6.23Zm-1.16 17.52h1.83L7.01 4.13H5.05l12.03 15.64Z",
  telegram: "M21.94 3.4a1.2 1.2 0 0 0-1.24-.2L2.72 10.4c-.86.34-.83 1.57.05 1.86l4.4 1.47 1.7 5.24c.2.62 1 .8 1.45.33l2.47-2.56 4.5 3.3c.55.4 1.34.11 1.5-.56l3.36-14.6a1.2 1.2 0 0 0-.21-1.05ZM9.35 14.3l-.53 3.53-1.19-3.66 9.1-5.98-7.38 6.11Z",
};
