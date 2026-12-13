import { randomBytes } from "node:crypto";
import type {
  JobPublisher,
  MessagingInstallation,
  MessagingInstallationStore,
  MessagingInstallGrant,
  MessagingInstallProvider,
  SecretStore,
} from "@mycellios/adapter-kit";
import type { Actor, MessagingInstallationSummary } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { runAsSystem } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { credentialDigest } from "./credential-digest.js";

/** What a connect may ask of the store beyond the credential itself. */
export interface MessagingConnectOptions {
  /** An installation of the same Mico to drop once the new one is stored. */
  replaceId?: string;
  /** Once stored, the Mico may own at most this many installations of the provider. */
  maxPerBot?: number;
  /** Once stored, the person may own at most this many installations of the provider. */
  maxPerUser?: number;
  /** Pending link codes for the Mico are deleted, so none can move it to another chat app. */
  clearLinkCodes?: boolean;
}

/** A connect that would pass a limit, or whose replaced installation changed under it. */
export class MessagingConnectRefused extends Error {
  constructor(readonly reason: "bot" | "user" | "replaced") {
    super(`Messaging connection refused: ${reason}`);
    this.name = "MessagingConnectRefused";
  }
}

/** OAuth state is short-lived, single-use and tied to a user, space and bot. */
export class MessagingInstallations implements MessagingInstallationStore {
  private readonly listeners = new Set<(installationId: string) => void>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
    readonly provider: MessagingInstallProvider,
    private readonly cleanupJobs?: Pick<JobPublisher, "enqueue">,
  ) {}

  async start(actor: Actor, botId: string): Promise<string> {
    const authorizeUrl = this.provider.authorizeUrl;
    if (!authorizeUrl) throw new Error("This messaging app connects with a token");
    const bot = await this.prisma.bot.findFirst({
      where: { id: botId, spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
      select: { id: true },
    });
    if (!bot) throw new Error("Bot not found");
    const state = randomBytes(32).toString("base64url");
    await this.prisma.messagingInstallSession.deleteMany({
      where: { userId: actor.userId, expiresAt: { lt: new Date() } },
    });
    await this.prisma.messagingInstallSession.create({
      data: {
        id: credentialDigest(state),
        provider: this.provider.provider,
        spaceId: actor.spaceId,
        userId: actor.userId,
        botId,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      },
    });
    return authorizeUrl.call(this.provider, state);
  }

  /**
   * Pasted-credential install (a Discord bot): the vendor confirms the token
   * before anything is sealed, and the installation answers as `botId`.
   */
  async connect(
    actor: Actor,
    botId: string,
    input: { workspaceId: string; token: string },
    options: MessagingConnectOptions = {},
  ): Promise<MessagingInstallationSummary & { workspaceId: string }> {
    const verifyCredential = this.provider.verifyCredential;
    if (!verifyCredential) throw new Error("This messaging app connects through its own sign-in");
    const owner = { spaceId: actor.spaceId, userId: actor.userId, botId };
    const bot = await this.prisma.bot.findFirst({
      where: { id: botId, spaceId: actor.spaceId, userId: actor.userId, archivedAt: null },
      select: { id: true },
    });
    if (!bot) throw new Error("Bot not found");
    const external = await verifyCredential.call(this.provider, input);
    if (external.workspaceId !== input.workspaceId) throw new Error("Credential does not match");
    const id = await runAsSystem("connect messaging app credential", () =>
      this.finishConnect(owner, external, options),
    );
    this.changed(id);
    return {
      id,
      provider: this.provider.provider,
      workspaceId: external.workspaceId,
      workspaceName: external.workspaceName,
      botId,
    };
  }

  async complete(state: string, code: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !code || code.length > 4096)
      throw new Error("Invalid authorization");
    await runAsSystem("complete messaging workspace installation", async () => {
      const session = await this.prisma.messagingInstallSession.findUnique({
        where: { id: credentialDigest(state) },
      });
      if (
        !session ||
        session.provider !== this.provider.provider ||
        session.expiresAt <= new Date()
      )
        throw new Error("Authorization expired");
      const claimed = await this.prisma.messagingInstallSession.deleteMany({
        where: { id: session.id, expiresAt: { gt: new Date() } },
      });
      if (claimed.count !== 1) throw new Error("Authorization expired");
      // Membership and bot ownership can change while Slack is authorizing.
      const bot = await this.prisma.bot.findFirst({
        where: {
          id: session.botId,
          spaceId: session.spaceId,
          userId: session.userId,
          archivedAt: null,
        },
      });
      const member = await this.prisma.spaceMember.findFirst({
        where: { spaceId: session.spaceId, userId: session.userId },
      });
      if (!bot || !member) throw new Error("Installation owner is no longer available");
      const exchange = this.provider.exchange;
      if (!exchange) throw new Error("Invalid authorization");
      const external = await exchange.call(this.provider, code);
      await this.persist(session, external);
    });
  }

  /**
   * Stores the grant, then applies what must hold with the row in place (the replaced
   * installation is gone, the limits still hold, no link code can move the Mico). A refusal
   * removes a row this call created; listeners hear about it only after all of that.
   */
  private async finishConnect(
    owner: { spaceId: string; userId: string; botId: string },
    external: MessagingInstallGrant,
    options: MessagingConnectOptions,
  ): Promise<string> {
    const { id, created } = await this.persist(owner, external);
    const rollback = async () => {
      if (!created) return;
      const row = await this.prisma.messagingInstallation.findUnique({ where: { id } });
      if (row) await this.removeOwned(row);
    };
    try {
      if (options.replaceId && options.replaceId !== id) {
        const old = await this.prisma.messagingInstallation.findFirst({
          where: {
            id: options.replaceId,
            provider: this.provider.provider,
            spaceId: owner.spaceId,
            userId: owner.userId,
            botId: owner.botId,
          },
        });
        if (!old) throw new MessagingConnectRefused("replaced");
        await this.removeOwned(old);
      }
      if (created) {
        // Earlier rows win a race: a row past the limit in creation order is the one refused.
        const surviving = async (where: object, max: number) => {
          const rows = await this.prisma.messagingInstallation.findMany({
            where: { provider: this.provider.provider, ...where },
            select: { id: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          });
          return rows.slice(0, max).some((row) => row.id === id);
        };
        if (
          options.maxPerBot !== undefined &&
          !(await surviving({ botId: owner.botId }, options.maxPerBot))
        )
          throw new MessagingConnectRefused("bot");
        if (
          options.maxPerUser !== undefined &&
          !(await surviving({ userId: owner.userId }, options.maxPerUser))
        )
          throw new MessagingConnectRefused("user");
      }
      if (options.clearLinkCodes)
        await this.prisma.messagingLinkCode.deleteMany({ where: { botId: owner.botId } });
    } catch (error) {
      try {
        await rollback();
      } catch {
        getLogger().warn("messaging connection rollback failed");
      }
      throw error;
    }
    return id;
  }

  /** Seal and store a verified grant for its owner; the caller runs as system. */
  private async persist(
    session: { spaceId: string; userId: string; botId: string },
    external: MessagingInstallGrant,
  ): Promise<{ id: string; created: boolean }> {
    const where = {
      provider_workspaceId: { provider: this.provider.provider, workspaceId: external.workspaceId },
    };
    const existing = await this.prisma.messagingInstallation.findUnique({ where });
    if (
      existing &&
      (existing.spaceId !== session.spaceId ||
        existing.userId !== session.userId ||
        existing.botId !== session.botId)
    ) {
      throw new Error("Workspace is already connected");
    }
    const id = existing?.id ?? randomBytes(16).toString("hex");
    const previousCiphertext = existing?.ciphertext;
    const sealed = await this.secrets.put(
      external.credential,
      {
        operationId: id,
        traceId: id,
        spaceId: session.spaceId,
        userId: session.userId,
        signal: AbortSignal.timeout(10_000),
      },
      { recordId: id },
    );
    try {
      if (existing) {
        // Compare owner and previous ciphertext: disconnect/reinstall must not be undone.
        const updated = await this.prisma.messagingInstallation.updateMany({
          where: {
            id,
            spaceId: session.spaceId,
            userId: session.userId,
            botId: session.botId,
            ciphertext: previousCiphertext,
          },
          data: {
            ciphertext: sealed.ciphertext,
            workspaceName: external.workspaceName,
            // A reconnect keeps its place; only a connection that never had one takes the grant's.
            ...(external.cursor !== undefined && existing.pollCursor === null
              ? { pollCursor: external.cursor }
              : {}),
          },
        });
        if (updated.count !== 1) throw new Error("Workspace connection changed; try again");
      } else {
        // The unique workspace key prevents concurrent installs claiming two tenants.
        await this.prisma.messagingInstallation.create({
          data: {
            id,
            provider: this.provider.provider,
            workspaceId: external.workspaceId,
            workspaceName: external.workspaceName,
            spaceId: session.spaceId,
            userId: session.userId,
            botId: session.botId,
            ciphertext: sealed.ciphertext,
            ...(external.cursor === undefined ? {} : { pollCursor: external.cursor }),
          },
        });
      }
    } catch (error) {
      // A transport error may happen after a committed write; never remove a referenced secret.
      try {
        const current = await this.prisma.messagingInstallation.findUnique({
          where: { id },
          select: { ciphertext: true },
        });
        if (current?.ciphertext !== sealed.ciphertext)
          await this.cleanupCredential(sealed.ciphertext, id);
      } catch {
        getLogger().warn("unused messaging credential cleanup failed");
      }
      throw error;
    }
    if (previousCiphertext && previousCiphertext !== sealed.ciphertext)
      await this.cleanupCredential(previousCiphertext, id);
    return { id, created: !existing };
  }

  async list(actor: Actor): Promise<Array<MessagingInstallationSummary & { workspaceId: string }>> {
    return this.prisma.messagingInstallation.findMany({
      where: { provider: this.provider.provider, spaceId: actor.spaceId, userId: actor.userId },
      select: { id: true, provider: true, workspaceId: true, workspaceName: true, botId: true },
      orderBy: { createdAt: "asc" },
    });
  }

  async canLinkPersonalMessages(actor: Actor): Promise<boolean> {
    return runAsSystem("check space messaging link availability", async () => {
      const candidates = await this.prisma.messagingInstallation.findMany({
        where: {
          provider: this.provider.provider,
          spaceId: actor.spaceId,
          space: { memberships: { some: { userId: actor.userId } } },
        },
        select: { id: true },
      });
      for (const { id } of candidates) {
        if (await this.activeRow({ id })) return true;
      }
      return false;
    });
  }

  async remove(actor: Actor, id: string): Promise<void> {
    const installation = await this.prisma.messagingInstallation.findFirst({
      where: { id, provider: this.provider.provider, spaceId: actor.spaceId, userId: actor.userId },
    });
    if (installation) await this.removeOwned(installation);
  }

  async removeForBot(bot: { id: string; spaceId: string; userId: string }): Promise<void> {
    await runAsSystem("disconnect deleted bot messaging installations", async () => {
      const installations = await this.prisma.messagingInstallation.findMany({
        where: {
          botId: bot.id,
          provider: this.provider.provider,
          spaceId: bot.spaceId,
          userId: bot.userId,
        },
      });
      for (const installation of installations) await this.removeOwned(installation);
    });
  }

  /**
   * Live connections (a Discord bot's gateway) restart when this changes: called after a
   * connect, a token rotation or a removal made through this store.
   */
  onChange(listener: (installationId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Installations whose Mico is active, with a digest of the sealed credential to see rotations. */
  async sealedTargets(): Promise<Array<{ id: string; sealedDigest: string }>> {
    const rows = await runAsSystem("resume installed messaging connections", () =>
      this.prisma.messagingInstallation.findMany({
        where: { provider: this.provider.provider, bot: { archivedAt: null } },
        select: { id: true, ciphertext: true },
      }),
    );
    return rows.map((row) => ({ id: row.id, sealedDigest: credentialDigest(row.ciphertext) }));
  }

  /** Where a polled provider continues reading this installation; null before it has a place. */
  async pollCursor(id: string): Promise<string | null> {
    const row = await runAsSystem("read messaging poll cursor", () =>
      this.prisma.messagingInstallation.findUnique({
        where: { id },
        select: { pollCursor: true },
      }),
    );
    return row?.pollCursor ?? null;
  }

  /**
   * Moves the poll cursor from `previous` to `next` only while the stored value is still
   * `previous` (compare-and-swap); false when it changed or the installation is gone.
   */
  async savePollCursor(id: string, previous: string | null, next: string): Promise<boolean> {
    const result = await runAsSystem("save messaging poll cursor", () =>
      this.prisma.messagingInstallation.updateMany({
        where: { id, pollCursor: previous },
        data: { pollCursor: next },
      }),
    );
    return result.count === 1;
  }

  private changed(id: string) {
    for (const listener of this.listeners) {
      try {
        listener(id);
      } catch {
        /* A listener never fails the request that changed the installation. */
      }
    }
  }

  async targets(): Promise<Array<{ id: string; botId: string; workspaceId: string }>> {
    return runAsSystem("resume installed messaging conversations", () =>
      this.prisma.messagingInstallation.findMany({
        where: { provider: this.provider.provider, bot: { archivedAt: null } },
        select: { id: true, botId: true, workspaceId: true },
      }),
    );
  }

  private async removeOwned(installation: {
    id: string;
    provider: string;
    spaceId: string;
    userId: string;
    ciphertext: string;
  }) {
    const removed = await this.prisma.$transaction(async (tx) => {
      await tx.messagingIdentity.deleteMany({
        where: {
          spaceId: installation.spaceId,
          provider: installation.provider,
          dmThreadId: { startsWith: `${installation.provider}~${installation.id}:` },
        },
      });
      const result = await tx.messagingInstallation.deleteMany({
        where: {
          id: installation.id,
          spaceId: installation.spaceId,
          userId: installation.userId,
          ciphertext: installation.ciphertext,
        },
      });
      if (result.count !== 1) throw new Error("Workspace connection changed; try again");
      return true;
    });
    if (removed) await this.cleanupCredential(installation.ciphertext, installation.id);
    this.changed(installation.id);
  }

  async isActive(id: string): Promise<boolean> {
    return runAsSystem("check messaging workspace membership", async () =>
      Boolean(await this.activeRow({ id })),
    );
  }

  get(provider: string, workspaceId: string) {
    return this.load({ provider_workspaceId: { provider, workspaceId } });
  }

  async removeWorkspace(provider: string, workspaceId: string): Promise<void> {
    await runAsSystem("remove uninstalled messaging workspace", async () => {
      const installation = await this.prisma.messagingInstallation.findUnique({
        where: { provider_workspaceId: { provider, workspaceId } },
      });
      if (installation) await this.removeOwned(installation);
    });
  }

  getById(id: string) {
    return this.load({ id });
  }

  private async load(
    where: { id: string } | { provider_workspaceId: { provider: string; workspaceId: string } },
  ): Promise<MessagingInstallation | null> {
    return runAsSystem("resolve verified messaging installation", async () => {
      const row = await this.activeRow(where);
      if (!row) return null;
      const { ciphertext, ...installation } = row;
      return {
        ...installation,
        credential: await this.secrets.load(ciphertext, row.id),
        sealedDigest: credentialDigest(ciphertext),
      };
    });
  }
  private async cleanupCredential(ref: string, installationId: string): Promise<void> {
    try {
      await this.secrets.delete(ref, installationId);
    } catch {
      getLogger().warn("messaging credential cleanup failed; queuing retry");
      try {
        await this.cleanupJobs?.enqueue({
          name: "messaging.credential-cleanup",
          payload: { installationId, ref },
          replaceKey: `messaging.credential-cleanup:${credentialDigest(ref)}`,
          maxAttempts: 20,
        });
      } catch {
        getLogger().warn("messaging credential cleanup retry could not be queued");
      }
    }
  }

  private async activeRow(
    where: { id: string } | { provider_workspaceId: { provider: string; workspaceId: string } },
  ) {
    const row = await this.prisma.messagingInstallation.findUnique({ where });
    if (!row) return null;
    const [bot, member] = await Promise.all([
      this.prisma.bot.findFirst({
        where: { id: row.botId, spaceId: row.spaceId, userId: row.userId, archivedAt: null },
        select: { id: true },
      }),
      this.prisma.spaceMember.findFirst({
        where: { spaceId: row.spaceId, userId: row.userId },
        select: { id: true },
      }),
    ]);
    return bot && member ? row : null;
  }
}
