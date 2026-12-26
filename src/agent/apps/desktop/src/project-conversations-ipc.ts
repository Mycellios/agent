import { dialog, ipcMain, shell } from "electron";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { prepareHostComputer } from "./host-computer.js";
import { AdeTerminals } from "./ade-terminal.js";
import { commitTracked, compareUrl, files, snapshot } from "./ade-worktree.js";
import type { AdeAction, AdeResult } from "@mycellios/contracts";
import { realpath } from "node:fs/promises";
import { git, taskBranch, ProjectWorkspaces } from "./project-workspaces.js";

export function installProjectConversations(options: {
  storage: string;
  host: Awaited<ReturnType<typeof prepareHostComputer>>;
  attachedRepository?(scope: string, botId: string, projectId: string): string | undefined;
  context(event: IpcMainInvokeEvent): Promise<{
    window: BrowserWindow;
    base: string;
    spaceId: string | null;
    validate(): Promise<void>;
  }>;
}) {
  const workspaces = new ProjectWorkspaces(options.storage);
  const tasks = new Map<
    string,
    {
      folder: string | null;
      scope?: string;
      window?: BrowserWindow;
      branch?: string;
      validate(): Promise<void>;
    }
  >();
  const terminals = new AdeTerminals();
  options.host.onDisabled(() => {
    terminals.stopAll();
    tasks.clear();
  });
  ipcMain.handle("desktop.computer.ade", async (event, input: unknown): Promise<AdeResult> => {
    const context = await options.context(event);
    const {
      botId,
      taskThreadId,
      action: a,
    } = input as { botId: string; taskThreadId: string; action: AdeAction };
    if (typeof botId !== "string" || typeof taskThreadId !== "string" || !a || typeof a !== "object")
      throw Error("Invalid conversation");
    const key = JSON.stringify([botId, taskThreadId]);
    const task = tasks.get(key);
    if (!task?.folder || task.window !== context.window) throw Error("Open the worktree first.");
    const root = task.folder;
    const validate = async () => {
      if (tasks.get(key) !== task) throw Error("Project changed");
      try {
        await context.validate();
        await task.validate();
        if ((await realpath(root)) !== root || tasks.get(key) !== task) throw Error("Worktree changed");
      } catch (error) {
        if (tasks.get(key) === task) terminals.stop(key);
        throw error;
      }
    };
    const confirm = async (detail: string) => {
      const result = await dialog.showMessageBox(context.window, {
        type: "warning",
        buttons: ["Cancel", "Continue"],
        defaultId: 0,
        cancelId: 0,
        message: "Mycellios ADE",
        detail,
      });
      if (result.response !== 1) throw Error("Cancelled");
      await validate();
    };
    await validate();
    if (a.kind === "read" || a.kind === "save" || a.kind === "list") {
      const result = await files(root, a, validate);
      await validate();
      return result;
    }
    if (a.kind === "git" || a.kind === "pr" || a.kind === "commit") {
      const state = await snapshot(root);
      await validate();
      if (a.kind === "git") {
        const { content, diffDigest, head, ...review } = state;
        return review;
      }
      if (a.kind === "pr") {
        if (!state.published) throw Error("Refresh origin and publish the current commit first.");
        const url = compareUrl(await git(root, "remote", "get-url", "origin"), state.branch);
        await confirm("Open GitHub to review a published branch? No push will be performed.\n" + url);
        const latest = await snapshot(root);
        if (
          !latest.published ||
          latest.version !== state.version ||
          url !== compareUrl(await git(root, "remote", "get-url", "origin"), latest.branch)
        )
          throw Error("Changes have moved. Refresh first.");
        await validate();
        await shell.openExternal(url);
        return {};
      }
      await commitTracked(root, task.branch, a, state, confirm, validate);
      return {};
    }
    return terminals.handle(key, root, a, confirm, async () => {
      const active = tasks.get(key);
      if (
        !active ||
        active.scope !== task.scope ||
        active.folder !== root ||
        active.window !== context.window
      )
        throw Error("Project changed");
      await active.validate();
      if ((await realpath(root)) !== root) throw Error("Worktree changed");
    });
  });
  ipcMain.handle("desktop.computer.prepareTask", async (event, input: unknown) => {
    if (!input || typeof input !== "object") throw new Error("Invalid project conversation");
    const { botId, taskThreadId } = input as {
      botId: unknown;
      taskThreadId: unknown;
    };
    if ([botId, taskThreadId].some((v) => typeof v !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(v)))
      throw new Error("Invalid project conversation");
    const bot = botId as string,
      thread = taskThreadId as string;
    const context = await options.context(event);
    const read = async () => {
      await context.validate();
      const response = await context.window.webContents.session.fetch(
        `${context.base}/rpc/development/projectTask`,
        {
          method: "POST",
          credentials: "include",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            origin: new URL(context.base).origin,
            ...(context.spaceId ? { "x-rakazo-space-id": context.spaceId } : {}),
          },
          body: JSON.stringify({
            json: { botId: bot, taskThreadId: thread },
          }),
          signal: AbortSignal.timeout(10000),
          bypassCustomProtocolHandlers: true,
        },
      );
      if (!response.ok) throw new Error("Reconnect this project conversation before continuing.");
      const envelope = (await response.json()) as { json?: unknown };
      const raw = envelope?.json;
      if (raw === null) return null;
      if (!raw || typeof raw !== "object") throw new Error("Invalid owned project");
      const value = raw as Record<string, unknown>;
      if (
        typeof value.projectId !== "string" ||
        !/^[a-f0-9-]{36}$/i.test(value.projectId) ||
        typeof value.name !== "string" ||
        typeof value.userId !== "string" ||
        typeof value.spaceId !== "string"
      )
        throw new Error("Invalid owned project");
      return value as {
        projectId: string;
        name: string;
        userId: string;
        spaceId: string;
      };
    };
    const project = await read();
    const key = JSON.stringify([bot, thread]);
    if (!project) {
      terminals.stop(key);
      tasks.set(key, {
        folder: null,
        validate: async () => {
          if ((await read()) !== null) throw new Error("The task project changed.");
        },
      });
      return; // Ordinary Mico side threads keep their existing workspace.
    }
    const scope = JSON.stringify([context.base, project.userId, project.spaceId]);
    const validate = async () => {
      if (!options.host.isEnabled()) throw new Error("Local computer access was revoked.");
      const current = await read();
      if (
        !current ||
        current.projectId !== project.projectId ||
        current.userId !== project.userId ||
        current.spaceId !== project.spaceId
      )
        throw new Error("The project account changed.");
    };
    const { baseBranch, repositoryId } = input as {
      baseBranch?: string;
      repositoryId?: string;
    };
    if (
      baseBranch !== undefined &&
      (typeof baseBranch !== "string" ||
        !baseBranch ||
        repositoryId !== project.projectId ||
        !options.attachedRepository?.(scope, bot, project.projectId))
    )
      throw Error("Select this repository again.");
    const folder = await workspaces.prepare(
      scope,
      project.projectId,
      thread,
      async () => {
        const attached = options.attachedRepository?.(scope, bot, project.projectId);
        if (attached) return attached;
        const selected = await dialog.showOpenDialog(context.window, {
          title: `Open project · ${project.name}`,
          properties: ["openDirectory"],
        });
        return selected.canceled ? null : (selected.filePaths[0] ?? null);
      },
      validate,
      baseBranch,
    );
    if (!folder) throw new Error("No project folder was selected. The message was not sent.");
    await options.host.bindTaskProject(thread, bot, folder, validate, undefined, async (runId) => {
      await context.validate();
      const response = await context.window.webContents.session.fetch(
        `${context.base}/rpc/development/primaryRun`,
        {
          method: "POST",
          credentials: "include",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            origin: new URL(context.base).origin,
            ...(context.spaceId ? { "x-rakazo-space-id": context.spaceId } : {}),
          },
          body: JSON.stringify({ json: { botId: bot, runId } }),
          signal: AbortSignal.timeout(10000),
          bypassCustomProtocolHandlers: true,
        },
      );
      if (!response.ok) return false;
      return ((await response.json()) as { json?: unknown }).json === true;
    });
    const previous = tasks.get(key);
    if (previous?.folder !== folder || previous.scope !== scope || previous.window !== context.window)
      terminals.stop(key);
    tasks.set(key, {
      scope,
      folder,
      window: context.window,
      branch: taskBranch(scope, project.projectId, thread),
      validate,
    });
  });
  return {
    async taskFolder(botId: string, threadId: string) {
      const task = tasks.get(JSON.stringify([botId, threadId]));
      if (!task) throw new Error("Connect this conversation before starting its preview.");
      await task.validate();
      return task.folder;
    },
  };
}
