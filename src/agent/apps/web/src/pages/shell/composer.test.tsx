// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { AgentSkillCatalogEntry, Bot, ThreadMessage } from "@mycellios/contracts";
import type { ComposerMention } from "@mycellios/core";
import { MODEL_REQUIRED_SEND_ERROR } from "@mycellios/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./queue-panel", () => ({ QueuePanel: () => null }));

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

import { flushComposerDrafts } from "../../lib/composer-draft";
import { dictation } from "../../lib/dictation";
/** Typing persists in a short batch; read storage after it lands. */
function storedDraft(key: string) { flushComposerDrafts(); return localStorage.getItem(key); }
import { setGeneralPreferences } from "../../lib/general-preferences";
import { spaceQueries } from "../../lib/query";
import type { RpcClient } from "../../lib/rpc";
import { SpaceRpcProvider } from "../../lib/space-rpc";
import { Composer } from "./composer";
import { ChatHeaderModel } from "./chat-header-model";
import { ReviewWorkspaceProvider, useReviewWorkspace } from "../../lib/review-workspace";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let composerProps: ComponentProps<typeof Composer>;
let composerRpc: RpcClient | undefined;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  document.elementFromPoint ??= () => null;
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  composerRpc = undefined;
  localStorage.clear();
});

const bob: ComposerMention = { kind: "bot", id: "bot-2", name: "Bob" };
const summarize: AgentSkillCatalogEntry = {
  id: "skill-1",
  name: "summarize",
  description: "Summarize a document",
  source: "user",
  readOnly: false,
};

function renderComposer(
  onSend: ComponentProps<typeof Composer>["onSend"],
  overrides: Partial<ComponentProps<typeof Composer>> = {},
  client?: RpcClient,
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Reduced motion skips the chip-row resize animation, which jsdom cannot run.
  window.matchMedia ??= () =>
    ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  composerRpc = client;
  composerProps = {
    artifactTarget: { botId: "bot-1" },
    activeName: "Ada",
    running: false,
    pendingAttachments: [],
    attachmentNotice: null,
    sendError: null,
    onOpenModels: () => {},
    onOpenConnections: () => {},
    runError: null,
    runErrorId: null,
    onRunErrorPresented: () => {},
    onDismissError: () => {},
    sending: false,
    fileInputRef: createRef(),
    onAttachmentPick: () => true,
    onRemoveAttachment: () => {},
    onSend,
    onStop: async () => {},
    draftKey: "bot:bot-1",
    enterToSend: true,
    mentionTargets: [bob],
    agentSkills: [summarize],
    ...overrides,
  };
  rerenderComposer({});
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("composer textarea not found");
  return textarea;
}

function rerenderComposer(overrides: Partial<ComponentProps<typeof Composer>>) {
  composerProps = { ...composerProps, ...overrides };
  const composer = <Composer {...composerProps} />;
  act(() => root?.render(composerRpc
    ? <SpaceRpcProvider spaceId="space" client={composerRpc}>{composer}</SpaceRpcProvider>
    : composer));
}

async function openAddMenu() {
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Add to message"]')!.click());
}

async function chooseDelivery(label: string) {
  await openAddMenu();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
}

async function askFromAddMenu() {
  await openAddMenu();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "Ask aside");
  await act(async () => item!.click());
}

it("adds review comments and local files once to an editable draft without sending", () => {
  const send = vi.fn(async () => true);
  const attach = vi.fn(() => true);
  renderComposer(send, { onAttachmentPick: attach });
  let review: ReturnType<typeof useReviewWorkspace>;
  function Probe() { review = useReviewWorkspace(); return null; }
  function View() { return <ReviewWorkspaceProvider scope="bot-1"><Probe/><Composer {...composerProps}/></ReviewWorkspaceProvider>; }
  act(() => root!.render(<View/>));
  const file = new File(["PDF reference"], "reference.pdf", {type:"application/pdf"});
  act(() => review!.comment("Shorten this heading", file));
  expect(container!.querySelector("textarea")?.value).toBe("Shorten this heading");
  expect(attach).toHaveBeenCalledTimes(1);
  expect(attach).toHaveBeenCalledWith([file]);
  expect(review!.draft).toBeNull();
  act(() => review!.show());
  expect(container!.querySelector("textarea")?.value).toBe("Shorten this heading");
  act(() => review!.comment("Make the button clearer"));
  expect(container!.querySelector("textarea")?.value).toBe("Shorten this heading\n\nMake the button clearer");
  expect(send).not.toHaveBeenCalled();
});

