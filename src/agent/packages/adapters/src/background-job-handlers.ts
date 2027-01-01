import { dispatchAssistance } from "./assistance.js";
import { handleFollowUp } from "./follow-ups.js";
import { reviewLocalMemory } from "./local-memory-review.js";
import type { MemoryStore } from "@mycellios/adapter-kit";
import type { WebPushService } from "./web-push.js";
import type {
  AgentHomeStore,
  AgentRuntime,
  ArtifactStore,
  BackgroundJobExecution,
  BackgroundJobHandlers,
  JobPublisher,
  MessagingSurface,
  SandboxProvider,
  SecretStore,
} from "@mycellios/adapter-kit";
import { messagingDeliverJob } from "@mycellios/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@mycellios/db";
import { runAsSystem, runAsTenant } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { settleCallRequest } from "./call-request.js";
import { pollT3CodeWatch } from "./t3-code-watch.js";
import { autoStartPlan } from "./plan-autostart.js";
import type { CloudAgentConnection } from "./cloud-agent-factory.js";
import { wakeProactiveMeetings } from "./proactive-meetings.js";
import { wakeProactiveEvents } from "./proactive-event-scheduling.js";
import { pollCloudAgent } from "./cloud-agent-poll.js";
import { expireComputerControl } from "./computer-control.js";
import {
  checkpointDesktopComputerIfIdle,
  scheduleComputerSleep,
  sleepComputerIfIdle,
} from "./computer-idle.js";
import { performComputerUpdate } from "./computer-update.js";
import type { createRunExecutor } from "./executor.js";
import type { ExpoPushProvider } from "./expo-push.js";
import { compactHistory, compactIdleHistory } from "./history-compaction.js";
import type { MemoryProviderResolver } from "./memory-provider-factory.js";
import { deliverMessagingOutbound, mirrorMessagingOutbound } from "./messaging-delivery.js";
import { wakeQueuedMicoRuns } from "./mico-queue-wake.js";
import { mirrorWhatsAppDeviceRun } from "./whatsapp-device-delivery.js";
import { expireTaughtSkillTeaching } from "./teaching-session.js";
import { purgeDeletedThread } from "./thread-deletion.js";

type Tenant = { spaceId: string; userId: string };

/**
 * A job that acts for one run, routine, computer, skill, thread or cloud agent runs
 * as that row's tenant, so row-level security keeps it, and every tool it runs, in
 * the owner's Space even where a query forgets to filter. The owner comes from one
 * narrow system read; when the row is gone there is nothing left to act on.
 */
function asOwner<Key, P extends Key>(
  owner: (payload: Key) => Promise<Tenant | null>,
  handler: (payload: P, execution?: BackgroundJobExecution) => Promise<void>,
): (payload: P, execution?: BackgroundJobExecution) => Promise<void> {
  return async (payload, execution) => {
    const tenant = await runAsSystem("find the tenant a background job acts for", () =>
      owner(payload),
    );
    if (tenant) await runAsTenant(tenant, () => handler(payload, execution));
  };
}

const OWNER = { spaceId: true, userId: true } as const;

