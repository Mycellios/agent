import type { TransferErrorReason } from "@mycellios/contracts";
import { Prisma } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import { withSerializableRetry } from "../serializable-retry.js";
import { TransferFileError } from "../transfer/codec.js";
import { createTransferService, TransferRequestError } from "../transfer/service.js";
import type { RouterContext } from "./context.js";

const FILE_MESSAGES: Record<TransferFileError["reason"], string> = {
  wrong_passphrase: "The passphrase does not open this file, or the file was changed.",
  unreadable: "This is not a Mycellios transfer file, or it is damaged.",
  unsupported_version: "This transfer file comes from a newer Mycellios. Update this server first.",
  too_large: "This transfer is too large to import here.",
};

function refused(error: unknown): never {
  const fail = (
    code: "BAD_REQUEST" | "NOT_FOUND" | "PRECONDITION_FAILED",
    reason: TransferErrorReason,
    message: string,
  ): never => {
    throw new ORPCError(code, { message, data: { reason } });
  };
  if (error instanceof TransferFileError)
    fail("BAD_REQUEST", error.reason, FILE_MESSAGES[error.reason]);
  if (error instanceof TransferRequestError) {
    if (error.reason === "not_found") fail("NOT_FOUND", "not_found", error.message);
    if (error.reason === "confirmation_mismatch")
      fail("PRECONDITION_FAILED", "confirmation_mismatch", error.message);
    fail("BAD_REQUEST", "too_large", error.message);
  }
  throw error;
}

/**
 * Owner-only transfer procedures. Space members other than the owner are already refused by
 * `assertSpaceRoleAllows`; every read and write below is also bounded to the caller's own rows.
 */
export function transferRoutes({ deps, repos, agentImportServices, authed }: RouterContext) {
  const service = createTransferService({
    prisma: deps.prisma,
    secrets: deps.secrets,
    createBot: (actor, input) =>
      withSerializableRetry(() =>
        repos.createBot(actor, {
          ...input,
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        }),
      ),
    modelUsable: async (actor, provider, modelId) =>
      (await agentImportServices
        .validateBotModel(actor, provider, modelId)
        .catch(() => "unknown")) === null,
    // Read on use: some routers are built without an environment in tests.
    get serverOrigin() {
      return deps.env.webOrigin;
    },
    notifyThread: (threadId, seq) => deps.events.notify(threadId, seq),
  });
  return {
    transfer: {
      export: authed.transfer.export.handler(({ context, input }) =>
        service.exportTransfer(context.actor, input).catch(refused),
      ),
      preview: authed.transfer.preview.handler(({ context, input }) =>
        service.previewTransfer(context.actor, input).catch(refused),
      ),
      import: authed.transfer.import.handler(({ context, input }) =>
        service.importTransfer(context.actor, input).catch(refused),
      ),
    },
  };
}
