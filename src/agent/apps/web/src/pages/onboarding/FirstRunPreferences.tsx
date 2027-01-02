import { isStoreApp } from "../../lib/store-app";
import { Trans } from "@lingui/react/macro";
import { Button, Checkbox } from "@mycellios/ui-web";
import { useId, useState } from "react";
import { ProviderLogo } from "../../components/ProviderLogo";
import { PRIVACY_URL, TERMS_URL } from "../../lib/legal-links";
import { getGeneralPreferences, setGeneralPreferences } from "../../lib/general-preferences";

const PLAN_LOGOS = [
  { name: "ChatGPT", providerId: "openai-codex" },
  { name: "Claude", providerId: "anthropic" },
] as const;

export function FirstRunPreferences() {
  const id = useId();
  const [analytics, setAnalytics] = useState(() => getGeneralPreferences().productAnalytics);
  return (
    <section className="mt-6">
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <Checkbox
          className="mt-0.5"
          checked={analytics}
          aria-describedby={`${id}-analytics`}
          onCheckedChange={(checked) => {
            try {
              setGeneralPreferences({ productAnalytics: checked === true });
            } catch { /* A blocked storage write leaves the saved choice intact. */ }
            setAnalytics(getGeneralPreferences().productAnalytics);
          }}
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold text-foreground">
            <Trans>Help improve Mycellios</Trans>
          </span>
          <span id={`${id}-analytics`} className="text-muted-foreground">
            <Trans>Share which screens you use. Never chats or files.</Trans>
          </span>
        </span>
      </label>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        <Trans>
          By continuing, you accept the{" "}
          <a href={TERMS_URL} target={isStoreApp() ? "_self" : "_blank"} rel="noreferrer" className="text-foreground underline underline-offset-2">
            Terms of Service
          </a>{" "}
          and confirm you have read the{" "}
          <a href={PRIVACY_URL} target={isStoreApp() ? "_self" : "_blank"} rel="noreferrer" className="text-foreground underline underline-offset-2">
            Privacy Policy
          </a>
          .
        </Trans>
      </p>
    </section>
  );
}

/** The subscription logos, shared with the connection step. */
export function PlanLogos() {
  return (
    <span className="flex items-center gap-2" aria-hidden="true">
      {PLAN_LOGOS.map((logo) => (
        <span key={logo.providerId} className="grid size-4 place-items-center [&_img]:size-4 [&_span]:size-4 [&_svg]:size-4">
          <ProviderLogo name={logo.name} providerId={logo.providerId} />
        </span>
      ))}
    </span>
  );
}


export function ChatPreferences({ onImport }: { onImport: () => void }) {
  return (
    <details className="pointer-events-auto mx-auto w-full max-w-3xl bg-background px-4 py-1 text-sm">
      <summary className="cursor-pointer text-muted-foreground"><Trans>Preferences</Trans></summary>
      <FirstRunPreferences />
      <Button variant="link" size="sm" onClick={onImport}><Trans>Import an agent</Trans></Button>
    </details>
  );
}
