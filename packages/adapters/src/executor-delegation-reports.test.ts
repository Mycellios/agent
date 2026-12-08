import type { AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import type { MessageBlock } from "@mycellios/contracts";
import type { AppendEventInput, Prisma } from "@mycellios/db";
import { appendEventInTransaction } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import type * as ComputerLifecycleModule from "./computer-lifecycle.js";
import { createRunExecutor } from "./executor.js";

vi.mock("./computer-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ComputerLifecycleModule>()),
  acquireComputerExecutionLease: async () => null,
  provisionComputer: async () => ({ id: "computer-1", kind: "desktop" }),
}));

const workStatusParts = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@mycellios/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/db")>()),
  delegateWork: vi.fn(async () => ({ taskId: "child-1", replayed: false, waitingForTasks: true })),
  workStatus: vi.fn(async () => workStatusParts.value),
}));

const MAIN = { id: "main", botId: "bot-1", taskBotId: null, startedBy: null, projectKey: null, taskKey: null };

/** One turn of the Mico in its main chat with a fake runtime; returns what it published. */
async function turn(options: {
  trigger?: string;
  prompt?: string;
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
  opening?: string;
  returned?: unknown[];
  /** The final reply the model writes after its tool calls; empty writes nothing. */
  reply?: string;
  /** Unreturned child tasks of this request (delegated work still on its way). */
  outstanding?: unknown[];
  /** The previous turn of the Mico in this conversation. */
  previousRun?: { status: string; error: string | null; startedAt: Date | null };
}) {
  workStatusParts.value = options.returned ?? [];
  const run = {
    id: "run-1",
    botId: "bot-1",
    threadId: MAIN.id,
    taskId: "task-1",
    spaceId: "space-1",
    userId: "user-1",
    status: "queued",
    trigger: options.trigger ?? "user",
    sourceMessageId: options.trigger && options.trigger !== "user" ? null : "source-1",
    clientNonce: null,
    leaseFence: 0,
    createdAt: new Date("2026-12-06T10:00:00Z"),
  };
  const results: unknown[] = [];
  let offered: AgentRunRequest | undefined;
  const runtimeRun = vi.fn(async function* (request: AgentRunRequest): AsyncGenerator<AgentRuntimeEvent> {
    offered = request;
    if (options.opening) yield { type: "text", text: options.opening };
    for (const [index, call] of (options.calls ?? []).entries()) {
      const executionId = `call-${index}`;
      if (options.opening) yield { type: "tool", ...call, executionId };
      results.push(await request.executeTool!(call.name, call.args, executionId).catch((error: unknown) => ({ thrown: String(error) })));
    }
    if (options.reply) yield { type: "text", text: options.reply };
    yield { type: "done", text: options.reply ?? "" };
  });
  const savedEvents: AppendEventInput[] = [];
  const empty = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null, count: async () => 0 };
  const withEmptyModels = <T extends object>(models: T): T =>
    new Proxy(models, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key.startsWith("$") || key === "then"
          ? Reflect.get(target, key)
          : empty,
    });
  const messages: Array<{ clientNonce?: string; blocks?: MessageBlock[] }> = [];
  const prisma = withEmptyModels({
    user: { findUniqueOrThrow: async () => ({ micoDefaults: {} }), findUnique: vi.fn(async () => null) },
    run: {
      findUnique: vi.fn(async () => run),
      findUniqueOrThrow: vi.fn(async () => run),
      findFirst: vi.fn(async (args: { where?: { status?: { in?: string[] } } }) =>
        args?.where?.status?.in?.includes("failed") ? options.previousRun ?? null : null),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(run, data);
        return { count: 1 };
      }),
    },
    chatGroup: { findMany: vi.fn(async () => []) },
    bot: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.botId,
        name: "Assistant",
        title: "Assistant",
        description: "Test assistant",
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        computerId: "computer-1",
        computerSwitching: false,
        memoryScope: null,
        computer: { id: "computer-1", scope: "dedicated" },
      })),
      findMany: vi.fn(async () => [{ id: "bot-2", name: "Investigadora" }, { id: "bot-3", name: "Builder" }]),
      findFirst: vi.fn(async () => ({ name: "Investigadora", taskConcurrency: 4, agentEngine: "pi" })),
    },
    attempt: {
      create: vi.fn(async () => ({ id: "attempt-1" })),
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    thread: {
      update: vi.fn(async () => ({ nextMessageSeq: 1, nextEventSeq: savedEvents.length + 1 })),
      findUniqueOrThrow: vi.fn(async () => ({
        ...MAIN,
        groupId: null,
        externalConversationId: null,
        historyCompactionSummary: null,
        historyCompactedUpToSeq: null,
        nextMessageSeq: 3,
        contextStartSeq: 0,
      })),
      findFirst: vi.fn(async () => null),
    },
    event: {
      create: vi.fn(async ({ data }: { data: AppendEventInput }) => {
        savedEvents.push(data);
        return { ...data, seq: savedEvents.length };
      }),
    },
    message: {
      create: vi.fn(async ({ data }: { data: { clientNonce?: string; blocks?: MessageBlock[] } }) => {
        messages.push(data);
        return { ...(data as object), id: `message-${messages.length}` };
      }),
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
    },
    task: {
      findUniqueOrThrow: vi.fn(async () => ({
        id: run.taskId,
        prompt: options.prompt ?? "Resuelve todo lo pendiente",
        parentTaskId: null,
        delegationState: options.outstanding ? "waiting" : null,
      })),
      findMany: vi.fn(async () => options.outstanding ?? []),
    },
    computer: { updateMany: vi.fn(async () => ({ count: 1 })) },
    connection: { findMany: vi.fn(async () => []) },
    userModelPreference: { findFirst: vi.fn(async () => null) },
    secret: { findFirst: vi.fn(async () => null) },
    userModelCredential: { findFirst: vi.fn(async () => null) },
    spaceSettingOverride: { findUnique: vi.fn(async () => null) },
    userModelRoleChoice: { findMany: vi.fn(async () => []) },
    deploymentSettings: {
      findUnique: vi.fn(async () => ({ defaultModelProvider: "openrouter", defaultModelId: "fixture-model" })),
    },
    taughtSkill: { findMany: vi.fn(async () => []) },
    agentSecret: { findMany: vi.fn(async () => []) },
    botSecret: { findMany: vi.fn(async () => []) },
    agentSkill: { findMany: vi.fn(async () => []) },
    botSkillPin: { findMany: vi.fn(async () => []) },
    scratchpadItem: { findMany: vi.fn(async () => []) },
    externalEffect: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: object }) => ({ ...data, id: "effect-1" })),
      update: vi.fn(async ({ data }: { data: object }) => ({ ...data, id: "effect-1" })),
      updateMany: vi.fn(async () => ({ count: 1 })),
      upsert: vi.fn(async ({ create }: { create: object }) => ({ ...create, id: "effect-1" })),
    },
    routine: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    computerExecutionLease: {
      updateManyAndReturn: vi.fn(async () => [{ fence: 1 }]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $queryRaw: vi.fn(async () => [{ id: "row-1", scope: "dedicated" }]),
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  });
  const finalizeRun = vi.fn(async (_input: { blocks?: MessageBlock[] }) => ({ continuationRunId: null }));
  const executor = createRunExecutor({
    deploymentModelKey: "fixture-model-key",
    contextStrategy: "retrieval",
    prisma,
    runtime: { describe: () => ({ capabilities: { scripted: false } }), run: runtimeRun },
    sandbox: {
      describe: () => ({ capabilities: { graphical: false } }),
      writeFile: vi.fn(async () => undefined),
      async *exportWorkspace() {
        yield* [];
      },
    },
    home: { commit: vi.fn(async () => "fixture-revision") },
    memory: { read: async () => ({ documents: [] }) },
    memoryProviders: { resolve: async () => null },
    events: {
      append: vi.fn(async (event: AppendEventInput) =>
        appendEventInTransaction(prisma as unknown as Prisma.TransactionClient, event),
      ),
      finalizeRun,
      pauseRunForInput: vi.fn(async () => ({ continuationRunId: null })),
      notify: vi.fn(async () => undefined),
    },
    jobs: { enqueue: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined) },
    secrets: [],
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  await executor.continueRun(run.id, "worker-1");
  expect(runtimeRun).toHaveBeenCalled();
  const finalized = finalizeRun.mock.calls[0]?.[0];
  const finalText = (finalized?.blocks ?? [])
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("");
  return { offered: offered!, results, finalized, finalText, messages, savedEvents };
}