it("keeps a refused preview attachment retryable without sending or duplicating the annotation", () => {
  const send=vi.fn(async()=>true),attach=vi.fn(()=>false);
  renderComposer(send,{onAttachmentPick:attach});
  let review:ReturnType<typeof useReviewWorkspace>;
  function Probe(){review=useReviewWorkspace();return null;}
  act(()=>root!.render(<ReviewWorkspaceProvider scope="bot-1"><Probe/><Composer {...composerProps}/></ReviewWorkspaceProvider>));
  const capture=new File(["capture"],"selected-element.png",{type:"image/png"});
  act(()=>{review!.comment("Move the selected button",capture);});
  expect(review!.outcome?.accepted).toBe(false);
  expect(container!.querySelector("textarea")?.value).toBe("");
  attach.mockReturnValue(true);
  act(()=>{review!.comment("Move the selected button",capture);});
  expect(container!.querySelector("textarea")?.value).toBe("Move the selected button");
  expect(attach).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it("retries the failed run without sending or clearing the draft", () => {
  const retry = vi.fn();
  const send = vi.fn(async () => true);
  renderComposer(send, {
    runError: "Required context exceeds the model context budget",
    runErrorId: "original-run", onRetryError: retry,
  });
  const button = container!.querySelector<HTMLButtonElement>('[data-testid="composer-error-retry"]')!;
  expect(button.textContent).toBe("Retry");
  act(() => button.click());
  expect(retry).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  rerenderComposer({ retrying: true });
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe("Retrying…");
  act(() => button.click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it("keeps the header and recovery model in sync with the current account settings", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const queries = spaceQueries(null, null);
  const me = {
    userId: "user-1",
    spaceId: "space-1",
    needsModel: true,
    defaultProvider: "openai-compatible",
    defaultModel: "internal-reserve",
  } as NonNullable<ComponentProps<typeof ChatHeaderModel>["me"]>;
  client.setQueryData(queries.me.queryKey(), me);
  client.setQueryData(queries.models.credentials.queryKey(), []);
  client.setQueryData(queries.models.list.queryKey(), []);
  const pickerProps = {
    bot: { modelProvider: null, modelId: null, thinkingLevel: null } as Bot,
    me,
    onSave: vi.fn(async () => {}),
    onConnections: () => {},
  };
  renderComposer(async () => true, {
    runError: "Connect a model in Settings before running bots.",
    runErrorModelAction: (
      <QueryClientProvider client={client}>
        <ChatHeaderModel {...pickerProps} />
        <ChatHeaderModel {...pickerProps} recovery />
      </QueryClientProvider>
    ),
  });
  const header = container!.querySelector<HTMLButtonElement>('[aria-label="Model"]')!;
  expect(header.textContent).toBe("Choose a model");

  await act(async () => {
    client.setQueryData(queries.me.queryKey(), { ...me, needsModel: false, defaultModel: "saved-model" });
  });
  await vi.waitFor(() => expect(header.textContent).toBe("saved-model"));
  const recovery = container!.querySelector<HTMLButtonElement>('[aria-label="Change model"]')!;
  await act(async () => recovery.click());
  expect(document.querySelector('[data-slot="popover-content"] [data-slot="select-trigger"]')?.textContent)
    .toBe("saved-model");
  expect(pickerProps.onSave).not.toHaveBeenCalled();
});

it.each([false, true])("enables only the chosen catalog model, using it only when requested (%s)", async (useModel) => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const queries = spaceQueries(null, null);
  const me = { userId: "user-1", spaceId: "space-1", needsModel: true } as NonNullable<ComponentProps<typeof ChatHeaderModel>["me"]>;
  const credential = {
    id: "omni", provider: "openai-compatible", label: "OpenAI-compatible",
    baseUrl: "https://omniroute.example/v1", modelId: "existing-model",
    enabledModelIds: ["existing-model"], hasKey: true, isDefault: false,
  };
  client.setQueryData(queries.me.queryKey(), me);
  client.setQueryData(queries.models.credentials.queryKey(), [credential]);
  client.setQueryData(queries.models.list.queryKey(), []);
  const probe = vi.fn(async () => ({ models: ["existing-model", "new-model", "another-model"] }));
  const connect = vi.fn(async () => ({ ...credential, enabledModelIds: ["existing-model", "new-model"] }));
  const rpc = { models: { probeOpenAiCompatible: probe, connect, credentials: async () => [credential] } } as unknown as RpcClient;
  const onSave = vi.fn(async () => {});
  renderComposer(async () => true, {
    runError: "Connect a model in Settings before running bots.",
    runErrorModelAction: (
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={null} client={rpc}>
          <ChatHeaderModel bot={{ modelProvider: null, modelId: null, thinkingLevel: null } as Bot}
            me={me} onSave={onSave} onConnections={() => {}} />
        </SpaceRpcProvider>
      </QueryClientProvider>
    ),
  });
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === label || node.getAttribute("aria-label") === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  await click("Model");
  expect(probe).not.toHaveBeenCalled();
  await click("OmniRoute");
  await click("Explore catalog");
  await vi.waitFor(() => expect(document.body.textContent).toContain("new-model"));
  await click("new-model");
  await click(useModel ? "Enable and use" : "Enable");
  expect(connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    credentialId: "omni", modelId: "existing-model", enabledModelIds: ["existing-model", "new-model"], makeDefault: false,
  }), { context: { spaceId: "space-1" } });
  if (useModel) {
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ agentEngine: "pi", modelProvider: "openai-compatible", modelId: "new-model", thinkingLevel: null });
  } else {
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector('[role="option"][aria-label="new-model (OmniRoute)"]')).not.toBeNull();
  }
});

it("keeps the draft and hides model changes and replay for an uncertain Desktop run", () => {
  const send = vi.fn(async () => true);
  const retry = vi.fn();
  const textarea = renderComposer(send, {
    runError: "Desktop execution interrupted; check existing results before retrying",
    runErrorId: "original-run",
    onRetryError: retry,
    runErrorModelAction: <button type="button">Change model</button>,
  });
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(textarea, "Unsent follow-up");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container!.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
  expect(container!.querySelector('[data-testid="composer-error"]')?.textContent).not.toContain("Change model");
  expect(textarea.value).toBe("Unsent follow-up");
  expect(send).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

it("prepares an editable continuation for unfinished work without replaying the run or sending", () => {
  const onSend = vi.fn(async () => true);
  const onRetryError = vi.fn();
  const textarea = renderComposer(onSend, {
    runError: "WORK_INCOMPLETE: No progress after a change of approach. Pending: Check the routine",
    runErrorId: "failed-run",
    runErrorModelAction: <button type="button">Change model</button>,
    onRetryError,
  });
  const notice = container!.querySelector('[data-testid="composer-error"]')!;
  const draftContinuation = notice.querySelector<HTMLButtonElement>('[data-testid="composer-error-draft-continuation"]')!;

  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.getAttribute("data-tone")).toBe("neutral");
  expect(notice.textContent).toContain("The Mico stopped before it finished the task.");
  expect(notice.textContent).not.toContain("Change model");
  expect(notice.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
  expect(notice.querySelector('[data-testid="composer-error-action"]')).toBeNull();
  expect(notice.querySelector("details")?.open).toBe(false);

  act(() => draftContinuation.click());

  expect(textarea.value).toBe("Continue with the unfinished work. Check the previous results before repeating any actions.");
  expect(notice.querySelector('[data-testid="composer-error-draft-continuation"]')).toBeNull();
  expect(onRetryError).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();
});

it("never replaces a draft the person is writing with the continuation", () => {
  const textarea = renderComposer(async () => true, {
    runError: "WORK_INCOMPLETE: Automatic continuation budget reached.",
    runErrorId: "failed-run",
  });
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(textarea, "My own follow-up");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container!.querySelector('[data-testid="composer-error-draft-continuation"]')).toBeNull();
  expect(textarea.value).toBe("My own follow-up");
});

it("keeps the model change and replay for a quota error, where another model is the fix", () => {
  renderComposer(async () => true, {
    runError: '429: {"error":{"code":"insufficient_quota","message":"You exceeded your current quota."}}',
    runErrorId: "failed-run",
    runErrorModelAction: <button type="button">Change model</button>,
    onRetryError: vi.fn(),
  });
  const notice = container!.querySelector('[data-testid="composer-error"]')!;
  expect(notice.getAttribute("role")).toBe("alert");
  expect(notice.getAttribute("data-tone")).toBeNull();
  expect(notice.textContent).toContain("Change model");
  expect(notice.querySelector('[data-testid="composer-error-retry"]')).not.toBeNull();
  expect(notice.querySelector('[data-testid="composer-error-draft-continuation"]')).toBeNull();
});

it("shows a saved routine blocker once without suggesting a model change or replay", () => {
  const reason = "No encontré las dos fuentes solicitadas. Sin esos datos, no pude preparar el informe.";
  renderComposer(async () => true, {
    runError: reason,
    runErrorId: "failed-routine",
    runErrorFromRoutine: true,
    runErrorModelAction: <button type="button">Change model</button>,
    onRetryError: vi.fn(),
  });
  const notice = container!.querySelector('[data-testid="composer-error"]')!;
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.getAttribute("data-tone")).toBe("neutral");
  expect(notice.textContent).toContain("Routine incomplete");
  expect(notice.textContent?.split(reason)).toHaveLength(2);
  expect(notice.textContent).not.toContain("Change model");
  expect(notice.querySelector("details, [data-testid=composer-error-retry]")).toBeNull();
});

