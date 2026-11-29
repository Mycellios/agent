import { app } from "electron";
import type {
  PrivateMicoBridge,
  PrivateMicoFiles,
} from "../../../packages/contracts/src/direct-channel/private-mico.js";
import { unavailablePrivateMicoBridge } from "../../../packages/contracts/src/direct-channel/private-mico.js";
import { desktopDeviceId } from "./account-computer.js";
import { DirectChannelHost } from "./direct-channel-host.js";
import { directChannelKey } from "./direct-channel-key.js";
import { installDirectPeerWindow } from "./direct-peer-window.js";
import type { OsSecretStore } from "./local-data-key.js";

/** Desktop's opt-in while the channel is qualified on physical networks. */
export function directChannelEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.MYCELLIOS_DIRECT_CHANNEL === "1";
}

/**
 * Starts the PC's direct channel host. It runs only while the owner's remembered computer
 * consent holds (`allowed`) and the server offers the feature; the Private Mico bridge stays
 * unavailable until a Private Mico store is installed on this PC.
 */
export async function installDirectChannel(options: {
  dirname: string;
  profile: string;
  store: OsSecretStore;
  context: ConstructorParameters<typeof DirectChannelHost>[0]["context"];
  allowed(): boolean;
  bridge?: PrivateMicoBridge;
  files?: PrivateMicoFiles;
  log?(event: string, fields?: Record<string, string | number>): void;
}): Promise<DirectChannelHost> {
  const peers = await installDirectPeerWindow(options.dirname);
  const host = new DirectChannelHost({
    context: options.context,
    deviceId: () => desktopDeviceId(options.profile),
    key: directChannelKey({ profile: options.profile, store: options.store }),
    peers,
    bridge: options.bridge ?? unavailablePrivateMicoBridge,
    ...(options.files ? { files: options.files } : {}),
    allowed: options.allowed,
    ...(options.log ? { log: options.log } : {}),
  });
  host.start();
  app.once("before-quit", () => host.stop());
  return host;
}
