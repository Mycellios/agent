// @vitest-environment jsdom
import type { ProductEvent } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { usePendingThreadSends } from "./use-pending-thread-sends";

it("confirms delivery immediately when the exact durable user message arrives", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let pending: ReturnType<typeof usePendingThreadSends>;
  function Harness() {
    pending = usePendingThreadSends("account/space", null);
    return null;
  }

  try {
    act(() => root.render(<Harness />));
    const event: ProductEvent = {
      id: "event",
      spaceId: "space",
      botId: "mico",
      seq: 1,
      createdAt: "2026-12-03T00:00:00Z",
      type: "thread.message.created",
      threadId: "chat",
      payload: { role: "user", clientNonce: "submission" },
    };
    act(() => {
      const receipt = pending.begin({
        scope: "account/space", threadId: "chat", nonce: "submission", text: "Ready", attachments: [],
      });
      pending.observe({ ...event, threadId: "another-chat" });
      pending.observe({ ...event, payload: { role: "user", clientNonce: 1 } });
      expect(receipt.confirmed).toBe(false);
      pending.observe(event);
      // A failed HTTP response can inspect the receipt before React commits.
      expect(receipt.confirmed).toBe(true);
    });
    expect(pending!.all).toEqual([]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps a send's motion after the durable row replaces the local one", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let pending: ReturnType<typeof usePendingThreadSends>;
  function Harness() {
    pending = usePendingThreadSends("account/space", null);
    return null;
  }

  try {
    act(() => root.render(<Harness />));
    const origin = { x: 40, y: 600 };
    act(() => {
      pending.begin({
        scope: "account/space", threadId: "chat", nonce: "sent", text: "Hello", attachments: [],
        startedAt: 12, origin,
      });
      pending.observe({
        id: "event", spaceId: "space", botId: "mico", seq: 1, createdAt: "2026-12-03T00:00:00Z",
        type: "thread.message.created", threadId: "chat",
        payload: { role: "user", clientNonce: "sent", messageId: "message-1" },
      });
    });
    expect(pending!.all).toEqual([]);
    expect(pending!.sendMotion("chat", "message-1")).toMatchObject({ nonce: "sent", startedAt: 12, origin });
    expect(pending!.sendMotion("another-chat", "message-1")).toBeUndefined();
    act(() => pending.observe({
      id: "cleared", spaceId: "space", botId: "mico", seq: 2, createdAt: "2026-12-03T00:00:01Z",
      type: "thread.cleared", threadId: "chat", payload: {},
    } as ProductEvent));
    expect(pending!.sendMotion("chat", "message-1")).toBeUndefined();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