it("explains a dropped connection in the routine's notice and reconnects from one button", () => {
  const onOpenIntegrations = vi.fn();
  renderComposer(async () => true, {
    runError: "Google Calendar needs to be connected again. Open Integrations and reconnect it.",
    runErrorId: "failed-routine-connection",
    runErrorFromRoutine: true,
    onOpenIntegrations,
  });
  const notice = container!.querySelector('[data-testid="composer-error"]')!;
  expect(notice.getAttribute("data-tone")).toBe("neutral");
  expect(notice.textContent).toContain("Routine incomplete");
  expect(notice.textContent).toContain("Google Calendar needs to be connected again.");
  expect(notice.textContent).not.toMatch(/composio|netbird|ssh/i);
  const action = notice.querySelector<HTMLButtonElement>('[data-testid="composer-error-action"]')!;
  expect(action.textContent).toBe("Reconnect Google Calendar");
  act(() => action.click());
  expect(onOpenIntegrations).toHaveBeenCalledTimes(1);
});

it("shows a readable run error with raw details, while preserving send errors", () => {
  const runError = '429: {"message":"Too many requests","metadata":{"provider":"OpenRouter"}}';
  renderComposer(async () => true, { runError, runErrorId: "failed-run" });
  const error = container?.querySelector('[data-testid="composer-error"]');
  expect(error?.textContent).toContain(
    "Your OpenRouter is rate limiting requests. Try again shortly.",
  );
  const details = error?.querySelector("details");
  expect(details?.open).toBe(false);
  expect(details?.querySelector("summary")?.textContent).toBe("Details");
  act(() => details?.querySelector("summary")?.click());
  expect(details?.open).toBe(true);
  expect(details?.querySelector("pre")?.textContent).toBe(runError);

  rerenderComposer({ sendError: "Could not send the message." });
  expect(error?.textContent).toBe("Could not send the message.");
  expect(error?.querySelector("details")).toBeNull();
});

it("offers one workspace action when cloud workspaces are unavailable", () => {
  const computer = vi.fn(); const model = vi.fn();
  renderComposer(async () => true, {
    runError: "Computers unavailable. Set SANDBOX_PROVIDER=docker with SANDBOX_SUPERVISOR_TOKEN",
    runErrorId: "no-computer-service",
    onOpenComputerSettings: computer,
    onOpenModels: model,
    onRetryError: vi.fn(),
  });
  const alert = container!.querySelector('[data-testid="composer-error"]')!;
  expect(alert.textContent).toContain("Cloud workspaces are not available here yet.");
  expect(alert.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
  expect(alert.querySelector("details")?.open).toBe(false);
  act(() => alert.querySelector<HTMLButtonElement>('[data-testid="composer-error-action"]')!.click());
  expect(computer).toHaveBeenCalledTimes(1);
  expect(model).not.toHaveBeenCalled();
});

it.each([
  ['402: {"message":"You have no credits remaining."}', "Choose a model", "models"],
  [
    '403: {"type":"FreeTierError","message":"This free tier can only be used from within its own app."}',
    "Choose a model",
    "models",
  ],
  ['404: {"message":"Model example-model does not exist"}', "Choose a model", "models"],
  ['401: {"message":"Invalid API key"}', "Replace key", "connections"],
  ["Connect a model in Settings before running bots.", "Connect a model", "connections"],
  ["Request timed out.", null, null],
  ['429: {"message":"Too many requests"}', null, null],
] as const)("offers the one action that fixes %s", (runError, label, opens) => {
  const onOpenModels = vi.fn();
  const onOpenConnections = vi.fn();
  renderComposer(async () => true, {
    runError,
    runErrorId: "failed-run",
    onOpenModels,
    onOpenConnections,
  });
  const actions = container?.querySelectorAll<HTMLButtonElement>(
    '[data-testid="composer-error-action"]',
  );
  expect(actions?.length).toBe(label ? 1 : 0);
  if (!label) return;
  expect(actions?.[0]?.textContent).toBe(label);
  act(() => actions?.[0]?.click());
  expect(onOpenModels).toHaveBeenCalledTimes(opens === "models" ? 1 : 0);
  expect(onOpenConnections).toHaveBeenCalledTimes(opens === "connections" ? 1 : 0);

  rerenderComposer({ sendError: "Could not send the message." });
  expect(container?.querySelector('[data-testid="composer-error-action"]')).toBeNull();
});

it("offers the chat model picker without duplicate connection advice or details", () => {
  renderComposer(async () => true, {
    runError: "Connect a model in Settings before running bots.",
    runErrorId: "failed-run",
    runErrorModelAction: <button type="button">Change model</button>,
  });
  const alert = container?.querySelector('[data-testid="composer-error"]');
  expect(alert?.textContent).toContain("No model was available for this Mico.");
  expect(alert?.textContent).toContain("Change model");
  expect(alert?.querySelector('[data-testid="composer-error-action"]')).toBeNull();
  expect(alert?.querySelector("details")).toBeNull();
});

it.each([MODEL_REQUIRED_SEND_ERROR, `  ${MODEL_REQUIRED_SEND_ERROR}  `])(
  "links the missing-model send error to model settings: %s",
  (sendError) => {
    const onOpenModels = vi.fn();
    renderComposer(async () => true, { sendError, onOpenModels });
    const link = container?.querySelector<HTMLButtonElement>(
      '[data-testid="composer-error-open-models"]',
    );
    expect(link?.textContent).toBe(sendError);
    act(() => link?.click());
    expect(onOpenModels).toHaveBeenCalledOnce();

    rerenderComposer({ sendError: "Could not send the message." });
    expect(container?.querySelector('[data-testid="composer-error-open-models"]')).toBeNull();
  },
);

function pickAttachment() {
  const input = container?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("attachment input not found");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["notes"], "notes.txt", { type: "text/plain" })],
  });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
}

