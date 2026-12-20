// @vitest-environment jsdom

import { MICO_MIN_CONTEXT_TOKENS } from "@mycellios/contracts";
import type { ChatModelChoice } from "@mycellios/core";
import type { PopoverContent } from "@mycellios/ui-web/components/ui/popover";
import type { ComponentProps, ReactNode } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatModelPicker } from "./chat-model-picker";

const { popoverProps } = vi.hoisted(() => ({ popoverProps: vi.fn() }));

vi.mock("@mycellios/ui-web/components/ui/popover", async (importOriginal) => {
  const actual = await importOriginal<{ PopoverContent: typeof PopoverContent }>();
  return {
    ...actual,
    PopoverContent: (props: ComponentProps<typeof PopoverContent>) => {
      popoverProps(props);
      return createElement(actual.PopoverContent, props);
    },
  };
});

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

function choices(count: number): ChatModelChoice[] {
  return [
    { key: "", label: "Space default" },
    ...Array.from({ length: count }, (_, index) => ({
      key: `openrouter::vendor/model-${index + 1}`,
      label: `Model ${index + 1} (OpenRouter)`,
      provider: "openrouter",
      providerLabel: "OpenRouter",
      modelLabel: `Model ${index + 1}`,
      modelId: `vendor/model-${index + 1}`,
    })),
  ];
}

