import { readFileSync as readCatalogFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18n, setupI18n, type Messages } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { messages as englishMessages } from "../locales/en/messages.po";
import { messages as spanishMessages } from "../locales/es/messages.po";
import { RUN_ERROR_LIMIT_MESSAGES } from "@mycellios/core";
import { beforeEach, describe, expect, it } from "vitest";
import { UI_LOCALES } from "./ui-locale";

// Gettext catalogs may use Windows or Unix line endings.
const readFileSync=(file:string|URL,encoding:"utf8")=>readCatalogFileSync(file,encoding).replace(/\r\n?/g,"\n");

describe("lingui catalogs", () => {
  it("explains missing model setup in the dashboard before sending", () => {
    const hint = "Choose a model to send messages.";
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(new URL(`../locales/${locale}/messages.po`, import.meta.url), "utf8");
      for (const message of [hint, "Connect a model"]) {
        expect(catalog.split(`msgid "${message}"\n`)[1], locale).toMatch(/^msgstr ".+"/);
      }
    }
    const spanish = setupI18n({ locale: "es", messages: { es: spanishMessages as Messages } });
    expect(spanish._(generateMessageId(hint))).toBe("Elige un modelo para enviar mensajes.");
  });

  it("keeps upload feedback, failed setup and the server chooser translatable", () => {
    const labels = [
      "Added {accepted} of {total}.",
      "{0} (max {maxCount} attachments)",
      "{0} (empty file)",
      "{0} (use a name of 1 to {ARTIFACT_NAME_MAX_LENGTH} characters)",
      "These files were skipped",
      "{0} (not uploaded)",
      "Attach files",
      "Upload files to {target}",
      "This browser could not save your draft.",
      "Could not upload the file. Try again.",
      "Could not load your account and Micos. Check your connection and try again.",
      "This Mico is unavailable.",
      "Waiting to send",
      "Sending…",
      "Delivery unconfirmed",
      "Could not send the task. You can edit the draft.",
      "Task sent",
      "Retry sending",
      "Check the mentions in the chat or remove them before sending.",
      "Check the skill in the chat or remove it before sending.",
      "Review this draft in the chat before sending.",
      "Review the full request on screen.",
      "Dictation stopped. Try again when you’re ready.",
      "No device voice is available. You can still read the reply.",
      "The device could not read this reply.",
      "Could not follow the Mico’s response. Check the chat.",
      "Projects and issue tracking",
      "Programming",
      "Marketplace sections",
      "Add custom",
      "Connect the tools and services your Micos work with.",
      "Allow x.com in the extension",
      "Server color",
      "Green",
      "Orange",
      "Blue",
      "Purple",
      "Red",
      "Grey",
      "Custom",
      "Interface size",
      "Theme",
      "Send shortcut",
      "Mycellios on Telegram",
      "Create your account and get {SPORE_WELCOME_REWARD} Spore and 0.20 Credits.",
      "Your data is used only to provide Mycellios. We never sell it.",
      "By continuing, you accept the <0>Terms of Service</0> and confirm you have read the <1>Privacy Policy</1>.",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(
        new URL(`../locales/${locale}/messages.po`, import.meta.url),
        "utf8",
      );
      for (const label of labels) {
        const parts = catalog.split(`msgid "${label}"\nmsgstr "`);
        expect(parts, `${locale} / ${label}`).toHaveLength(2);
        const value = parts[1]!.split('"', 1)[0]!;
        expect(value.length).toBeGreaterThan(0);
        for (const placeholder of label.match(/\{\w+\}/g) ?? [])
          expect(value).toContain(placeholder);
        if (label.includes("<0>")) {
          expect(value).toMatch(/<0>[^<]+<\/0>/);
          expect(value).toMatch(/<1>[^<]+<\/1>/);
        }
      }
    }
    const en = setupI18n({ locale: "en", messages: { en: englishMessages as Messages } });
    const es = setupI18n({ locale: "es", messages: { es: spanishMessages as Messages } });
    expect(en._(generateMessageId(labels[0]!), { accepted: 2, total: 3 })).toBe("Added 2 of 3.");
    expect(en._(generateMessageId(labels[1]!), { 0: "A.pdf", maxCount: 20 })).toBe(
      "A.pdf (max 20 attachments)",
    );
    expect(en._(generateMessageId(labels[3]!), { 0: "B", ARTIFACT_NAME_MAX_LENGTH: 255 })).toBe(
      "B (use a name of 1 to 255 characters)",
    );
    expect(es._(generateMessageId("Upload files to {target}"), { target: "Ada" })).toBe(
      "Subir archivos a Ada",
    );
    expect(es._(generateMessageId("Mycellios on Telegram"))).toBe("Mycellios en Telegram");
    expect(es._(generateMessageId(labels[0]!), { accepted: 1, total: 2 })).toBe(
      "Se añadió 1 de 2.",
    );
    expect(es._(generateMessageId(labels[0]!), { accepted: 2, total: 3 })).toBe(
      "Se añadieron 2 de 3.",
    );
  });

  it("keeps the first task, its confirmation and its result in the selected language", () => {
    const actions = [
      "Tasks",
      "Back to chat",
      "Hand a task to a Mico.",
      "Example tasks — these are not running.",
      "What would you like done?",
      "Assign task to Mico",
      "Dictate task",
      "Send task",
      "Task conversations from all your Micos in this view. They stay here until you archive them.",
      "Undo",
      "Waiting",
      "New reply",
      "Task conversation",
      "Open conversation",
      "Pin conversation",
      "Remind me",
      "This message is awaiting confirmation.",
      "Check the same message",
      "Back to tasks",
      "Could not load tasks",
      "What shall we work on?",
      "Start with a question, an idea, or something you want to get done.",
      "The last run failed before saving a message.",
      "Workspace navigation",
      "The connection changed. Check the account and try again.",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(
        new URL(`../locales/${locale}/messages.po`, import.meta.url),
        "utf8",
      );
      for (const label of actions) {
        const entries = catalog.split(`msgid "${label}"\nmsgstr "`);
        expect(entries, `${locale} / ${label}`).toHaveLength(2);
        const text = entries[1]!.split('"', 1)[0]!.trim();
        expect(text.length).toBeGreaterThan(0);
        if (locale !== "en") expect(text, `${locale} / ${label}`).not.toBe(label);
      }
    }
  });

  it("includes the MCP import and connection actions in every locale", () => {
    const ids = [
      "Add and connect",
      "Paste an HTTPS URL or MCP JSON",
      "Advanced · Access token included",
      "Server saved. Could not refresh the list.",
      "Paste an HTTPS URL without credentials or query parameters, or JSON for one HTTP server with an optional Bearer token.",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(
        new URL(`../locales/${locale}/messages.po`, import.meta.url),
        "utf8",
      );
      for (const id of ids) {
        expect(catalog.split(`msgid "${id}"\n`)[1], locale).toMatch(/^msgstr ".+"/);
      }
    }
    const spanish = setupI18n({ locale: "es", messages: { es: spanishMessages as Messages } });
    expect(spanish._(generateMessageId(ids[0]!))).toBe("Añadir y conectar");
  });

  it("localizes live work, time, audio controls and separate call limits", () => {
    const messages = [
      "Call spending limit reached.", "Call time limit reached.", "Check work in chat",
      "This call has used at least 80% of its spending limit.",
      "Close transcript", "Interrupt reply", "End call and open settings", "Interrupted",
      "No transcript yet", "Open in chat", "Review in chat", "Switch to standard voice",
      "Waiting for your input", "Work completed", "Work failed", "Mute microphone",
      "Turn microphone on", "{0} left", "Qwen Omni · Up to {0} min · Up to 0.20 Credits including the 4% fee",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(new URL(`../locales/${locale}/messages.po`, import.meta.url), "utf8");
      for (const message of messages) {
        const parts = catalog.split(`msgid ${JSON.stringify(message)}\nmsgstr "`);
        expect(parts, `${locale}: ${message}`).toHaveLength(2);
        const translated = parts[1]!.split('"', 1)[0]!;
        expect(translated.length).toBeGreaterThan(0);
        if (message.includes("{0}")) expect(translated).toContain("{0}");
      }
    }
  });

  it.each([
    ["en", englishMessages, "Use Galaxy", "Up to 32 s", "Example price · 0.156 Credits", "0.156"],
    ["es", spanishMessages, "Usar Galaxy", "Máx. 32 s", "Precio de ejemplo · 0,156 Créditos", "0,156"],
  ] as const)("formats video card choices and sample prices in %s", (locale, messages, use, duration, price, amount) => {
    const production = setupI18n({ locale, messages: { [locale]: messages as Messages } });
    expect(production._(generateMessageId("Use {name}"), { name: "Galaxy" })).toBe(use);
    expect(production._(generateMessageId("Up to {seconds} s"), { seconds: 32 })).toBe(duration);
    expect(production._(generateMessageId("Example price · {price} Credits"), { price: amount })).toBe(price);
  });

  it.each([
    ["{name} reads this chat to answer. Nothing here goes back to the chat.", { name: "Mico QA" }, "Mico QA reads this chat to answer. Nothing here goes back to the chat."],
    ["Times in {zone}", { zone: "Europe/Madrid" }, "Times in Europe/Madrid"],
    ["New conversation in {0}", { 0: "Research" }, "New conversation in Research"],
    ["Reset {name}'s main chat context?", { name: "Infra" }, "Reset Infra's main chat context?"],
  ])("formats compiled English values without a development message fallback: %s", (id, values, expected) => {
    const production = setupI18n({ locale: "en", messages: { en: englishMessages as Messages } });
    expect(production._(id as string, values as Record<string, string>)).toBe(expected);
  });
  it("formats the default thinking level in the compiled Spanish catalog", () => {
    const spanish = setupI18n({ locale: "es", messages: { es: spanishMessages as Messages } });
    const thinkingLevel = spanish._("Medium");
    expect(spanish._("Persistent")).toBe("Persistente");
    expect(spanish._("Default ({0})", { 0: thinkingLevel })).toBe("Predeterminado (Medio)");
  });
  it("includes the contribution and verification labels instead of exposing message IDs", () => {
    const messages = [
      "Contribute compute",
      "Verify this computer",
      "Verifying this computer…",
      "Verify the existing installation before contributing.",
      "Could not verify this computer. Try again or open the dashboard.",
      "Clear labels for contribution controls.",
      "Verify your computer or retry its status before starting contribution.",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)), "utf8");
      for (const message of messages) {
        const entry = catalog.split("\n\n").find(block => block.includes(`msgid ${JSON.stringify(message)}\n`));
        expect(entry, `${locale}: ${message}`).toMatch(/msgstr ".+"/);
      }
    }
  });

  it("translates sign-out failures in every supported language", () => {
    for (const locale of ["de", "es", "fr", "hi", "ja", "ko", "nl", "pt-BR", "ru", "tr", "zh-CN"]) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      const entry = catalog
        .split("\n\n")
        .find((block) => block.includes('msgid "Could not log out. Try again."\n'));
      const translated = entry?.split("msgstr ")[1];
      expect(translated, locale).toBeTruthy();
      expect(translated, locale).not.toBe('""');
      expect(translated, locale).not.toBe('"Could not log out. Try again."');
    }
  });

  it("localizes provider error guidance and retains its placeholders", () => {
    const messages = [
      ...Object.values(RUN_ERROR_LIMIT_MESSAGES).flatMap(Object.values),
      "{summary} Your backup models also failed.",
      "{summary} No backup model was usable for this request.",
      "{summary} Backup models failed or were unavailable for this request.",
      "Your OpenRouter",
      "Your OpenAI",
      "Your Anthropic",
      "Your model provider",
      "The model provider returned an error.",
      "Connect a model in Settings before running bots.",
      "Connect your own API key in Models or choose Mycellios credits in Billing.",
      "{provider} is rate limiting requests. Try again shortly.",
      "{summary} Resets {date}.",
      "{provider} rejected the API key. Check your connection settings.",
      "{provider} can't run this model.",
      "{provider} took too long to respond. Try again.",
      "{provider} is overloaded right now. Try again in a moment.",
      "{provider} couldn't be reached. Check that it's running.",
      "The request did not fit the model's context. Retry or choose a model with a larger context.",
      "Details",
    ];
    for (const locale of [
      "de",
      "es",
      "fr",
      "he",
      "hi",
      "ja",
      "ko",
      "nl",
      "pt-BR",
      "ru",
      "tr",
      "zh-CN",
    ]) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      for (const message of messages) {
        const entry = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`));
        const translated = entry?.split("msgstr ")[1];
        expect(translated, `${locale}: ${message}`).toBeTruthy();
        // "Details" is also the German and Dutch label.
        if ((locale !== "de" && locale !== "nl") || message !== "Details") {
          expect(translated, `${locale}: ${message}`).not.toBe(JSON.stringify(message));
        }
        for (const placeholder of message.match(/\{\w+\}/g) ?? []) {
          expect(translated).toContain(placeholder);
        }
      }
    }
  });

  it("translates bot settings labels and retains placeholders in every locale", () => {
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      for (const message of [
        "Advanced",
        "Notifications",
        "When it finishes or needs input",
        "Model",
        "Add a label",
        "Add open work",
        "Can edit and organise bots it creates",
        "Disable a tool",
        "Edit label",
        "Edit name",
        "Enable {0}",
        "Encrypted and never shown again",
        "How other bots see it",
        "Model connections",
        "Permissions",
        "Skills",
      ]) {
        const entry = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`));
        expect(entry, `${locale}: ${message}`).toMatch(/msgstr ".+"/);
        const translated = entry?.split("msgstr ")[1] ?? "";
        expect(translated.match(/\{\w+\}/g) ?? [], `${locale}: ${message}`).toEqual(
          message.match(/\{\w+\}/g) ?? [],
        );
      }
    }
  });

  beforeEach(() => {
    i18n.load("en", {});
    i18n.activate("en");
  });

  it("translates command credential controls in every locale", () => {
    const messages = [
      "Command variable",
      "Available to this bot's shell commands as {commandVariable}",
      "{commandVariable} is reserved and cannot be used as a command variable. Choose another name.",
      "Encrypted and never shown again",
    ];
    for (const locale of [
      "en",
      "de",
      "es",
      "fr",
      "he",
      "hi",
      "ja",
      "ko",
      "nl",
      "pt-BR",
      "ru",
      "tr",
      "zh-CN",
    ]) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      for (const message of messages) {
        const entry = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`));
        expect(entry, `${locale}: ${message}`).toMatch(/msgstr ".+"/);
        if (message.includes("{commandVariable}")) {
          expect(entry?.split("msgstr ")[1]).toContain("{commandVariable}");
        }
      }
    }
  });

  it("translates model connection preflight feedback in every non-English catalog", () => {
    const locales = ["de", "es", "fr", "he", "hi", "ja", "ko", "nl", "pt-BR", "ru", "tr", "zh-CN"];
    const messages = [
      "A subscription credential is stored securely.",
      'Model "{modelId}" was not listed.',
      "Models list OK. {modelCount, plural, one {# model} other {# models}} available. " +
        "Chat was not tested.",
      "Connection test failed.",
      "Test API key",
      "Testing…",
    ];
    for (const locale of locales) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      for (const msgid of messages) {
        const needle = `msgid ${JSON.stringify(msgid)}\nmsgstr "`;
        const at = catalog.indexOf(needle);
        expect(at, `${locale} ${msgid}`).toBeGreaterThanOrEqual(0);
        const end = catalog.indexOf('"\n', at + needle.length);
        const translated = catalog.slice(at + needle.length, end);
        expect(translated.length, `${locale} ${msgid}`).toBeGreaterThan(0);
        expect(translated, `${locale} ${msgid}`).not.toBe(msgid);
        if (msgid.includes("{modelId}")) expect(translated).toContain("{modelId}");
        if (msgid.includes("{modelCount")) {
          expect(translated).toContain("{modelCount, plural,");
          expect(translated).toContain("#");
        }
      }
    }

    const russian = readFileSync(
      fileURLToPath(new URL("../locales/ru/messages.po", import.meta.url)),
      "utf8",
    );
    expect(russian).toContain(
      "msgstr " +
        '"Список моделей в порядке. {modelCount, plural, one {Доступна # модель} ' +
        "few {Доступны # модели} many {Доступно # моделей} other {Доступно # модели}}. " +
        'Чат не проверялся."',
    );
  });

  it("translates the Private Mico switch and its trade-offs, keeping placeholders", () => {
    const messages = [
      "Private: everything stays on this PC",
      "Make {name} private?",
      "Its conversation and notes move to this PC, encrypted, and are deleted from the cloud. A private Mico works only while this PC is on, with no connected apps, sharing, notifications or cloud routines. Signing out of this PC deletes it, so export a backup.",
      "Private Micos",
      "Everything you write here stays on this PC.",
      "{model} with your {name} key",
    ];
    for (const locale of UI_LOCALES) {
      const catalog = readFileSync(fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)), "utf8");
      for (const message of messages) {
        const msgstr = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`))
          ?.match(/msgstr (".+")/)?.[1];
        expect(msgstr, `${locale}: ${message}`).toBeTruthy();
        const text = JSON.parse(msgstr!) as string;
        if (locale === "es") expect(text, message).not.toBe(message);
        for (const placeholder of message.match(/\{\w+\}/g) ?? []) expect(text, `${locale}: ${message}`).toContain(placeholder);
      }
    }
  });

  it("translates Private Mico attachments, local MCP servers and Credits consent into Spanish", () => {
    const messages = [
      "Attach files from this PC",
      "Private on this PC",
      "{name}, private Mico on this PC",
      "Local tools (MCP)",
      "Use {serverName} with this Mico",
      "Did not start: {names}",
      "Mycellios Credits (through the cloud)",
      "Mycellios Credits are not available for Private Micos yet.",
      "{model} with Mycellios Credits",
      "Credits model",
      "A Credits model call may have run without an answer, so it was not sent again.",
      "Off. With Credits, each model call of this Mico would go through the Mycellios cloud, so the conversation leaves this PC for those calls. Desktop asks you to confirm first.",
    ];
    for (const locale of ["en", "es"]) {
      const catalog = readFileSync(fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)), "utf8");
      for (const message of messages) {
        const msgstr = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`))
          ?.match(/msgstr (".+")/)?.[1];
        expect(msgstr, `${locale}: ${message}`).toBeTruthy();
        const text = JSON.parse(msgstr!) as string;
        expect(text === message, `${locale}: ${message}`).toBe(locale === "en");
        for (const placeholder of message.match(/\{\w+\}/g) ?? []) expect(text, `${locale}: ${message}`).toContain(placeholder);
      }
    }
  });

  it("translates the peer marker toggle names and fills in the marker label", () => {
    for (const locale of UI_LOCALES.filter((locale) => locale !== "en")) {
      const catalog = readFileSync(
        fileURLToPath(new URL(`../locales/${locale}/messages.po`, import.meta.url)),
        "utf8",
      );
      for (const message of ["Expand {label}", "Collapse {label}"]) {
        const msgstr = catalog
          .split("\n\n")
          .find((block) => block.includes(`msgid ${JSON.stringify(message)}\n`))
          ?.match(/msgstr "(.+)"/)?.[1];
        expect(msgstr, `${locale}: ${message}`).toBeTruthy();
        expect(msgstr, `${locale}: ${message}`).not.toBe(message);
        i18n.load(locale, { [message]: msgstr ?? "" });
        i18n.activate(locale);
        const name = i18n._({ id: message, message, values: { label: "Writer" } });
        expect(name, `${locale}: ${message}`).toContain("Writer");
        expect(name, `${locale}: ${message}`).not.toContain("{label}");
      }
    }
  });
});
