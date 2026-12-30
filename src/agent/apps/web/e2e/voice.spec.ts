import type { ThreadSnapshot } from "@mycellios/contracts";
import { expect, type Page, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  createNamedBot,
  openUserSettings,
  rpc,
  signup,
} from "./helpers";

test.use({
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
  permissions: ["microphone"],
});

test("mobile dictation displays interim words, survives a pause and waits for Send", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixtures/voice-composer.html?simulated&live");
  const draft = page.getByRole("combobox", { name: "Message Chief" });
  await draft.fill("Draft:");
  await page.getByRole("button", { name: "Dictate message" }).click();
  await page.getByRole("button", { name: "First words" }).click();
  await expect(draft).toHaveValue("Draft: first guess");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Correct words" }).click();
  await expect(draft).toHaveValue("Draft: first phrase");
  await page.getByRole("button", { name: "Pause recognizer" }).click();
  await page.getByRole("button", { name: "More words" }).click();
  await expect(draft).toHaveValue("Draft: first phrase second phrase");
  await captureScreenshot(page, testInfo, "mobile-live-transcript");
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(draft).toHaveValue("Draft: first phrase second phrase final words");
  await expect(draft).toBeEditable();
  await expect(page.getByTestId("sent-voice")).toBeEmpty();
});

