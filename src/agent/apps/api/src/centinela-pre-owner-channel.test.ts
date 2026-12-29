import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { ownerPortChannel } from "./centinela-pre-owner-channel.js";

const digest = () => randomBytes(32).toString("hex");
function pair(change = false, earlyExpiry = false) {
  const pins = { grantDigest: digest(), clientFingerprint: digest(), serverFingerprint: digest() };
  const expiry = Date.now() + 20000;
  const moduleURL = new URL("./centinela-pre-owner-channel.ts", import.meta.url);
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      `
   import {inheritedOwnerSocket,ownerPortChannel} from ${JSON.stringify(moduleURL.href)};
   const channel=ownerPortChannel(inheritedOwnerSocket(),${JSON.stringify(change ? { ...pins, grantDigest: digest() } : pins)},${earlyExpiry ? expiry - 1000 : expiry},new AbortController().signal,"accounts");
   try{
     const port=await channel.receive();
     process.send(port===7443?"received":"wrong");
     if(!channel.stop.aborted)await new Promise(resolve=>channel.stop.addEventListener("abort",resolve,{once:true}));
     process.send("stopped");
   }catch{process.send("rejected")}
   channel.close();
   process.disconnect();
 `,
    ],
    { env: {}, stdio: ["ignore", "ignore", "inherit", "pipe", "ipc"] },
  );
  const socket = child.stdio[3] as Socket;
  const stop = new AbortController();
  onTestFinished(() => {
    stop.abort();
    child.kill();
  });
  const source = ownerPortChannel(socket, pins, expiry, stop.signal, "source");
  return { child, source, stop };
}

it("delivers one private owner port on inherited fd 3 and propagates Stop", async () => {
  const { child, source, stop } = pair();
  const received = once(child, "message");
  await source.publish(7443);
  expect((await received)[0]).toBe("received");
  const stopped = once(child, "message");
  stop.abort();
  expect((await stopped)[0]).toBe("stopped");
  await expect(source.publish(7443)).rejects.toThrow();
});

it("refuses the port for a different owner proposal", async () => {
  const { child, source } = pair(true);
  const rejected = once(child, "message");
  await source.publish(7443);
  expect((await rejected)[0]).toBe("rejected");
});

it("rejects closure before the owner port arrives", async () => {
  const { child, source } = pair();
  const rejected = once(child, "message");
  source.close();
  expect((await rejected)[0]).toBe("rejected");
});

it("refuses a different expiry even for the same grant", async () => {
  const { child, source } = pair(false, true);
  const rejected = once(child, "message");
  await source.publish(7443);
  expect((await rejected)[0]).toBe("rejected");
});
