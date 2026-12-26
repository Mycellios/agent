import { describe, expect, it } from "vitest";
import { countUnreadChats, sidebarGroupsForSpace, splitRosterChats } from "./space-sidebar";

function chat(id: string, name: string) {
  return {
    id,
    name,
    title: "",
    preview: "",
    pinned: false,
    sectionId: null as string | null,
    parentBotId: null,
  };
}

function space(options: { bots?: ReturnType<typeof chat>[] } = {}) {
  return { id: "home", bots: options.bots ?? [chat("chief", "Chief")], groups: [], botSections: [] };
}

describe("sidebarGroupsForSpace", () => {
  it("keeps empty nested folders in tree order with paths and ancestor collapse keys", () => {
    const input = { ...space(), botSections: [
      {id:"a",name:"Finanzas"},{id:"c",name:"2026",parentId:"b"},{id:"b",name:"Contabilidad",parentId:"a"},
    ] };
    const folders = sidebarGroupsForSpace(input, "").filter(group => group.sectionId);
    expect(folders.map(group => group.sectionId)).toEqual(["a","b","c"]);
    expect(folders[2]).toMatchObject({title:"Finanzas / Contabilidad / 2026",ancestorKeys:["section:a","section:b"]});
  });
  it("lets search reveal a matching Mico in a collapsed ancestor and keeps the ancestor keys otherwise", () => {
    const input = { ...space(), bots:[{...chat("a","Find me"),sectionId:"child"}],
      botSections:[{id:"root",name:"Finance"},{id:"child",name:"Accounts",parentId:"root"}] };
    expect(sidebarGroupsForSpace(input, "Find")[0]).toMatchObject({ancestorKeys:[],sectionId:"child"});
    expect(sidebarGroupsForSpace(input, "").find(group=>group.sectionId==="child"))
      .toMatchObject({ancestorKeys:["section:root"]});
  });
  it("shows nothing until the first data arrives", () => {
    expect(sidebarGroupsForSpace(null, "")).toEqual([]);
  });

  it("keeps an empty section deletable when there are no chats", () => {
    const input = {
      ...space({ bots: [] }),
      botSections: [{ id: "old", name: "Old ideas" }],
    };
    expect(sidebarGroupsForSpace(input, "")).toEqual([
      expect.objectContaining({ key: "section:old", sectionId: "old", title: "Old ideas" }),
    ]);
    expect(sidebarGroupsForSpace(input, "Old")).toEqual([]);
  });

  it("retains empty section and Unassigned drop targets when not searching", () => {
    const input = {
      ...space(),
      bots: [{ ...chat("a", "Alpha"), sectionId: "s1" }],
      botSections: [
        { id: "s1", name: "Projects" },
        { id: "s2", name: "Empty" },
      ],
    };
    expect(sidebarGroupsForSpace(input, "").map((group) => group.key)).toEqual([
      "unassigned",
      "section:s1",
      "section:s2",
    ]);
    expect(sidebarGroupsForSpace(input, "Alpha").map((group) => group.key)).toEqual([
      "section:s1",
    ]);
  });

  it("heads the list with Micos, with or without chats, and never with the Space name", () => {
    const [group] = sidebarGroupsForSpace(space(), "");
    expect(group).toMatchObject({ key: "unassigned", title: "Micos", leading: true });
    expect(group?.bots).toHaveLength(1);
    expect(sidebarGroupsForSpace(space({ bots: [] }), "")).toEqual([
      expect.objectContaining({ key: "unassigned", title: "Micos", leading: true, bots: [] }),
    ]);
  });

  it("lists nothing when a search removes every chat", () => {
    expect(sidebarGroupsForSpace(space(), "missing")).toEqual([]);
  });
});

it("counts unread bots and groups from the sidebar", () => {
  const input = {
    ...space(),
    bots: [
      { ...chat("read", "Read"), unread: false },
      { ...chat("bot", "Unread bot"), unread: true, pinned: true },
    ],
    groups: [{ ...chat("group", "Unread group"), unread: true }],
  };
  const count = (query = "") => countUnreadChats(sidebarGroupsForSpace(input, query));
  expect(count()).toBe(2);
  expect(count("Unread bot")).toBe(1);
  expect(count("missing")).toBe(0);
  input.groups[0]!.unread = false;
  expect(count()).toBe(1);
  input.bots[0]!.unread = true;
  expect(count()).toBe(2);
  expect(countUnreadChats([])).toBe(0);
});

it("keeps every favorite once, preserves folders and separates only loose group chats", () => {
  const pins = Array.from({ length: 22 }, (_, i) => ({ ...chat(String(i), "Pin"), pinned: true, sectionId: "folder" }));
  const groups = sidebarGroupsForSpace({
    ...space(), botSections: [{ id: "folder", name: "Work" }],
    bots: [...pins, chat("free", "Free"), { ...chat("filed", "Filed"), sectionId: "folder" }],
    groups: [chat("loose", "Loose"), { ...chat("team", "Team"), sectionId: "folder" }],
  }, "");
  const { team, chats } = splitRosterChats(groups, "Chats");
  expect(team.map(group => group.bots.map(row => row.id))).toEqual([pins.map(pin => pin.id), ["free"], ["filed", "team"]]);
  expect(chats.map(group => group.bots.map(row => row.id))).toEqual([["loose"]]);
  expect(groups.find(group => group.key === "unassigned")?.bots).toHaveLength(2);
});
