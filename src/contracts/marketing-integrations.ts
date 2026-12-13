/**
 * Public integration guides (specs/composio-x-extension-parity). One source for the landing's
 * `/integrations/<slug>` pages and the Agent's built-in app page, so the two never disagree on
 * the server address, the guide text or the sources. Written in the project's own words; every
 * `sources` entry names the official page it was compared with and `checkedAt` the day it was.
 *
 * Text may contain `{name}`, replaced with the app's name by `integrationText`. The Agent translates
 * each string by its English text (its catalogs are keyed that way), so a changed sentence needs a new
 * translation in every Agent locale; `apps/web/src/lib/i18n-catalog.test.ts` checks that. No account or
 * runtime data lives here: it is public editorial content.
 */
export type IntegrationAuth = "oauth" | "key" | "oauth-or-key";
export type IntegrationKind = "assistant-tools" | "social-posting";

export interface MarketingIntegration {
  slug: string;
  name: string;
  kind: IntegrationKind;
  /** The remote MCP server address a Mico connects to. */
  endpoint: string;
  auth: IntegrationAuth;
  /** Public pages of the provider. Each one answers with a 2xx/3xx when checked. */
  website: string;
  privacyUrl: string;
  termsUrl: string;
  /** Public page only: what the provider is, in one or two sentences. */
  about: string;
  /** Shared with the Agent: one or two sentences on what the app lets a Mico do. */
  summary: string;
  /** Shared with the Agent: what a Mico gains. */
  uses: readonly { title: string; text: string }[];
  /** Shared with the Agent. */
  faq: readonly { question: string; answer: string }[];
  /** Public page only: more questions, answered beside the shared ones. */
  moreFaq: readonly { question: string; answer: string }[];
  /** Shared with the Agent: example requests. */
  prompts: readonly string[];
  /** Public page only: how to connect it, in order. */
  steps: readonly string[];
  /** Official pages the content was written from. */
  sources: readonly { label: string; url: string }[];
  /** ISO day (YYYY-MM-DD) the text was last compared with its sources. */
  checkedAt: string;
}

export const MARKETING_INTEGRATIONS_PATH = "/integrations";
export const integrationPath = (slug: string): string => `${MARKETING_INTEGRATIONS_PATH}/${slug}`;

/** The page of the app inside Mycellios Agent (Integrations → the app), for signed-in people. */
export function agentIntegrationUrl(slug: string): string {
  return `https://www.mycellios.com/agent/app?view=marketplace&market=apps&integration=${encodeURIComponent(slug)}`;
}

export const integrationText = (text: string, name: string): string => text.replaceAll("{name}", name);

const CHECKED_AT = "2026-12-11";

const POSTING_SUMMARY = "Lets a Mico work with your {name} account to prepare and schedule posts.";
const POSTING_USES = [
  { title: "Drafts and schedules", text: "A Mico can write posts and queue them in {name} for the channels you have set up there." },
  { title: "Stays in your account", text: "Everything happens in your own {name} account, so its channels, limits and approvals still apply." },
] as const;
const POSTING_FAQ = [
  { question: "Does a Mico post by itself?", answer: "Adding {name} here does not give any Mico access. You choose which Micos may use it." },
] as const;
const POSTING_MORE_FAQ = [
  { question: "Which networks can a Mico post to?", answer: "The channels you have connected inside {name}. Check {name}'s own site for the networks it supports today." },
  { question: "Where do my posts and channels live?", answer: "In your own {name} account. Mycellios only sends the tool calls your Micos make and does not keep a copy of your channels." },
  { question: "What happens to {name}'s own limits?", answer: "They still apply. A Mico works inside your plan, queue and approvals, so anything {name} refuses is refused for the Mico too." },
] as const;
const POSTING_PROMPTS = ["Draft three posts about this week's update and schedule them in {name}."] as const;

function postingSteps(auth: IntegrationAuth): readonly string[] {
  return [
    "Open Integrations in Mycellios Agent and choose {name}.",
    auth === "oauth-or-key"
      ? "Select Sign in with {name} and approve access in your browser. If you prefer a key, open “Use an API key instead” and paste it."
      : "Select Connect and sign in with {name} in your browser.",
    "Switch on the Micos that may use {name} under Mico access. Connecting never gives a Mico access by itself.",
    "Ask a Mico to draft or schedule a post. It appears in your {name} account, where its usual review still applies.",
  ];
}