test("mobile voice composer keeps editable dictation and playable audio until Send", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async options => {
      navigator.mediaDevices.getUserMedia = open;
      await new Promise<void>(resolve => {
        window.addEventListener("allow-microphone", () => resolve(), { once: true });
        document.documentElement.dataset.micRequested = "true";
      });
      return open(options);
    };
    Object.defineProperty(window, "SpeechRecognition", { value: undefined });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined });
  });
  await page.route("**/api/voice/transcribe/check", route => route.fulfill({ json: { ok: true } }));
  const transcriptions: string[] = [];
  await page.route("**/api/voice/transcribe", route => {
    const body = route.request().postDataJSON();
    expect(body.audioBase64.length).toBeGreaterThan(10);
    transcriptions.push(body.mimeType);
    return route.fulfill({ json: { text: "voice words" } });
  });
  await page.goto("/e2e/fixtures/voice-composer.html");
  const draft = page.getByRole("combobox", { name: "Message Chief" });
  const sent = page.getByTestId("sent-voice");
  await draft.fill("Existing draft");
  await page.getByRole("button", { name: "Dictate message" }).click();
  await expect(page.getByTestId("composer-voice-strip")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-mic-requested", "true");
  await expect(page.getByRole("button", { name: "Stop recording" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discard recording" })).toBeEnabled();
  await draft.press("Enter");
  await expect(page.getByTestId("composer-voice-strip")).toContainText("Starting…");
  await page.evaluate(() => window.dispatchEvent(new Event("allow-microphone")));
  await expect(page.getByRole("button", { name: "Stop recording" })).toBeEnabled();
  await captureScreenshot(page, testInfo, "inline-dictation-mobile");
  await expect(page.getByTestId("composer-voice-strip")).toContainText("0:01");
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(draft).toHaveValue("Existing draft voice words");
  await expect(sent).toBeEmpty();

  await page.getByRole("button", { name: "Dictate message" }).click();
  await expect(page.getByTestId("composer-voice-strip")).toBeVisible();
  // The fake microphone must produce at least one media packet.
  await expect(page.getByTestId("composer-voice-strip")).toContainText("0:01");
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(draft).toHaveValue("Existing draft voice words voice words");
  await page.getByRole("button", { name: "Add to message" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Attach files" }).click();
  await (await chooser).setFiles("public/cadencia/demo.wav");
  await expect(page.locator("audio")).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => page.locator("audio").evaluate(audio => (audio as HTMLAudioElement).readyState)).toBeGreaterThan(0);
  await expect(draft).toHaveValue("Existing draft voice words voice words");
  await expect(sent).toBeEmpty();
  await draft.fill("Edited transcript");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(sent).toHaveText(/^Edited transcript \| audio\/(mp4|ogg|wav)$/);
  expect(transcriptions).toHaveLength(2);
});

async function openVoiceServices(page: Page) {
  const userSettings = await openUserSettings(page, "voice");
  await userSettings.getByText("Connected voice services", { exact: true }).click();
  const providers = userSettings.getByTestId("voice-settings");
  await expect(providers).toBeVisible();
  return providers;
}

async function callAction(page: Page, label: "Call" | "Open call") {
  await page.getByRole("button", { name: "Chat tools", exact: true }).click();
  const action = page.getByTestId("chat-tools-panel").getByTestId("call-button");
  await expect(action).toHaveAccessibleName(label);
  return action;
}

test("voice settings hide self-hosted speech when the deployment omits it", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `voice-cloud-${stamp}@mycellios.test`, "password12", `Voice Cloud ${stamp}`);
  await completeOnboarding(page);
  // The E2E server opts into private endpoints; model the cloud catalog for this screen.
  await page.route("**/rpc/voice/catalog", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { json: Array<{ id: string }> };
    body.json = body.json.filter((entry) => entry.id !== "openai-compatible");
    await route.fulfill({ response, json: body });
  });
  const settings = await openVoiceServices(page);
  await expect(settings.getByRole("option", { name: /ElevenLabs/ })).toHaveCount(1);
  await expect(settings.getByRole("option", { name: /Self-hosted/ })).toHaveCount(0);
  await expect(settings.getByLabel("Server URL", { exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "voice-settings-cloud-providers");
});

async function connectScriptedVoice(page: Page) {
  await page.getByLabel("Provider", { exact: true }).selectOption({ label: "Scripted" });
  const apiKeyInput = page.getByPlaceholder(/Paste your API key/);
  await expect(apiKeyInput).toHaveAttribute("autocomplete", "new-password");
  await apiKeyInput.fill("fake-scripted-voice-key");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByRole("button", { name: "Replace key" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
}

test("voice settings connect a key, open a call and disconnect", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "SpeechRecognition", { value: undefined });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined });
  });
  const stamp = Date.now();
  const userName = `Voice ${stamp}`;
  await signup(page, `voice-${stamp}@mycellios.test`, "password12", userName);
  await completeOnboarding(page);

  await expect(
    page.getByTestId("composer-bar").getByRole("button", { name: "Dictate message", exact: true }),
  ).toHaveCount(1);
  await captureScreenshot(page, testInfo, "voice-composer");
  // No provider yet. The call action opens device voice without a paid connection.
  await (await callAction(page, "Call")).click();
  const device = page.getByRole("dialog", { name: "Voice conversation" });
  await expect(device).toBeVisible();
  await captureScreenshot(page, testInfo, "device-voice");
  await device.getByRole("button", { name: "End voice conversation" }).click();
  await expect(device).toBeHidden();

  const preparedOff = await rpc<{ ready: boolean }>(page, "voice/prepare", {
    text: "Hello there.",
  });
  expect(preparedOff.ready).toBe(false);

  const services = await openVoiceServices(page);
  await expect(services.getByLabel("API key", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "voice-settings");
  await connectScriptedVoice(page);
  await captureScreenshot(page, testInfo, "voice-settings-connected");

  const spoken = page.waitForResponse(
    (response) => response.url().includes("/api/voice/speak") && response.ok(),
  );
  await page.getByRole("button", { name: "Hear a sample" }).click();
  const clip = await spoken;
  expect(clip.headers()["content-type"]).toContain("audio/mpeg");

  const credentials = await rpc<Array<{ hasKey: boolean; provider: string }>>(
    page,
    "voice/credentials",
    {},
  );
  expect(credentials).toEqual([expect.objectContaining({ hasKey: true, provider: "scripted" })]);
  expect(JSON.stringify(credentials)).not.toContain("fake-scripted-voice-key");

  await page.getByRole("button", { name: "Close voice settings" }).click();

  await openVoiceServices(page);
  await expect(page.getByRole("button", { name: "Replace key" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close voice settings" }).click();

  await (await callAction(page, "Call")).click();
  await expect(page.getByTestId("call-view")).toBeVisible();
  await expect(page.getByTestId("call-view").getByText("Calling…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Hang up" })).toBeVisible();
  await captureScreenshot(page, testInfo, "outgoing-ringing");
  await expect(page.getByTestId("call-view").getByText("Listening", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "voice-call");
  await page.getByRole("button", { name: "Minimize call" }).click();
  await expect(page.getByTestId("call-view")).toHaveCount(0);
  await callAction(page, "Open call");
  await page.getByTestId("chat-tools-panel").getByRole("button", { name: "Close tools" }).click();
  await captureScreenshot(page, testInfo, "call-minimized");
  await page.getByTestId("call-return-bar").click();
  await expect(page.getByTestId("call-view")).toBeVisible();
  await page.getByRole("button", { name: "Hang up" }).click();
  await expect(page.getByTestId("call-view")).toHaveCount(0);
  await expect(page.getByTestId("call-return-bar")).toHaveCount(0);

  const mic = page.getByRole("button", { name: "Dictate message", exact: true });
  await mic.click();
  await expect(page.getByTestId("composer-voice-strip")).toBeVisible();
  await captureScreenshot(page, testInfo, "composer-mic-dictation");
  await page.getByRole("button", { name: "Discard recording" }).click();
  await expect(page.getByTestId("composer-voice-strip")).toHaveCount(0);

  const settings = await openVoiceServices(page);
  await settings.getByPlaceholder(/Paste a replacement key/).fill("leftover-voice-key");
  await settings.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect(settings.getByLabel("API key", { exact: true })).toHaveValue("");
  await expect(rpc<Array<{ provider: string }>>(page, "voice/credentials", {})).resolves.toEqual(
    [],
  );
});

test("a group speaks the reply to its confirmed voice message", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    // Only the two device APIs are simulated. Send, subscribe and read use the real group.
    Object.defineProperty(window, "SpeechRecognition", {
      value: class {
        onstart?: () => void;
        onresult?: (event: unknown) => void;
        heard = () => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: "Remember the review is on Tuesday." } }],
          });
        };
        start() {
          document.documentElement.dataset.listening = "yes";
          window.addEventListener("voice-input", this.heard);
          this.onstart?.();
        }
        abort() {
          delete document.documentElement.dataset.listening;
          window.removeEventListener("voice-input", this.heard);
        }
      },
    });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: class {
        constructor(public text: string) {}
      },
    });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        getVoices: () => [{ localService: true, lang: "en-US", voiceURI: "installed" }],
        speak: (utterance: { text: string; onend: (event: { charIndex: number }) => void }) => {
          const data = document.documentElement.dataset;
          data.spoken = (data.spoken ?? "") + utterance.text;
          utterance.onend({ charIndex: utterance.text.length });
        },
        cancel: () => {},
      },
    });
  });
  await signup(page, `group-turn-${Date.now()}@mycellios.test`, "password12", "Group Voice");
  await completeOnboarding(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  const lead = await createNamedBot(page, "Note taker");
  const second = await createNamedBot(page, "Reviewer");
  const group = await rpc<{ id: string }>(page, "groups/create", {
    name: "Team",
    botIds: [lead, second],
    leadBotId: lead,
  });
  await page.goto(`/app/g/${group.id}`);
  await page.getByRole("button", { name: "Start voice conversation" }).click();
  const voice = page.getByRole("dialog", { name: "Voice conversation" });
  const device = page.locator("html");
  await expect(device).toHaveAttribute("data-listening", "yes");
  const accepted = page.waitForResponse("**/rpc/threads/send");
  await page.evaluate(() => window.dispatchEvent(new Event("voice-input")));
  const response = await accepted;
  expect(response.ok()).toBe(true);
  const { messageId, runId } = (await response.json()).json;
  await expect(device).toHaveAttribute("data-spoken", /noted.*memory/i);
  await expect(voice.getByText("Listening", { exact: true })).toBeVisible();
  await expect(voice.getByRole("alert")).toHaveCount(0);
  const { messages } = await rpc<ThreadSnapshot>(page, "threads/get", { groupId: group.id });
  expect(messages.filter((m) => m.role === "user")).toMatchObject([{ id: messageId, runId }]);
  expect(messages).toContainEqual(expect.objectContaining({ runId, botId: lead, role: "bot" }));
  await captureScreenshot(page, testInfo, "group-voice-answered");
  await voice.getByRole("button", { name: "End voice conversation" }).click();
  await expect(voice).toHaveCount(0);
  await expect(device).not.toHaveAttribute("data-listening");
});

