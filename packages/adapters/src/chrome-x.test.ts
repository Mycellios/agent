// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBrowserXSend } from "../../../../contracts/browser-x.js";

type Ns = Record<string, any>;
const ns = () => (globalThis as unknown as { __mycelliosX: Ns }).__mycelliosX;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).__mycelliosXNoBoot = true;
  // The three classic scripts share one namespace, in the order the manifest registers them.
  // @ts-expect-error The extension is plain JavaScript without declarations.
  await import("../../../apps/browser-extension/x-selectors.js");
  // @ts-expect-error The extension is plain JavaScript without declarations.
  await import("../../../apps/browser-extension/x-reader.js");
  // @ts-expect-error The extension is plain JavaScript without declarations.
  await import("../../../apps/browser-extension/x-content.js");
});

const ID = "1800000000000000000";
function post(opts: { handle: string; name: string; id: string; text: string; time?: string; pictures?: string[]; quote?: string }) {
  const { handle, name, id, text, time = "2026-12-01T10:00:00.000Z", pictures = [], quote } = opts;
  return `<article data-testid="tweet">
    <div data-testid="User-Name"><a href="/${handle}" role="link"><span>${name}</span></a><a href="/${handle}" role="link"><span>@${handle}</span></a></div>
    <a href="/${handle}/status/${id}" role="link"><time datetime="${time}">Dec 1</time></a>
    <div data-testid="tweetText"><span>${text}</span></div>
    ${pictures.map((src) => `<div data-testid="tweetPhoto"><img src="${src}" alt="" /></div>`).join("")}
    <img src="https://pbs.twimg.com/profile_images/9/avatar.jpg" alt="" />
    ${quote ? `<div role="link" tabindex="0" data-testid="quoteTweet"><div data-testid="tweetText">${quote}</div></div>` : ""}
  </article>`;
}
const composer = (text: string) =>
  `<div data-testid="tweetTextarea_0" contenteditable="true" role="textbox">${text}</div><button data-testid="tweetButton" type="button">Reply</button>`;

function statusPage(extra = "") {
  document.body.innerHTML = `<main>
    ${post({ handle: "alice", name: "Alice Doe", id: "1799999999999999990", text: "Earlier in the thread" })}
    ${post({ handle: "alice", name: "Alice Doe", id: ID, text: "The post being answered", pictures: ["https://pbs.twimg.com/media/aaa?format=jpg&name=small"], quote: "quoted card text" })}
    ${post({ handle: "alice", name: "Alice Doe", id: "1800000000000000010", text: "Author continues" })}
    ${post({ handle: "bob", name: "Bob", id: "1800000000000000020", text: "Someone else replies" })}
    ${post({ handle: "alice", name: "Alice Doe", id: "1800000000000000030", text: "Later reply by the author" })}
    ${composer(extra)}
  </main>`;
}
const where = (path = `/alice/status/${ID}`) => ({ href: `https://x.com${path}?s=20`, pathname: path });

