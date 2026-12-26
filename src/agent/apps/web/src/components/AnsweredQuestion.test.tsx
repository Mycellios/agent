// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { AnsweredQuestion, questionExcerpt } from "./AnsweredQuestion";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
  }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("uses only the first line, truncated, in the row", () => {
  expect(questionExcerpt("First line?\nSecond line")).toBe("First line?");
  expect(questionExcerpt(`${"Long ".repeat(30)}?`)).toMatch(/…$/);
  expect(questionExcerpt("\n\n")).toBeUndefined();
});

it("keeps the answer on the right and folds the question behind a left row", () => {
  act(() =>
    root.render(
      <AnsweredQuestion answer="Paris" questionText="Which city?\nWith details" question={<span>Which city?</span>} />,
    ),
  );
  expect(container.querySelector("p")?.parentElement?.className).toContain("justify-end");
  const row = container.querySelector<HTMLButtonElement>('[data-testid="answered-question-row"]')!;
  expect(row.getAttribute("aria-expanded")).toBe("false");
  expect(row.textContent).toContain("Answered question · Which city?");
  expect(container.querySelector('[data-testid="answered-question-row"]')?.nextElementSibling).toBeNull();
  act(() => row.click());
  expect(row.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Which city?");
});

it("anchors the message actions beside the question, never beside the answer", () => {
  act(() =>
    root.render(
      <AnsweredQuestion
        answer={"One\nTwo\nThree\nFour"}
        questionText="Which city?"
        question={<span>Which city?</span>}
        actions={<div data-testid="actions" />}
      />,
    ),
  );
  const row = container.querySelector('[data-testid="answered-question-row"]')!;
  const actions = container.querySelector('[data-testid="actions"]')!;
  expect(actions.parentElement).toBe(row.parentElement);
  expect(actions.parentElement?.className).toContain("relative");
  expect(container.querySelector("p")?.parentElement?.contains(actions)).toBe(false);
});
