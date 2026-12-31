import { createRequire } from "node:module";

/**
 * The three things dictation needs from the OS keyboard, asked only at the moment they are
 * needed: is the shortcut still held, which window has the focus, and press Paste. There is
 * no key listener, so nothing the person types is ever seen.
 */
export interface DictationKeyboard {
  /** Whether the shortcut's modifiers (or its function key alone) are still down. */
  held(shortcut: string): boolean;
  /** Whether any modifier is down, whoever pressed it: it would change what Paste does. */
  modifiers(): boolean;
  /** Identifies the focused window; only compared with a later value. */
  focused(): string;
  /** Presses the platform's Paste shortcut. False when the OS refused it. */
  paste(): boolean | Promise<boolean>;
}

type Koffi = typeof import("koffi");
type Codes = { modifiers: Record<string, number[]>; functionKey: (number: number) => number };

/** Codes that must all be down (one of each group) for the shortcut to count as held. */
export function shortcutGroups(shortcut: string, codes: Codes): number[][] {
  const names = shortcut.split("+");
  const key = names.pop()!;
  if (names.length) return names.map((name) => codes.modifiers[name] ?? []);
  return [[codes.functionKey(Number(key.slice(1)))]];
}

/** Whether Windows lets this process type in a window: never in one with a higher integrity level. */
export function windowsInputCheck(koffi: Koffi): (window: number | bigint) => boolean {
  const user32 = koffi.load("user32.dll");
  const kernel32 = koffi.load("kernel32.dll");
  const advapi32 = koffi.load("advapi32.dll");
  const windowProcess = user32.func(
    "uint32_t __stdcall GetWindowThreadProcessId(uintptr_t window, _Out_ uint32_t *process)",
  );
  const openProcess = kernel32.func(
    "uintptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t process)",
  );
  const closeHandle = kernel32.func("int __stdcall CloseHandle(uintptr_t handle)");
  const openToken = advapi32.func(
    "int __stdcall OpenProcessToken(uintptr_t process, uint32_t access, _Out_ uintptr_t *token)",
  );
  const tokenInformation = advapi32.func(
    "int __stdcall GetTokenInformation(uintptr_t token, int kind, _Out_ uint8_t *value, uint32_t length, _Out_ uint32_t *used)",
  );
  /** The process's integrity level, or undefined when Windows does not let this app see it. */
  const level = (id: number): number | undefined => {
    const handle = openProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, id);
    if (!handle) return undefined;
    try {
      const token = [0];
      if (!openToken(handle, 8 /* TOKEN_QUERY */, token)) return undefined;
      try {
        const value = Buffer.alloc(128),
          used = [0];
        if (!tokenInformation(token[0], 25 /* TokenIntegrityLevel */, value, value.length, used))
          return undefined;
        // The label's SID closes the structure and the level is the SID's last number.
        return used[0]! >= 4 ? value.readUInt32LE(used[0]! - 4) : undefined;
      } finally {
        closeHandle(token[0]);
      }
    } finally {
      closeHandle(handle);
    }
  };
  return (window) => {
    const id = [0];
    if (!window || !windowProcess(window, id) || !id[0]) return false;
    if (id[0] === process.pid) return true;
    const own = level(process.pid),
      target = level(id[0]);
    return own !== undefined && target !== undefined && target <= own;
  };
}

function windowsKeyboard(koffi: Koffi): DictationKeyboard {
  const user32 = koffi.load("user32.dll");
  const down = user32.func("int16_t __stdcall GetAsyncKeyState(int key)");
  const foreground = user32.func("uintptr_t __stdcall GetForegroundWindow()");
  const mouse = koffi.struct({
    dx: "long",
    dy: "long",
    data: "uint32_t",
    flags: "uint32_t",
    time: "uint32_t",
    extra: "uintptr_t",
  });
  const keyboard = koffi.struct({
    vk: "uint16_t",
    scan: "uint16_t",
    flags: "uint32_t",
    time: "uint32_t",
    extra: "uintptr_t",
  });
  const input = koffi.struct({ type: "uint32_t", data: koffi.union({ mouse, keyboard }) });
  const send = user32.func("__stdcall", "SendInput", "uint32_t", [
    "uint32_t",
    koffi.pointer(input),
    "int",
  ]);
  const codes: Codes = {
    modifiers: {
      Control: [0x11],
      Alt: [0x12],
      Shift: [0x10],
      Command: [0x5b, 0x5c],
      Super: [0x5b, 0x5c],
    },
    functionKey: (number) => 0x6f + number,
  };
  const allowsInput = windowsInputCheck(koffi);
  const isDown = (code: number) => (down(code) & 0x8000) !== 0;
  const key = (vk: number, up: boolean) => ({
    type: 1,
    data: { keyboard: { vk, scan: 0, flags: up ? 2 : 0, time: 0, extra: 0 } },
  });
  return {
    held: (shortcut) => shortcutGroups(shortcut, codes).every((group) => group.some(isDown)),
    modifiers: () => Object.values(codes.modifiers).flat().some(isDown),
    focused: () => String(foreground() || ""),
    paste() {
      // SendInput reports success even when Windows drops the keys on their way to an app
      // running as administrator; the caller then leaves the text on the clipboard.
      if (!allowsInput(foreground())) return false;
      const events = [key(0x11, false), key(0x56, false), key(0x56, true), key(0x11, true)];
      const sent = send(events.length, events, koffi.sizeof(input));
      // Never leave Control pressed for the person after a partial send.
      if (sent > 0 && sent < events.length)
        send(2, [key(0x56, true), key(0x11, true)], koffi.sizeof(input));
      return sent === events.length;
    },
  };
}