function type(textarea: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(textarea: HTMLTextAreaElement) {
  act(() => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("Composer", () => {
  it("keeps drafts editable during free setup and never auto-sends on recovery", () => {
    const send = vi.fn().mockResolvedValue(true);
    const field = renderComposer(send, { sendBlocked: true });
    expect(field.disabled).toBe(false);
    type(field, "My first draft");
    pressEnter(field);
    rerenderComposer({ sendBlocked: false });
    expect(field.value).toBe("My first draft");
    expect(send).not.toHaveBeenCalled();
  });

  const promptRequest = { id: "run-1", runId: "run-1", botId: "bot-1" };

  async function waitForSuggestion(field: HTMLTextAreaElement, text: string) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    expect(field.placeholder).toBe(text);
  }

  it("accepts a suggested message into the editable draft with Tab and leaves sending explicit", async () => {
    const send = vi.fn(async (_text: string) => true);
    const text = "Run the remaining checks and tell me what passed.";
    const suggestNextPrompt = vi.fn(async () => ({ text }));
    const rpc = { threads: { suggestNextPrompt } } as unknown as RpcClient;
    const field = renderComposer(send, { nextPromptRequest: promptRequest }, rpc);
    await waitForSuggestion(field, text);
    expect(field.value).toBe("");

    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => field.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(true);
    expect(field.value).toBe(text);
    expect(send).not.toHaveBeenCalled();
    expect(suggestNextPrompt).toHaveBeenCalledOnce();

    type(field, "Run the composer tests first.");
    await act(async () => pressEnter(field));
    expect(send.mock.calls[0]?.[0]).toBe("Run the composer tests first.");
  });

  it("still offers the suggestion while files are attached", async () => {
    const text = "Summarize the attached file.";
    const rpc = { threads: { suggestNextPrompt: vi.fn(async () => ({ text })) } } as unknown as RpcClient;
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    const field = renderComposer(vi.fn(), {
      nextPromptRequest: promptRequest,
      pendingAttachments: [{ id: "notes", threadKey: "bot:bot-1", file, previewUrl: "" }],
    }, rpc);
    await waitForSuggestion(field, text);
  });

  it("dismisses the current suggestion with Escape and preserves Tab navigation and typed drafts", async () => {
    const suggestNextPrompt = vi.fn().mockResolvedValueOnce({ text: "Check the result." })
      .mockResolvedValueOnce({ text: "Review the implementation." });
    const rpc = { threads: { suggestNextPrompt } } as unknown as RpcClient;
    const field = renderComposer(vi.fn(), { nextPromptRequest: promptRequest }, rpc);
    await waitForSuggestion(field, "Check the result.");
    function key(key: string) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => field.dispatchEvent(event));
      return event.defaultPrevented;
    }
    expect(key("Escape")).toBe(true);
    expect(field.placeholder).toBe("Message Ada");
    expect(key("Tab")).toBe(false);
    rerenderComposer({ nextPromptRequest: { ...promptRequest, id: "run-2", runId: "run-2" } });
    await waitForSuggestion(field, "Review the implementation.");
    rerenderComposer({ nextPromptRequest: null });
    expect(field.placeholder).toBe("Message Ada");
    type(field, "My own follow-up");
    expect(key("Tab")).toBe(false);
    expect(field.value).toBe("My own follow-up");
  });

  it("uses a side conversation's placeholder and hides main-chat actions in a draft tab", () => {
    const textarea = renderComposer(vi.fn(), { placeholder: "Message Ada in this conversation" });
    expect(textarea.placeholder).toBe("Message Ada in this conversation");
    expect(textarea.getAttribute("aria-label")).toBe("Message Ada in this conversation");
    expect(container!.querySelector('[data-testid="composer-context-options"]')).toBeNull();
    rerenderComposer({ newConversation: true, placeholder: "Start a new conversation with Ada", draftKey: "bot:bot-1:new-conversation" });
    expect(container!.querySelector("textarea")!.placeholder).toBe("Start a new conversation with Ada");
    // Reset context belongs to the main chat only.
    expect(container!.querySelector('[data-testid="composer-context-options"]')).toBeNull();
  });

  it("offers the Mico's conversations as mentions and keeps the chosen one", () => {
    const plan: ComposerMention = { kind: "thread", id: "thread-1", name: "Plan", botId: "bot-1", subtitle: "Conversation" };
    const textarea = renderComposer(vi.fn(), { mentionTargets: [bob, plan] });
    type(textarea, "@Pl");
    expect(container?.querySelector('[data-testid="mention-picker"]')?.textContent).toContain("Plan");
    pressEnter(textarea);
    expect(container?.querySelector('[data-testid="mention-chip"]')?.textContent).toBe("Plan");
  });

  it("requests more mention targets only when a mention starts", () => {
    const onMentionOpen = vi.fn();
    const textarea = renderComposer(vi.fn(), { onMentionOpen });
    type(textarea, "ordinary draft");
    expect(onMentionOpen).not.toHaveBeenCalled();
    type(textarea, "ordinary draft @");
    type(textarea, "ordinary draft @check");
    expect(onMentionOpen).toHaveBeenCalledTimes(1);
    type(textarea, "ordinary draft");
    type(textarea, "ordinary draft @");
    expect(onMentionOpen).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "keeps the keyboard mention selection when targets refresh (reorder: %s)",
    (reorder) => {
      const alice: ComposerMention = { kind: "bot", id: "bot-3", name: "Alice" };
      const textarea = renderComposer(vi.fn(), { mentionTargets: [alice, bob] });
      type(textarea, "@");
      act(() => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      expect(container?.querySelector('[aria-selected="true"]')?.textContent).toContain("Bob");

      rerenderComposer({
        mentionTargets: reorder ? [{ ...bob }, { ...alice }] : [{ ...alice }, { ...bob }],
      });
      pressEnter(textarea);

      expect(container?.querySelector('[data-testid="mention-chip"]')?.textContent).toBe("Bob");
      expect(container?.querySelector('[data-testid="mention-picker"]')).toBeNull();
    },
  );

  it("falls back to the first mention when the highlighted target disappears", () => {
    const alice: ComposerMention = { kind: "bot", id: "bot-3", name: "Alice" };
    const textarea = renderComposer(vi.fn(), { mentionTargets: [alice, bob] });
    type(textarea, "@");
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });

    rerenderComposer({ mentionTargets: [alice] });
    pressEnter(textarea);

    expect(container?.querySelector('[data-testid="mention-chip"]')?.textContent).toBe("Alice");
  });

  it("keeps an idle Send disabled when voice conversations are unavailable", () => {
    renderComposer(vi.fn());
    const send = container?.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    expect(send?.disabled).toBe(true);
    expect(send?.className).toContain("disabled:bg-primary-disabled");
    expect(send?.className).toContain("disabled:text-foreground/30");
  });

  it("clears the draft once the message is sent", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("hello", [], expect.any(String));
    expect(textarea.value).toBe("");
  });

  it("keeps the draft cleared when the send callback rejects", async () => {
    const onSend = vi
      .fn()
      .mockRejectedValueOnce(new Error("unknown outcome"))
      .mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(textarea.value).toBe("");
    expect(container?.querySelector("[data-testid='mention-chip']")).toBeNull();
    type(textarea, "another message");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it("restores the draft and its mentions when the send fails", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const textarea = renderComposer(onSend);
    const mentionChips = () =>
      [...(container?.querySelectorAll("[data-testid='mention-chip']") ?? [])].map(
        (chip) => chip.textContent,
      );
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "hello");
    pressEnter(textarea);
    expect(onSend).toHaveBeenCalledWith("@Bob hello", [bob], expect.any(String));
    expect(textarea.value).toBe("");
    expect(mentionChips()).toEqual([]);
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello");
    expect(mentionChips()).toEqual(["Bob"]);
  });

  it("restores the precise group after a failed send, blocking unavailable or ambiguous destinations", async () => {
    const draftKey = "bot:group-destination";
    const group: ComposerMention = { kind: "group", id: "team-b", name: "Team" };
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const props = { draftKey, mentionTargets: [group] };
    const textarea = renderComposer(send, props);
    type(textarea, "@Te");
    pressEnter(textarea);
    type(textarea, "private message");
    pressEnter(textarea);
    await act(async () => {});
    expect(send).toHaveBeenLastCalledWith("@Team private message", [group], expect.any(String));
    act(() => root?.unmount());
    container?.remove();

    // The dashboard cannot resolve groups. A different group with the same name is not a match.
    const restored = renderComposer(send, { draftKey, mentionTargets: undefined });
    expect(restored.value).toBe("private message");
    expect(container?.querySelector('[data-testid="mention-chip"] [dir="auto"]')?.textContent).toBe(
      "Team",
    );
    expect(container?.querySelector('[role="alert"]')?.textContent).toMatch(/mention/);
    pressEnter(restored);
    rerenderComposer({ mentionTargets: [{ ...group, id: "team-c" }] });
    pressEnter(restored);
    await act(async () => {});
    expect(send).toHaveBeenCalledOnce();
    rerenderComposer(props);
    pressEnter(restored);
    await act(async () => {});
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("@Team private message", [group], expect.any(String));
    act(() => root?.unmount());
    container?.remove();
    expect(renderComposer(send, props).value).toBe("");
    expect(container?.querySelector('[data-testid="mention-chip"]')).toBeNull();
  });

  it("keeps a pending attachment addressed to its group when the next text changes", async () => {
    const group: ComposerMention = { kind: "group", id: "team-b", name: "Team" };
    let finish = (_sent: boolean) => {};
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(true);
    const textarea = renderComposer(send, {
      mentionTargets: [group],
      pendingAttachments: [
        { id: "file", file: new File(["private"], "team.txt"), threadKey: "bot:bot-1" },
      ],
    });
    type(textarea, "@Te");
    pressEnter(textarea);
    type(textarea, "one");
    pressEnter(textarea);
    type(textarea, "two");
    await act(async () => finish(false));
    expect(textarea.value).toBe("two");
    expect(container?.querySelector('[data-testid="mention-chip"] [dir="auto"]')?.textContent).toBe(
      "Team",
    );
    pressEnter(textarea);
    await act(async () => {});
    expect(send).toHaveBeenLastCalledWith("@Team two", [group], expect.any(String));
    expect(send.mock.calls[1]?.[2]).not.toBe(send.mock.calls[0]?.[2]);
  });

  it("keeps the original receipt if the next draft is edited while its answer is in flight", async () => {
    let finish = (_sent: boolean) => {};
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(true);
    const textarea = renderComposer(send);
    type(textarea, "first");
    pressEnter(textarea);
    type(textarea, "newer text");
    await act(async () => finish(false));
    expect(textarea.value).toBe("newer text");
    type(textarea, "first");
    pressEnter(textarea);
    await act(async () => {});
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[2]).toBe(send.mock.calls[0]?.[2]);
  });

  it("restores the chosen skill when the send fails", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const textarea = renderComposer(onSend);
    const skillChip = () => container?.querySelector("[data-testid='skill-chip']")?.textContent;
    type(textarea, "/sum");
    act(() =>
      container?.querySelector<HTMLButtonElement>("button[aria-label='Skill summarize']")?.click(),
    );
    type(textarea, "the notes");
    pressEnter(textarea);
    expect(onSend).toHaveBeenCalledWith("/summarize\nthe notes", [], expect.any(String));
    expect(skillChip()).toBeUndefined();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("the notes");
    expect(skillChip()).toBe("summarize");
  });

  it("keeps a chosen skill with the unsent text across a remount and checks its identity", async () => {
    const send = vi.fn().mockResolvedValue(true);
    const first = renderComposer(send);
    type(first, "/sum");
    act(() =>
      container?.querySelector<HTMLButtonElement>("button[aria-label='Skill summarize']")?.click(),
    );
    type(first, "the notes");
    act(() => root?.unmount());
    container?.remove();
    const restored = renderComposer(send, { agentSkills: [{ ...summarize, id: "different" }] });
    expect(restored.value).toBe("the notes");
    expect(container?.querySelector("[data-testid='skill-chip']")?.textContent).toBe("summarize");
    pressEnter(restored);
    expect(send).not.toHaveBeenCalled();
    rerenderComposer({ agentSkills: [summarize] });
    pressEnter(restored);
    await act(async () => {});
    expect(send).toHaveBeenCalledExactlyOnceWith("/summarize\nthe notes", [], expect.any(String));
    expect(container?.querySelector("[data-testid='skill-chip']")).toBeNull();
  });

  it("keeps a newer draft when an earlier send fails", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    type(textarea, "newer");
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("newer");
  });

  it("does not restore after a newer draft was typed then cleared while sending", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    type(textarea, "newer");
    type(textarea, "");
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("");
  });

  it("reuses the nonce on an unchanged retry but renews it after an edit", async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    pressEnter(textarea);
    await act(async () => {});
    const firstNonce = onSend.mock.calls[0]?.[2];
    expect(firstNonce).toEqual(expect.any(String));
    expect(onSend.mock.calls[1]?.[2]).toBe(firstNonce);
    type(textarea, "hello edited");
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[2]?.[2]).not.toBe(firstNonce);
  });

  it("does not restore after an attachment was picked while sending", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    pickAttachment();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("");
  });

  it("restores after a rejected attachment pick and preserves the nonce on rejected retry picks", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn<ComponentProps<typeof Composer>["onSend"]>(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const onAttachmentPick = vi.fn(() => false);
    const textarea = renderComposer(onSend, { onAttachmentPick });
    type(textarea, "hello");
    pressEnter(textarea);
    pickAttachment();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello");
    pickAttachment();
    pressEnter(textarea);
    await act(async () => finishSend(false));
    expect(onAttachmentPick).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
  });

  const reply: ThreadMessage = {
    id: "message-1",
    threadId: "thread-1",
    seq: 1,
    role: "bot",
    blocks: [{ kind: "text", text: "original reply" }],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const replyChanges = [
    { name: "cancelled reply", props: { replyTarget: null, replyQuote: null } },
    { name: "different reply", props: { replyTarget: { ...reply, id: "message-2" } } },
    { name: "different quote", props: { replyQuote: "different quote" } },
  ];

  it.each(replyChanges)("renews the retry nonce for a $name", async ({ props }) => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend, { replyTarget: reply, replyQuote: "original" });
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    rerenderComposer(props);
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it.each(replyChanges)("does not restore after a $name while sending", async ({ props }) => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
      { replyTarget: reply, replyQuote: "original" },
    );
    type(textarea, "hello");
    pressEnter(textarea);
    rerenderComposer(props);
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("");
  });

  it("preserves the retry nonce when the reply object refreshes without changing its ID or quote", async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend, { replyTarget: reply, replyQuote: "original" });
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    rerenderComposer({ replyTarget: { ...reply } });
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
  });

  it("uses a fresh nonce for another message after a successful retry", async () => {
    const onSend = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    pressEnter(textarea);
    await act(async () => {});
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
    expect(onSend.mock.calls[2]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it("restores an unsent draft when the composer remounts", () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const draftKey = "bot:draft-restore-test";
    const first = renderComposer(onSend, { draftKey });
    type(first, "unsent thought");
    expect(storedDraft(`mycellios.composerDraft.${draftKey}`)).toBe("unsent thought");
    act(() => root?.unmount());
    container?.remove();
    const second = renderComposer(onSend, { draftKey });
    expect(second.value).toBe("unsent thought");
  });

  it("keeps Enter as newline and Ctrl+Enter as send when enter-to-send is off", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, {
      draftKey: "bot:enter-toggle-test",
      enterToSend: false,
    });
    expect(container?.querySelector('[data-testid="composer-enter-to-send-toggle"]')).toBeNull();
    type(textarea, "line one");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
    await act(async () => {});
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

it.each([true, false])(
  "keeps a pending draft recoverable across unmount (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const draftKey = "bot:pending-draft";
    const textarea = renderComposer(onSend, { draftKey });
    type(textarea, "pending text");
    pressEnter(textarea);
    expect(textarea.value).toBe("");
    expect(storedDraft(`mycellios.composerDraft.${draftKey}`)).toBe("pending text");
    act(() => root?.unmount());
    container?.remove();
    await act(async () => finishSend(accepted));
    const restored = renderComposer(vi.fn(), { draftKey });
    expect(restored.value).toBe(accepted ? "" : "pending text");
  },
);

it.each([true, false])(
  "preserves newer stored edits when a send settles (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "submitted text");
    pressEnter(textarea);
    type(textarea, "newer text");
    await act(async () => finishSend(accepted));
    expect(textarea.value).toBe("newer text");
    expect(storedDraft("mycellios.composerDraft.bot:bot-1")).toBe("newer text");
  },
);

