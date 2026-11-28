import type { MessagingSurface } from "./interfaces.js";
import type { MessagingCapabilities } from "./types.js";

/** A verified external workspace belongs to exactly one Mycellios space. */
export interface MessagingInstallation {
  id: string;
  provider: string;
  workspaceId: string;
  workspaceName: string;
  spaceId: string;
  userId: string;
  botId: string;
  credential: string;
}

export interface MessagingInstallationStore {
  get(provider: string, workspaceId: string): Promise<MessagingInstallation | null>;
  removeWorkspace(provider: string, workspaceId: string): Promise<void>;
  getById(id: string): Promise<MessagingInstallation | null>;
}

/** A verified external workspace or app, ready to seal. */
export interface MessagingInstallGrant {
  workspaceId: string;
  workspaceName: string;
  credential: string;
}

/** Vendor OAuth and credential translation stay in adapters. */
export interface MessagingInstallProvider {
  provider: string;
  capabilities: MessagingCapabilities;
  /** OAuth installs (Slack): where the owner authorizes the app. */
  authorizeUrl?(state: string): string;
  exchange?(code: string): Promise<MessagingInstallGrant>;
  /**
   * Pasted-credential installs (a Discord bot token): checks the token with
   * the vendor and returns what to seal. The token never leaves the server.
   */
  verifyCredential?(input: { workspaceId: string; token: string }): Promise<MessagingInstallGrant>;
  /**
   * Webhooks name one installation in their URL ("<provider>~<id>") and are
   * verified by that installation's own key, so parseWebhook is not used and
   * an unknown installation is refused like a bad signature.
   */
  installationWebhooks?: { reject(): Response };
  /** Each installation answers as exactly its own Mico: links to another Mico are refused. */
  dedicatedBot?: boolean;
  parseWebhook(
    request: Request,
  ): Promise<{ request: Request; workspaceId?: string; challenge?: string; uninstalled?: boolean }>;
  surface(credential: string): MessagingSurface;
}