function posting(app: {
  slug: string; name: string; endpoint: string; auth: IntegrationAuth;
  website: string; privacyUrl: string; termsUrl: string; about: string;
}): MarketingIntegration {
  return {
    ...app,
    kind: "social-posting",
    summary: POSTING_SUMMARY,
    uses: POSTING_USES,
    faq: POSTING_FAQ,
    moreFaq: POSTING_MORE_FAQ,
    prompts: POSTING_PROMPTS,
    steps: postingSteps(app.auth),
    sources: [{ label: "{name} website", url: app.website }],
    checkedAt: CHECKED_AT,
  };
}

export const MARKETING_INTEGRATIONS: readonly MarketingIntegration[] = [
  {
    slug: "composio-connect",
    name: "Composio",
    kind: "assistant-tools",
    endpoint: "https://connect.composio.dev/mcp",
    auth: "oauth-or-key",
    website: "https://composio.dev",
    privacyUrl: "https://composio.dev/privacy",
    termsUrl: "https://composio.dev/terms",
    about: "Composio Connect is a remote MCP server run by Composio. It lets an assistant search a catalog of app actions, read how each one works and call it with your own account.",
    summary: "Connects your Mico to Gmail, Slack, GitHub and more than 1,000 other apps. Sign in with your Composio account; when a Mico needs an app, it will ask you to connect it.",
    uses: [
      { title: "Finds the right action", text: "Composio gives the Mico tools to search its catalog and read how each action works, so it can pick the right one for your request without you naming it." },
      { title: "Works across your apps", text: "One request can use several connected apps in turn, such as reading an email and then posting a summary in a channel." },
      { title: "Connects apps when needed", text: "If an app is not connected yet, the Mico sends you a link. You approve it in your browser and the Mico carries on." },
      { title: "Processes data in a sandbox", text: "For bigger jobs, the Mico can run code in a remote sandbox run by Composio to sort, filter or combine results." },
    ],
    faq: [
      { question: "Do I need a key?", answer: "No. Choose Sign in with Composio and approve access in your browser. A key is only an alternative." },
      { question: "Where do I find my ck_ key?", answer: "In Composio, open Settings → Sessions & API Key and copy the consumer key that starts with ck_. Project keys that start with ak_ do not work here. Generating a new key stops the old one, so paste the new one here as well." },
      { question: "Which apps can I use?", answer: "More than 1,000. Apps you connected as a developer in the Composio dashboard must be connected again through this flow. A connection belongs to whoever authorized it, so connect with the account you want the Mico to act as." },
      { question: "Is this official?", answer: "Yes. Connect is a service run by Composio. Mycellios only talks to it with the sign-in or key you provide." },
      { question: "What does Composio receive?", answer: "The tool calls your Micos make and the inputs they send. Your app connections stay in your own Composio account, and your Composio plan limits apply." },
    ],
    moreFaq: [
      { question: "Can I connect more than one Composio account?", answer: "Yes. Add another account from the app's page in Mycellios Agent, give each one a label and choose which Micos may use which account." },
      { question: "Does Mycellios pay for my Composio usage?", answer: "No. Calls, connections and credits belong to your own Composio account, not to Mycellios." },
    ],
    prompts: [
      "Summarize my unread email and draft replies to the urgent ones.",
      "Post a summary of this pull request to the team channel.",
      "Which apps and actions can you use through Composio?",
    ],
    steps: [
      "Open Integrations in Mycellios Agent and choose Composio.",
      "Select Sign in with Composio and approve access in your browser. If you prefer a key, open “Use an API key instead” and paste your personal ck_ key.",
      "Switch on the Micos that may use Composio under Mico access. Connecting never gives a Mico access by itself.",
      "Ask a Mico for something. If an app is not connected yet, it sends you a link to approve it and carries on.",
    ],
    sources: [
      { label: "Composio Connect guide", url: "https://docs.composio.dev/docs/composio-connect" },
      { label: "Composio documentation", url: "https://docs.composio.dev/docs" },
    ],
    checkedAt: CHECKED_AT,
  },
  posting({
    slug: "postiz", name: "Postiz", endpoint: "https://mcp.postiz.com/mcp-oauth-dynamic", auth: "oauth-or-key",
    website: "https://postiz.com", privacyUrl: "https://postiz.com/privacy-policy", termsUrl: "https://postiz.com/terms-of-service",
    about: "Postiz is a social media scheduling platform. Its remote MCP server lets an assistant plan, schedule and publish posts to the channels connected in your account.",
  }),
  posting({
    slug: "typefully", name: "Typefully", endpoint: "https://mcp.typefully.com/mcp", auth: "oauth",
    website: "https://typefully.com", privacyUrl: "https://support.typefully.com/en/articles/8718444-privacy-policy", termsUrl: "https://support.typefully.com/en/articles/8718440-terms-of-service",
    about: "Typefully is a tool for writing, scheduling and publishing social media posts. Its remote MCP server lets an assistant prepare drafts in your account.",
  }),
  posting({
    slug: "buffer", name: "Buffer", endpoint: "https://mcp.buffer.com/mcp", auth: "oauth",
    website: "https://buffer.com", privacyUrl: "https://buffer.com/legal#privacy-policy", termsUrl: "https://buffer.com/legal#terms",
    about: "Buffer is a social media management tool for creating, scheduling and sharing content. Its remote MCP server lets an assistant work with the channels and queue of your account.",
  }),
  posting({
    slug: "blotato", name: "Blotato", endpoint: "https://mcp.blotato.com/mcp", auth: "oauth",
    website: "https://www.blotato.com", privacyUrl: "https://www.blotato.com/privacy-policy", termsUrl: "https://www.blotato.com/terms-of-service",
    about: "Blotato offers a social media API and an MCP server for AI assistants. Through it, an assistant can publish to the platforms you connected and read their analytics.",
  }),
  posting({
    slug: "trypost", name: "TryPost", endpoint: "https://app.trypost.it/mcp/trypost", auth: "oauth",
    website: "https://trypost.it", privacyUrl: "https://trypost.it/en/legal/privacy-policy", termsUrl: "https://trypost.it/en/legal/terms-of-service",
    about: "TryPost is a social media scheduling tool with an MCP server, so an assistant can plan and post to the networks you connected from one calendar.",
  }),
  posting({
    slug: "bulkpublish", name: "BulkPublish", endpoint: "https://mcp.bulkpublish.com/mcp", auth: "oauth",
    website: "https://www.bulkpublish.com", privacyUrl: "https://www.bulkpublish.com/privacy/", termsUrl: "https://www.bulkpublish.com/terms/",
    about: "BulkPublish posts to several social accounts at once from one dashboard. Its remote MCP server lets an assistant schedule and publish for the accounts you manage there.",
  }),
  posting({
    slug: "metricool", name: "Metricool", endpoint: "https://ai.metricool.com/mcp", auth: "oauth",
    website: "https://metricool.com", privacyUrl: "https://metricool.com/privacy-policy/", termsUrl: "https://metricool.com/legal-terms/",
    about: "Metricool helps you schedule, analyze and manage social media and ad content. Its remote MCP server lets an assistant work with the brands and channels of your account.",
  }),
  posting({
    slug: "restream", name: "Restream", endpoint: "https://mcp.restream.io/mcp", auth: "oauth",
    website: "https://restream.io", privacyUrl: "https://restream.io/privacy-policy", termsUrl: "https://restream.io/terms-of-service",
    about: "Restream is live streaming software for creators and businesses. Its remote MCP server lets an assistant work with the streams and channels of your account.",
  }),
];

const BY_SLUG = new Map(MARKETING_INTEGRATIONS.map(item => [item.slug, item]));
export const marketingIntegration = (slug: string): MarketingIntegration | undefined => BY_SLUG.get(slug);

export const MARKETING_INTEGRATION_PATHS: readonly string[] = [
  MARKETING_INTEGRATIONS_PATH,
  ...MARKETING_INTEGRATIONS.map(item => integrationPath(item.slug)),
];

/** The FAQ the public page shows and its FAQPage data lists: the shared questions, then the page-only ones. */
export function publicIntegrationFaq(item: MarketingIntegration): { question: string; answer: string }[] {
  return [...item.faq, ...item.moreFaq].map(entry => ({
    question: integrationText(entry.question, item.name),
    answer: integrationText(entry.answer, item.name),
  }));
}
