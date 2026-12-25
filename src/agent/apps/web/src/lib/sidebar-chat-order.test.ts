import { expect, it } from "vitest";
import { orderSidebarChats } from "./sidebar-chat-order";
const row = (id: string, unread = false, updatedAt = "2026-11-10", status = "idle", pinned = false) => ({
  kind: "bot", chat: { id, unread, updatedAt, status, pinned },
});
const groups = [
  { key: "pinned", spaceId: "s1", bots: [row("pin", true, "2026-11-09", "idle", true)] },
  { key: "folder", spaceId: "s1", bots: [row("read"), row("unread", true), row("question", true, "2026-11-08", "waiting_input")] },
  { key: "space:s2:unassigned", spaceId: "s2", bots: [row("other", true)] },
];
it("keeps the saved manual order and input arrays intact", () => {
  const before = JSON.stringify(groups);
  expect(orderSidebarChats(groups, "manual", "Unread")).toEqual(groups);
  orderSidebarChats(groups, "unread-first", "Unread"); orderSidebarChats(groups, "unread-group", "Unread");
  expect(JSON.stringify(groups)).toBe(before);
});
it("sorts unread first within each section, retaining pins and required replies", () => {
  const result = orderSidebarChats(groups, "unread-first", "Unread");
  expect(result[0]!.bots.map(row => row.chat.id)).toEqual(["pin"]);
  expect(result[1]!.bots.map(row => row.chat.id)).toEqual(["question", "unread", "read"]);
});
it("groups unread separately per Space without duplicating pinned or waiting chats", () => {
  const result = orderSidebarChats(groups, "unread-group", "Unread");
  expect(result.find(group => group.key === "space:s1:unread")!.bots.map(row => row.chat.id)).toEqual(["unread"]);
  expect(result.find(group => group.key === "space:s2:unread")!.bots.map(row => row.chat.id)).toEqual(["other"]);
  expect(result.find(group => group.key === "folder")!.bots.map(row => row.chat.id)).toEqual(["read", "question"]);
  expect(result.flatMap(group => group.bots).map(row => row.chat.id).sort()).toEqual(["other", "pin", "question", "read", "unread"]);
});
it("puts a read chat back into its saved section and orders activity newest first", () => {
  const result = orderSidebarChats([{ key: "folder", spaceId: "s1", bots: [row("old", true), row("new", true, "2026-11-11")] }], "unread-first", "Unread");
  expect(result[0]!.bots.map(row => row.chat.id)).toEqual(["new", "old"]);
  const readAgain = groups.map(group => ({ ...group, bots: group.bots.map(item => ({ ...item, chat: { ...item.chat, unread: false } })) }));
  expect(orderSidebarChats(readAgain, "unread-group", "Unread").some(group => group.key.endsWith(":unread"))).toBe(false);
});
it("sorts each folder by recent activity on request, keeping pins and the saved order untouched", () => {
  const before = JSON.stringify(groups);
  const pinned = { key: "pinned", spaceId: "s1", bots: [row("old-pin", false, "2026-11-01", "idle", true), row("new-pin", false, "2026-11-12", "idle", true)] };
  const result = orderSidebarChats([pinned, { key: "folder", spaceId: "s1", bots: [row("a", false, "2026-11-01"), row("b", true, "2026-11-12"), row("c", false, "2026-11-05")] }], "recent", "Unread");
  expect(result[0]!.bots.map(item => item.chat.id)).toEqual(["old-pin", "new-pin"]);
  expect(result[1]!.bots.map(item => item.chat.id)).toEqual(["b", "c", "a"]);
  expect(result.some(group => group.key.endsWith(":unread"))).toBe(false);
  expect(JSON.stringify(groups)).toBe(before);
});
it("shows recent conversations across folders without mixing Spaces or losing pins", () => {
  const input = [...groups, { key: "nested", spaceId: "s1", bots: [row("new", false, "2026-12-01")] }];
  const before = JSON.stringify(input);
  const result = orderSidebarChats(input, "inbox", "Unread");
  expect(result.map(group => group.bots.map(item => item.chat.id))).toEqual([
    ["pin", "new", "read", "unread", "question"], ["other"],
  ]);
  expect(JSON.stringify(input)).toBe(before);
  expect(orderSidebarChats(input, "manual", "Unread")).toEqual(input);
});
