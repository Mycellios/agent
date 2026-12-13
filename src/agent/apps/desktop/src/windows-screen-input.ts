import { createRequire } from "node:module";
import type { NativeScreenInput } from "@mycellios/contracts";

type Point = { x: number; y: number };
type Bounds = { x: number; y: number; width: number; height: number };
const NAVIGATION_KEYS: Record<string, number> = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, Escape: 0x1b,
  PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  Insert: 0x2d, Delete: 0x2e,
};

export function createWindowsScreenInput() {
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const user32 = koffi.load("user32.dll");
  const mouse = koffi.struct({
    dx: "long", dy: "long", data: "uint32_t", flags: "uint32_t", time: "uint32_t", extra: "uintptr_t",
  });
  const keyboard = koffi.struct({
    vk: "uint16_t", scan: "uint16_t", flags: "uint32_t", time: "uint32_t", extra: "uintptr_t",
  });
  const input = koffi.struct({ type: "uint32_t", data: koffi.union({ mouse, keyboard }) });
  const rect = koffi.struct({ left: "long", top: "long", right: "long", bottom: "long" });
  const send = user32.func("__stdcall", "SendInput", "uint32_t", ["uint32_t", koffi.pointer(input), "int"]);
  const metric = user32.func("int __stdcall GetSystemMetrics(int index)");
  const foreground = user32.func("uintptr_t __stdcall GetForegroundWindow()");
  const getRect = user32.func("__stdcall", "GetWindowRect", "int", ["uintptr_t", koffi.out(koffi.pointer(rect))]);
  const size = koffi.sizeof(input);
  const mouseEvent = (flags: number, data = 0, dx = 0, dy = 0) =>
    ({ type: 0, data: { mouse: { dx, dy, flags, data: data >>> 0, time: 0, extra: 0 } } });
  const keyEvent = (vk: number, scan: number, flags: number) =>
    ({ type: 1, data: { keyboard: { vk, scan, flags, time: 0, extra: 0 } } });

  return (event: NativeScreenInput, bounds: Bounds, toPhysical: (point: Point) => Point): boolean => {
    if (event.kind !== "key") {
      // SM_X/Y/CX/CYVIRTUALSCREEN include the origin and dimensions of all displays.
      const left = metric(76), top = metric(77), width = metric(78), height = metric(79);
      if (width <= 0 || height <= 0) return false;
      const moveTo = (point: Point) => {
        const { x, y } = toPhysical({
          x: bounds.x + Math.round(point.x * (bounds.width - 1)),
          y: bounds.y + Math.round(point.y * (bounds.height - 1)),
        });
        // Absolute movement on the virtual desktop with separate move events for drags.
        return mouseEvent(0xe001, 0,
          Math.floor(65536 * (x - left + 0.5) / width),
          Math.floor(65536 * (y - top + 0.5) / height));
      };
      if (event.kind === "drag") {
        const down = mouseEvent(0x0002);
        const up = mouseEvent(0x0004);
        const moves = [0.25, 0.5, 0.75, 1].map(step => moveTo({
          x: event.from.x + (event.to.x - event.from.x) * step,
          y: event.from.y + (event.to.y - event.from.y) * step,
        }));
        const events = [moveTo(event.from), down, ...moves, up];
        const sent = send(events.length, events, size);
        if (sent >= 2 && sent < events.length) send(1, [up], size);
        return sent === events.length;
      }
      const move = moveTo(event);
      if (event.kind === "wheel") return send(2, [move, mouseEvent(0x0800, -event.steps * 120)], size) === 2;
      const down = mouseEvent(event.button === "left" ? 0x0002 : 0x0008);
      const up = mouseEvent(event.button === "left" ? 0x0004 : 0x0010);
      const events = event.count === 2 ? [move, down, up, down, up] : [move, down, up];
      const sent = send(events.length, events, size);
      if (sent > 0 && sent % 2 === 0) send(1, [up], size);
      return sent === events.length;
    }

    // Keyboard follows focus, so refuse to type into a window on an unshared display.
    const window = foreground();
    const active = { left: 0, right: 0, top: 0, bottom: 0 };
    if (!window || !getRect(window, active)) return false;
    const start = toPhysical({ x: bounds.x, y: bounds.y });
    const end = toPhysical({ x: bounds.x + bounds.width - 1, y: bounds.y + bounds.height - 1 });
    const midX = (active.left + active.right) / 2;
    const midY = (active.top + active.bottom) / 2;
    if (midX < start.x || midX > end.x || midY < start.y || midY > end.y) return false;
    const printable = [...event.key].length === 1 && event.key.charCodeAt(0) >= 32;
    if (printable && !event.control && !event.alt) {
      const events = event.key.split("").flatMap(char => [
        keyEvent(0, char.charCodeAt(0), 0x04), keyEvent(0, char.charCodeAt(0), 0x06),
      ]);
      const sent = send(events.length, events, size);
      if (sent % 2 === 1) send(1, [events[sent]!], size);
      return sent === events.length;
    }
    const fromCode = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
    const vk = Object.hasOwn(NAVIGATION_KEYS, event.key)
      ? NAVIGATION_KEYS[event.key]!
      : fromCode ? (fromCode[1] ?? fromCode[2]!).charCodeAt(0) : 0;
    if (!vk) return false;
    const flags = vk >= 0x21 && vk <= 0x2e ? 0x01 : 0;
    const modifiers = [event.control ? 0x11 : 0, event.alt ? 0x12 : 0, event.shift ? 0x10 : 0].filter(Boolean);
    const releases = [keyEvent(vk, 0, flags | 0x02), ...[...modifiers].reverse().map(key => keyEvent(key, 0, 0x02))];
    const events = [...modifiers.map(key => keyEvent(key, 0, 0)), keyEvent(vk, 0, flags), ...releases];
    const sent = send(events.length, events, size);
    if (sent && sent < events.length) send(releases.length, releases, size);
    return sent === events.length;
  };
}