it.each([true, false])(
  "settles a submission after returning to its thread (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const draftKey = "bot:return-before-settle";
    const first = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
      { draftKey },
    );
    type(first, "submitted text");
    pressEnter(first);
    act(() => root?.unmount());
    container?.remove();
    const returned = renderComposer(vi.fn(), { draftKey });
    expect(returned.value).toBe("submitted text");
    await act(async () => finishSend(accepted));
    expect(returned.value).toBe(accepted ? "" : "submitted text");
    expect(storedDraft(`mycellios.composerDraft.${draftKey}`)).toBe(
      accepted ? null : "submitted text",
    );
  },
);

it("preserves edits made after returning, even when the text matches the submission", async () => {
  let finishSend = (_accepted: boolean) => {};
  const draftKey = "bot:identical-newer-edit";
  const first = renderComposer(
    () =>
      new Promise<boolean>((resolve) => {
        finishSend = resolve;
      }),
    { draftKey },
  );
  type(first, "submitted text");
  pressEnter(first);
  act(() => root?.unmount());
  container?.remove();
  const returned = renderComposer(vi.fn(), { draftKey });
  type(returned, "edited text");
  type(returned, "submitted text");
  await act(async () => finishSend(true));
  expect(returned.value).toBe("submitted text");
  expect(storedDraft(`mycellios.composerDraft.${draftKey}`)).toBe("submitted text");
});

