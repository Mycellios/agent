// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { applyHostedChrome } from "./hosted-chrome";

describe("hosted sign-in chrome", () => {
  beforeEach(() => localStorage.clear());

  it("uses the saved dark appearance and Hebrew direction", () => {
    localStorage.setItem("mycellios.uiAppearance", "dark");
    localStorage.setItem("mycellios.uiLocale", "he");
    expect(applyHostedChrome(document.documentElement, localStorage, "light")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.lang).toBe("he");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("follows the system appearance by default and keeps explicit choices", () => {
    expect(applyHostedChrome(document.documentElement, localStorage, "dark")).toBe("dark");
    expect(applyHostedChrome(document.documentElement, localStorage, "light")).toBe("light");
    localStorage.setItem("mycellios.uiAppearance", "system");
    expect(applyHostedChrome(document.documentElement, localStorage, "dark")).toBe("dark");
    localStorage.setItem("mycellios.uiAppearance", "light");
    expect(applyHostedChrome(document.documentElement, localStorage, "dark")).toBe("light");
  });
});