async function askForReply(page: Page, touch = false) {
  const composer = page.getByRole("combobox", { name: /^Message/ });
  await composer.fill("say hello");
  if (touch) await page.getByRole("button", { name: "Send", exact: true }).tap();
  else await composer.press("Enter");
  const reply = page
    .getByTestId("transcript")
    .locator('[data-message-role="bot"]')
    .filter({
      hasText: /done\. i handled/i,
    })
    .last();
  await expect(reply).toBeVisible({ timeout: 30_000 });
  return reply;
}

test.describe("device read aloud", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a phone can stop reading a reply without sending it to a provider", async ({
    page,
  }, testInfo) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        value: class {
          constructor(public text: string) {}
        },
      });
      Object.defineProperty(window, "speechSynthesis", {
        value: {
          getVoices: () => [{ localService: true, lang: "en-US", voiceURI: "installed" }],
          speak: (utterance: { text: string }) => {
            document.documentElement.dataset.reading = utterance.text;
          },
          cancel: () => {
            delete document.documentElement.dataset.reading;
          },
        },
      });
    });
    const uploads: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/(rpc\/voice\/prepare|api\/voice\/speak)$/.test(path)) uploads.push(path);
    });
    await signup(page, `voice-device-${Date.now()}@mycellios.test`, "password12", "Voice Device");
    await completeOnboarding(page);
    const reply = await askForReply(page, true);
    const actions = reply.getByRole("button", { name: "Message actions" });
    await actions.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Message actions" });
    const read = sheet.getByRole("button", { name: "Speak this reply" });
    await expect(read).toBeVisible();
    await captureScreenshot(page, testInfo, "device-read-actions");
    await read.tap();
    await expect(page.locator("html")).toHaveAttribute("data-reading", /done\. i handled/i);
    const stop = page.getByTestId("stop-reading");
    await expect(stop).toHaveAccessibleName("Stop speaking");
    expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await captureScreenshot(page, testInfo, "device-read-stop");
    await stop.tap();
    await expect(stop).toBeHidden();
    await expect(page.locator("html")).not.toHaveAttribute("data-reading");
    expect(uploads).toEqual([]);
  });
});

