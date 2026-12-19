import { Trans } from "@lingui/react/macro";
import { Badge, Button, Disclosure } from "@mycellios/ui-web";
import type { IntegrationGuide } from "./integration-guide";

/** The checked date is stored as a plain calendar day, so it is shown without a timezone shift. */
function checkedLabel(day: string, locale: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(date); }
  catch { return day; }
}

function Sources({ guide, locale }: { guide: IntegrationGuide; locale: string }) {
  const when = guide.checkedAt ? checkedLabel(guide.checkedAt, locale) : "";
  if (!guide.sources.length && !guide.checkedAt) return null;
  return (
    <p className="text-xs text-muted-foreground" data-testid="integration-sources">
      {guide.sources.map((source, index) => (
        <span key={source.url}>
          {index > 0 ? " · " : null}
          <a href={source.url} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">{source.label}</a>
        </span>
      ))}
      {guide.checkedAt ? <>{guide.sources.length ? " · " : null}<Trans>Checked on {when}</Trans></> : null}
    </p>
  );
}

/** The guide as folded sections, for the compact connect dialog. */
export function GuideDisclosures({ guide, locale }: { guide: IntegrationGuide; locale: string }) {
  return (
    <div className="space-y-2 border-t border-border pt-3" data-testid="integration-guide">
      {guide.uses.length ? (
        <Disclosure summary={<Trans>How it works</Trans>} summaryClassName="text-sm font-medium">
          <ul className="space-y-2 pt-2">
            {guide.uses.map(use => (
              <li key={use.title} className="text-sm">
                <span className="font-medium">{use.title}</span>
                <span className="block text-muted-foreground">{use.text}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {guide.faq.length ? (
        <Disclosure summary={<Trans>Common questions</Trans>} summaryClassName="text-sm font-medium">
          <div className="space-y-2 pt-2">
            {guide.faq.map(entry => (
              <Disclosure key={entry.question} summary={entry.question} summaryClassName="text-sm">
                <p className="pt-1 text-sm text-muted-foreground">{entry.answer}</p>
              </Disclosure>
            ))}
          </div>
        </Disclosure>
      ) : null}
      <Sources guide={guide} locale={locale} />
    </div>
  );
}

/** The guide as open sections on the app's own page: what a Mico can do, common questions and sources. */
export function GuideSections({ guide, locale }: { guide: IntegrationGuide; locale: string }) {
  return (
    <div className="space-y-6" data-testid="integration-guide">
      {guide.uses.length ? (
        <section className="space-y-2" aria-labelledby="integration-uses-title">
          <h2 id="integration-uses-title" className="text-sm font-medium"><Trans>What a Mico can do</Trans></h2>
          <ul className="grid gap-3 sm:grid-cols-2" data-testid="integration-uses">
            {guide.uses.map(use => (
              <li key={use.title} className="rounded-xl border border-border bg-card p-3 text-sm">
                <span className="font-medium">{use.title}</span>
                <span className="mt-1 block text-muted-foreground">{use.text}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {guide.faq.length ? (
        <section className="space-y-2" aria-labelledby="integration-faq-title">
          <h2 id="integration-faq-title" className="text-sm font-medium"><Trans>Common questions</Trans></h2>
          <div className="space-y-2" data-testid="integration-faq">
            {guide.faq.map(entry => (
              <Disclosure key={entry.question} summary={entry.question} summaryClassName="text-sm">
                <p className="pt-1 text-sm text-muted-foreground">{entry.answer}</p>
              </Disclosure>
            ))}
          </div>
        </section>
      ) : null}
      <Sources guide={guide} locale={locale} />
    </div>
  );
}

/** Example requests: chips that start a chat when a Mico can receive them, plain text otherwise. */
export function ExamplePrompts({ prompts, disabled, onStartChat }: { prompts: readonly string[]; disabled?: boolean; onStartChat?: ((prompt: string) => void) | undefined }) {
  if (!prompts.length) return null;
  return (
    <div className="space-y-2" data-testid="integration-prompts">
      <p className="text-sm font-medium"><Trans>Try asking</Trans></p>
      <div className="flex flex-wrap gap-2">
        {prompts.map(prompt => onStartChat
          ? <Button key={prompt} type="button" variant="outline" size="sm" className="h-auto! max-w-full min-w-0 whitespace-normal! py-1.5 text-start" disabled={disabled} onClick={() => onStartChat(prompt)}>{prompt}</Button>
          : <Badge key={prompt} variant="secondary" className="h-auto! max-w-full whitespace-normal! py-1 font-normal">{prompt}</Badge>)}
      </div>
    </div>
  );
}
