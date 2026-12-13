import type { Server } from "node:http";

const restartDelays = [1_000, 2_000, 5_000];
const restartWindowMs = 10 * 60_000;

export type HostComputerListenerEvent = "lost" | "retry" | "ready" | "exhausted";

function listen(server: Server, port: number, hostname: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error) => {
      server.removeListener("listening", ready);
      reject(error);
    };
    const ready = () => {
      server.removeListener("error", failed);
      resolve();
    };
    server.once("error", failed);
    server.once("listening", ready);
    try {
      server.listen(port, hostname);
    } catch (error) {
      server.removeListener("error", failed);
      server.removeListener("listening", ready);
      reject(error);
    }
  });
}

export async function startHostComputerListener(
  server: Server,
  port: number,
  hostname: string,
  report?: (event: HostComputerListenerEvent, error?: unknown) => void,
) {
  await listen(server, port, hostname);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local computer unavailable");
  const boundPort = address.port;

  // The listener can restart on the same port without disturbing the request handler,
  // command receipts, workspace grants or native authentication held by its owner.
  let availability = new AbortController();
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let restarting: Promise<void> | undefined;
  let attempts: number[] = [];
  function scheduleRestart(error?: unknown) {
    if (stopping || timer) return;
    const now = Date.now();
    attempts = attempts.filter(attempt => now - attempt < restartWindowMs);
    const delay = restartDelays[attempts.length];
    if (delay === undefined) {
      report?.("exhausted", error);
      return;
    }
    report?.("retry", error);
    timer = setTimeout(() => {
      timer = undefined;
      attempts.push(Date.now());
      restarting = listen(server, boundPort, hostname).then(() => {
        if (stopping) return;
        availability = new AbortController();
        report?.("ready");
      }, scheduleRestart);
    }, delay);
    timer.unref();
  }
  server.on("close", () => {
    if (stopping) return;
    availability.abort();
    report?.("lost");
    scheduleRestart();
  });

  return {
    port: boundPort,
    signal() {
      if (!server.listening) availability.abort();
      return availability.signal;
    },
    stopRecovery() {
      stopping = true;
      clearTimeout(timer);
      availability.abort();
    },
    async close() {
      await restarting;
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
