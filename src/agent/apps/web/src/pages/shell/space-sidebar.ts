import { groupBotsForSidebar, userFacingLabel, sidebarFolderTree } from "@mycellios/core";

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
  name: string;
  canRename?: boolean;
  canDelete?: boolean;
  bots: readonly TBot[];
  groups: readonly TGroup[];
  botSections: readonly { id: string; name: string; parentId?: string | null }[];
};

function spaceHeaderMenu(space: { canRename?: boolean; canDelete?: boolean }, hostsMenu: boolean) {
  return {
    canRenameSpace: hostsMenu && space.canRename === true,
    canDeleteSpace: hostsMenu && space.canDelete === true,
    // Every member can open a space's settings, so the menu does not depend on rename or delete.
    canOpenSpaceSettings: hostsMenu,
  };
}

export async function commitSpaceRename(input: {
  rename: () => Promise<void>;
  apply: () => void;
  refresh: () => Promise<void>;
}): Promise<void> {
  await input.rename();
  input.apply();
  await input.refresh().catch(() => undefined);
}

export function sidebarGroupsForSpaces<TBot extends SidebarChat, TGroup extends SidebarChat>(
  spaces: readonly SidebarSpace<TBot, TGroup>[],
  query: string,
  labels?: { pinned: string; unassigned: string; space?: string },
) {
  const unnamedSpace = labels?.space ?? "Space";
  const needle = query.toLowerCase();
  const showSpaceNames = spaces.length > 1;
  return spaces.flatMap((space) => {
    const label = userFacingLabel({ name: space.name }, unnamedSpace);
    const folders = sidebarFolderTree(space.botSections);
    const folderById = new Map(folders.map(folder => [folder.id, folder]));
    const folderKey = (id: string) => showSpaceNames ? `space:${space.id}:section:${id}` : `section:${id}`;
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
    // still hides empty lists, and spaces without sections keep their old layout.
    if (!needle && folders.length > 0 && grouped.length > 0) {
      for (const section of folders) {
        const key = `section:${section.id}`;
        if (!grouped.some((group) => group.key === key)) {
          grouped.push({ key, title: section.name, bots: [] });
        }
      }
      if (!grouped.some((group) => group.key === "unassigned")) {
        grouped.push({ key: "unassigned", title: labels?.unassigned ?? "Unassigned", bots: [] });
      }
      const order = [
        "pinned",
        "unassigned",
        ...folders.map((section) => `section:${section.id}`),
      ];
      grouped.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    }
    const sections = grouped.map((group, index) => {
      const folder = group.key.startsWith("section:") ? folderById.get(group.key.slice(8)) : undefined;
      const folderTitle = folder?.path ?? group.title;
      return {
        ...group,
        sectionId: group.key.startsWith("section:") ? group.key.slice("section:".length) : null,
        key: showSpaceNames ? `space:${space.id}:${group.key}` : group.key,
        // A header holding the space menu is never blank, even for the only space.
        title: showSpaceNames ? label : index === 0 && !group.title ? label : folderTitle,
        subtitle: showSpaceNames && folderTitle ? folderTitle : undefined,
        ancestorKeys: needle ? [] : (folder?.ancestorIds.map(folderKey) ?? []),
        emptySpaceId: undefined as string | undefined,
        spaceId: space.id,
        spaceName: label,
        ...spaceHeaderMenu(space, index === 0),
      };
    });
    if (sections.length > 0) return sections;
    // Keep empty spaces selectable; chat clicks are the only switch control.
    if (needle && (space.bots.length > 0 || space.groups.length > 0)) return [];
    // Saved sections stay listed under the placeholder so they can still be
    // renamed or deleted after their last chat leaves.
    const emptySections = needle
      ? []
      : folders.map((section) => ({
          key: showSpaceNames ? `space:${space.id}:section:${section.id}` : `section:${section.id}`,
          title: showSpaceNames ? label : section.path,
          subtitle: showSpaceNames ? section.path : undefined,
          ancestorKeys: needle ? [] : section.ancestorIds.map(folderKey),
          bots: [] as (typeof sections)[number]["bots"],
          sectionId: section.id as string | null,
          emptySpaceId: undefined as string | undefined,
          spaceId: space.id,
          spaceName: label,
          ...spaceHeaderMenu(space, false),
        }));
    // A lone space is the selected one, so its settings stay in the account menu too.
    const lone = !showSpaceNames && !space.canRename && !space.canDelete;
    if (lone && (needle || emptySections.length > 0)) {
      return emptySections;
    }
    return [
      {
        key: showSpaceNames ? `space:${space.id}:empty` : `space:${space.id}:actions`,
        title: label,
        subtitle: undefined,
        bots: [],
        ancestorKeys: [] as string[],
        sectionId: null,
        emptySpaceId: showSpaceNames ? space.id : undefined,
        spaceId: space.id,
        spaceName: label,
        ...spaceHeaderMenu(space, true),
      },
      ...emptySections,
    ];
  });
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

/** Keep pinned and filed chats in place. Only loose group chats belong below projects. */
export function splitRosterChats<T extends { key: string; bots: { kind: string }[]; sectionId: string | null; canOpenSpaceSettings: boolean }>(
  groups: T[], label: string,
) {
  const chats: T[] = [];
  const team = groups.flatMap<T>(group => {
    if (group.key !== "unassigned") return [group];
    const loose = group.bots.filter(row => row.kind === "group");
    if (!loose.length) return [group];
    const bots = group.bots.filter(row => row.kind !== "group");
    const keepHeader = bots.length > 0 || groups.some(item => item.sectionId);
    chats.push({ ...group, key: "loose-chats", title: label, bots: loose,
      canOpenSpaceSettings: !keepHeader && group.canOpenSpaceSettings });
    return keepHeader ? [{ ...group, bots }] : [];
  });
  return { team, chats };
}