export function createBackgroundJobHandlers(deps: {
  mcp?: import("./assistance-sources.js").ReaderDeps["mcp"];
  executor: ReturnType<typeof createRunExecutor>;
  prisma: PrismaClient;
  sandbox: SandboxProvider;
  home: AgentHomeStore;
  artifacts: ArtifactStore;
  jobs: JobPublisher;
  events: ThreadEvents;
  workerId: string;
  runtime: AgentRuntime;
  secretStore: SecretStore;
  memoryProviders: MemoryProviderResolver;
  memory?: MemoryStore;
  deploymentModelKey?: string;
  deploymentModelConfigured?: boolean;
  messaging?: MessagingSurface;
  cloudAgent?: CloudAgentConnection | null;
  notifications?: ExpoPushProvider;
  followUpNotifications?: import("@mycellios/adapter-kit").NotificationProvider;
  webPush?: WebPushService;
  /** Pi transcripts and native engine sessions of deleted conversations live here. */
  dataDir?: string;
}): BackgroundJobHandlers {
  const messagingDeps = deps.messaging
    ? {
        prisma: deps.prisma,
        messaging: deps.messaging,
        events: deps.events,
        jobs: deps.jobs,
        artifacts: deps.artifacts,
      }
    : undefined;
  // The outbox holds every Space's pending sends, so draining it is cross-tenant.
  const drainMessaging = async () => {
    if (!messagingDeps) return;
    await runAsSystem("drain the messaging outbox across Spaces", () =>
      deliverMessagingOutbound(
        messagingDeps,
        {},
        {
          operationId: "messaging.deliver:drain",
          traceId: "messaging.deliver:drain",
          spaceId: "",
          userId: "",
          signal: new AbortController().signal,
        },
      ),
    );
  };
  const run = ({ runId }: { runId: string }) =>
    deps.prisma.run.findUnique({ where: { id: runId }, select: OWNER });
  const routine = ({ routineId }: { routineId: string }) =>
    deps.prisma.routine.findUnique({ where: { id: routineId }, select: OWNER });
  const computer = ({ computerId }: { computerId: string }) =>
    deps.prisma.computer.findUnique({ where: { id: computerId }, select: OWNER });
  const thread = ({ threadId }: { threadId: string }) =>
    deps.prisma.thread.findUnique({ where: { id: threadId }, select: OWNER });
  const skill = ({ skillId }: { skillId: string }) =>
    deps.prisma.taughtSkill.findUnique({ where: { id: skillId }, select: OWNER });
  const cloudAgent = ({ agentId }: { agentId: string }) =>
    deps.prisma.cloudAgent.findUnique({ where: { id: agentId }, select: OWNER });
  const t3CodeWatch = ({ watchId }: { watchId: string }) =>
    deps.prisma.t3CodeWatch.findUnique({ where: { id: watchId }, select: OWNER });
  const updatedComputer = async ({ updateId }: { updateId: string }) =>
    (
      await deps.prisma.computerUpdate.findUnique({
        where: { id: updateId },
        select: { computer: { select: OWNER } },
      })
    )?.computer ?? null;

  return {
    "run.continue": asOwner(run, async (payload, execution) => {
      try {
        if (execution)
          await deps.executor.continueRun(payload.runId, deps.workerId, execution.onRunStarted);
        else await deps.executor.continueRun(payload.runId, deps.workerId);
      } finally {
        await wakeQueuedMicoRuns(deps, payload.runId).catch((error) =>
          getLogger().error("queued mico run wake error", error),
        );
      }
      // Automatic messaging mirror: once the run's bot messages are durable,
      // copy them into the outbox. Never let mirror failures fail the run.
      if (messagingDeps) {
        await mirrorMessagingOutbound(messagingDeps, payload.runId);
        await deps.jobs.enqueue(messagingDeliverJob()).catch(async (error) => {
          getLogger().error("messaging.deliver enqueue error", error);
          await drainMessaging();
        });
      } else {
        // The Desktop WhatsApp connector works without a server messaging surface.
        await mirrorWhatsAppDeviceRun(deps.prisma, payload.runId).catch((error) =>
          getLogger().error("whatsapp device mirror error", error),
        );
      }
    }),
    "messaging.credential-cleanup": async ({ installationId, ref }) => {
      await runAsSystem("clean up a retired messaging credential", async () => {
        const installation = await deps.prisma.messagingInstallation.findUnique({
          where: { id: installationId },
          select: { ciphertext: true },
        });
        if (installation?.ciphertext === ref) return;
        await deps.secretStore.delete(ref, {
          recordId: installationId,
          signal: AbortSignal.timeout(10_000),
        });
      });
    },
    "messaging.deliver": async ({ runId }) => {
      if (runId && messagingDeps) {
        await asOwner(run, () => mirrorMessagingOutbound(messagingDeps, runId))({ runId });
      } else if (runId) {
        await asOwner(run, async () => {
          await mirrorWhatsAppDeviceRun(deps.prisma, runId);
        })({ runId });
      }
      await drainMessaging();
    },
    "routine.wakeup": asOwner(routine, async (payload) => {
      // A calendar outage must not prevent the normal event or routine wakeup.
      await wakeProactiveMeetings({ ...deps, connector: deps.executor.connector }, payload).catch(() => undefined);
      if (await wakeProactiveEvents({ ...deps, connector: deps.executor.connector }, payload)) return;
      await deps.executor.wakeRoutine(payload.routineId, payload.scheduledFor);
    }),
    "routine.retry": asOwner(run, async (payload) => {
      await deps.executor.retryRoutineRun(payload.runId);
    }),
    "computer.update": asOwner(updatedComputer, async ({ updateId }) => {
      await performComputerUpdate(deps, updateId);
    }),
    "computer.sleep": asOwner(computer, async (payload) => {
      await sleepComputerIfIdle(deps, payload.computerId);
    }),
    "computer.checkpoint": asOwner(computer, async (payload) => {
      await checkpointDesktopComputerIfIdle(deps, payload);
    }),
    "computer.control-expire": asOwner(computer, async (payload) => {
      if (await expireComputerControl(deps, payload.computerId, payload.leaseId)) {
        scheduleComputerSleep(deps.jobs, payload.computerId);
      }
    }),
    "skill.teaching-expire": asOwner(skill, async (payload) => {
      await expireTaughtSkillTeaching(deps, payload.skillId);
    }),
    "call.expire": asOwner(thread, async (payload) => {
      await settleCallRequest(deps, { ...payload, from: ["ringing"], status: "missed" });
    }),
    "plan.autostart": asOwner(run, async (payload) => {
      await autoStartPlan(deps, payload.runId);
    }),
    "cloud_agent.poll": asOwner(cloudAgent, async (payload) => {
      await pollCloudAgent(
        { prisma: deps.prisma, jobs: deps.jobs, events: deps.events, cloudAgent: deps.cloudAgent },
        payload,
      );
    }),
    "t3_code.poll": asOwner(t3CodeWatch, async (payload) => {
      await pollT3CodeWatch({ prisma: deps.prisma, jobs: deps.jobs, sandbox: deps.sandbox }, payload);
    }),
    // A receipt belongs to a device's push token, not to a Space.
    "webpush.deliver": async ({ id }) => { await deps.webPush?.deliver(id); },
    "push.receipt": async (payload) => {
      await runAsSystem("check a push receipt", () => deps.notifications?.checkReceipt(payload));
    },
    "thread.delete": asOwner(thread, async (payload) => {
      const result = await purgeDeletedThread(
        { prisma: deps.prisma, artifacts: deps.artifacts, dataDir: deps.dataDir },
        payload.threadId,
      );
      // Work that started again keeps the thread; the reconciler tries again once it ends.
      if (result === "busy") getLogger().warn("conversation delete waits for its last run", { threadId: payload.threadId });
    }),
    "memory.review": asOwner(thread, async (payload) => {
      if (payload.followUp === "assist") {
        return dispatchAssistance({
          prisma: deps.prisma,
          jobs: deps.jobs,
          events: deps.events,
          notifications: deps.followUpNotifications,
          connector: deps.executor.connector,mcp:deps.mcp,
        }, payload.threadId);
      }
      if (payload.followUp && deps.executor.resolveModel) {
        return handleFollowUp({ notifications: deps.followUpNotifications, prisma: deps.prisma, jobs: deps.jobs, events: deps.events, resolveModel: deps.executor.resolveModel }, payload.threadId, payload.followUp);
      }
      if(deps.memory && deps.executor.resolveModel)await reviewLocalMemory({prisma:deps.prisma,memory:deps.memory,jobs:deps.jobs,events:deps.events,resolveModel:deps.executor.resolveModel},payload.threadId);
    }),
    "history.compact": asOwner(thread, async (payload) => {
      // Retrieval policies use stored context without paid message-count compaction.
      // Skip legacy backlog work after a policy change.
      // Idle compaction is the manual path started by the worker: like a manual summary it
      // serves every context policy and is never exported to semantic memory.
      if (!payload.manual && deps.executor.contextStrategy && deps.executor.contextStrategy !== "current") return;
      const compaction = {
        prisma: deps.prisma,
        runtime: deps.runtime,
        jobs: deps.jobs,
        memoryProviders: deps.memoryProviders,
        deploymentModelKey: deps.deploymentModelKey,
        deploymentModelConfigured: deps.deploymentModelConfigured,
        ...(deps.executor.resolveModel ? { resolveModel: deps.executor.resolveModel } : {}),
      };
      if (payload.idle) {
        if (payload.manual) await compactIdleHistory(compaction, payload.threadId, payload.manual);
        return;
      }
      await compactHistory(
        compaction,
        payload.threadId,
        ...(payload.manual ? [payload.manual] as const : []),
      );
    }),
  };
}
