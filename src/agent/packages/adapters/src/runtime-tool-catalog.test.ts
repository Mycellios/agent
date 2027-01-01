import type { ConnectorTool } from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import {
  RUNTIME_TOOL_LOAD,
  RUNTIME_TOOL_SEARCH,
  RuntimeToolCatalog,
  benefitsFromPaging,
} from "./runtime-tool-catalog.js";

const definition = (name: string): ConnectorTool => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
});

describe("runtime schema catalog", () => {
  it("keeps private follow-ups ready only when the current turn has them", () => {
    const visible = (names: string[]) => new RuntimeToolCatalog(names.map(definition), {
      wireName: tool => tool.name, pendingTools: () => new Set(), onDemand: true, accept: () => undefined,
    }).definitionsForModel().map(tool => tool.name);
    expect(visible(["proactivity_items", "shell"])).toContain("proactivity_items");
    expect(visible(["shell"])).not.toContain("proactivity_items");
  });

  it("keeps pending and eager calls on the compact page and adds only requested schemas on load", () => {
    const tools = ["shell", "write_file", "computer_act", "read_file", "browser_act"].map(definition);
    const catalog = new RuntimeToolCatalog(tools, {
      wireName: tool => tool.name,
      pendingTools: () => new Set([tools[0]!]),
      eagerToolNames: ["write_file"],
      onDemand: true,
      accept: () => undefined,
    });
    expect(catalog.definitionsForModel().map(t => t.name)).toEqual([
      "shell", "write_file", "browser_act", RUNTIME_TOOL_SEARCH, RUNTIME_TOOL_LOAD,
    ]);
    expect(catalog.search({ query: "computer_act" })).toMatchObject({ tools: [{ id: "computer_act" }] });
    const prefix = catalog.definitionsForModel();
    catalog.load({ id: "computer_act" });
    expect(catalog.definitionsForModel().map(t => t.name)).not.toContain("read_file");
    catalog.load({ id: "read_file" });
    expect(catalog.definitionsForModel()).toEqual([...prefix, tools[2], tools[3]]);
    expect(() => catalog.load({ id: "unauthorized" })).toThrow();
  });

  it("only pages when the deferred schemas outnumber the two controls", () => {
    const tools = ["ask_user", "remember", "browser_act", "shell", "write_file", "read_file"].map(definition);
    expect(benefitsFromPaging(tools)).toBe(true);
    expect(benefitsFromPaging(tools, ["write_file"])).toBe(false);
  });

  it("retains the last four loaded tools without dropping pending calls or accepting rejected loads", () => {
    const tools = ["pending", "one", "two", "three", "four", "five", "too_big"].map(definition);
    const catalog = new RuntimeToolCatalog(tools, {
      wireName: tool => tool.name,
      pendingTools: () => new Set([tools[0]!]),
      onDemand: true,
      accept: page => { if (page.includes(tools[6]!)) throw Error("over budget"); },
    });
    const prefix = catalog.definitionsForModel();
    for (const tool of tools.slice(1, 6)) catalog.load({ id: tool.name });
    expect(() => catalog.load({ id: "too_big" })).toThrow("over budget");
    expect(catalog.definitionsForModel()).toEqual([...prefix, ...tools.slice(2, 6)]);
    catalog.load({ id: "one" });
    expect(catalog.definitionsForModel()).toEqual([...prefix, ...tools.slice(3, 6), tools[1]]);
  });

  it("keeps authorized work coordination tools available across pages", () => {
    const delegate = definition("delegate_task");
    const status = definition("work_status");
    const other = definition("render_plot");
    const catalog = new RuntimeToolCatalog([delegate, status, other], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept: () => undefined,
      eagerToolNames: ["delegate_task", "work_status", "run_workflow"],
    });
    expect(catalog.definitionsForModel()).toContain(delegate);
    expect(catalog.definitionsForModel()).toContain(status);
    expect(catalog.definitionsForModel().map((tool) => tool.name)).not.toContain("run_workflow");
    catalog.load({ id: "render_plot" });
    expect(catalog.definitionsForModel()).toContain(delegate);
    expect(catalog.definitionsForModel()).toContain(status);
  });

  it("declares authorized memory and clarification schemas immediately and retains them while paging", () => {
    const memory = definition("remember");
    const clarification = definition("ask_user");
    const other = definition("run_subagent");
    const catalog = new RuntimeToolCatalog([memory, clarification, other], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept: () => undefined,
    });
    expect(catalog.definitionsForModel()).toContain(memory);
    expect(catalog.definitionsForModel()).toContain(clarification);
    expect(catalog.definitionsForModel()).not.toContain(other);
    catalog.load({ id: "run_subagent" });
    expect(catalog.definitionsForModel()).toContain(memory);
    expect(catalog.definitionsForModel()).toContain(clarification);
    expect(catalog.definitionsForModel()).toContain(other);
  });

  it("keeps every authorized tool discoverable and activates the exact original definition", () => {
    const tools = [definition("list_fleet"), definition("render_plot"), definition("run_subagent")];
    const accept = vi.fn();
    const catalog = new RuntimeToolCatalog(tools, {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept,
    });
    expect(catalog.definitionsForModel().map((tool) => tool.name)).toEqual([
      "list_fleet",
      RUNTIME_TOOL_SEARCH,
      RUNTIME_TOOL_LOAD,
    ]);
    const result = catalog.search({ query: "run_subagent" });
    expect(result).toMatchObject({ tools: [{ id: "run_subagent" }] });
    expect(catalog.load({ id: "run_subagent" })).toEqual({ name: "run_subagent", ready: true });
    expect(catalog.definitionsForModel()).toContain(tools[2]);
    expect(accept).toHaveBeenCalledOnce();
  });

  it("keeps the authorized page tools visible when schemas are paged", () => {
    const pageTools = ["browser_navigate", "browser_snapshot", "browser_act"].map(definition);
    const other = definition("render_plot");
    const catalog = new RuntimeToolCatalog([...pageTools, other], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept: () => undefined,
    });
    expect(catalog.definitionsForModel()).toEqual([...pageTools, ...catalog.controls]);
    catalog.load({ id: other.name });
    expect(catalog.definitionsForModel()).toEqual([...pageTools, other, ...catalog.controls]);
  });

  it("leaves room for the prompt and swaps eager tools out when a deferred tool loads", () => {
    const ask = definition("ask_user");
    const browser = definition("browser_act");
    const shell = definition("shell");
    const pending = definition("read_history");
    const fits = (tools: ConnectorTool[]) => tools.length <= 4;
    const catalog = new RuntimeToolCatalog([ask, browser, shell, pending], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set([pending]),
      fits,
      accept: (tools) => {
        if (!fits(tools)) throw new Error("too large");
      },
    });
    expect(catalog.definitionsForModel()).toEqual([ask, pending, ...catalog.controls]);
    expect(catalog.search({ query: "browser_act" })).toMatchObject({ tools: [{ id: "browser_act" }] });
    catalog.load({ id: "browser_act" });
    expect(catalog.definitionsForModel()).toEqual([browser, pending, ...catalog.controls]);
    expect(() => catalog.load({ id: "unauthorized" })).toThrow();
  });

  it("retains in-flight tool definitions and pages out only resolved schemas", () => {
    const tools = [definition("list_fleet"), definition("render_plot"), definition("run_subagent")];
    const pending = new Set<ConnectorTool>([tools[1]!]);
    const catalog = new RuntimeToolCatalog(tools, {
      wireName: (tool) => tool.name,
      pendingTools: () => pending,
      accept: () => undefined,
    });
    catalog.load({ id: "run_subagent" });
    expect(catalog.definitionsForModel()).toContain(tools[1]);
    expect(catalog.definitionsForModel()).toContain(tools[2]);
    pending.clear();
    catalog.load({ id: "render_plot" });
    expect(catalog.definitionsForModel()).not.toContain(tools[2]);
    expect(catalog.search({ query: "run_subagent" })).toMatchObject({
      tools: [{ id: "run_subagent" }],
    });
  });

  it("cannot activate a tool absent from this agent, including excluded delegation tools", () => {
    const catalog = new RuntimeToolCatalog([definition("read_file")], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept: () => undefined,
    });
    expect(() => catalog.load({ id: "run_subagent" })).toThrow("not authorized");
    expect(catalog.search({ query: "run_subagent" })).toMatchObject({ tools: [] });
    expect(() => catalog.load({ id: "browser_navigate" })).toThrow("not authorized");
    expect(catalog.search({ query: "browser_navigate" })).toMatchObject({ tools: [] });
  });

  it("preserves normalized wire identities and does not execute while loading", () => {
    const original = definition("connector:name");
    const catalog = new RuntimeToolCatalog([original], {
      wireName: () => "connector_name_stable",
      pendingTools: () => new Set(),
      accept: () => undefined,
    });
    expect(catalog.load({ id: "connector_name_stable" })).toEqual({
      name: "connector_name_stable",
      ready: true,
    });
    expect(catalog.definitionsForModel()).toContain(original);
    expect(original.name).toBe("connector:name");
    expect(catalog.controls.every((tool) => tool.readOnly && !tool.route)).toBe(true);
  });

  it("does not change state after a schema budget rejection or name collision", () => {
    const catalog = new RuntimeToolCatalog([definition("run_subagent")], {
      wireName: (tool) => tool.name,
      pendingTools: () => new Set(),
      accept: () => {
        throw new Error("too large");
      },
    });
    expect(() => catalog.load({ id: "run_subagent" })).toThrow("too large");
    expect(catalog.definitionsForModel().some((tool) => tool.name === "run_subagent")).toBe(false);
    expect(
      () =>
        new RuntimeToolCatalog([definition(RUNTIME_TOOL_LOAD)], {
          wireName: (tool) => tool.name,
          pendingTools: () => new Set(),
          accept: () => undefined,
        }),
    ).toThrow("conflicts");
  });
});
