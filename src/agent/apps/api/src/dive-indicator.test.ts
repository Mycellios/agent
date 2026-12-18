import { afterEach, expect, it, vi } from "vitest";
import { lensActivity } from "./lens-indicator.js";

afterEach(() => { vi.useRealTimers(); });

it("follows voice, action, verification and speech across turns", () => {
  vi.useFakeTimers();
  const hud = lensActivity();
  hud.send("ready");
  expect(hud.value()).toBe(0);
  hud.send("task:listening");
  expect(hud.value()).toBe(1);
  hud.send("task:thinking");
  expect(hud.value()).toBe(2);
  hud.send("action:pending");
  expect(hud.value()).toBe(3);
  hud.send("action:checking");
  hud.send("frame:41");
  expect(hud.value()).toBe(4);
  hud.send("action:sent");
  hud.send(new ArrayBuffer(48000));
  hud.send("task:ready");
  expect(hud.value()).toBe(5);
  hud.send("task:listening");
  expect(hud.value()).toBe(1);
  hud.send("task:thinking");
  vi.advanceTimersByTime(9100);
  expect(hud.value()).toBe(6);
  hud.send("task:stopped");
  expect(hud.value()).toBe(10);
  hud.receive(new ArrayBuffer(1280));
  expect(hud.value()).toBe(0);
});

it("distinguishes keyboard input, blocked actions and missing mic packets", () => {
  vi.useFakeTimers();
  const hud = lensActivity();
  hud.send("ready");
  hud.receive("mode:text");
  hud.send("frame:1");
  expect(hud.value()).toBe(9);
  hud.send("action:denied");
  expect(hud.value()).toBe(7);
  vi.advanceTimersByTime(5100);
  expect(hud.value()).toBe(9);
  hud.receive("mode:voice");
  expect(hud.value()).toBe(0);
  vi.advanceTimersByTime(2600);
  expect(hud.value()).toBe(10);
});
