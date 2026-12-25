import { groupBotsForSidebar, sidebarFolderTree } from "@mycellios/core";

type SidebarChat = {
  id: string;
  name: string;
  title?: string | null;
  preview?: string | null;
  pinned: boolean;
  sectionId: string | null;
};

type SidebarSpace<TBot extends SidebarChat, TGroup extends SidebarChat> = {
  id: string;
  bots: readonly TBot[];
  groups: readonly TGroup[];
  botSections: readonly { id: string; name: string; parentId?: string | null }[];
};

export function sidebarGroupsForSpace<TBot extends SidebarChat, TGroup extends SidebarChat>(
  space: SidebarSpace<TBot, TGroup> | null,
  query: string,
  labels?: { pinned: string; unassigned: string; micos: string },
) {
  if (!space) return [];
  const needle = query.toLowerCase();
  const micos = labels?.micos ?? "Micos";
  const folders = sidebarFolderTree(space.botSections);
  const folderById = new Map(folders.map(folder => [folder.id, folder]));
  const folderKey = (id: string) => `section:${id}`;
  const visibleBots = space.bots.filter((bot) =>
    `${bot.name} ${bot.title ?? ""} ${bot.preview ?? ""}`.toLowerCase().includes(needle),
  );
  const visibleGroups = space.groups.filter((group) =>
    `${group.name} ${group.preview ?? ""}`.toLowerCase().includes(needle),
  );
  const grouped = groupBotsForSidebar(
    [
      ...visibleBots.map((chat) => ({ kind: "bot" as const, chat })),
      ...visibleGroups.map((chat) => ({ kind: "group" as const, chat })),
    ].map((item) => ({
      ...item,
      id: item.chat.id,
      pinned: item.chat.pinned,
      sectionId: item.chat.sectionId,
    })),
    folders,
    { labels },
  );
  // Keep destinations visible after their last bot is dragged out. Search
  // still hides empty lists, and an account without folders keeps its plain list.
  if (!needle && folders.length > 0 && grouped.length > 0) {
    for (const section of folders) {
      const key = folderKey(section.id);
      if (!grouped.some((group) => group.key === key)) {
        grouped.push({ key, title: section.name, bots: [] });
      }
    }
    if (!grouped.some((group) => group.key === "unassigned")) {
      grouped.push({ key: "unassigned", title: labels?.unassigned ?? "Unassigned", bots: [] });
    }
    const order = ["pinned", "unassigned", ...folders.map((section) => folderKey(section.id))];
    grouped.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  }
  const sections = grouped.map((group, index) => {
    const folder = group.key.startsWith("section:") ? folderById.get(group.key.slice(8)) : undefined;
    return {
      ...group,
      sectionId: group.key.startsWith("section:") ? group.key.slice("section:".length) : null,
      // The first header holds the folder menu, so it is never blank.
      title: index === 0 && !group.title ? micos : (folder?.path ?? group.title),
      ancestorKeys: needle ? [] : (folder?.ancestorIds.map(folderKey) ?? []),
      spaceId: space.id,
      leading: index === 0,
    };
  });
  if (sections.length > 0 || needle) return sections;
  // Saved folders stay listed so they can still be renamed or deleted after their last chat leaves.
  if (folders.length > 0) {
    return folders.map((section) => ({
      key: folderKey(section.id),
      title: section.path as string | null,
      ancestorKeys: section.ancestorIds.map(folderKey),
      bots: [] as (typeof sections)[number]["bots"],
      sectionId: section.id as string | null,
      spaceId: space.id,
      leading: false,
    }));
  }
  return [{
    key: "unassigned",
    title: micos as string | null,
    ancestorKeys: [] as string[],
    bots: [] as (typeof sections)[number]["bots"],
    sectionId: null as string | null,
    spaceId: space.id,
    leading: true,
  }];
}

/** Count the unread flags the roster renders. Pass unfiltered groups for the app badge. */
export function countUnreadChats(
  sections: readonly { bots: readonly { chat: { unread?: boolean } }[] }[],
): number {
  return sections.reduce(
    (count, section) => count + section.bots.filter((item) => item.chat.unread).length,
    0,
  );
}

/** Keep pinned and filed chats in place. Only loose group chats belong in their own list. */
export function splitRosterChats<T extends { key: string; bots: { kind: string }[]; sectionId: string | null }>(
  groups: T[], label: string,
) {
  const chats: T[] = [];
  const team = groups.flatMap<T>(group => {
    if (group.key !== "unassigned") return [group];
    const loose = group.bots.filter(row => row.kind === "group");
    if (!loose.length) return [group];
    const bots = group.bots.filter(row => row.kind !== "group");
    const keepHeader = bots.length > 0 || groups.some(item => item.sectionId);
    chats.push({ ...group, key: "loose-chats", title: label, bots: loose });
    return keepHeader ? [{ ...group, bots }] : [];
  });
  return { team, chats };
}
