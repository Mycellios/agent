// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
let module: typeof import("./android-host");
const port = { postMessage: vi.fn(), onmessage: undefined as undefined | ((event: { data: string }) => void) };
beforeEach(async () => { vi.resetModules(); port.postMessage.mockClear(); port.onmessage=undefined; window.MycelliosNative=port; module=await import("./android-host"); });
afterEach(() => { delete window.MycelliosNative; });
it("returns only validated notification status without native credentials",async()=>{
 const pending=module.androidNotificationRequest("status",{accountId:"owner"});
 const {id,type}=JSON.parse(port.postMessage.mock.lastCall![0]);expect(type).toBe("notification-status");
 reply({type:"notification-result",id,text:JSON.stringify({supported:true,configured:true,registered:true,permission:"granted",epoch:12,token:"must-not-pass"})});
 await expect(pending).resolves.toEqual({supported:true,configured:true,registered:true,permission:"granted",epoch:12});
});
it("rejects malformed native notification status",async()=>{
 const pending=module.androidNotificationRequest("enable",{accountId:"owner"});
 const {id}=JSON.parse(port.postMessage.mock.lastCall![0]);
 reply({type:"notification-result",id,text:'{"permission":"anything"}'});
 await expect(pending).rejects.toThrow("invalid notification status");
});
function reply(data: unknown) { port.onmessage!({data:JSON.stringify(data)}); }
it("receives a shortcut without recording or sending before the owned composer is ready",()=>{
 module.installAndroidHost();reply({type:"dictate"});
 expect(module.takeAndroidShortcut()).toBe(true);expect(module.takeAndroidShortcut()).toBe(false);
 expect(port.postMessage.mock.calls.map(c=>JSON.parse(c[0]).type)).toEqual(["ready"]);
 module.androidChatReady(true);expect(JSON.parse(port.postMessage.mock.lastCall![0]).type).toBe("chat-ready");
});
it("delivers partial/final results only to the current capture and waits for native final on finish",()=>{
 const callbacks={transcript:vi.fn(),final:vi.fn(),error:vi.fn()};const capture=module.startAndroidDictation(callbacks);
 const request=JSON.parse(port.postMessage.mock.lastCall![0]);reply({type:"partial",id:request.id,text:"hello"});
 expect(callbacks.transcript).toHaveBeenCalledWith("hello");capture.finish();expect(callbacks.final).not.toHaveBeenCalled();
 reply({type:"final",id:request.id,text:"hello world"});expect(callbacks.final).toHaveBeenCalledOnce();
 reply({type:"final",id:request.id,text:"duplicate"});expect(callbacks.final).toHaveBeenCalledOnce();
});
it("drops late callbacks after cancellation and unrelated capture results",()=>{
 const callbacks={transcript:vi.fn(),final:vi.fn(),error:vi.fn()};const capture=module.startAndroidDictation(callbacks);
 const {id}=JSON.parse(port.postMessage.mock.lastCall![0]);reply({type:"final",id:"other",text:"wrong"});capture.cancel();reply({type:"final",id,text:"late"});
 expect(callbacks.final).not.toHaveBeenCalled();
});
it("ignores malformed or oversized messages",()=>{
 module.installAndroidHost();port.onmessage!({data:"not json"});port.onmessage!({data:" ".repeat(70000)});
 expect(module.takeAndroidShortcut()).toBe(false);
});
it("has no native capabilities in an ordinary browser",()=>{delete window.MycelliosNative;expect(module.isAndroidHost()).toBe(false);module.installAndroidHost();expect(port.postMessage).not.toHaveBeenCalled();});

it("waits for Android, recovers from silence, and sends only the confirmed utterance", async () => {
  const { Dictation } = await import("./dictation");
  const { setGeneralPreferences, GENERAL_PREFERENCES_KEY } = await import("./general-preferences");
  setGeneralPreferences({ dictationLanguage: "es" });
  const dictation = new Dictation();
  const onReady = vi.fn(), onFinal = vi.fn(), onSpeechStart = vi.fn();
  const request = () => JSON.parse(port.postMessage.mock.lastCall![0]);
  vi.useFakeTimers();
  try {
    await dictation.listen({ mode: "endpoint", onReady, onFinal, onSpeechStart });
    const first = request();
    expect(first.language).toBe("es-ES");
    expect(onReady).not.toHaveBeenCalled();
    reply({ type: "listening", id: first.id });
    expect(onReady).toHaveBeenCalledOnce();
    reply({ type: "silence", id: first.id });
    vi.advanceTimersByTime(1000);
    const next = request();
    expect(next.type).toBe("start");
    expect(next.id).not.toBe(first.id);
    reply({ type: "final", id: first.id, text: "ignorar" });
    reply({ type: "speech", id: next.id });
    expect(onSpeechStart).toHaveBeenCalledOnce();
    reply({ type: "partial", id: next.id, text: "qué tengo" });
    expect(onFinal).not.toHaveBeenCalled();
    reply({ type: "final", id: next.id, text: "qué tengo hoy" });
    expect(onFinal).toHaveBeenCalledExactlyOnceWith("qué tengo hoy");
  } finally { dictation.stop(); localStorage.removeItem(GENERAL_PREFERENCES_KEY); vi.useRealTimers(); }
});

