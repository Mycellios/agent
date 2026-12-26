// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { eventAgentContext, eventAgentSpace, saveEventAgentContext, withEventAgentHeaders } from "./event-demo-agent";
afterEach(() => { sessionStorage.clear(); localStorage.clear(); });
it("keeps the guest selector and workspace inside this tab without touching saved data", () => {
    expect(withEventAgentHeaders().has("x-mycellios-demo-event")).toBe(false);
  saveEventAgentContext({ id: "test-only-event", spaceId: "guest-space", botId: "mico", endsAt: Date.now() + 1000 });
  expect(withEventAgentHeaders().get("x-mycellios-demo-event")).toBe("test-only-event");
  expect(eventAgentSpace()).toBe("guest-space");
  expect(localStorage).toHaveLength(0);
  sessionStorage.clear();
  expect(eventAgentContext()).toBeNull();
});