function macKeyboard(koffi: Koffi): DictationKeyboard {
  const services = koffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const foundation = koffi.load(
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
  );
  const objc = koffi.load("/usr/lib/libobjc.A.dylib");
  const flags = services.func("uint64_t CGEventSourceFlagsState(int32_t state)");
  const keyState = services.func("bool CGEventSourceKeyState(int32_t state, uint16_t key)");
  const create = services.func(
    "void *CGEventCreateKeyboardEvent(void *source, uint16_t key, bool down)",
  );
  const setFlags = services.func("void CGEventSetFlags(void *event, uint64_t flags)");
  const post = services.func("void CGEventPost(uint32_t tap, void *event)");
  const release = foundation.func("void CFRelease(void *value)");
  const getClass = objc.func("void *objc_getClass(const char *name)");
  const selector = objc.func("void *sel_registerName(const char *name)");
  const object = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const integer = objc.func("objc_msgSend", "int", ["void *", "void *"]);
  const masks: Record<string, number> = {
    Shift: 0x20000,
    Control: 0x40000,
    Alt: 0x80000,
    Command: 0x100000,
    Super: 0x100000,
  };
  const functionKeys = [
    122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90,
  ];
  const current = () => Number(flags(0));
  return {
    held(shortcut) {
      const names = shortcut.split("+");
      const key = names.pop()!;
      if (names.length) return names.every((name) => (current() & masks[name]!) !== 0);
      const code = functionKeys[Number(key.slice(1)) - 1];
      return code !== undefined && Boolean(keyState(0, code));
    },
    modifiers: () => (current() & 0x1e0000) !== 0,
    focused() {
      const workspace = object(getClass("NSWorkspace"), selector("sharedWorkspace"));
      const application = workspace && object(workspace, selector("frontmostApplication"));
      return application ? String(integer(application, selector("processIdentifier"))) : "";
    },
    paste() {
      const events = [create(null, 9, true), create(null, 9, false)];
      try {
        if (!events.every(Boolean)) return false;
        for (const event of events) {
          setFlags(event, 0x100000);
          post(0, event);
        }
        return true;
      } finally {
        for (const event of events) if (event) release(event);
      }
    },
  };
}

function x11Keyboard(koffi: Koffi): DictationKeyboard | undefined {
  const x11 = koffi.load("libX11.so.6");
  const xtest = koffi.load("libXtst.so.6");
  const display = x11.func("void *XOpenDisplay(const char *name)")(null);
  if (!display) return undefined;
  const keycode = x11.func("uint8_t XKeysymToKeycode(void *display, unsigned long keysym)");
  const keymap = x11.func("int XQueryKeymap(void *display, _Out_ uint8_t *keys)");
  const focus = x11.func(
    "int XGetInputFocus(void *display, _Out_ unsigned long *window, _Out_ int *revert)",
  );
  const flush = x11.func("int XSync(void *display, int discard)");
  const fake = xtest.func(
    "int XTestFakeKeyEvent(void *display, unsigned int key, int down, unsigned long delay)",
  );
  const code = (keysym: number) => Number(keycode(display, keysym));
  const codes: Codes = {
    modifiers: {
      Shift: [0xffe1, 0xffe2].map(code),
      Control: [0xffe3, 0xffe4].map(code),
      Alt: [0xffe9, 0xffea].map(code),
      Command: [0xffeb, 0xffec].map(code),
      Super: [0xffeb, 0xffec].map(code),
    },
    functionKey: (number) => code(0xffbd + number),
  };
  const pressed = () => {
    const keys = Buffer.alloc(32);
    keymap(display, keys);
    return (key: number) => key > 0 && ((keys[key >> 3]! >> (key & 7)) & 1) === 1;
  };
  return {
    held(shortcut) {
      const down = pressed();
      return shortcutGroups(shortcut, codes).every((group) => group.some(down));
    },
    modifiers() {
      const down = pressed();
      return Object.values(codes.modifiers).flat().some(down);
    },
    focused() {
      const window = [0],
        revert = [0];
      focus(display, window, revert);
      return String(window[0] || "");
    },
    paste() {
      const control = code(0xffe3),
        v = code(0x76);
      if (!control || !v) return false;
      const sent = (
        [
          [control, 1],
          [v, 1],
          [v, 0],
          [control, 0],
        ] as const
      ).map(([key, down]) => fake(display, key, down, 0));
      flush(display, 0);
      return sent.every(Boolean);
    },
  };
}

/** Undefined where the OS offers no such access (Wayland, a missing library): dictation then toggles and copies. */
export function createDictationKeyboard(
  platform = process.platform,
  env = process.env,
): DictationKeyboard | undefined {
  try {
    const koffi: Koffi = createRequire(import.meta.url)("koffi");
    if (platform === "win32") return windowsKeyboard(koffi);
    if (platform === "darwin") return macKeyboard(koffi);
    if (
      platform === "linux" &&
      env.DISPLAY &&
      env.XDG_SESSION_TYPE !== "wayland" &&
      !env.WAYLAND_DISPLAY
    )
      return x11Keyboard(koffi);
  } catch {
    /* Dictation still works with a toggle and the clipboard. */
  }
  return undefined;
}
