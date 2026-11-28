// @vitest-environment jsdom
import type { LearnedSkillBlock } from "@mycellios/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ saveLearned: vi.fn(), dismissLearned: vi.fn() }));
vi.mock("../lib/space-rpc", () => ({
  useSpaceRpc: () => ({
    agentSkills: { saveLearned: mocks.saveLearned, dismissLearned: mocks.dismissLearned },
  }),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, i) => `${text}${i ? values[i - 1] : ""}${part}`, ""),
  }),
}));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({
    variant: _,
    size: __,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button {...props} />
  ),
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Label: ({ htmlFor, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
    // biome-ignore lint/a11y/noLabelWithoutControl: test double of the kit Label; the card passes htmlFor.
    <label htmlFor={htmlFor} {...props} />
  ),
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
}));

import { LearnedSkillCard } from "./LearnedSkillCard";

const block: LearnedSkillBlock = {
  kind: "learned_skill",
  proposalId: "review",
  action: "create",
  name: "Weekly Report",
  description: "Use when preparing the weekly report.",
  body: "1. Collect changes.\n2. Group them by area.",
  reason: "correction",
  status: "pending",
};

let root: Root,
  container: HTMLDivElement,
  location = "";
function Where() {
  const current = useLocation();
  location = `${current.pathname}${current.search}`;
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.saveLearned.mockReset();
  mocks.dismissLearned.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
async function show(value: LearnedSkillBlock) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/app/mico?task=t1"]}>
        <LearnedSkillCard messageId="message-1" block={value} />
        <Where />
      </MemoryRouter>,
    ),
  );
}
function button(label: string) {
  const match = [...container.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!match) throw new Error(`Missing ${label}`);
  return match;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows the proposal and saves it only when the person chooses Save", async () => {
  mocks.saveLearned.mockResolvedValue({
    status: "saved",
    skillId: "skill-1",
    name: "Weekly Report",
  });
  await show(block);
  expect(container.textContent).toContain("Weekly Report");
  expect(container.textContent).toContain("Group them by area");
  expect(mocks.saveLearned).not.toHaveBeenCalled();
  await click("Save skill");
  expect(mocks.saveLearned).toHaveBeenCalledWith({ messageId: "message-1" });
  expect(container.textContent).toContain("Saved the skill Weekly Report");
  await click("Open skill");
  expect(location).toBe("/app/mico?view=marketplace&market=skills&skill=skill-1");
});

it("Edit sends the person's version and refuses an invalid one locally", async () => {
  mocks.saveLearned.mockResolvedValue({
    status: "saved",
    skillId: "skill-1",
    name: "Status Report",
  });
  await show(block);
  await click("Edit");
  const [name] = container.querySelectorAll("input");
  await type(name!, "");
  await click("Save skill");
  expect(mocks.saveLearned).not.toHaveBeenCalled();
  expect(container.querySelector("[role=alert]")).not.toBeNull();
  await type(name!, "Status Report");
  await click("Save skill");
  expect(mocks.saveLearned).toHaveBeenCalledWith({
    messageId: "message-1",
    edited: { name: "Status Report", description: block.description, body: block.body },
  });
});

it("Dismiss closes the card without saving, and a refused save shows its reason", async () => {
  mocks.dismissLearned.mockResolvedValue({ status: "dismissed", name: "Weekly Report" });
  mocks.saveLearned.mockRejectedValue(new Error('A skill named "Weekly Report" already exists.'));
  await show(block);
  await click("Save skill");
  expect(container.querySelector("[role=alert]")?.textContent).toBeTruthy();
  await click("Dismiss");
  expect(mocks.dismissLearned).toHaveBeenCalledWith({ messageId: "message-1" });
  expect(container.textContent).toContain("Skill suggestion dismissed");
});

it("an automatic skill shows a short note that opens it", async () => {
  await show({ ...block, status: "saved", savedSkillId: "skill-9", automatic: true });
  expect(container.querySelector("[data-testid=learned-skill-card]")).toBeNull();
  expect(container.textContent).toContain("Learned the skill Weekly Report");
  await click("Open skill");
  expect(location).toContain("skill=skill-9");
});