it("clears accepted saved text when only an attachment was picked during the send", async () => {
  let finishSend = (_accepted: boolean) => {};
  const textarea = renderComposer(
    () =>
      new Promise<boolean>((resolve) => {
        finishSend = resolve;
      }),
  );
  type(textarea, "submitted text");
  pressEnter(textarea);
  pickAttachment();
  await act(async () => finishSend(true));
  expect(textarea.value).toBe("");
  expect(storedDraft("mycellios.composerDraft.bot:bot-1")).toBeNull();
});

it.each([false, true])("offers dictation independently of calls while running=%s", (running) => {
  renderComposer(vi.fn().mockResolvedValue(true), { running });
  expect(container?.querySelector('button[aria-label="Dictate message"]')).not.toBeNull();
});

it("keeps dictation disabled when the composer is unavailable", () => {
  renderComposer(vi.fn().mockResolvedValue(true), { disabled: true });
  expect(
    container?.querySelector<HTMLButtonElement>('button[aria-label="Dictate message"]')?.disabled,
  ).toBe(true);
});

it("gives an empty phone composer a full-width writing row above its controls", () => {
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  try {
    renderComposer(vi.fn().mockResolvedValue(true));
    expect(container?.querySelector("[data-expanded]")?.getAttribute("data-expanded")).toBe("true");
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});

it("keeps inline dictation recording when the window is hidden until Stop is clicked", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const listen = vi.spyOn(dictation, "listen").mockResolvedValue();
  const owns = vi.spyOn(dictation, "owns").mockReturnValue(true);
  const submit = vi.spyOn(dictation, "submitHold").mockImplementation(() => {});
  const stop = vi.spyOn(dictation, "stop").mockImplementation(() => {});
  const send = vi.fn();
  try {
    renderComposer(send);
    const button = (label: string) => container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => button("Dictate message").click());
    expect(container!.textContent).toContain("Starting…");
    expect(button("Stop recording")).toBeNull();
    expect(button("Discard recording").disabled).toBe(false);
    act(() => listen.mock.calls[0]![0].onReady?.());
    expect(button("Stop recording").disabled).toBe(false);
    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(submit).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => button("Stop recording").click());
    expect(submit).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  } finally {
    visibility.mockRestore();
    listen.mockRestore();
    owns.mockRestore();
    submit.mockRestore();
    stop.mockRestore();
  }
});