describe("delegation reports", () => {
  it("ends a person's turn that hands work to another Mico with a line naming who does it", async () => {
    const { results, finalText } = await turn({
      calls: [{ name: "delegate_task", args: { bot_id: "bot-2", instruction: "Investiga", expected_result: "Informe" } }],
    });
    expect(JSON.stringify(results[0])).toContain("end this turn with one short line for the person");
    // The model wrote nothing: the host still says who got the work, in the person's language.
    expect(finalText).toBe("He encargado esto a Investigadora. Te aviso cuando termine.");
  });

  it("keeps the model's own hand-off line instead of parking the turn silently", async () => {
    const { finalText } = await turn({
      calls: [{ name: "delegate_task", args: { bot_id: "bot-2", instruction: "Investiga", expected_result: "Informe" } }],
      reply: "Investigadora revisa los pendientes; te aviso con el resultado.",
    });
    expect(finalText).toBe("Investigadora revisa los pendientes; te aviso con el resultado.");
  });

  it("still parks a return quietly while other delegated work is on its way", async () => {
    const { finalized, offered } = await turn({
      trigger: "task_return",
      outstanding: [{ workPlan: null }],
      reply: "NO_RESPONSE",
    });
    expect(finalized?.blocks ?? []).toEqual([]);
    expect(offered.closingReport).toBeUndefined();
    expect(offered.instructions).toContain("send one short message_user only for a verified finding");
  });

  it("lets a return share a partial result at once while other work is pending", async () => {
    const { results, messages } = await turn({
      trigger: "task_return",
      outstanding: [{ workPlan: null }],
      calls: [
        { name: "message_user", args: { message: "Investigadora ya terminó su parte: 3 PRs listos." } },
        { name: "message_user", args: { message: "Sigo verificando la configuración de la herramienta." } },
      ],
    });
    expect(results[0]).toEqual({ ok: true });
    expect(results[1]).toMatchObject({ ok: true, note: expect.stringContaining("was not posted") });
    expect(messages.some((message) => JSON.stringify(message.blocks).includes("3 PRs listos"))).toBe(true);
    expect(JSON.stringify(messages)).not.toContain("Sigo verificando");
  });

  it("never closes a returned request with an empty 'done.': it reports how each part ended, failures first", async () => {
    const { offered, finalText } = await turn({
      trigger: "task_return",
      reply: "NO_RESPONSE",
      returned: [
        { id: "child-1", parentTaskId: "task-1", botId: "bot-3", delegationState: "completed", result: "Merged two fixes." },
        { id: "child-2", parentTaskId: "task-1", botId: "bot-2", delegationState: "failed", executionError: "No access to the repo", result: "" },
      ],
    });
    expect(offered.closingReport).toBe(true);
    expect(finalText).toContain("No pude revisar el resultado completo");
    expect(finalText).not.toMatch(/No access to the repo|Merged two fixes/);
    expect(finalText).toMatch(/Investigadora: no pudo completar su parte\.[\s\S]+Builder: entregó su parte\./);
  });

  it("returns a readable marketing plan as one update with no automatic review preamble", async () => {
    const opening = "Voy a inspeccionar el Markdown interno.";
    const plan = "Calendario de 30 días. Hay seis borradores y las métricas iniciales son clics y registros.";
    const reply = "He revisado el plan de Marketing. Incluye el calendario de 30 días, seis borradores y las métricas de clics y registros.";
    const { offered, finalText, results, messages, savedEvents } = await turn({
      trigger: "task_return",
      prompt: "Revisa el plan de Marketing.",
      opening,
      returned: [{ parentTaskId: "task-1", botId: "bot-2", delegationState: "completed", result: plan }],
      calls: [{ name: "work_status", args: {} }],
      reply,
    });
    expect(offered.instructions).toContain("open the document or read the delivered content");
    expect(offered.prompt).toContain("Use Spanish for all user-facing text");
    expect(results[0]).toMatchObject([{ result: plan }]);
    expect(finalText).toBe(reply);
    expect(JSON.stringify([messages, savedEvents])).not.toContain(opening);
  });

  it("lets the returning Mico request an accessible copy without interrupting the owner", async () => {
    const { results, finalText, messages, finalized } = await turn({
      trigger: "task_return",
      prompt: "Revisa el plan de Marketing.",
      returned: [{ parentTaskId: "task-1", botId: "bot-2", delegationState: "completed", result: "El plan está en ./plan.md." }],
      calls: [
        { name: "work_status", args: {} },
        { name: "delegate_task", args: {
          bot_id: "bot-2",
          instruction: "Devuelve aquí el calendario, los borradores y las métricas del plan.",
          expected_result: "El contenido del plan en la respuesta o un documento legible.",
        } },
      ],
      reply: "NO_RESPONSE",
    });
    expect(results[1]).toMatchObject({ waitingForTasks: true });
    expect(finalText).toBe("");
    expect(messages).toEqual([]);
    expect(finalized?.blocks ?? []).toEqual([]);
  });

  it("preserves a specific request for owner access when recovery is exhausted", async () => {
    const reply = "No he podido abrir el plan de Marketing. ¿Puedes darme permiso de lectura en la carpeta de la campaña?";
    const { offered, finalText } = await turn({
      trigger: "task_return",
      prompt: "Revisa el plan de Marketing.",
      returned: [{ parentTaskId: "task-1", botId: "bot-2", delegationState: "failed", result: "Solo el dueño puede dar acceso." }],
      calls: [{ name: "work_status", args: {} }],
      reply,
    });
    expect(offered.instructions).toContain("Ask the person only for access or a decision they can provide");
    expect(finalText).toBe(reply);
  });

  it("closes a returned Spanish request with the facts and no repeated completion line", async () => {
    const evidence = "El plan empieza el 8 de diciembre.";
    const { offered, finalText } = await turn({
      trigger: "task_return",
      prompt: "The user selected English (en).\n\nRevisa el plan y dime la fecha.",
      reply: `No queda nada pendiente.\n\n${evidence}\n\nNo queda nada pendiente.`,
    });
    expect(offered.prompt).toContain("The interface and teammate messages do not determine the reply language");
    expect(finalText).toBe(evidence);
  });

  it("localizes leaked field labels without translating a proper title from the teammate", async () => {
    const intro = "La prueba no pasó el criterio. Los datos son correctos y no hay pasos pendientes:";
    const { offered, finalText } = await turn({
      trigger: "task_return",
      prompt: "Pide al otro Mico un informe en inglés y dame los tres datos cuando termine.",
      reply: `${intro}\n\nTitle: «LIMON-417 Plan»\n- **Date:** 9 de diciembre\n- **Target**: 27 registros`,
    });
    expect(offered.instructions).toContain("A language requested for the teammate's work applies to that deliverable only");
    expect(finalText).toBe(`${intro}\n\nTítulo: «LIMON-417 Plan»\n- **Fecha:** 9 de diciembre\n- **Objetivo**: 27 registros`);
  });

  it("leaves an explicitly English answer in English", async () => {
    const reply = "Title: «El plan de diciembre»\nDate: December 9\nTarget: 27 sign-ups";
    const { finalText } = await turn({
      trigger: "task_return",
      prompt: "Revisa el plan y dame la respuesta final en inglés.",
      reply,
    });
    expect(finalText).toBe(reply);
  });

  it("localizes a report consisting only of English rows after a Spanish handoff", async () => {
    const { finalText } = await turn({
      trigger: "task_return",
      prompt: "Pide al otro Mico un informe en inglés con las líneas Title, Date y Target. Cuando te responda, dame el título, la fecha y el objetivo en tres líneas.",
      reply: "Title: The ALISO-518 Plan\nDate: December 9\nTarget: 27 sign-ups",
    });
    expect(finalText).toBe("Título: The ALISO-518 Plan\nFecha: December 9\nObjetivo: 27 sign-ups");
  });

  it("tells the next turn that the host ended the previous one, and to check before repeating", async () => {
    const { offered } = await turn({
      previousRun: { status: "failed", error: "I got stuck calling Shell with the same input 6 times in a row without making progress, so I stopped early. Try rephrasing this, or ask me to try a different approach.", startedAt: new Date("2026-12-06T09:00:00Z") },
      reply: "Hecho.",
    });
    expect(offered.prompt).toContain("<host_note>");
    expect(offered.prompt).toContain("the person did not stop it");
    expect(offered.prompt).toContain("never replay an action whose outcome is uncertain");
  });

  it("adds no host note after the person's own Stop", async () => {
    const { offered } = await turn({
      previousRun: { status: "cancelled", error: null, startedAt: new Date("2026-12-06T09:00:00Z") },
      reply: "Hecho.",
    });
    expect(offered.prompt).not.toContain("<host_note>");
  });
});
