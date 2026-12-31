// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { RpcClient } from "./rpc";
import { uploadChatFiles } from "./upload-chat-files";

const pending = (id: string) => ({
  id,
  file: new File(["Demo"], "notes.txt", { type: "text/plain" }),
  threadKey: "main",
});

it("keeps stable, distinct upload keys when the second upload fails and the person retries", async () => {
  const create = vi
    .fn()
    .mockResolvedValueOnce({ id: "first" })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ id: "first" })
    .mockResolvedValueOnce({ id: "second" });
  const client = { artifacts: { create } } as unknown as RpcClient;
  const files = [pending("a"), pending("b")];
  const send = () => uploadChatFiles(client, { groupId: "group" }, files, "submission", 5);
  await expect(send()).rejects.toThrow("Offline");
  await expect(send()).resolves.toEqual(["first", "second"]);
  expect(create.mock.calls[0]![0]).toMatchObject({ groupId: "group", contentBase64: "RGVtbw==" });
  const keys = create.mock.calls.map(([args]) => args.clientNonce);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).not.toEqual(keys[1]);
  expect(keys.slice(2)).toEqual(keys.slice(0, 2));
});

it("identifies a photo that could not be compressed without posting the file", async () => {
  const create = vi.fn();
  const client = { artifacts: { create } } as unknown as RpcClient;
  const tooBig = new File([new Uint8Array(1024 * 1024 + 1)], "large.jpg", { type: "image/jpeg" });
  await expect(
    uploadChatFiles(
      client,
      { botId: "one" },
      [{ ...pending("c"), file: tooBig }],
      "submission",
      1024 * 1024,
    ),
  ).rejects.toThrow("large.jpg (over 1 MiB)");
  expect(create).not.toHaveBeenCalled();
});