test("read a reply aloud and report when the provider runs out of credit", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  await signup(page, `voice-reply-${stamp}@mycellios.test`, "password12", `Voice Reply ${stamp}`);
  await completeOnboarding(page);
  await openVoiceServices(page);
  await connectScriptedVoice(page);
  await page.getByRole("button", { name: "Close voice settings" }).click();
  const reply = await askForReply(page);
  const more = reply.getByRole("button", { name: "More", exact: true });
  const speakReply = page.getByRole("menuitem", { name: "Speak this reply" });
  await more.press("Enter");
  await expect(speakReply).toHaveAccessibleDescription(/provider.*may charge/);
  await speakReply.focus();
  await expect(speakReply).toBeFocused();
  await captureScreenshot(page, testInfo, "read-aloud-provider-keyboard");

  const replySpoken = page.waitForResponse(
    (response) => response.url().includes("/api/voice/speak") && response.ok(),
  );
  await speakReply.press("Enter");
  expect((await replySpoken).request().postDataJSON()).toMatchObject({ botId: activeBotId(page) });
  await expect(page.getByTestId("stop-reading")).toBeHidden();
  await expect(more).toBeFocused();

  await page.route("**/api/voice/speak", (route) =>
    route.fulfill({
      status: 402,
      contentType: "application/json",
      body: JSON.stringify({ error: "Insufficient credit", code: "VOICE_OUT_OF_CREDIT" }),
    }),
  );
  await more.click();
  await speakReply.click();
  await expect(page.getByText("Your voice provider is out of credit.")).toBeVisible();
  await captureScreenshot(page, testInfo, "read-aloud-out-of-credit");
  await page.unroute("**/api/voice/speak");
});

test("voice settings take a self-hosted speech server by URL", async ({ page }, testInfo) => {
  const stamp = Date.now();
  await signup(page, `voice-local-${stamp}@mycellios.test`, "password12", `Voice Local ${stamp}`);
  await completeOnboarding(page);

  const settings = await openVoiceServices(page);
  await expect(settings).toBeVisible();
  const providerSelect = settings.getByLabel("Provider", { exact: true });
  await expect(providerSelect).toBeVisible();
  await captureScreenshot(page, testInfo, "voice-settings-providers");
  await providerSelect.selectOption({ label: "Self-hosted" });
  await expect(settings.getByLabel("API key", { exact: true })).toHaveAttribute(
    "placeholder",
    "Optional",
  );
  const connect = settings.getByRole("button", { name: "Connect", exact: true });
  await expect(connect).toBeDisabled();
  await captureScreenshot(page, testInfo, "voice-settings-self-hosted-empty");

  // Nothing listens on the discard port, so the server check fails without a network.
  await settings.getByLabel("Server URL", { exact: true }).fill("http://127.0.0.1:9");
  await settings.getByLabel("Speech model", { exact: true }).fill("kokoro");
  await settings.getByLabel("Transcription model", { exact: true }).fill("whisper-1");
  await expect(connect).toBeEnabled();
  await captureScreenshot(page, testInfo, "voice-settings-self-hosted");
  await connect.click();
  await expect(
    settings.getByText("Couldn't reach the speech server at http://127.0.0.1:9."),
  ).toBeVisible();

  const credentials = await rpc<unknown[]>(page, "voice/credentials", {});
  expect(credentials).toEqual([]);
});
