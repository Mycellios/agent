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
      const input = { kind: "input", session, line: "value=hello" } as const;
      await expect(terminals.handle("two", root, input, confirm)).rejects.toThrow("expired");
      await terminals.handle("one", root, input, confirm);
      await terminals.handle(
        "one",
        root,
        { ...input, line: 'test ! -e /home && test ! -s .git && echo "$value $PWD" > result && cat result' },
        confirm,
      );
      let output = "";
      await vi.waitFor(async () => {
        const data = await terminals.handle("one", root, { kind: "poll", session }, confirm);
        output += data.text;
        expect(output).toContain("hello /work");
      });
      expect(await readFile(path.join(root, "result"), "utf8")).toBe("hello /work\n");
      expect(await readFile(path.join(root, ".git"), "utf8")).toBe("private metadata");
    } finally {
      terminals.stop("one");
      await rm(root, { recursive: true, force: true });
    }
  },
);
