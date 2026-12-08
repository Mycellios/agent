const LANGUAGES: Record<string, string> = {
  en: "English", es: "Spanish", de: "German", ko: "Korean", tr: "Turkish", hi: "Hindi",
  "pt-BR": "Brazilian Portuguese", "zh-CN": "Simplified Chinese", ru: "Russian", fr: "French",
  he: "Hebrew", nl: "Dutch", ja: "Japanese",
};
/** Only a supported locale may supply this presentation preference. */
function languageName(locale?: string | null): string | undefined {
  return locale && Object.hasOwn(LANGUAGES, locale) ? LANGUAGES[locale] : undefined;
}

export function responseLanguageInstruction(locale?: string | null): string | undefined {
  const language = languageName(locale);
  return language ? `The user selected ${language} (${locale}). Write your user-facing responses, greetings, questions and option labels in ${language}, unless the user explicitly requests another language. Preserve code, identifiers and quoted material as needed.` : undefined;
}
export function withResponseLanguage(prompt: string, locale?: string | null): string {
  const language = languageName(locale);
  return language
    ? `Respond in the language of the person's request, including progress, questions and the final reply. An explicit request for another response language takes precedence. Use ${language} only when the request gives no clear language. Preserve code, identifiers and quotes.\n\n${prompt}`
    : prompt;
}