it("starts an installed-app voice shortcut hands-free but sends only on the owner's Send action", async () => {
  vi.useFakeTimers();
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const send = vi.fn(async () => true), consume = vi.fn();
  let final!: (text: string) => void;
  const listen = vi.spyOn(dictation, "listen").mockImplementation(async (options) => { final = options.onFinal; });
  const submit = vi.spyOn(dictation, "submitHold").mockImplementation(() => final("voice shortcut words"));
  try {
    renderComposer(send, { voiceShortcutRequested: true, onVoiceShortcutConsumed: consume, dictationTranscribe: false });
    act(() => vi.advanceTimersByTime(0));
    expect(listen).toHaveBeenCalledOnce(); expect(consume).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    const review = [...container!.querySelectorAll("button")].find(button => button.textContent === "Review message");
    expect(review).toBeDefined();
    await act(async () => review!.click());
    expect(send).not.toHaveBeenCalled();
    expect(container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Voice transcript"]')?.value).toBe("voice shortcut words");
    const sendButton = [...container!.querySelectorAll<HTMLButtonElement>("section button")].find(button => button.textContent === "Send");
    await act(async () => sendButton!.click());
    expect(send).toHaveBeenCalledWith("voice shortcut words", [], expect.any(String));
  } finally { listen.mockRestore(); submit.mockRestore(); visible.mockRestore(); vi.useRealTimers(); }
});

describe("a dropped folder or archive", () => {
  /** A drop whose file list the browser empties once the handler returns. */
  function drop(entries: unknown[], files: File[]) {
    const fieldset = container!.querySelector("fieldset")!;
    const list = [...files];
    const dataTransfer = {
      files: list,
      types: ["Files"],
      items: files.map((file, index) => ({
        kind: "file",
        getAsFile: () => file,
        webkitGetAsEntry: () => entries[index] ?? null,
      })),
    };
    act(() => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      fieldset.dispatchEvent(event);
    });
    list.length = 0;
  }
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

  it("attaches an archive that is not an agent, after the event's list is gone", async () => {
    const onAttachmentPick = vi.fn(() => true);
    renderComposer(
      vi.fn(async () => true),
      { onAttachmentPick, onImportAgent: vi.fn() },
    );
    const archive = new File(["not a zip"], "photos.zip");
    drop([{ name: "photos.zip", isFile: true, isDirectory: false }], [archive]);
    await settle();
    expect(onAttachmentPick).toHaveBeenCalledTimes(1);
    expect([...(onAttachmentPick.mock.calls[0] as unknown as [File[]])[0]]).toEqual([archive]);
  });

  it("attaches nothing when the chat changes while a dropped archive is read", async () => {
    const onAttachmentPick = vi.fn(() => true);
    renderComposer(
      vi.fn(async () => true),
      { onAttachmentPick, onImportAgent: vi.fn() },
    );
    // A large archive: its read finishes only after the user moved to another chat.
    const archive = new File(["not a zip"], "photos.zip");
    let finishRead: (bytes: ArrayBuffer) => void = () => undefined;
    archive.arrayBuffer = () =>
      new Promise<ArrayBuffer>((resolve) => {
        finishRead = resolve;
      });
    drop([{ name: "photos.zip", isFile: true, isDirectory: false }], [archive]);
    rerenderComposer({ draftKey: "bot:bot-2", artifactTarget: { botId: "bot-2" } });
    finishRead(new TextEncoder().encode("not a zip").buffer as ArrayBuffer);
    await settle();
    expect(onAttachmentPick).not.toHaveBeenCalled();
  });

  it("attaches a dropped agent when the user picks Attach, after the event's list is gone", async () => {
    const onAttachmentPick = vi.fn(() => true);
    const onImportAgent = vi.fn();
    renderComposer(
      vi.fn(async () => true),
      { onAttachmentPick, onImportAgent },
    );
    const soul: unknown = {
      name: "SOUL.md",
      fullPath: "/workspace/SOUL.md",
      isFile: true,
      isDirectory: false,
      file: (resolve: (file: File) => void) => resolve(new File(["Calm."], "SOUL.md")),
    };
    let listed = false;
    const folder = {
      name: "workspace",
      fullPath: "/workspace",
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (resolve: (entries: unknown[]) => void) => {
          resolve(listed ? [] : [soul]);
          listed = true;
        },
      }),
    };
    const placeholder = new File([], "workspace");
    drop([folder], [placeholder]);
    await settle();
    expect(onAttachmentPick).not.toHaveBeenCalled();
    const attach = [...container!.querySelectorAll("button")].find(
      (button) => button.textContent === "Attach",
    )!;
    act(() => attach.click());
    expect([...(onAttachmentPick.mock.calls[0] as unknown as [File[]])[0]]).toEqual([placeholder]);
    expect(onImportAgent).not.toHaveBeenCalled();
  });

  it("attaches nothing when the composer is replaced while a dropped archive is read", async () => {
    // The shell keys the composer by chat: moving to another chat unmounts this one.
    const onAttachmentPick = vi.fn(() => true);
    renderComposer(
      vi.fn(async () => true),
      { onAttachmentPick, onImportAgent: vi.fn() },
    );
    const archive = new File(["not a zip"], "photos.zip");
    let finishRead: (bytes: ArrayBuffer) => void = () => undefined;
    archive.arrayBuffer = () =>
      new Promise<ArrayBuffer>((resolve) => {
        finishRead = resolve;
      });
    drop([{ name: "photos.zip", isFile: true, isDirectory: false }], [archive]);
    act(() =>
      root?.render(
        <Composer
          key="bot:bot-2"
          {...composerProps}
          draftKey="bot:bot-2"
          artifactTarget={{ botId: "bot-2" }}
        />,
      ),
    );
    finishRead(new TextEncoder().encode("not a zip").buffer as ArrayBuffer);
    await settle();
    expect(onAttachmentPick).not.toHaveBeenCalled();
  });

  it("drops the Import or Attach choice when the user moves to another chat", async () => {
    const onAttachmentPick = vi.fn(() => true);
    renderComposer(
      vi.fn(async () => true),
      { onAttachmentPick, onImportAgent: vi.fn() },
    );
    const soul: unknown = {
      name: "SOUL.md",
      fullPath: "/workspace/SOUL.md",
      isFile: true,
      isDirectory: false,
      file: (resolve: (file: File) => void) => resolve(new File(["Calm."], "SOUL.md")),
    };
    let listed = false;
    const folder = {
      name: "workspace",
      fullPath: "/workspace",
      isFile: false,
      isDirectory: true,
      createReader: () => ({
        readEntries: (resolve: (entries: unknown[]) => void) => {
          resolve(listed ? [] : [soul]);
          listed = true;
        },
      }),
    };
    drop([folder], [new File([], "workspace")]);
    await settle();
    const attach = () =>
      [...container!.querySelectorAll("button")].find((button) => button.textContent === "Attach");
    expect(attach()).toBeTruthy();
    rerenderComposer({ draftKey: "bot:bot-2", artifactTarget: { botId: "bot-2" } });
    expect(attach()).toBeUndefined();
    expect(onAttachmentPick).not.toHaveBeenCalled();
  });
});

