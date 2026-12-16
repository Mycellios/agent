import type {
  AdapterContext,
  CommandRequest,
  ComputerRef,
  ProcessEvent,
  SandboxProvider,
} from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { FakeMediaGenerationProvider } from "./media-generation-provider.js";
import {
  NativeComputerImageProvider,
  resolveRunMediaGeneration,
  selectRunMediaGeneration,
} from "./native-image-generation.js";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0u8AAAAASUVORK5CYII=";
const context: AdapterContext = {
  operationId: "image",
  traceId: "image",
  userId: "owner",
  spaceId: "space",
  botId: "bot",
  runId: "run",
  signal: new AbortController().signal,
};
const computer = {
  id: "pc",
  botId: "bot",
  kind: "desktop",
  providerRef: "host:owned",
} as ComputerRef;
function fixture(
  result: Record<string, unknown> = { mimeType: "image/png", data: png },
  exit = 0,
  later: [Record<string, unknown>, number][] = [],
) {
  const attempts = [[result, exit] as [Record<string, unknown>, number], ...later];
  let call = 0;
  const execute = vi.fn(async function* (
    _pc: ComputerRef,
    request: CommandRequest,
    received: AdapterContext,
  ): AsyncIterable<ProcessEvent> {
    expect(received.userId).toBe(context.userId);
    expect(received.spaceId).toBe(context.spaceId);
    const input = JSON.parse(Buffer.from(request.argv.at(-1)!, "base64").toString());
    const [current, code] = attempts[Math.min(call++, attempts.length - 1)]!;
    const line = JSON.stringify({ nonce: input.nonce, ...current });
    yield { type: "stderr", data: "private native diagnostic" };
    yield { type: "stdout", data: line.slice(0, 20) };
    yield { type: "stdout", data: line.slice(20) };
    yield { type: "exit", code };
  });
  const sandbox = {
    execute,
    environment: vi
      .fn()
      .mockResolvedValue({
        platform: "win32",
        home: "C:/fixture",
        shell: "powershell.exe",
        runtimeExecutable: "C:/fixture/Desktop.exe",
      }),
  } as unknown as SandboxProvider;
  const getComputer = vi.fn().mockResolvedValue(computer);
  return {
    execute,
    sandbox,
    getComputer,
    provider: new NativeComputerImageProvider({ sandbox, computer: getComputer }),
  };
}
describe("native computer image generation", () => {
  it("uses only the admitted owner's computer, supports streamed output and returns real image bytes", async () => {
    const f = fixture();
    const output = await f.provider.generateImage({ prompt: "Draw a mushroom" }, context);
    expect(output.mimeType).toBe("image/png");
    expect(Buffer.from(output.bytes).toString("base64")).toBe(png);
    const command = f.execute.mock.calls[0]![1];
    expect(command.argv[0]).toBe("C:/fixture/Desktop.exe");
    expect(command.argv).toContain("--input-type=commonjs");
    expect(command.unsetEnv).toContain("OPENAI_API_KEY");
    expect(JSON.parse(Buffer.from(command.argv.at(-1)!, "base64").toString()).prompt).toBe(
      "Draw a mushroom",
    );
    expect(f.getComputer).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it("can use an older Desktop host without a runtime executable descriptor", async () => {
    const f = fixture();
    vi.mocked(f.sandbox.environment!).mockResolvedValue(undefined);
    await f.provider.generateImage({ prompt: "draw" }, context);
    expect(f.execute.mock.calls[0]![1].argv[0]).toBe("node");
  });
  it.each([
    [{ error: "authentication" }, 1, "ChatGPT"],
    [{ error: "not_installed" }, 1, "Install Codex"],
    [{ error: "usage_limit" }, 1, "reached its usage limit"],
    [{ error: "overloaded" }, 1, "was busy"],
    [{ error: "connection" }, 1, "lost its connection"],
    [{ error: "timeout" }, 1, "longer than 8 minutes"],
  ] as const)("does not publish or retry a failure Codex explained", async (result, code, message) => {
    const f = fixture(result, code);
    await expect(f.provider.generateImage({ prompt: "draw" }, context)).rejects.toThrow(message);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ error: "generation_failed" }, 1, "not a sign-in or usage-limit problem"],
    [{ nonce: "another-call", mimeType: "image/png", data: png }, 0, "did not report why"],
    [
      { mimeType: "image/png", data: Buffer.from("not an image").toString("base64") },
      0,
      "did not report why",
    ],
    [{ mimeType: "image/png", data: png }, 1, "did not report why"],
  ] as const)(
    "tries once more when Codex gave no reason, then reports it and publishes nothing invalid",
    async (result, code, message) => {
      const f = fixture(result, code);
      await expect(f.provider.generateImage({ prompt: "draw" }, context)).rejects.toThrow(message);
      expect(f.execute).toHaveBeenCalledTimes(2);
    },
  );
  it("returns the picture when the second try works, with a new nonce", async () => {
    const f = fixture({ error: "generation_failed", stage: "no_image" }, 1, [
      [{ mimeType: "image/png", data: png }, 0],
    ]);
    const output = await f.provider.generateImage({ prompt: "draw" }, context);
    expect(Buffer.from(output.bytes).toString("base64")).toBe(png);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.getComputer).toHaveBeenCalledTimes(1);
    const nonces = f.execute.mock.calls.map(
      (c) => JSON.parse(Buffer.from(c[1].argv.at(-1)!, "base64").toString()).nonce,
    );
    expect(nonces[0]).not.toBe(nonces[1]);
  });
  it("says where it stopped on the second failure, using only fixed words", async () => {
    const f = fixture({ error: "generation_failed", stage: "no_image" }, 1);
    await expect(f.provider.generateImage({ prompt: "draw" }, context)).rejects.toThrow(
      "failed twice and Codex did not report why (stopped at: no_image)",
    );
    const g = fixture({ error: "generation_failed", stage: "private provider text" }, 1);
    await expect(g.provider.generateImage({ prompt: "draw" }, context)).rejects.not.toThrow(
      "private provider text",
    );
  });
  it("names the refused request when Codex answered with an error", async () => {
    const f = fixture({ error: "generation_failed", stage: "refused_turn_params" }, 1);
    await expect(f.provider.generateImage({ prompt: "draw" }, context)).rejects.toThrow(
      "(stopped at: refused_turn_params)",
    );
  });
  it("does not try again once cancelled", async () => {
    const controller = new AbortController();
    const f = fixture({ error: "generation_failed" }, 1);
    f.execute.mockImplementationOnce(async function* () {
      controller.abort();
      yield { type: "exit", code: 1 } as ProcessEvent;
    });
    await expect(
      f.provider.generateImage({ prompt: "draw" }, { ...context, signal: controller.signal }),
    ).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it("respects cancellation before touching the computer", async () => {
    const f = fixture(),
      controller = new AbortController();
    controller.abort();
    await expect(
      f.provider.generateImage({ prompt: "draw" }, { ...context, signal: controller.signal }),
    ).rejects.toThrow();
    expect(f.getComputer).not.toHaveBeenCalled();
  });
  it("requires an admitted native computer and keeps configured payers and explicit opt-outs", () => {
    const f = fixture(),
      options = {
        computerAvailable: true,
        computerKind: "desktop",
        sandbox: f.sandbox,
        computer: f.getComputer,
      };
    expect(selectRunMediaGeneration(options, {})?.id).toBe("native-codex");
    expect(selectRunMediaGeneration(options, { MEDIA_GENERATION_PROVIDER: "auto" })?.id).toBe(
      "native-codex",
    );
    expect(
      selectRunMediaGeneration(options, { MEDIA_GENERATION_PROVIDER: "disabled" }),
    ).toBeUndefined();
    expect(selectRunMediaGeneration({ ...options, computerAvailable: false }, {})).toBeUndefined();
    expect(selectRunMediaGeneration({ ...options, computerKind: "docker" }, {})).toBeUndefined();
    const configured = new FakeMediaGenerationProvider();
    expect(selectRunMediaGeneration({ ...options, configured }, {})).toBe(configured);
    expect(f.getComputer).not.toHaveBeenCalled();
  });
  it("keeps desktop images and managed video on their own providers", async () => {
    const f = fixture();
    const options = {
      computerAvailable: true,
      computerKind: "desktop",
      sandbox: f.sandbox,
      computer: f.getComputer,
    };
    const credit = new FakeMediaGenerationProvider();
    const loadCredit = vi.fn().mockResolvedValue(credit);
    const desktop = await resolveRunMediaGeneration(options, loadCredit, {});
    expect(desktop.image).toBeInstanceOf(NativeComputerImageProvider);
    expect(desktop.video).toBe(credit);
    expect(f.getComputer).not.toHaveBeenCalled();
    expect(loadCredit).toHaveBeenCalledTimes(1);

    const configured = new FakeMediaGenerationProvider();
    expect(await resolveRunMediaGeneration({ ...options, configured }, loadCredit, {}))
      .toEqual({ image: configured, video: configured });
    expect(loadCredit).toHaveBeenCalledTimes(1);

    const withoutCredit = await resolveRunMediaGeneration(options, async () => undefined, {});
    expect(withoutCredit.image).toBeInstanceOf(NativeComputerImageProvider);
    expect(withoutCredit.video).toBeUndefined();
  });
  it("never advertises video generation through the image-only native route", async () => {
    const f = fixture();
    expect(f.provider.capabilities.video).toBe(false);
    await expect(f.provider.generateVideo()).rejects.toThrow("unsupported");
    await expect(f.provider.pollVideo()).rejects.toThrow("unsupported");
  });
});