it("never reopens Android capture after cancellation or repeated immediate failures", async () => {
  const { Dictation } = await import("./dictation");
  const dictation = new Dictation();
  const onFinal = vi.fn();
  vi.useFakeTimers();
  try {
    const silence = () => reply({ type: "silence", id: JSON.parse(port.postMessage.mock.lastCall![0]).id });
    await dictation.listen({ mode: "endpoint", onFinal });
    silence();
    dictation.stop();
    const count = port.postMessage.mock.calls.length;
    vi.advanceTimersByTime(2000);
    expect(port.postMessage).toHaveBeenCalledTimes(count);
    await dictation.listen({ mode: "endpoint", onFinal });
    for (const delay of [250, 900, 900, 1000]) { silence(); vi.advanceTimersByTime(delay); }
    expect(dictation.state.error).toBeTruthy();
    expect(onFinal).not.toHaveBeenCalled();
  } finally { dictation.stop(); vi.useRealTimers(); }
});

it("binds a local snapshot to the registered epoch and discards changed roster identities", async () => {
  const { createHash, webcrypto } = await import("node:crypto");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useNotificationIcons, pageNotificationIcon } = await import("./use-notification-icons");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgAAAA";
  const renderNotificationAvatar = vi.fn(async () => png);
  vi.doMock("./notification-avatar", () => ({ renderNotificationAvatar }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  const root = createRoot(document.createElement("div"));
  function Roster({ color }: { color: string }) {
    useNotificationIcons("owner", "space", [{ id: "mico", spaceId: "space", color } as import("@mycellios/contracts").Bot]);
    return null;
  }
  try {
    const color = "#123456::shape_1001";
    await act(async () => root.render(createElement(Roster, { color })));
    const request = () => JSON.parse(port.postMessage.mock.lastCall![0]);
    expect(request().type).toBe("notification-status");
    reply({ type: "notification-result", id: request().id, text: JSON.stringify({
      supported: true, configured: true, registered: true, permission: "granted", epoch: 7,
    }) });
    await vi.waitFor(() => expect(request().type).toBe("notification-avatar"));
    expect(request()).toMatchObject({ accountId: "owner", epoch: 7, spaceId: "space", botId: "mico", png,
      avatarVersion: createHash("sha256").update(color).digest("hex") });
    reply({ type: "notification-result", id: request().id, text: "{}" });
    expect(pageNotificationIcon("owner", "space", "mico", color)).toBe(png);
    expect(pageNotificationIcon("other", "space", "mico", color)).toBeUndefined();
    expect(pageNotificationIcon("owner", "space", "mico", "#112233")).toBeUndefined();
    await act(async () => root.render(createElement(Roster, { color: "data:image/png;base64,AAAA" })));
    expect(pageNotificationIcon("owner", "space", "mico")).toBeUndefined();
    expect(renderNotificationAvatar).toHaveBeenCalledExactlyOnceWith("mico", color);
  } finally {
    act(() => root.unmount());
    vi.doUnmock("./notification-avatar");
    vi.unstubAllGlobals();
  }
});

it("sends the avatar of every Mico in a large roster, with the top of the list last", async () => {
  const { webcrypto } = await import("node:crypto");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useNotificationIcons } = await import("./use-notification-icons");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgAAAA";
  vi.doMock("./notification-avatar", () => ({ renderNotificationAvatar: async () => png }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  const bots = Array.from({ length: 70 }, (_, index) => ({ id: `mico-${index}`, spaceId: "space", color: "#123456::shape_1001" }));
  const sent: string[] = [];
  port.postMessage.mockImplementation((raw: string) => {
    const message = JSON.parse(raw);
    if (message.type === "notification-avatar") sent.push(message.botId);
    queueMicrotask(() => reply({ type: "notification-result", id: message.id, text: message.type === "notification-status"
      ? JSON.stringify({ supported: true, configured: true, registered: true, permission: "granted", epoch: 7 }) : "{}" }));
  });
  const root = createRoot(document.createElement("div"));
  function Roster() {
    useNotificationIcons("owner", "space", bots as import("@mycellios/contracts").Bot[]);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Roster)));
    await vi.waitFor(() => expect(sent).toEqual(bots.map((bot) => bot.id).reverse()));
  } finally {
    act(() => root.unmount());
    port.postMessage.mockReset();
    vi.doUnmock("./notification-avatar");
    vi.unstubAllGlobals();
  }
});
