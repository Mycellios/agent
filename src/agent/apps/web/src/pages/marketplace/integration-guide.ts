import { i18n } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { integrationText, type MarketingIntegration } from "../../../../../../contracts/marketing-integrations";

/** Plain-language help an integration can show next to its connect action. Every field is optional content;
 * a builtin without a guide simply shows nothing extra. */
export type IntegrationGuide = {
  /** One or two sentences: what the app lets a Mico do and how to connect it. */
  summary: string;
  /** What a Mico gains, one short card each. */
  uses: { title: string; text: string }[];
  faq: { question: string; answer: string }[];
  /** Official pages the content was written from. */
  sources: { label: string; url: string }[];
  /** ISO date (YYYY-MM-DD) the content was last compared with its sources. */
  checkedAt?: string;
};

/** Content is produced on demand so it follows the interface language at render time. */
export type IntegrationGuideContent = { guide?: () => IntegrationGuide; prompts?: () => string[] };

/**
 * Translates one sentence of the shared integration contract (`src/contracts/marketing-integrations.ts`).
 * The Agent catalogs are keyed by the English text, so the contract text is its own message id. Every such
 * string is kept in all locales by hand while `lingui extract` is unavailable, and
 * `lib/i18n-catalog.test.ts` fails when one is missing.
 */
function translate(text: string, name: string): string {
  // Before a locale is active (tests, first paint) the English text itself is the right answer.
  return integrationText(i18n.locale ? i18n._({ id: generateMessageId(text), message: text, values: { name } }) : text, name);
}

/** The guide of an app the contract describes, in the interface language. */
export function guideFromContract(item: MarketingIntegration): IntegrationGuide {
  const say = (text: string) => translate(text, item.name);
  return {
    summary: say(item.summary),
    uses: item.uses.map(use => ({ title: say(use.title), text: say(use.text) })),
    faq: item.faq.map(entry => ({ question: say(entry.question), answer: say(entry.answer) })),
    sources: item.sources.map(source => ({ label: say(source.label), url: source.url })),
    checkedAt: item.checkedAt,
  };
}

export function promptsFromContract(item: MarketingIntegration): string[] {
  return item.prompts.map(prompt => translate(prompt, item.name));
}