describe("reading X pages", () => {
  it("recognizes the handle only as a word of its own", () => {
    const { mentionsHandle, stripMention } = ns();
    expect(mentionsHandle("hey @mycellios what is this")).toBe(true);
    expect(mentionsHandle("@MyCellios")).toBe(true);
    expect(mentionsHandle("mail me at a@mycellios.com")).toBe(false);
    expect(mentionsHandle("@mycelliosfan")).toBe(false);
    expect(stripMention("@mycellios   is this true?")).toBe("is this true?");
    expect(stripMention("is this true @mycellios")).toBe("is this true");
    expect(stripMention("@mycellios")).toBe("");
  });

  it("derives a time from the status id", () => {
    expect(ns().snowflakeTime("1800000000000000000")).toBe("2024-06-10T03:00:17.039Z");
    expect(ns().snowflakeTime("1")).toBe("2010-11-04T01:42:54.657Z");
    expect(ns().snowflakeTime("not-an-id")).toBeUndefined();
  });

  it("reads the answered post, earlier posts, the author's continuation, pictures and links", () => {
    statusPage();
    const composerEl = document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!;
    const payload = ns().readPayload({ composer: composerEl, document, location: where(), text: "@mycellios is this true?" });
    expect(payload.message).toBe("is this true?");
    expect(payload.url).toBe(`https://x.com/alice/status/${ID}`);
    expect(payload.post).toMatchObject({ id: ID, name: "Alice Doe", handle: "alice", time: "2026-12-01T10:00:00.000Z", url: `https://x.com/alice/status/${ID}`, text: "The post being answered", media: ["https://pbs.twimg.com/media/aaa?format=jpg&name=small"] });
    expect(payload.earlier.map((item: { text: string }) => item.text)).toEqual(["Earlier in the thread"]);
    // The continuation stops at the first reply by someone else.
    expect(payload.following.map((item: { text: string }) => item.text)).toEqual(["Author continues"]);
    // A quoted card and a profile picture are not part of the post.
    expect(JSON.stringify(payload)).not.toContain("quoted card text");
    expect(JSON.stringify(payload)).not.toContain("profile_images");
    // What the extension reads is what the server accepts.
    expect(() => parseBrowserXSend({ clientMessageId: "11111111-1111-4111-8111-111111111111", payload })).not.toThrow();
  });

  it("answers the last post in a reply dialog and reads the page behind it", () => {
    statusPage();
    document.body.insertAdjacentHTML("beforeend", `<div role="dialog">${post({ handle: "alice", name: "Alice Doe", id: ID, text: "The post being answered" })}${composer("@mycellios")}</div>`);
    const inDialog = document.querySelector<HTMLElement>('[role="dialog"] [data-testid="tweetTextarea_0"]')!;
    const payload = ns().readPayload({ composer: inDialog, document, location: where(), text: "@mycellios" });
    expect(payload.message).toBe("");
    expect(payload.post.id).toBe(ID);
    expect(payload.earlier).toHaveLength(1);
  });

  it("reads a dialog without the page, and refuses a composer that answers nothing", () => {
    document.body.innerHTML = `<div role="dialog">${post({ handle: "alice", name: "Alice", id: ID, text: "Only in the dialog" })}${composer("@mycellios")}</div>`;
    const composerEl = document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!;
    expect(ns().readPayload({ composer: composerEl, document, location: where("/home"), text: "@mycellios hi" }).post.text).toBe("Only in the dialog");
    document.body.innerHTML = composer("@mycellios new post");
    expect(ns().readPayload({ composer: document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!, document, location: where("/home"), text: "@mycellios new post" })).toBeNull();
  });

  it("reads an article's text and derives the time from the id when no datetime is shown", () => {
    document.body.innerHTML = `<main>${post({ handle: "alice", name: "Alice", id: ID, text: "Read this", time: "" })}
      <div data-testid="twitter-article-title">The title</div><div data-testid="twitterArticleRichTextView"><p>Paragraph one.</p><p>Paragraph two.</p></div>${composer("@mycellios")}</main>`;
    const payload = ns().readPayload({ composer: document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!, document, location: where(), text: "@mycellios" });
    expect(payload.article).toContain("The title");
    expect(payload.article).toContain("Paragraph two.");
    expect(payload.post.time).toBe(ns().snowflakeTime(ID));
  });

  it("keeps within the caps: 25 posts, 25000 characters, a 2000-character message and 8 pictures", () => {
    const earlier = Array.from({ length: 40 }, (_, index) =>
      post({ handle: "alice", name: "A", id: String(1799000000000000000n + BigInt(index)), text: "x".repeat(2000), pictures: ["https://pbs.twimg.com/media/p1?name=small", "https://pbs.twimg.com/media/p2?name=small"] })).join("");
    document.body.innerHTML = `<main>${earlier}${post({ handle: "alice", name: "A", id: ID, text: "answered", pictures: ["https://pbs.twimg.com/media/p3?name=small"] })}${composer("")}</main>`;
    const payload = ns().readPayload({ composer: document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!, document, location: where(), text: `@mycellios ${"m".repeat(5000)}` });
    const all = [payload.post, ...payload.earlier, ...payload.following];
    expect(all.length).toBeLessThanOrEqual(25);
    expect(all.reduce((sum: number, item: { text: string }) => sum + item.text.length, 0)).toBeLessThanOrEqual(25_000);
    expect(payload.message.length).toBeLessThanOrEqual(2000);
    expect(all.reduce((sum: number, item: { media: string[] }) => sum + item.media.length, 0)).toBeLessThanOrEqual(8);
    // The posts nearest the answered one stay; the answered post is intact.
    expect(payload.post.text).toBe("answered");
    expect(payload.earlier.at(-1).id).toBe(String(1799000000000000039n));
    expect(() => parseBrowserXSend({ clientMessageId: "11111111-1111-4111-8111-111111111111", payload })).not.toThrow();
  });

  it("repeats nothing within five minutes of the same message, page and post", () => {
    let at = 1_000;
    const dedupe = ns().createDedupe(() => at);
    const key = ns().dedupeKey({ message: "hi", url: "https://x.com/a/status/1", post: { id: "1" } });
    expect(dedupe.repeated(key)).toBe(false);
    at += 4 * 60_000;
    expect(dedupe.repeated(key)).toBe(true);
    expect(dedupe.repeated(ns().dedupeKey({ message: "different", url: "https://x.com/a/status/1", post: { id: "1" } }))).toBe(false);
    at += 5 * 60_000 + 1;
    expect(dedupe.repeated(key)).toBe(false);
  });
});

