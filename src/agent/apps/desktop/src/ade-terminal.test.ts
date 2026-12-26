import { expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AdeTerminals } from "./ade-terminal.js";

it("never starts without native confirmation", async () => {
  const terminals = new AdeTerminals();
  await expect(
    terminals.handle("one", "/unused", { kind: "terminal" }, async () => {
      throw Error("cancelled");
    }),
  ).rejects.toThrow("cancelled");
});
it.runIf(process.env.MYCELLIOS_TEST_ADE_BWRAP === "1")(
  "runs an isolated session and prevents cross-thread input",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ade-terminal-"));
    const terminals = new AdeTerminals(),
      confirm = async () => {};
    try {
      await writeFile(path.join(root, ".git"), "private metadata");
      const session = (await terminals.handle("one", root, { kind: "terminal" }, confirm)).session!;
      const input = {
        kind: "input",
        session,
        line: 'test -t 0 && test -t 1 && test "$(ulimit -n)" = 512 && value=hello',
      } as const;
      await expect(terminals.handle("two", root, input, confirm)).rejects.toThrow("expired");
      await terminals.handle("one", root, input, confirm);
      await terminals.handle(
        "one",
        root,
        {
          ...input,
          line: 'test ! -e /home && test ! -s .git && echo "$value $PWD" > result && cat result',
        },
        confirm,
      );
      let output = "";
      await vi.waitFor(async () => {
        const data = await terminals.handle("one", root, { kind: "poll", session }, confirm);
        output += data.text;
        expect(output).toContain("hello /work");
      });
      expect((await terminals.handle("one", root, { kind: "resume" }, confirm)).session).toBe(session);
      expect((await terminals.handle("two", root, { kind: "resume" }, confirm)).session).toBeUndefined();
      expect((await terminals.handle("one", root, { kind: "poll", session }, confirm)).text).toContain(
        "hello /work",
      );
      await terminals.handle("one", root, { ...input, line: "touch running && sleep 30" }, confirm);
      await vi.waitFor(() => readFile(path.join(root, "running")));
      await terminals.handle("one", root, { kind: "interrupt", session }, confirm);
      await terminals.handle("one", root, { ...input, line: "echo resumed > interrupted" }, confirm);
      await vi.waitFor(async () =>
        expect(await readFile(path.join(root, "interrupted"), "utf8")).toBe("resumed\n"),
      );
      expect(await readFile(path.join(root, "result"), "utf8")).toBe("hello /work\n");
      expect(await readFile(path.join(root, ".git"), "utf8")).toBe("private metadata");
    } finally {
      terminals.stop("one");
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.env.MYCELLIOS_TEST_ADE_BWRAP === "1")(
  "expires idle sessions and revokes detached sessions",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ade-lease-"));
    const terminals = new AdeTerminals(),
      confirm = async () => {};
    await writeFile(path.join(root, ".git"), "metadata");
    vi.useFakeTimers();
    try {
      await terminals.handle("one", root, { kind: "terminal" }, confirm, async () => {
        throw Error("disconnected");
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect((await terminals.handle("one", root, { kind: "resume" }, confirm)).session).toBeUndefined();
      const { session } = await terminals.handle("one", root, { kind: "terminal" }, confirm);
      await vi.advanceTimersByTimeAsync(14 * 60_000);
      expect((await terminals.handle("one", root, { kind: "resume" }, confirm)).session).toBe(session);
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await terminals.handle("one", root, { kind: "resume" }, confirm)).session).toBeUndefined();
      await terminals.handle("one", root, { kind: "terminal" }, confirm);
      terminals.stopAll();
      expect((await terminals.handle("one", root, { kind: "resume" }, confirm)).session).toBeUndefined();
    } finally {
      terminals.stopAll();
      vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  },
);
