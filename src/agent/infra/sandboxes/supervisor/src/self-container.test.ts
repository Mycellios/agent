import type Docker from "dockerode";
import { describe, expect, it } from "vitest";
import { inspectSelfContainer } from "./self-container.js";

type Info = { Id: string; Config: { Hostname: string } };

function fakeDocker(containers: Info[], listFails = false) {
  return {
    getContainer: (id: string) => ({
      inspect: async () => {
        const found = containers.find((info) => info.Id === id || info.Id.startsWith(id));
        if (!found) throw new Error("no such container");
        return found;
      },
    }),
    listContainers: async () => {
      if (listFails) throw new Error("docker unavailable");
      return containers.map((info) => ({ Id: info.Id }));
    },
  } as unknown as Pick<Docker, "getContainer" | "listContainers">;
}

describe("inspectSelfContainer", () => {
  const self: Info = { Id: "d48a356fecb4", Config: { Hostname: "aa19da9be528" } };
  const other: Info = { Id: "0123456789ab", Config: { Hostname: "0123456789ab" } };

  it("uses the hostname as the container id when it is one", async () => {
    const info = await inspectSelfContainer(fakeDocker([self, other]), "0123456789ab");
    expect(info?.Id).toBe("0123456789ab");
  });

  it("finds the container by its configured hostname when a release kept the old one", async () => {
    const info = await inspectSelfContainer(fakeDocker([other, self]), "aa19da9be528");
    expect(info?.Id).toBe("d48a356fecb4");
  });

  it("does not guess when two containers share the hostname", async () => {
    const twin: Info = { Id: "ffff00001111", Config: { Hostname: "aa19da9be528" } };
    expect(await inspectSelfContainer(fakeDocker([self, twin]), "aa19da9be528")).toBeUndefined();
  });

  it("returns nothing without a hostname, a match or a Docker answer", async () => {
    expect(await inspectSelfContainer(fakeDocker([self]), undefined)).toBeUndefined();
    expect(await inspectSelfContainer(fakeDocker([other]), "aa19da9be528")).toBeUndefined();
    expect(await inspectSelfContainer(fakeDocker([self], true), "zzzzzzzzzzzz")).toBeUndefined();
  });
});
