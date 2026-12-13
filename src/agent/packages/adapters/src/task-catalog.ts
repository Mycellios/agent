import type { ConnectorTool } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { listSchedulesFromTool } from "./schedule-tools.js";
import { listScratchpadItems } from "./scratchpad-tools.js";
import { listAgentSkillRecords } from "./skill-tools.js";

export type TaskCatalogToolDeps = {
  prisma: PrismaClient;
};

type TaskCatalogInput = {
  spaceId: string;
  botId: string;
  userId: string;
  threadId?: string;
  tools: readonly Pick<ConnectorTool, "name" | "description" | "readOnly">[];
};

/**
 * Guidance injected alongside the catalog tool. Keep this short: the live
 * records returned by task_catalog are the source of truth for names and ids.
 */
export const TASK_CATALOG_GUIDANCE = [
  "For concrete work assigned to another owned Mico, use delegate_task with an expected result and the actual resources. The parent request remains responsible for verification. End the turn while waiting; child results wake it automatically. Use message_bot for useful information or questions, never as a substitute for a durable work assignment. Do not acknowledge unchanged status repeatedly.",
  "Task execution: task_catalog is the source of truth for this bot's open work, routines, skills, and exposed tools; conversation or memory text is not proof that a task exists.",
  "When a request refers to an existing task, routine, skill, or capability, call task_catalog first and use the exact returned id/name.",
  "For an open task, perform the work with the exposed tools, verify the result, then use scratchpad_update or scratchpad_complete. Never mark work done before verification.",
  "For an app request, check the live connection and discover its actions before claiming access is missing. When asked to open a page or file, use the available browser or desktop tools on the authorized computer and verify that it opened. If you can only return a link, use the verified resource URL and say what you could confirm.",
  "For a schedule, provide exactly one timing mode to schedule_create (cron, every+unit, runAt, delayMinutes, or delaySeconds), then call schedule_list and only report success when the routine is present. Change an existing routine with schedule_update, not cancel and recreate, and report the timing it returns.",
  "When the user authorizes an external app to be kept up to date, discover the connected tools and use them to perform and verify one update. Use the native routine for the repeat when it can access those tools. Give the routine the exact resource IDs, authorized connector actions, and how to verify the update and avoid duplicate writes. Reference approved credentials by name only. If a new credential is required, use the protected credential tool when offered. Verify the routine separately from the first update. If either step is blocked, complete the independent steps and ask only for the specific permission or input needed.",
  "If a connector lacks the required action or fails, inspect the current resource before switching routes. If a prior write may have succeeded, confirm its outcome before any further write. For an authorized action, use the available browser tools, then desktop tools if the browser cannot operate. Preserve approval and sign-in requirements. For recurring work use only tools available to the routine, without relying on the interactive browser or desktop.",
  "If a tool returns a validation error, correct the specific field once. Never repeat identical failed calls or replay an uncertain write. If the corrected attempt fails, continue only through an available, authorized fallback. If all routes are blocked, explain the specific blocker.",
].join("\n");

export async function taskCatalogFromTool(deps: TaskCatalogToolDeps, input: TaskCatalogInput) {
  const [tasks, schedules, taughtSkills, skills] = await Promise.all([
    listScratchpadItems(deps, {
      spaceId: input.spaceId,
      botId: input.botId,
      includeDone: false,
    }),
    listSchedulesFromTool(deps, {
      spaceId: input.spaceId,
      botId: input.botId,
      userId: input.userId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }),
    deps.prisma.taughtSkill.findMany({
      where: {
        spaceId: input.spaceId,
        botId: input.botId,
        status: "saved",
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true, name: true, goal: true, status: true },
    }),
    listAgentSkillRecords(deps.prisma, {
      spaceId: input.spaceId,
      userId: input.userId,
    }),
  ]);

  const seenTools = new Set<string>();
  const exposedTools = input.tools.flatMap((tool) => {
    if (seenTools.has(tool.name)) return [];
    seenTools.add(tool.name);
    return [
      {
        name: tool.name,
        description: tool.description,
        readOnly: tool.readOnly ?? false,
      },
    ];
  });

  return {
    guidance: TASK_CATALOG_GUIDANCE,
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      notes: task.notes,
      source: "scratchpad",
    })),
    routines: schedules.routines,
    taughtSkills: taughtSkills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      goal: skill.goal,
      status: skill.status,
      source: "taught_skill",
    })),
    skills: skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      source: skill.source,
      readOnly: skill.readOnly,
    })),
    tools: exposedTools,
  };
}