it("accepts file drops in transparent padding only during file drags", () => {
  const onAttachmentPick = vi.fn(() => true);
  renderComposer(async () => true, { onAttachmentPick });
  const fieldset = container!.querySelector("fieldset")!;
  const dispatchDrag = (target: EventTarget, type: string, dataTransfer: object) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    act(() => target.dispatchEvent(event));
  };
  dispatchDrag(window, "dragenter", { types: ["text/plain"], items: [] });
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  const files = [new File(["example"], "example.txt", { type: "text/plain" })];
  const dataTransfer = { types: ["Files"], items: [], files };
  dispatchDrag(window, "dragenter", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-auto")).toBe(true);
  dispatchDrag(fieldset, "dragover", dataTransfer);
  expect(fieldset.dataset.dragging).toBe("files");
  dispatchDrag(fieldset, "drop", dataTransfer);
  expect(onAttachmentPick).toHaveBeenCalledExactlyOnceWith(files);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  expect(fieldset.dataset.dragging).toBeUndefined();
  dispatchDrag(window, "dragenter", dataTransfer);
  dispatchDrag(window, "dragleave", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  dispatchDrag(window, "dragenter", dataTransfer);
  dispatchDrag(window, "dragend", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
});

it("defaults a busy message to the running turn and lets the user explicitly queue it", async () => {
  const onSend = vi.fn().mockResolvedValue(true);
  const textarea = renderComposer(onSend, { running: true });
  expect(container!.querySelector('select[aria-label="Send message to"]')).toBeNull();
  expect(container!.querySelector('[data-testid="busy-message-actions"]')).toBeNull();
  const type = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("Use the shorter version instead");
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Update current task"]')!.click());
  expect(onSend).toHaveBeenLastCalledWith("Use the shorter version instead", [], expect.any(String), "steer");
  await chooseDelivery("After this task");
  await type("Do this afterwards");
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Add to queue"]')!.click());
  expect(onSend).toHaveBeenLastCalledWith("Do this afterwards", [], expect.any(String), "queue");
  expect(container!.textContent).toContain("Message saved in the queue.");
});

it("keeps an answer to a waiting question out of the busy-message queue", () => {
  renderComposer(vi.fn(), { running: true, busyMessages: false });
  expect(container!.querySelector('[data-testid="busy-message-actions"]')).toBeNull();
  expect(container!.querySelector('button[aria-label="Send"]')).not.toBeNull();
});

it("uses the saved busy-message preference and still permits a per-message override", async () => {
  setGeneralPreferences({ busyMessageMode: "steer" });
  const onSend = vi.fn().mockResolvedValue(true);
  const textarea = renderComposer(onSend, { running: true });
  type(textarea, "Do this later");
  expect(container!.querySelector('[aria-label="Update current task"]')).not.toBeNull();
  await chooseDelivery("After this task");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Do this later");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Add to queue"]')!.click());
  expect(onSend).toHaveBeenLastCalledWith("Do this later", [], expect.any(String), "queue");
});

it("uses a Mico's saved choice before the device default", async () => {
  setGeneralPreferences({ busyMessageMode: "steer" });
  const onSend = vi.fn().mockResolvedValue(true);
  const textarea = renderComposer(onSend, { running: true, busyMessageMode: "queue" });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Do this later");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container!.querySelector('[aria-label="Add to queue"]')?.getAttribute("title")).toBe("Send when this task finishes");
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Add to queue"]')!.click());
  expect(onSend).toHaveBeenLastCalledWith("Do this later", [], expect.any(String), "queue");
});

it("separates microphone dictation from the voice conversation control", () => {
  const open = vi.fn(), send = vi.fn();
  renderComposer(send, { onOpenVoice: open });
  const dictate = container!.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]')!;
  const voice = container!.querySelector<HTMLButtonElement>('[aria-label="Start voice conversation"]')!;
  expect(dictate.title).toBe("Dictate message");
  expect(dictate.querySelector(".lucide-mic")).not.toBeNull();
  expect(voice.querySelector(".lucide-audio-lines")).not.toBeNull();
  expect(container!.querySelector('[aria-label="Send"]')).toBeNull();
  act(() => voice.click()); expect(open).toHaveBeenCalledOnce(); expect(send).not.toHaveBeenCalled();
});
it("opens the group voice target without enabling a private side question", async () => {
  const open = vi.fn();
  const send = vi.fn();
  renderComposer(send, {
    artifactTarget: { groupId: "team" },
    draftKey: "group:team",
    onOpenVoice: open,
  });
  act(() =>
    container!.querySelector<HTMLButtonElement>('[aria-label="Start voice conversation"]')!.click(),
  );
  expect(open).toHaveBeenCalledOnce();
  await act(async () =>
    container!.querySelector<HTMLButtonElement>('[aria-label="Add to message"]')!.click(),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(
    items.find((item) => item.textContent?.trim() === "Ask aside")?.getAttribute("aria-disabled"),
  ).toBe("true");
  await act(async () => items.find((item) => item.textContent?.trim() === "Voice")!.click());
  expect(open).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it("uses Send for text and attachments and returns to Voice when the draft is empty", () => {
  const field = renderComposer(vi.fn(), { onOpenVoice: vi.fn() });
  type(field, "A written instruction");
  expect(container!.querySelector('[aria-label="Start voice conversation"]')).toBeNull();
  expect(container!.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled).toBe(false);
  type(field, "");
  expect(container!.querySelector('[aria-label="Start voice conversation"]')).not.toBeNull();
  rerenderComposer({ pendingAttachments: [{ id: "image", threadKey: "bot:bot-1", file: new File(["image"], "image.png", { type: "image/png" }), previewUrl: "data:image/png;base64," }] });
  expect(container!.querySelector('[aria-label="Start voice conversation"]')).toBeNull();
  expect(container!.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled).toBe(false);
});
it("ends an active voice conversation through its owner and blocks the dictation microphone", () => {
  const close = vi.fn(), open = vi.fn();
  renderComposer(vi.fn(), { onOpenVoice: open, onCloseVoice: close, voiceConversationActive: true });
  expect(container!.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]')?.disabled).toBe(true);
  act(() => container!.querySelector<HTMLButtonElement>('[aria-label="End voice conversation"]')!.click());
  expect(close).toHaveBeenCalledOnce(); expect(open).not.toHaveBeenCalled();
});
it("accepts one Stop at a time and allows a later retry", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stop = vi.fn(() => pending);
  renderComposer(vi.fn(), { running: true, busyMessages: true, onStop: stop });
  const button = container!.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!;
  act(() => {
    button.click();
    button.click();
  });
  expect(stop).toHaveBeenCalledOnce();
  await act(async () => {
    release();
    await pending;
  });
  await act(async () => button.click());
  expect(stop).toHaveBeenCalledTimes(2);
});

it("gives Stop priority when the Mico is working and the draft is empty", () => {
  const stop = vi.fn(async () => {}), open = vi.fn();
  renderComposer(vi.fn(), { running: true, busyMessages: true, onStop: stop, onOpenVoice: open });
  expect(container!.querySelector('[aria-label="Start voice conversation"]')).toBeNull();
  expect(container!.querySelector('[aria-label="Add to queue"]')).toBeNull();
  act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click());
  expect(stop).toHaveBeenCalledOnce(); expect(open).not.toHaveBeenCalled();
});
it("keeps a single Voice menu entry and one attachment picker for all supported files", async () => {
  const open = vi.fn(); renderComposer(vi.fn(), { onOpenVoice: open });
  await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Add to message"]')!.click());
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map(item => item.textContent?.trim())).toEqual(["Attach files", "Use a skill", "Ask aside", "Voice"]);
  expect(document.body.textContent).not.toContain("Record voice message");
  await act(async () => items.find(item => item.textContent?.trim() === "Voice")!.click());
  expect(open).toHaveBeenCalledOnce();
});
it("dictates into a reviewable draft without recording an audio attachment or sending it", async () => {
  const listen = vi.spyOn(dictation, "listen").mockResolvedValue();
  const send = vi.fn(), open = vi.fn();
  try {
    renderComposer(send, { onOpenVoice: open });
    await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Dictate message"]')!.click());
    expect(listen).toHaveBeenCalledWith(expect.objectContaining({ liveTranscript: true, onRecording: undefined }));
    expect(container!.querySelector('[data-testid="composer-voice-strip"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="Start voice conversation"]')).toBeNull();
    expect(send).not.toHaveBeenCalled(); expect(open).not.toHaveBeenCalled();
    await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Discard recording"]')!.click());
    expect(container!.querySelector('[aria-label="Start voice conversation"]')).not.toBeNull();
  } finally { listen.mockRestore(); }
});

it("moves an unattached text draft to the side pane without sending or steering the main task", async () => {
 const aside=vi.fn(),send=vi.fn();const field=renderComposer(send,{onAskAside:aside,running:true,busyMessages:true});type(field,"Question about this chat");
 await askFromAddMenu();
 expect(aside).toHaveBeenCalledExactlyOnceWith("Question about this chat");expect(field.value).toBe("");expect(send).not.toHaveBeenCalled();
});

it("submits once when Send is pressed twice before React commits", async () => {
  let finish!: (accepted: boolean) => void;
  const send = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
  const field = renderComposer(send);
  type(field, "One intentional message");
  const button = container!.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
  act(() => { button.click(); button.click(); });
  expect(send).toHaveBeenCalledOnce();
  expect(field.value).toBe("");
  await act(async () => finish(true));
  expect(field.value).toBe("");
});
it("leaves files and their draft in the main composer when opening the side pane", async () => {
 const aside=vi.fn();const field=renderComposer(vi.fn(),{onAskAside:aside,running:true,busyMessages:true,pendingAttachments:[{id:"file",threadKey:"bot:bot-1",file:new File(["x"],"image.png",{type:"image/png"}),previewUrl:"data:image/png;base64,"}]});type(field,"Draft with a file");
 await askFromAddMenu();
 expect(aside).toHaveBeenCalledExactlyOnceWith("");expect(field.value).toBe("Draft with a file");
});
