import { validSystemDictationShortcut } from "@mycellios/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type DictationView,
  EDITABLE_FIELD,
  SystemDictation,
  type SystemDictationPorts,
} from "./system-dictation";
import { shortcutGroups, windowsInputCheck } from "./system-dictation-keyboard";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const speech = () => Float32Array.from({ length: 16_000 }, (_, index) => 0.3 * Math.sin(index / 7));

async function setup(
  change: {
    saved?: unknown;
    keyboard?: boolean;
    model?: boolean;
    platform?: string;
    trusted?: boolean;
    samples?: Float32Array;
    register?: (accelerator: string) => boolean;
  } = {},
) {
  const world = {
    held: true,
    modifiers: false,
    focused: "editor",
    clipboard: "before",
    pasted: [] as string[],
    paste: true,
    views: [] as (DictationView | null)[],
    file: JSON.stringify(change.saved ?? { enabled: true, shortcut: "Control+Alt+D" }),
    listeners: new Map<string, () => void>(),
    text: "Hola a todos.",
  };
  const status = {
    models: { asr: { ready: change.model !== false }, tts: { ready: false } },
  } as never;
  const ports = {
    platform: change.platform ?? "win32",
    read: async () => world.file,
    write: vi.fn(async (raw: string) => {
      world.file = raw;
    }),
    shortcuts: {
      register: vi.fn((accelerator: string, listener: () => void) => {
        if (change.register && !change.register(accelerator)) return false;
        world.listeners.set(accelerator, listener);
        return true;
      }),
      unregister: vi.fn((accelerator: string) => {
        world.listeners.delete(accelerator);
      }),
    },
    keyboard:
      change.keyboard === false
        ? undefined
        : {
            held: () => world.held,
            modifiers: () => world.modifiers,
            focused: () => world.focused,
            paste: () => {
              if (world.paste) world.pasted.push(world.clipboard);
              return world.paste;
            },
          },
    trusted: vi.fn(() => change.trusted !== false),
    voice: {
      status: () => status,
      statusFromDisk: async () => status,
      transcribe: vi.fn(async (samples: Float32Array) => ({
        text: samples.some(Boolean) ? world.text : "",
      })),
    },
    recorder: {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => change.samples ?? speech()),
      cancel: vi.fn(),
    },
    clipboard: {
      readText: async () => world.clipboard,
      writeText: async (text: string) => {
        world.clipboard = text;
      },
      save: async () => {
        const previous = world.clipboard;
        return async () => {
          world.clipboard = previous;
        };
      },
    },
    show: (view: DictationView | null) => {
      world.views.push(view);
    },
    enabled: vi.fn(),
    wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  } satisfies SystemDictationPorts;
  const dictation = new SystemDictation(ports);
  await dictation.load();
  return {
    world,
    ports,
    dictation,
    press: (accelerator = "Control+Alt+D") => world.listeners.get(accelerator)?.(),
  };
}
const last = (views: unknown[]) => views[views.length - 1];

it("writes at the cursor when the held shortcut is released and gives the clipboard back", async () => {
  const { world, ports, press } = await setup();
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(last(world.views)).toEqual({ phase: "listening", shortcut: "Control+Alt+D", held: true });
  expect(world.pasted).toEqual([]);
  world.held = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(world.pasted).toEqual(["Hola a todos."]);
  expect(last(world.views)).toBeNull();
  await vi.advanceTimersByTimeAsync(600);
  expect(world.clipboard).toBe("before");
  expect(ports.shortcuts.unregister).toHaveBeenCalledWith("Escape");
});

it("keeps recording after a tap until the next press, and a key left down does not start again", async () => {
  const { world, press } = await setup();
  press();
  await vi.advanceTimersByTimeAsync(100);
  world.held = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(last(world.views)).toMatchObject({ phase: "listening", held: false });
  world.held = true;
  press();
  for (let index = 0; index < 20; index++) {
    await vi.advanceTimersByTimeAsync(50);
    press();
  }
  expect(world.pasted).toEqual(["Hola a todos."]);
  expect(world.views.filter((view) => view?.phase === "transcribing")).toHaveLength(1);
});