describe("the content script", () => {
  let handles: Array<{ stop(): void }> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    delete (globalThis as Record<string, unknown>).__mycelliosXLive;
  });
  afterEach(() => {
    for (const handle of handles) handle.stop();
    handles = [];
    vi.useRealTimers();
  });

  function runtime(answer: unknown) {
    const api = {
      runtime: { id: "extension", sendMessage: vi.fn(async (message: { type: string }) => (message.type === "mycellios-x:status" ? answer : { queued: true })) },
      i18n: { getMessage: (key: string) => ({ xArmedTooltip: "armed tip", xBlockedSignedOut: "sign in", xBlockedNoAgent: "no mico", xBlockedServer: "offline" })[key] ?? "" },
    };
    return api;
  }
  async function start(answer: unknown, text = "@mycellios is this true?") {
    statusPage(text);
    const api = runtime(answer);
    const handle = ns().start({ document, location: where(), chrome: api, window: globalThis });
    handles.push(handle);
    await vi.advanceTimersByTimeAsync(0);
    return { api, handle, button: document.querySelector<HTMLElement>('[data-testid="tweetButton"]')! };
  }

  it("arms the reply button only with the mention and a ready answer", async () => {
    const { button, handle } = await start({ ready: true });
    expect(button.getAttribute("data-mycellios-x")).toBe("armed");
    expect(button.getAttribute("title")).toBe("armed tip");
    document.querySelector('[data-testid="tweetTextarea_0"]')!.textContent = "no mention here";
    handle.refresh();
    expect(button.hasAttribute("data-mycellios-x")).toBe(false);
    expect(button.hasAttribute("title")).toBe(false);
  });

  it("marks the button blocked with a hint and sends nothing", async () => {
    const { button, api } = await start({ ready: false, reason: "no-x-agent", hint: "Add the X Mico" });
    expect(button.getAttribute("data-mycellios-x")).toBe("blocked");
    expect(button.getAttribute("title")).toBe("no mico");
    button.click();
    expect(api.runtime.sendMessage.mock.calls.filter(([message]) => message.type === "mycellios-x:send")).toHaveLength(0);
  });

  it("polls every 30 seconds when ready and every 5 when not", async () => {
    const ready = await start({ ready: true });
    const count = (api: ReturnType<typeof runtime>) => api.runtime.sendMessage.mock.calls.filter(([m]) => m.type === "mycellios-x:status").length;
    expect(count(ready.api)).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(count(ready.api)).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(count(ready.api)).toBe(2);
    ready.handle.stop();
    const blocked = await start({ ready: false, reason: "signed-out", hint: "" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count(blocked.api)).toBe(2);
  });

  it("reads on the person's click without preventing it, then dedupes a repeat", async () => {
    const { button, api } = await start({ ready: true });
    const seen: boolean[] = [];
    document.addEventListener("click", (event) => seen.push(event.defaultPrevented));
    button.click();
    button.click();
    const sends = api.runtime.sendMessage.mock.calls.map(([message]) => message).filter((message) => message.type === "mycellios-x:send");
    expect(sends).toHaveLength(1);
    expect(seen).toEqual([false, false]);
    expect(sends[0]).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      payload: { message: "is this true?", post: { id: ID } },
    });
  });

  it("reads on Cmd+Enter in the composer and never prevents it", async () => {
    const { api } = await start({ ready: true });
    const box = document.querySelector<HTMLElement>('[data-testid="tweetTextarea_0"]')!;
    const event = new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true });
    box.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(api.runtime.sendMessage.mock.calls.filter(([m]) => m.type === "mycellios-x:send")).toHaveLength(1);
    const plain = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    box.dispatchEvent(plain);
    expect(api.runtime.sendMessage.mock.calls.filter(([m]) => m.type === "mycellios-x:send")).toHaveLength(1);
  });

  it("stops when its extension is gone and leaves no mark behind", async () => {
    const { api, button } = await start({ ready: true });
    expect(button.getAttribute("data-mycellios-x")).toBe("armed");
    (api.runtime as { id?: string }).id = undefined;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(button.hasAttribute("data-mycellios-x")).toBe(false);
    button.click();
    expect(api.runtime.sendMessage.mock.calls.filter(([m]) => m.type === "mycellios-x:send")).toHaveLength(0);
  });

  it("lets a second injection stand down while the first copy lives, and replaces a dead one", async () => {
    statusPage("@mycellios");
    const api = runtime({ ready: true });
    const first = ns().boot({ document, location: where(), chrome: api, window: globalThis });
    handles.push(first);
    expect(ns().boot({ document, location: where(), chrome: api, window: globalThis })).toBe(first);
    (api.runtime as { id?: string }).id = undefined;
    const fresh = runtime({ ready: true });
    const second = ns().boot({ document, location: where(), chrome: fresh, window: globalThis });
    handles.push(second);
    expect(second).not.toBe(first);
  });
});
