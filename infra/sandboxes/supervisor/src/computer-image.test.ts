import { describe, expect, it, vi } from "vitest";
import {
  createComputerImageEnsurer,
  isMissingImageError,
  isRegistryImage,
} from "./computer-image.js";

function fakeDocker(present: boolean) {
  const state = { present, builds: 0, failNextBuild: false };
  const inspect = vi.fn(async () => {
    if (!state.present) throw Object.assign(new Error("no such image"), { statusCode: 404 });
    return {};
  });
  const rebuild = vi.fn(async () => {
    state.builds += 1;
    await Promise.resolve();
    if (state.failNextBuild) {
      state.failNextBuild = false;
      throw new Error("build failed");
    }
    state.present = true;
  });
  return { state, inspect, rebuild };
}

describe("createComputerImageEnsurer", () => {
  it("does not rebuild an image that is present", async () => {
    const docker = fakeDocker(true);
    const ensure = createComputerImageEnsurer(docker);
    await ensure();
    await ensure();
    expect(docker.rebuild).not.toHaveBeenCalled();
  });

  it("rebuilds an image removed after an earlier successful check", async () => {
    const docker = fakeDocker(true);
    const ensure = createComputerImageEnsurer(docker);
    await ensure();
    docker.state.present = false; // e.g. a deploy pruned it
    await ensure();
    expect(docker.state.builds).toBe(1);
    expect(docker.state.present).toBe(true);
  });

  it("shares one rebuild between concurrent callers", async () => {
    const docker = fakeDocker(false);
    const ensure = createComputerImageEnsurer(docker);
    await Promise.all([ensure(), ensure(), ensure()]);
    expect(docker.state.builds).toBe(1);
  });

  it("retries after a failed rebuild instead of remembering the failure", async () => {
    const docker = fakeDocker(false);
    docker.state.failNextBuild = true;
    const ensure = createComputerImageEnsurer(docker);
    await expect(ensure()).rejects.toThrow("build failed");
    await ensure();
    expect(docker.state.builds).toBe(2);
    expect(docker.state.present).toBe(true);
  });
});

describe("createComputerImageEnsurer with a registry pull", () => {
  it("pulls a missing image and does not build it", async () => {
    const docker = fakeDocker(false);
    const pull = vi.fn(async () => {
      docker.state.present = true;
    });
    await createComputerImageEnsurer({ ...docker, pull })();
    expect(pull).toHaveBeenCalledTimes(1);
    expect(docker.rebuild).not.toHaveBeenCalled();
  });

  it("does not pull an image that is present", async () => {
    const docker = fakeDocker(true);
    const pull = vi.fn(async () => {});
    await createComputerImageEnsurer({ ...docker, pull })();
    expect(pull).not.toHaveBeenCalled();
  });

  it("falls back to building when the pull fails", async () => {
    const docker = fakeDocker(false);
    const pull = vi.fn(async () => {
      throw new Error("registry unreachable");
    });
    await createComputerImageEnsurer({ ...docker, pull })();
    expect(docker.state.builds).toBe(1);
  });

  it("reports both failures when neither pull nor build works", async () => {
    const docker = fakeDocker(false);
    docker.state.failNextBuild = true;
    const pull = vi.fn(async () => {
      throw new Error("registry unreachable");
    });
    await expect(createComputerImageEnsurer({ ...docker, pull })()).rejects.toThrow(
      /build failed.*registry unreachable/,
    );
  });

  it("shares one pull between concurrent callers", async () => {
    const docker = fakeDocker(false);
    const pull = vi.fn(async () => {
      await Promise.resolve();
      docker.state.present = true;
    });
    const ensure = createComputerImageEnsurer({ ...docker, pull });
    await Promise.all([ensure(), ensure(), ensure()]);
    expect(pull).toHaveBeenCalledTimes(1);
  });
});

describe("isRegistryImage", () => {
  it("accepts registry-qualified names and rejects local ones", () => {
    expect(isRegistryImage("ghcr.io/mycellios/mycellios/computer:sha-abc")).toBe(true);
    expect(isRegistryImage("registry.example.com/mirror/example/computer")).toBe(true);
    expect(isRegistryImage("localhost:5000/computer:edge")).toBe(true);
    expect(isRegistryImage("example/computer:local")).toBe(false);
    expect(isRegistryImage("custom-computer-brave")).toBe(false);
  });
});

describe("isMissingImageError", () => {
  it("recognizes Docker's create error for a missing image", () => {
    const error = Object.assign(
      new Error("(HTTP code 404) no such container - No such image: example/computer:abc1234 "),
      { statusCode: 404, json: { message: "No such image: example/computer:abc1234" } },
    );
    expect(isMissingImageError(error)).toBe(true);
  });

  it("ignores other Docker failures", () => {
    expect(
      isMissingImageError(Object.assign(new Error("No such image"), { statusCode: 500 })),
    ).toBe(false);
    expect(
      isMissingImageError(Object.assign(new Error("no such network"), { statusCode: 404 })),
    ).toBe(false);
    expect(isMissingImageError("No such image")).toBe(false);
  });
});