it("toggles and copies where the system gives no keyboard access, ignoring key repeat", async () => {
  const { world, press, dictation } = await setup({ keyboard: false });
  expect(dictation.state()).toMatchObject({ hold: false, inserts: false, status: "ready" });
  press();
  await vi.advanceTimersByTimeAsync(500);
  press();
  expect(last(world.views)).toMatchObject({ phase: "listening" });
  await vi.advanceTimersByTimeAsync(2_000);
  press();
  await vi.advanceTimersByTimeAsync(50);
  expect(world.clipboard).toBe("Hola a todos.");
  expect(last(world.views)).toEqual({ phase: "notice", notice: "copied" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(world.clipboard).toBe("Hola a todos.");
  expect(last(world.views)).toBeNull();
});

it("copies instead of writing into a window opened while it was transcribing", async () => {
  const { world, ports, press } = await setup();
  press();
  await vi.advanceTimersByTimeAsync(4_000);
  ports.voice.transcribe.mockImplementationOnce(async () => {
    world.focused = "password prompt";
    return { text: "Secreto" };
  });
  world.held = false;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(world.pasted).toEqual([]);
  expect(world.clipboard).toBe("Secreto");
});

it("keeps what the person copied right after the paste", async () => {
  const { world, press } = await setup();
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  world.held = false;
  await vi.advanceTimersByTimeAsync(100);
  world.clipboard = "copied by the person";
  await vi.advanceTimersByTimeAsync(1_000);
  expect(world.clipboard).toBe("copied by the person");
});

it("Escape discards the recording and a late result writes nothing", async () => {
  const { world, ports, press, dictation } = await setup();
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  press("Escape");
  world.held = false;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ports.recorder.cancel).toHaveBeenCalled();
  let answer: (value: { text: string }) => void = () => undefined;
  world.held = true;
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  ports.voice.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  world.held = false;
  await vi.advanceTimersByTimeAsync(100);
  dictation.cancel();
  answer({ text: "tarde" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(world.pasted).toEqual([]);
  expect(world.clipboard).toBe("before");
});

it("says why nothing was written: no model, no microphone, no speech", async () => {
  const withoutModel = await setup({ model: false });
  withoutModel.press();
  await vi.advanceTimersByTimeAsync(10);
  expect(last(withoutModel.world.views)).toEqual({ phase: "notice", notice: "no-model" });
  expect(withoutModel.ports.recorder.cancel).toHaveBeenCalled();
  const blocked = await setup();
  blocked.ports.recorder.start.mockRejectedValueOnce(new Error("denied"));
  blocked.press();
  await vi.advanceTimersByTimeAsync(10);
  expect(last(blocked.world.views)).toEqual({ phase: "notice", notice: "microphone" });
  const silent = await setup({ samples: new Float32Array(16_000) });
  silent.press();
  await vi.advanceTimersByTimeAsync(1_000);
  silent.world.held = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(last(silent.world.views)).toEqual({ phase: "notice", notice: "no-speech" });
  expect(silent.world.clipboard).toBe("before");
});

it("starts off, saves valid settings and reports a shortcut another app owns without releasing it", async () => {
  const { ports, dictation, world } = await setup({
    saved: { enabled: false },
    register: (accelerator) => accelerator !== "Alt+Space",
  });
  expect(dictation.state()).toMatchObject({
    enabled: false,
    status: "off",
    shortcut: "Control+Alt+D",
  });
  expect(ports.shortcuts.register).not.toHaveBeenCalled();
  expect((await dictation.update({ enabled: true })).status).toBe("ready");
  expect((await dictation.update({ shortcut: "Alt+Space" })).status).toBe("taken");
  await dictation.update({ shortcut: "F9" });
  expect(ports.shortcuts.unregister).not.toHaveBeenCalledWith("Alt+Space");
  expect([...world.listeners.keys()]).toEqual(["F9"]);
  expect(JSON.parse(world.file)).toEqual({ enabled: true, shortcut: "F9" });
  await expect(dictation.update({ shortcut: "A" })).rejects.toThrow();
  await expect(dictation.update({ other: true })).rejects.toThrow();
  await dictation.update({ enabled: false });
  expect(world.listeners.size).toBe(0);
  expect(ports.enabled).toHaveBeenLastCalledWith(false);
});

it("gives the shortcut back when recording another one is abandoned", async () => {
  const { world, dictation } = await setup();
  dictation.capture(true);
  expect(world.listeners.size).toBe(0);
  await vi.advanceTimersByTimeAsync(16_000);
  expect(world.listeners.has("Control+Alt+D")).toBe(true);
});

it("on macOS copies until Accessibility is allowed and asks for it when turned on", async () => {
  const { ports, dictation, world, press } = await setup({
    platform: "darwin",
    trusted: false,
    saved: { enabled: false },
  });
  expect((await dictation.update({ enabled: true })).status).toBe("permission");
  expect(ports.trusted).toHaveBeenCalledWith(true);
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  world.held = false;
  await vi.advanceTimersByTimeAsync(100);
  expect(world.pasted).toEqual([]);
  expect(world.clipboard).toBe("Hola a todos.");
});

it("accepts only shortcuts nobody types or edits with", () => {
  for (const good of ["Control+Alt+D", "F9", "Shift+F2", "Alt+Space", "Command+Shift+1"])
    expect(validSystemDictationShortcut(good)).toBe(true);
  for (const bad of [
    "D",
    "Control+C",
    "Shift+Space",
    "Space",
    "F25",
    "Control+Control+D",
    "Control+Alt+Enter",
    "Shift+Shift+A",
    "",
    null,
  ])
    expect(validSystemDictationShortcut(bad)).toBe(false);
});

it("reads only the shortcut's own modifiers, or its function key alone", () => {
  const codes = {
    modifiers: { Control: [1, 2], Alt: [3] },
    functionKey: (number: number) => 100 + number,
  };
  expect(shortcutGroups("Control+Alt+D", codes)).toEqual([[1, 2], [3]]);
  expect(shortcutGroups("F9", codes)).toEqual([[109]]);
});

it("leaves the text copied when the paste is refused", async () => {
  const { world, press } = await setup();
  world.paste = false;
  press();
  await vi.advanceTimersByTimeAsync(1_000);
  world.held = false;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(world.clipboard).toBe("Hola a todos.");
});

it("on Windows types only in windows without a higher integrity level", () => {
  // Window n belongs to process n; a missing level is a process Windows hides from the app.
  const levels = new Map<number, number>([
    [process.pid, 0x2000],
    [10, 0x2000],
    [11, 0x3000],
    [12, 0x1000],
  ]);
  let open = 0;
  const calls: Record<string, (...args: never[]) => unknown> = {
    GetWindowThreadProcessId: (window: number, id: number[]) => {
      id[0] = window === 1 ? process.pid : window;
      return 1;
    },
    OpenProcess: (_access: number, _inherit: number, id: number) => {
      if (!levels.has(id)) return 0;
      open++;
      return id;
    },
    OpenProcessToken: (handle: number, _access: number, token: number[]) => {
      token[0] = handle;
      open++;
      return 1;
    },
    GetTokenInformation: (
      token: number,
      _kind: number,
      value: Buffer,
      _length: number,
      used: number[],
    ) => {
      value.writeUInt32LE(levels.get(token)!, 24);
      used[0] = 28;
      return 1;
    },
    CloseHandle: () => open--,
  };
  const koffi = {
    load: () => ({ func: (prototype: string) => calls[/(\w+)\(/.exec(prototype)![1]!] }),
  };
  const allows = windowsInputCheck(koffi as never);
  expect([1, 10, 12].map(allows)).toEqual([true, true, true]);
  expect([0, 11, 13].map(allows)).toEqual([false, false, false]);
  expect(open).toBe(0);
});

it("pastes in this app's own pages only into a field that takes any text", () => {
  const takes = (activeElement: unknown) =>
    new Function("document", `return ${EDITABLE_FIELD}`)({ activeElement });
  const editor = { tagName: "DIV", isContentEditable: true };
  for (const field of [
    { tagName: "TEXTAREA" },
    { tagName: "INPUT", type: "text" },
    { tagName: "INPUT", type: "search" },
    editor,
    { tagName: "X-EDITOR", shadowRoot: { activeElement: editor } },
  ])
    expect(takes(field)).toBe(true);
  for (const field of [
    null,
    { tagName: "BODY" },
    { tagName: "BUTTON", type: "submit" },
    { tagName: "TEXTAREA", readOnly: true },
    { tagName: "INPUT", type: "text", disabled: true },
    { tagName: "INPUT", type: "date" },
    { tagName: "INPUT", type: "number" },
    { tagName: "INPUT", type: "checkbox" },
  ])
    expect(takes(field)).toBe(false);
});
