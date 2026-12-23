import { describe, expect, it, vi } from "vitest";
const { messageBot } = vi.hoisted(() => ({ messageBot: vi.fn() }));
vi.mock("./bot-messages.js", () => ({ messageBot }));
import { modelFallbackFailure } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { escalateFailureToPrincipal, failureProposal, principalFailureNotice, PRINCIPAL_HELP_QUIET_MS } from "./principal-help.js";

const SIGN_IN = "The native agent needs you to sign in again. Check its account connection.";

describe("what the principal Mico proposes", () => {
  it("points a sign-in at the account and a provider failure at backup models", () => {
    expect(failureProposal(SIGN_IN)).toMatch(/Sign in again/);
    expect(failureProposal("This model's context window is too small. Choose another model.")).toMatch(/Choose another model|larger context/);
    expect(failureProposal("Something nobody has seen before")).toMatch(/Open its chat/);
  });

  it.each(["429 quota exhausted", "401 Invalid API key", "The model hit its output limit before writing a response."])("reports exhausted backups after %s without exposing diagnostics", primary => {
    const failure = modelFallbackFailure(primary, [
      { provider: "a", modelId: "one", status: "failed", reason: "402 private diagnostic" },
      { provider: "b", modelId: "two", status: "skipped", reason: "private diagnostic" },
    ]);
    const notice = principalFailureNotice("Ivan", failure);
    expect(notice).toContain("1 failed, 1 skipped");
    expect(notice).not.toMatch(/private diagnostic|Add backup models/);
    if (primary.startsWith("401")) expect(notice).toContain("Sign in again");
  });

  it("names the Mico, says what happened and stays short", () => {
    const text = principalFailureNotice("Bruno", SIGN_IN);
    expect(text.startsWith("Bruno stopped and needs you.")).toBe(true);
    expect(text).toContain("Sign in again");
    expect(principalFailureNotice("", "x".repeat(2000)).length).toBeLessThanOrEqual(500);
  });
});

function fake(options: { principal?: { id: string; thread: { id: string } } | null; duplicate?: boolean } = {}) {
  const create = vi.fn(async () => {
    if (options.duplicate) throw Object.assign(new Error("unique"), { code: "P2002" });
    return { id: "message-1" };
  });
  const tx = { thread: { update: vi.fn(async () => ({ nextMessageSeq: 2, deleteAfter: null, title: null })) }, message: { create }, event: { create: vi.fn() }, run: { findUnique: vi.fn() } };
  const prisma = {
    bot: { findFirst: vi.fn(async () => options.principal === undefined ? { id: "principal", thread: { id: "thread-p" } } : options.principal) },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(tx)),
  };
  return { deps: { prisma, events: {}, jobs: {} } as unknown as Parameters<typeof escalateFailureToPrincipal>[0], create, bot: prisma.bot };
}

const run = (trigger: string) => ({ id: "run-1", spaceId: "space", threadId: "thread-b", userId: "user", trigger });
const bruno = { id: "bruno", name: "Bruno" };

describe("telling the principal Mico", () => {
  it("never tells about a message chain, the principal itself or a person without a roster", async () => {
    messageBot.mockReset();
    const a = fake();
    expect(await escalateFailureToPrincipal(a.deps, run("bot_message"), bruno, SIGN_IN)).toBe(false);
    expect(a.bot.findFirst).not.toHaveBeenCalled();
    expect(await escalateFailureToPrincipal(fake().deps, run("user"), { id: "principal", name: "Principal" }, SIGN_IN)).toBe(false);
    expect(await escalateFailureToPrincipal(fake({ principal: null }).deps, run("user"), bruno, SIGN_IN)).toBe(false);
    expect(messageBot).not.toHaveBeenCalled();
  });

  it("wakes the principal with the failure, once per failing Mico and quiet period, expecting no reply", async () => {
    messageBot.mockReset().mockResolvedValue({ ok: true });
    const now = 3 * PRINCIPAL_HELP_QUIET_MS + 5;
    expect(await escalateFailureToPrincipal(fake().deps, run("delegated_task"), bruno, SIGN_IN, now)).toBe(true);
    const [, sentRun, sender, input, options] = messageBot.mock.calls[0]!;
    expect(sentRun).toMatchObject({ id: "run-1", botId: "bruno", threadId: "thread-b" });
    expect(sender).toEqual(bruno);
    expect(input).toMatchObject({ bot_id: "principal", intent: "fyi", deliveryKey: "failure-help:bruno:3" });
    expect(input.message).toContain("Bruno stopped and needs you.");
    expect(options).toMatchObject({ allowTerminalSource: true, forceUnread: true });
    expect(options.wakePrompt).toContain("<failure_report");
    expect(options.wakePrompt).toContain("Sign in again");
    expect(options.wakePrompt).toContain("Never repeat an action that may already have run");
  });

  it("does not count a delivery it already made in the quiet period", async () => {
    messageBot.mockReset().mockResolvedValue({ ok: true, replayed: true });
    expect(await escalateFailureToPrincipal(fake().deps, run("user"), bruno, SIGN_IN)).toBe(false);
  });

  it("posts the same facts as a plain notice when the message cannot be delivered", async () => {
    messageBot.mockReset().mockResolvedValue({ ok: false, error: "limit" });
    const f = fake();
    expect(await escalateFailureToPrincipal(f.deps, run("user"), bruno, SIGN_IN, 3 * PRINCIPAL_HELP_QUIET_MS)).toBe(true);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ threadId: "thread-p", role: "system", clientNonce: "failure-help-notice:bruno:3" }),
    }));
    messageBot.mockReset().mockRejectedValue(new Error("db down"));
    expect(await escalateFailureToPrincipal(fake().deps, run("user"), bruno, SIGN_IN)).toBe(false);
  });
});