describe("ChatModelPicker", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onChange = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = () => undefined;
    onChange.mockReset();
    popoverProps.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = (list: ChatModelChoice[], value: string) =>
    act(() =>
      root.render(<ChatModelPicker id="model" choices={list} value={value} onChange={onChange} />),
    );
  const options = () => [...document.querySelectorAll('[role="option"]')];
  const search = (text: string) =>
    act(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("opens the current connection and offers a shared search without changing the model", async () => {
    const list = [
      { key: "google::gemini", provider: "google", providerLabel: "Google", label: "Gemini" },
      ...choices(3).slice(1),
    ];
    const current = list[3]!.key;
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={current} defaultKey={current} onChange={onChange} />));
    expect(options()[0]?.getAttribute("data-checked")).toBe("true");
    expect(options()[0]?.textContent).toContain("Default model");
    expect(options()).toHaveLength(3);
    const active = container.querySelector<HTMLButtonElement>('button[aria-label="OpenRouter"]')!;
    expect(active.getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      active.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(container.querySelector('[aria-label="Google"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="All providers"]')!.click());
    expect([...container.querySelectorAll("[cmdk-group-heading]")].map(node => node.textContent)).toEqual(["OpenRouter", "Google"]);
    search("Gemini");
    expect(options()).toHaveLength(1);
    await act(async () => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("google::gemini");
  });

  it.each([
    ["desktop", "On the Mico's PC"],
    ["server", "In the cloud"],
  ] as const)("distinguishes a model connection from a %s program", async (nativeHost, origin) => {
    const list = [
      { key: "openai-compatible::remote", label: "Remote model", modelId: "remote", provider: "openai-compatible", providerLabel: "OpenCode · Connection" },
      { key: "native-opencode::local", label: "Program model", modelId: "local", provider: "native-opencode", providerLabel: "OpenCode" },
      { key: "device::local", label: "Local model", modelId: "local", provider: "device", providerLabel: "On your PC" },
    ];
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange} nativeHost={nativeHost} />));
    const rail = container.querySelector('[role="toolbar"]')!;
    expect([...rail.querySelectorAll("button")].map(item => item.getAttribute("aria-label")))
      .toEqual(["All providers", "OpenCode", "On your PC"]);
    expect(rail.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("OpenCode");
    const routes = container.querySelector('[role="group"][aria-label="OpenCode"]');
    const buttons = [...routes!.querySelectorAll("button")];
    expect(buttons[0]?.textContent).toBe("Connection");
    expect(buttons[1]?.textContent).toContain("Run OpenCode");
    expect(buttons[1]?.textContent).toContain(origin);
    const info = container.querySelector('button[aria-label="About OpenCode"]');
    const description = document.getElementById(info?.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toContain("Running a program uses the provider configured in that program.");
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    act(() => buttons[1]!.click());
    expect([...container.querySelectorAll('[data-slot="command-list"] [role="option"]')]
      .map(option => option.getAttribute("aria-label"))).toEqual(["Program model"]);
    expect(container.textContent).toContain(origin);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("separates Mycellios from distributed capacity and AntSeed without changing the selected model", async () => {
    const list = [
      { key: "openai-compatible::external", label: "External (Mycellios)", title: "External", provider: "openai-compatible", providerLabel: "Mycellios", modelId: "external" },
      { key: "openai-compatible::network", label: "Network (Mycellios)", title: "Network", provider: "openai-compatible", providerLabel: "Mycellios", modelId: "network" },
      { key: "openai-compatible::muse", label: "Muse (Mycellios)", title: "Muse", provider: "openai-compatible", providerLabel: "Mycellios", modelId: "mycellios/managed/vast/muse" },
    ];
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange}
      modelOrigins={{ [list[0]!.key]: "antseed", [list[1]!.key]: "network", [list[2]!.key]: "vast" }} />));
    expect([...container.querySelectorAll("[cmdk-group-heading]")].map(node => node.textContent)).toEqual(["Mycellios network", "Mycellios", "AntSeed"]);
    expect(options().map(node => node.getAttribute("aria-label"))).toEqual(["Network (Mycellios)", "Muse (Mycellios)", "External (Mycellios)"]);
    expect(options()[2]?.getAttribute("data-checked")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
    search("Network");
    expect(options()).toHaveLength(1);
    await act(async () => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith(list[1]!.key);
  });

  it("lists free AntSeed models under their own heading without reordering the network group", () => {
    const model = (id: string) => ({ key: `openai-compatible::${id}`, label: `${id} (Mycellios)`, title: id, provider: "openai-compatible", providerLabel: "Mycellios", modelId: id });
    const list = [model("b-net"), model("a-net"), model("alpha"), model("beta"), model("gamma")];
    const origins = { [list[0]!.key]: "network", [list[1]!.key]: "network", [list[2]!.key]: "antseed", [list[3]!.key]: "antseed", [list[4]!.key]: "antseed" } as const;
    const groups = () => [...container.querySelectorAll("[cmdk-group]")].map(group =>
      [...group.querySelectorAll('[role="option"]')].map(node => node.getAttribute("aria-label")));
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange} modelOrigins={origins} />));
    const [networkBefore, antseedBefore] = groups();
    expect(antseedBefore).toEqual(["alpha (Mycellios)", "beta (Mycellios)", "gamma (Mycellios)"]);
    // a-net is free too, but only the AntSeed group moves free models first.
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange} modelOrigins={origins}
      freeModels={new Set([list[4]!.key, list[1]!.key])} />));
    const [network, free, paid] = groups();
    expect([...container.querySelectorAll("[cmdk-group-heading]")].map(node => node.textContent)).toEqual(["Mycellios network", "Free", "AntSeed"]);
    expect(free).toEqual(["gamma (Mycellios)"]);
    expect(paid).toEqual(["alpha (Mycellios)", "beta (Mycellios)"]);
    expect(network).toEqual(networkBefore);
  });

  it("puts the recommended free model first among the free ones", () => {
    const model = (id: string) => ({ key: `openai-compatible::${id}`, label: `${id} (Mycellios)`, title: id, provider: "openai-compatible", providerLabel: "Mycellios", modelId: id });
    const list = [model("alpha"), model("beta"), model("mycellios-free")];
    const origins = Object.fromEntries(list.map(choice => [choice.key, "antseed" as const]));
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange} modelOrigins={origins}
      freeModels={new Set(list.map(choice => choice.key))} recommendedModels={new Set([list[2]!.key])} />));
    // The empty network group stays visible first; the free group follows it.
    const [, free] = [...container.querySelectorAll("[cmdk-group]")].map(group =>
      [...group.querySelectorAll('[role="option"]')].map(node => node.getAttribute("aria-label")));
    expect(free).toEqual(["mycellios-free (Mycellios)", "alpha (Mycellios)", "beta (Mycellios)"]);
  });

  it("uses the themed menu for a short list and preserves the inherited option", async () => {
    render(choices(9), "openrouter::vendor/model-1");
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.textContent).toBe("Model 1 (OpenRouter)");
    await act(async () => trigger.click());
    expect(options()).toHaveLength(10);
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
    await act(async () => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("");
  });

  it("keeps the empty own-network section above external models without adding a selectable placeholder", async () => {
    const list = [{ key: "openai-compatible::external", label: "External (Mycellios)", provider: "openai-compatible", providerLabel: "Mycellios", modelId: "external" }];
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange}
      modelOrigins={{ [list[0]!.key]: "antseed" }} />));
    const network = container.querySelector('[cmdk-group]')!;
    expect([...container.querySelectorAll("[cmdk-group-heading]")].map(node => node.textContent)).toEqual(["Mycellios network", "AntSeed"]);
    expect(network.hasAttribute("hidden")).toBe(false);
    expect(network.textContent).toContain("No chat models available right now.");
    expect(options().map(node => node.getAttribute("aria-label"))).toEqual(["External (Mycellios)"]);
    expect(onChange).not.toHaveBeenCalled();
    search("External");
    expect([...container.querySelectorAll("[cmdk-group-heading]")].map(node => node.textContent)).toEqual(["AntSeed"]);
    expect(options()).toHaveLength(1);
    await act(async () => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith(list[0]!.key);
  });

  it("does not claim an empty network while discovery is pending or unsuccessful", () => {
    const list = [{ key: "openai-compatible::external", label: "External (Mycellios)", provider: "openai-compatible", providerLabel: "Mycellios", modelId: "external" }];
    act(() => root.render(<ChatModelPicker id="model" inline choices={list} value={list[0]!.key} onChange={onChange}
      mycelliosCatalogReady={false} modelOrigins={{ [list[0]!.key]: "antseed" }} />));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(options()).toHaveLength(1);
  });

  it("does not add an empty Mycellios group to other providers", () => {
    act(() => root.render(<ChatModelPicker id="model" inline choices={choices(3)} value="openrouter::vendor/model-1" onChange={onChange}
      modelOrigins={{}} />));
    expect(container.textContent).not.toContain("Mycellios network");
    expect(container.textContent).not.toContain("No chat models available right now.");
  });

  it("marks a short list's selected model when it cannot read images", () => {
    const list = choices(2).map((choice, index) =>
      index === 1 ? { ...choice, images: false } : { ...choice, images: true },
    );
    render(list, "openrouter::vendor/model-1");
    const select = container.querySelector("button#model")!;
    const hint = () => document.getElementById(select.getAttribute("aria-describedby") ?? "");
    expect(container.querySelector('[title="Can\'t read images"]')).not.toBeNull();
    expect(hint()?.textContent).toBe("Can't read images");

    render(list, "openrouter::vendor/model-2");
    expect(container.querySelector('[title="Can\'t read images"]')).toBeNull();
    expect(select.hasAttribute("aria-describedby")).toBe(false);
  });

  it("marks text-only rows and the selected model in a long list", () => {
    const list = choices(11).map((choice) =>
      choice.modelId === "vendor/model-3" ? { ...choice, images: false } : choice,
    );
    render(list, "openrouter::vendor/model-3");
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.querySelector('[title="Can\'t read images"]')).not.toBeNull();
    act(() => trigger.click());
    const marked = options().filter((option) =>
      option.querySelector('[title="Can\'t read images"]'),
    );
    expect(marked.map((option) => option.textContent)).toEqual(["Model 3"]);
    expect(marked[0]?.getAttribute("aria-describedby")).toBe(
      trigger.getAttribute("aria-describedby"),
    );
  });

  describe("small context warning", () => {
    const SMALL = 'span[data-small-context]';
    const withWindows = (count: number, windows: Record<string, number | undefined>) =>
      choices(count).map((choice) =>
        choice.modelId && choice.modelId in windows
          ? { ...choice, contextWindow: windows[choice.modelId] }
          : choice,
      );
    const open = () => act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    const marked = () =>
      options().filter((option) => option.querySelector(SMALL)).map((option) => option.textContent);

    it("marks only models whose reported window is below the Mico minimum, in a long list", () => {
      render(
        withWindows(11, {
          "vendor/model-1": 8_192,
          "vendor/model-2": MICO_MIN_CONTEXT_TOKENS - 1,
          "vendor/model-3": MICO_MIN_CONTEXT_TOKENS,
          "vendor/model-4": 200_000,
        }),
        "openrouter::vendor/model-4",
      );
      open();
      // Model 5 onwards report nothing: an unknown window is never warned about.
      expect(marked()).toEqual(["Model 1", "Model 2"]);
    });

    it("explains the warning to assistive technology and leaves the selection alone", async () => {
      render(withWindows(11, { "vendor/model-1": 16_384 }), "openrouter::vendor/model-2");
      open();
      const row = options().find((option) => option.querySelector(SMALL))!;
      const hint = document.getElementById(row.getAttribute("aria-describedby") ?? "");
      expect(hint?.textContent).toContain("Micos need about 32k tokens of context");
      expect(row.querySelector(SMALL)?.getAttribute("title")).toContain("32k tokens");
      expect(row.getAttribute("aria-disabled")).not.toBe("true");
      expect(onChange).not.toHaveBeenCalled();
      // It informs only: the model stays selectable.
      await act(async () => (row as HTMLElement).click());
      expect(onChange).toHaveBeenCalledExactlyOnceWith("openrouter::vendor/model-1");
    });

    it("joins the image and context notes on one row", () => {
      const list = withWindows(11, { "vendor/model-1": 4_096 }).map((choice) =>
        choice.modelId === "vendor/model-1" ? { ...choice, images: false } : choice,
      );
      render(list, "openrouter::vendor/model-2");
      open();
      const row = options().find((option) => option.querySelector(SMALL))!;
      const ids = (row.getAttribute("aria-describedby") ?? "").split(" ");
      expect(ids).toHaveLength(2);
      expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
        "Can't read images",
        expect.stringContaining("Small context"),
      ]);
    });

    it("marks the selected model on a short list and leaves other models unmarked", () => {
      render(withWindows(2, { "vendor/model-1": 8_192, "vendor/model-2": 65_536 }), "openrouter::vendor/model-1");
      const select = container.querySelector("button#model")!;
      expect(select.querySelector(SMALL)).not.toBeNull();
      expect(document.getElementById(select.getAttribute("aria-describedby") ?? "")?.textContent)
        .toContain("Small context");

      render(withWindows(2, { "vendor/model-1": 8_192, "vendor/model-2": 65_536 }), "openrouter::vendor/model-2");
      expect(select.querySelector(SMALL)).toBeNull();
      expect(select.hasAttribute("aria-describedby")).toBe(false);
    });

    it("shows no warning and no hidden note when no window is known", () => {
      render(choices(11), "openrouter::vendor/model-1");
      open();
      expect(document.querySelector(SMALL)).toBeNull();
      expect(document.body.textContent).not.toContain("32k tokens");
    });
  });

  it("searches a long list by name or id and picks from it", () => {
    render(choices(11), "openrouter::vendor/model-2");
    expect(container.querySelector("select")).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.textContent).toBe("Model 2 (OpenRouter)");

    act(() => trigger.click());
    expect(options()).toHaveLength(12);
    expect(document.querySelector("[cmdk-group-heading]")?.textContent).toBe("OpenRouter");
    expect(options()[2]?.getAttribute("aria-label")).toBe("Model 2 (OpenRouter)");
    const checked = options().filter((option) => option.getAttribute("data-checked") === "true");
    expect(checked.map((option) => option.textContent)).toEqual(["Model 2"]);

    search("MODEL 1");
    expect(options().map((option) => option.textContent)).toEqual([
      "Model 1",
      "Model 10",
      "Model 11",
    ]);
    search("vendor/model-7");
    expect(options().map((option) => option.textContent)).toEqual(["Model 7"]);

    act(() => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("openrouter::vendor/model-7");
    expect(options()).toHaveLength(0);
  });

  it("folds older models under one row, marks new ones and shows all while searching", () => {
    const list = choices(11).map((choice, index): ChatModelChoice => {
      if (index === 1) return { ...choice, listing: "new" };
      if (index >= 9) return { ...choice, listing: "older" };
      return choice;
    });
    render(list, "openrouter::vendor/model-10");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    const labels = () => options().map((option) => option.getAttribute("aria-label"));
    // Model 10 is older but selected, so it stays; Models 9 and 11 fold.
    expect(labels()).not.toContain("Model 11 (OpenRouter)");
    expect(labels()).toContain("Model 10 (OpenRouter)");
    expect(labels().at(-1)).toBe("Older models");
    expect(options().at(-1)?.textContent).toBe("Older models2");
    expect(options()[1]?.textContent).toBe("Model 1New");

    search("Model 11");
    expect(labels()).toEqual(["Model 11 (OpenRouter)"]);
    search("");
    act(() => (options().at(-1) as HTMLElement).click());
    expect(labels()).toContain("Model 11 (OpenRouter)");
    expect(options().at(-1)?.getAttribute("aria-expanded")).toBe("true");
    act(() => (options().at(-1) as HTMLElement).click());
    expect(labels()).not.toContain("Model 11 (OpenRouter)");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("says when nothing matches", () => {
    render(choices(11), "");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    search("no such model");
    expect(options()).toHaveLength(0);
    expect(document.querySelector("[cmdk-group-heading]")).toBeNull();
    expect(document.body.textContent).toContain("No matching models");
  });

  it("lets the popup flip vertically without switching axes", () => {
    render(choices(11), "");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    expect(popoverProps.mock.lastCall?.[0]).toMatchObject({
      side: "bottom",
      align: "start",
      collisionAvoidance: { side: "flip", align: "shift", fallbackAxisSide: "none" },
    });
  });
});
