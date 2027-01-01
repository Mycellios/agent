import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Field, FieldLabel, OptionSelect } from "@mycellios/ui-web";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { appRoute } from "../lib/app-path";
import { desktopBridge } from "../lib/desktop";
import { eventDemoRoute } from "../lib/event-demo";
import { eventAgentContext } from "../lib/event-demo-agent";
import { setUiLocale } from "../lib/i18n";
import { confirmLanguage, hasConfirmedLanguage } from "../lib/language-entry";
import type { UiLocalePreference } from "../lib/ui-locale";
import {
  readUiLocalePreference,
  resolveUiLocale,
  UI_LOCALE_LABELS,
  UI_LOCALES,
} from "../lib/ui-locale";
import { AuthMushroom } from "./AuthMushroom";

export function LanguageEntry({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const id = useId();
  const [confirmed, setConfirmed] = useState(hasConfirmedLanguage);
  const [locale, setLocale] = useState<UiLocalePreference>(readUiLocalePreference);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function choose() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const activated = await setUiLocale(locale);
      if (activated !== resolveUiLocale({ stored: locale })) {
        setError(true);
        return;
      }
      confirmLanguage(activated);
      if (requested) {
        const url = new URL(window.location.href);
        url.searchParams.delete("chooseLanguage");
        window.history.replaceState(window.history.state, "", url);
      }
      setConfirmed(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  // Web already follows the browser or the preference saved in Settings.
  const desktop = desktopBridge();
  const route = appRoute(window.location.pathname);
  const requested =
    (route === "/sign-in" || route === "/app") &&
    new URLSearchParams(window.location.search).get("chooseLanguage") === "1";
  if (
    (!desktop && !requested) ||
    confirmed ||
    eventDemoRoute(route) ||
    eventAgentContext() ||
    desktop?.development?.isDevelopment
  )
    return children;
  return (
    <main
      className="grid min-h-dvh place-items-center bg-background px-6 py-10"
      data-testid="language-entry"
      data-qa="language-entry"
    >
      <form
        className="w-full max-w-sm space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          void choose();
        }}
      >
        <div className="flex justify-center">
          <AuthMushroom />
        </div>
        <h1 className="text-center text-2xl font-medium">
          <Trans>Choose your language</Trans>
        </h1>
        <Field>
          <FieldLabel htmlFor={id}>
            <Trans>Language</Trans>
          </FieldLabel>
          <OptionSelect
            id={id}
            value={locale}
            disabled={busy}
            className="w-full"
            onValueChange={setLocale}
            options={[
              { value: "system", label: t`System default` },
              ...UI_LOCALES.map((value) => ({ value, label: UI_LOCALE_LABELS[value] })),
            ]}
          />
        </Field>
        {error ? (
          <p
            role="alert"
            className="text-sm text-destructive"
          >{t`Could not load this language. Try again.`}</p>
        ) : null}
        <Button type="submit" disabled={busy} className="w-full" data-qa="language-continue">
          <Trans>Continue</Trans>
        </Button>
      </form>
    </main>
  );
}
