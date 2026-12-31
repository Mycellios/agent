// @vitest-environment jsdom
import type { Bot, Me } from "@mycellios/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@mycellios/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChatAttachmentProvider } from "../lib/chat-attachments";
import type { RpcClient } from "../lib/rpc";
import { DashboardChat } from "./DashboardChat";
import { FrozenWhileCovered, useCoverCount } from "./shell/frozen-while-covered";
import type { ChatHeaderModel } from "./shell/chat-header-model";
import type { Composer } from "./shell/composer";

const readAccount = vi.hoisted(() => vi.fn());
vi.mock("../lib/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/query")>()),
  spaceQueries: (user: string, space: string) => ({
    me: { queryOptions: () => ({ queryKey: ["me", user, space], queryFn: readAccount }) },
  }),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("../components/SideConversationView", () => ({ SideMessages: () => null }));
vi.mock("./ResizableSidePanel", () => ({
  ResizableSidePanel: ({ children }: { children: ReactNode }) => <aside>{children}</aside>,
}));
let composer: ComponentProps<typeof Composer>;
let picker: ComponentProps<typeof ChatHeaderModel>;
vi.mock("./shell/composer", () => ({
  Composer: (props: typeof composer) => {
    composer = props;
    return <textarea />;
  },
}));
vi.mock("./shell/chat-header-model", () => ({
  ChatHeaderModel: (props: typeof picker) => {
    picker = props;
    return <span data-model={props.bot.id} />;
  },
}));

/** Settings covers the page as in the Shell, which stops passing it new props. */
function Screen({
  settings,
  ...props
}: ComponentProps<typeof DashboardChat> & { settings: boolean }) {
  const visits = useCoverCount(settings);
  return (
    <FrozenWhileCovered covered={settings}>
      <DashboardChat {...props} settingsVisits={visits} />
    </FrozenWhileCovered>
  );
}

const me = { userId: "owner", spaceId: "personal", needsModel: true } as Me;
const bot = { id: "second", name: "Ada", spaceId: me.spaceId } as Bot;
function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const cache = new QueryClient();
  const open = vi.fn();
  const upload = vi.fn();
  const client = {
    development: { list: async () => [], open },
    artifacts: { create: upload },
  } as unknown as RpcClient;
  const props: ComponentProps<typeof DashboardChat> = {
    owner: me.userId,
    spaceId: me.spaceId,
    scope: "personal",
    bootstrapMe: me,
    bots: [{ ...bot, id: "first" }, bot],
    target: { botId: bot.id, fresh: true },
    client,
    bindChat: () => client,
    open: true,
    onSelect: vi.fn(),
    onClose: vi.fn(),
    onActivity: vi.fn(),
    onSent: vi.fn(),
    onSaveModel: vi.fn(),
    onSettings: vi.fn(),
  };
  function render(change: Partial<typeof props> = {}, settings = false) {
    act(() =>
      root.render(
        <QueryClientProvider client={cache}>
          <ChatAttachmentProvider>
            <Screen {...props} {...change} settings={settings} />
          </ChatAttachmentProvider>
        </QueryClientProvider>,
      ),
    );
  }
  afterCleanup = () => {
    act(() => root.unmount());
    cache.clear();
  };
  return { host, render, props, open, upload };
}
let afterCleanup: () => void;
afterEach(() => {
  afterCleanup();
  vi.unstubAllGlobals();
  readAccount.mockReset();
  localStorage.clear();
});

it("blocks even a direct send before upload or creation, then waits for manual send after Settings", async () => {
  readAccount.mockResolvedValue(me);
  const { host, render, props, open, upload } = setup();
  render();
  expect(picker.bot.id).toBe("second");
  expect(composer.sendBlocked).toBe(true);
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Choose a model");
  host.querySelector("textarea")!.value = "Draft";
  act(() => {
    composer.onAttachmentPick([new File(["data"], "draft.txt", { type: "text/plain" })]);
  });
  expect(composer.pendingAttachments).toHaveLength(1);
  expect(await composer.onSend("Draft", [], "nonce")).toBe(false);
  act(() => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  expect(props.onSettings).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce());
  render({}, true);
  readAccount.mockResolvedValue({ ...me, needsModel: false });
  render();
  await vi.waitFor(() => expect(composer.sendBlocked).toBe(false));
  expect(host.querySelector("textarea")!.value).toBe("Draft");
  expect(composer.pendingAttachments).toHaveLength(1);
  expect(upload).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("ignores an account read started before connecting a model, even if it finishes last", async () => {
  let finishOldRead!: (account: Me) => void;
  const oldRead = new Promise<Me>((resolve) => {
    finishOldRead = resolve;
  });
  readAccount.mockReturnValueOnce(oldRead).mockResolvedValue({ ...me, needsModel: false });
  const { render, open } = setup();
  render();
  expect(readAccount).toHaveBeenCalledOnce();
  expect(composer.sendBlocked).toBe(true);
  render({}, true);
  render();
  await vi.waitFor(() => expect(composer.sendBlocked).toBe(false));
  await act(async () => {
    finishOldRead(me);
    await oldRead;
  });
  expect(readAccount).toHaveBeenCalledTimes(2);
  expect(picker.me?.needsModel).toBe(false);
  expect(composer.sendBlocked).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it("uses the chosen Mico's override or native engine and saves against its id", async () => {
  readAccount.mockResolvedValue(me);
  const { render, props } = setup();
  const patch = { modelProvider: "openai", modelId: "custom", thinkingLevel: null } as Parameters<
    typeof picker.onSave
  >[0];
  render({ bots: [props.bots[0]!, { ...bot, ...patch }] });
  expect(composer.sendBlocked).toBe(false);
  await picker.onSave(patch);
  expect(props.onSaveModel).toHaveBeenCalledWith("second", patch);
  render({ bots: [{ ...bot, agentEngine: "codex" }] });
  expect(composer.sendBlocked).toBe(false);
  render({ target: { botId: "first", fresh: true } });
  expect(composer.sendBlocked).toBe(true);
});

it("rechecks a late refusal, keeps the localized recovery and never replays the request", async () => {
  const ready = { ...me, needsModel: false };
  readAccount.mockResolvedValue(ready);
  const { host, render, open } = setup();
  render({ bootstrapMe: ready });
  await vi.waitFor(() => expect(picker.me).toMatchObject({ needsModel: false }));
  expect(composer.sendBlocked).toBe(false);
  readAccount.mockResolvedValue(me);
  open.mockRejectedValue(new Error(MODEL_REQUIRED_SEND_ERROR));
  await act(async () => {
    expect(await composer.onSend("Draft", [], "nonce")).toBe(false);
  });
  await vi.waitFor(() => expect(picker.me).toMatchObject({ needsModel: true }));
  expect(composer.sendError).toBeNull();
  expect(composer.sendBlocked).toBe(true);
  expect(host.textContent).toContain("Choose a model");
  expect(open).toHaveBeenCalledOnce();
});

it("never uses another owner's account", () => {
  readAccount.mockResolvedValue(me);
  const { host, render } = setup();
  render({ bootstrapMe: { ...me, userId: "other", needsModel: false } });
  expect(host.querySelector("[data-model]")).toBeNull();
  expect(composer.sendBlocked).toBe(true);
});
