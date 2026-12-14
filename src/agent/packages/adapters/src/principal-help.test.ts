import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@mycellios/db";
import { escalateFailureToPrincipal, failureProposal, principalFailureNotice, PRINCIPAL_HELP_QUIET_MS } from "./principal-help.js";

const SIGN_IN = "The native agent needs you to sign in again. Check its account connection.";

describe("what the principal Mico proposes", () => {
  it("points a sign-in at the account and a provider failure at backup models", () => {
    expect(failureProposal(SIGN_IN)).toMatch(/Sign in again/);
    expect(failureProposal("This model's context window is too small. Choose another model.")).toMatch(/Choose another model|larger context/);
    expect(failureProposal("Something nobody has seen before")).toMatch(/Open its chat/);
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
  return { prisma: prisma as unknown as PrismaClient, create, bot: prisma.bot };
}

const run = (trigger: string) => ({ id: "run-1", spaceId: "space", userId: "user", trigger });

describe("telling the principal Mico", () => {
  it("never tells about helpers' turns, the principal itself or a person without a roster", async () => {
    const a = fake();
    expect(await escalateFailureToPrincipal({ prisma: a.prisma }, run("delegated_task"), { id: "bruno", name: "Bruno" }, SIGN_IN)).toBe(false);
    expect(a.bot.findFirst).not.toHaveBeenCalled();
    expect(await escalateFailureToPrincipal({ prisma: fake().prisma }, run("user"), { id: "principal", name: "Principal" }, SIGN_IN)).toBe(false);
    expect(await escalateFailureToPrincipal({ prisma: fake({ principal: null }).prisma }, run("user"), { id: "bruno", name: "Bruno" }, SIGN_IN)).toBe(false);
  });

  it("posts one quiet system notice per failing Mico and quiet period", async () => {
    const now = 3 * PRINCIPAL_HELP_QUIET_MS + 5;
    const posted = fake();
    expect(await escalateFailureToPrincipal({ prisma: posted.prisma }, run("webhook"), { id: "bruno", name: "Bruno" }, SIGN_IN, now)).toBe(true);
    expect(posted.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ threadId: "thread-p", role: "system", clientNonce: "failure-help:bruno:3" }),
    }));
    const again = fake({ duplicate: true });
    expect(await escalateFailureToPrincipal({ prisma: again.prisma }, run("webhook"), { id: "bruno", name: "Bruno" }, SIGN_IN, now)).toBe(false);
  });
});
