// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusInlineEditor, installFocusInput } from "./focus-input";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
function setup(mobile = true) {
  vi.stubGlobal("matchMedia", () => ({ matches: mobile }));
  document.body.innerHTML = '<label for="message">Message</label><textarea id="message"></textarea><button>Menu</button><input id="search">';
  dispose = installFocusInput();
  return { field: document.querySelector("textarea")!, menu: document.querySelector("button")!, search: document.querySelector("input")! };
}
function tap(element: Element) { element.dispatchEvent(new Event("pointerdown", { bubbles: true })); }
describe("mobile typing intent", () => {
  it("requires a field tap and hides the keyboard on other actions without losing the draft", () => {
    const { field, menu, search } = setup();
    field.value = "Unsent draft";
    field.focus(); expect(document.activeElement).not.toBe(field);
    tap(field); field.focus(); expect(document.activeElement).toBe(field);
    tap(menu); expect(document.activeElement).not.toBe(field);
    field.focus(); expect(document.activeElement).not.toBe(field);
    search.focus(); expect(document.activeElement).not.toBe(search);
    tap(search); search.focus(); expect(document.activeElement).toBe(search);
    expect(field.value).toBe("Unsent draft");
  });
  it("admits only the editor opened for typing and forgets it on a tap elsewhere", () => {
    const { menu, field, search } = setup();
    tap(menu);
    focusInlineEditor(search);
    expect(document.activeElement).toBe(search);
    field.focus();
    expect(document.activeElement).not.toBe(field);
    tap(menu);
    search.focus();
    expect(document.activeElement).not.toBe(search);
    focusInlineEditor(null);
  });
  it("keeps typing open for controls beside the field", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    document.body.innerHTML = '<fieldset><textarea></textarea><button>Send</button></fieldset><button>Menu</button>';
    dispose = installFocusInput();
    const field = document.querySelector("textarea")!;
    const [send, menu] = document.querySelectorAll("button");
    tap(field); field.focus();
    tap(send!); expect(document.activeElement).toBe(field);
    field.blur(); field.focus(); expect(document.activeElement).toBe(field);
    tap(menu!); expect(document.activeElement).not.toBe(field);
  });
  it("supports labels and hardware keyboard navigation", () => {
    const { field, search } = setup();
    tap(document.querySelector("label")!); field.focus(); expect(document.activeElement).toBe(field);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    search.focus(); expect(document.activeElement).toBe(search);
  });
  it("redirects only a matching touch on a password field, never a cancel or keyboard action", () => {
    setup();
    document.body.innerHTML =
      '<form data-credential-form><div data-slot="input-reveal"><input type="password"><button type="button">Show</button></div></form>';
    const field = document.querySelector("input")!;
    const reveal = document.querySelector("button")!;
    const clicked = vi.fn();
    reveal.addEventListener("click", clicked);
    const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => field });
    const touch = (type: string, pointerId = 5) =>
      reveal.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
          pointerId,
          detail: 1,
        }),
      );
    try {
      touch("pointerdown");
      expect(document.activeElement).not.toBe(field);
      expect(touch("click")).toBe(false);
      expect(document.activeElement).toBe(field);
      expect(clicked).not.toHaveBeenCalled();
      field.blur();
      touch("pointerdown");
      touch("pointercancel");
      expect(touch("click")).toBe(true);
      touch("pointerdown");
      expect(touch("click", 6)).toBe(true);
      touch("pointerdown");
      reveal.click();
      expect(clicked).toHaveBeenCalledTimes(3);
      expect(document.activeElement).not.toBe(field);
    } finally {
      if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
  it("preserves desktop autofocus", () => {
    const { field } = setup(false);
    field.focus(); expect(document.activeElement).toBe(field);
  });
});
