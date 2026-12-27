import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { OpenWait, Space, ThreadSnapshot } from "@mycellios/contracts";
import { Toaster } from "@mycellios/ui-web";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationsPane } from "../../src/components/ConversationsPane";

import { ConversationWaitRow } from "../../src/components/ConversationWaitRow";
import { useConversationWaits } from "../../src/lib/conversation-waits";
import { SideConversationView } from "../../src/components/SideConversationView";
import { closeBeside, openBeside, showBeside, updateBeside, useBeside } from "../../src/lib/conversation-pane";
import type { RpcClient } from "../../src/lib/rpc";
import { micoConversationScope } from "../../src/lib/sidebar-conversations";
import { type ConversationRow, writeConversationRows } from "../../src/lib/thread-tabs";
import { BotContextMenu } from "../../src/pages/BotContextMenu";
import { SidebarDecisions, useActivityFeed } from "../../src/components/NeedsYouOverview";
import { SidebarHeader } from "../../src/pages/shell/sidebar-header";
import { type RosterMenuTarget, SidebarRoster } from "../../src/pages/shell/sidebar-roster";
import { SidebarViewMenu } from "../../src/pages/shell/sidebar-view-menu";
import { sidebarGroupsForSpace } from "../../src/pages/shell/space-sidebar";
import "../../src/styles.css";

// Only a loopback component fixture: synthetic rows and RPCs, no account, server or model.
i18n.load("en", {});
i18n.activate("en");
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const userId = "fixture-user";
const spaceId = "fixture-space";
const mobileRoster = location.hash === "#mobile-roster";
const favoriteNames = ["Ada", "Luna", "Leo", "Vera", "Chris", "Pablo", "Finn"];
const rows: ConversationRow[] = [
  { threadId: "plan", title: "Plan the spring trip", kind: "conversation", state: "running", createdAt: at(300), updatedAt: at(1) },
  { threadId: "asks", title: "Choose a supplier", kind: "conversation", state: "waiting", createdAt: at(200), updatedAt: at(5) },
  { threadId: "offers", title: "Compare energy offers", kind: "conversation", state: "idle", unread: true, openWaits: 1, createdAt: at(150), updatedAt: at(12) },
  { threadId: "invoices", title: "Import invoices", kind: "conversation", state: "idle", outcome: "failed", createdAt: at(140), updatedAt: at(40) },
  { threadId: "notes", title: location.hash ? "Meeting notes for a long conversation about the next release" : "Meeting notes", kind: "conversation", state: "idle", createdAt: at(400), updatedAt: at(location.hash ? 17 : 90) },
  { threadId: "budget", title: "Yearly budget", kind: "conversation", state: "idle", createdAt: at(500), updatedAt: at(300) },
  { threadId: "recipes", title: "Weekend recipes", kind: "conversation", state: "idle", createdAt: at(600), updatedAt: at(500) },
  { threadId: "travel", title: "Travel insurance", kind: "conversation", state: "idle", createdAt: at(700), updatedAt: at(800) },
];
const implicitPersonalSpaceId = location.hash === "#personal" ? spaceId : null;
const scope = micoConversationScope(userId, spaceId, "mico", implicitPersonalSpaceId);
writeConversationRows(scope, () => rows);
writeConversationRows(micoConversationScope(userId, spaceId, "writer", implicitPersonalSpaceId), () => [
  { threadId: "draft-post", title: "Draft the forum post", state: "idle", unread: true, updatedAt: at(8) },
]);

const messages = (threadId: string, title: string): ThreadSnapshot["messages"] => [
  { id: `${threadId}-u`, threadId, seq: 0, role: "user", createdAt: at(20), blocks: [{ kind: "text", text: title }] },
  { id: `${threadId}-b`, threadId, seq: 1, role: "bot", createdAt: at(19), blocks: [{ kind: "text", text: `Here is where **${title}** stands. Two options look good; the second one is cheaper.` }] },
] as ThreadSnapshot["messages"];
const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
// Requests the Mico parked in the main chat with await_event; the second already woke.
const waits: OpenWait[] = [
  { waitId: "wait-report", threadId: "main", note: "Read tonight's sales report, compare it with last week and send the three biggest changes.",
    request: "When the nightly report lands, tell me what changed most.", openedAt: at(30), expiresAt: soon(1410), timeoutMinutes: 1440,
    routineId: "routine-report", routineName: "Nightly sales report", status: "waiting" },
  { waitId: "wait-deploy", threadId: "main", note: "Open the site and confirm the new prices are live.",
    request: "Deploy the price update and check it is live.", openedAt: at(20), expiresAt: soon(100), timeoutMinutes: 120,
    resumeAt: soon(25), status: "waiting" },
];
const closedWaits: string[] = [];
let deployWoke = false;
const rpc = {
  needsYou: { list: async () => ({ available: false, items: [], counts: { now: 0, today: 0 } }) },
  development: {
    list: async () => rows.map(row => ({ projectKey: "mico:mico", taskKey: row.threadId, ...row })),

  },
  tasks: {
    overview: async () => [],
    waits: async () => waits.filter(wait => !closedWaits.includes(wait.waitId))
      .map(wait => wait.waitId === "wait-deploy" && deployWoke ? { ...wait, status: "woke" as const } : wait),
    // The deploy check woke on the server just before the click, so it is not cancelled.
    cancelWait: async ({ waitId }: { waitId: string }) => {
      if (waitId === "wait-deploy") { deployWoke = true; return { waitId, closed: false, alreadyClosed: false, status: "woke" as const }; }
      closedWaits.push(waitId);
      return { waitId, closed: true, alreadyClosed: false, status: "closed" as const };
    },
  },
} as unknown as RpcClient;
// One client per conversation, bound to it: it reads the conversation first, then sends.
const bind = (threadId: string) => ({ threads: {
  head: async () => ({ threadId, cursor: 1 }),
  get: async () => ({ threadId, cursor: 1, olderCursor: null, botId: "mico", run: null,
    messages: messages(threadId, rows.find(row => row.threadId === threadId)?.title ?? "") }),
  markRead: async () => ({ ok: true, unreadAfterSeq: null }),
  send: async () => ({ taskId: "task", runId: "run", seq: 2 }),
} }) as unknown as RpcClient;

function MainWaits() {
  const { waits: listed, cancel } = useConversationWaits({ rpc, botId: "mico", threadId: "main", refreshKey: "fixture" });
  return <div data-testid="fixture-waits" className="mx-auto max-w-[42rem]">
    {listed.map(wait => <ConversationWaitRow key={wait.waitId} wait={wait} botId="mico" botName="Existing Mico" onCancel={cancel} />)}
  </div>;
}

function MobileHeader({ space, unread, onMarkAllRead }: { space: Space; unread: boolean; onMarkAllRead: () => void }) {
  const [create, setCreate] = useState(false);
  const activity = useActivityFeed(rpc, { spaceId, bots: space.bots, groups: [] });
  const noop = () => undefined;
  return <>
    <SidebarHeader mobileMenu={<SidebarViewMenu mobile folders={[]} hasUnread={unread} onMarkAllRead={onMarkAllRead} />}
      onOpenNavigation={noop} onNewChat={noop} createMenuOpen={create} setCreateMenuOpen={setCreate}
      activityMode={false} toggleActivityMode={noop} setBotsSidebarCollapsedPref={noop} setMobileSidebarOpen={noop}
      setPanel={noop} setCreateBotOpen={noop} history={{ canBack: false, canForward: false, back: noop, forward: noop }} />
    <SidebarDecisions state={activity} open={false} onOpen={noop} />
  </>;
}

function Preview() {
  const [unread, setUnread] = useState(true);
  const [botMenu, setBotMenu] = useState<RosterMenuTarget | null>(null);
  const [pins, setPins] = useState(() => new Set(mobileRoster ? favoriteNames : []));
  const togglePin = (id: string, pinned: boolean) => setPins(current => {
    const next = new Set(current);
    if (pinned) next.add(id);
    else next.delete(id);
    return next;
  });
  const [shown, setShown] = useState<string | undefined>();
  const beside = useBeside(scope);
  const anchor = useRef<HTMLElement | null>(null);
  const space: Space = {
    id: spaceId, name: "Personal", isDefault: true, hasContent: true, externalConversations: [], botSections: [],
    bots: [
      { id: "mico", spaceId, name: "Existing Mico", title: "", color: "#10B981", notifyOnFinish: true, pinned: false, sectionId: null,
        unread, unreadCount: unread ? 3 : undefined, parentBotId: null, preview: "Two options look good.", status: "idle", runErrorId: null,
        updatedAt: at(1), conversations: { open: rows.length, unread: unread ? 1 : 0, waiting: 1, working: 1, revision: String(unread) } },
      { id: "writer", spaceId, name: "Writer", title: "", color: "#6366F1", notifyOnFinish: true, pinned: false, sectionId: null,
        unread: false, parentBotId: null, preview: "The post is ready.", status: "idle", runErrorId: null, updatedAt: at(8),
        eventWait: { count: 1, kind: "routine", routineName: "Nightly sales report" },
        conversations: { open: 1, unread: unread ? 1 : 0, waiting: 0, working: 0, revision: String(unread) } },
      { id: "helper", spaceId, name: "Helper", title: "", color: "#F59E0B", notifyOnFinish: true, pinned: false, sectionId: null,
        unread: false, parentBotId: null, preview: "Which folder should I use?", status: "waiting_input", runErrorId: null, updatedAt: at(2) },
    ],
    groups: [],
  };
  if (mobileRoster) {
    favoriteNames.forEach((name, index) => {
      const sample = space.bots[index % 3]!;
      space.bots.push({ ...sample, id: name, name, status: "idle", unread: name === "Ada",
        unreadCount: undefined, conversations: undefined, preview: "" });
    });
    for (const bot of space.bots) bot.pinned = pins.has(bot.id);
  }
  const groups = sidebarGroupsForSpace(space, "", { pinned: "Pinned", unassigned: "Unassigned", micos: "Micos" });
  const mico = space.bots[0]!;
  const markAll = async () => { setUnread(false); };
  return <I18nProvider i18n={i18n}><div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:flex-row">
    <aside data-testid="fixture-sidebar" className="flex shrink-0 flex-col gap-1 border-b border-border bg-sidebar p-2.5 lg:w-80 lg:border-e lg:border-b-0">
      {mobileRoster ? <MobileHeader space={space} unread={unread} onMarkAllRead={markAll} /> : <div className="flex items-center gap-2 px-1">
        <span className="flex-1 text-sm font-medium">Mycellios · Micos</span>
        <SidebarViewMenu folders={[]} hasUnread={unread} onMarkAllRead={markAll} />
      </div>}
      <SidebarRoster onTogglePin={togglePin} mobile={mobileRoster} implicitPersonalSpaceId={implicitPersonalSpaceId} sidebarGroups={groups} collapsedSidebarSections={new Set()} bootstrapMe={{ spaceId }} botSections={[]}
        rosterDropKey={null} setRosterDropKey={() => undefined} rosterDropAction={() => null} applyRosterDrop={() => undefined}
        openSpaceChat={(_, path) => setShown(path)} folderMenuAnchor={anchor} setFolderMenu={() => undefined}
        setRenameSectionTarget={() => undefined} setDeleteSectionTarget={() => undefined} onCreateFolder={() => undefined}
        onMoveFolder={() => undefined} toggleSidebarSection={() => undefined} inGroup={false} active={{ id: "mico" }}
        activeGroup={undefined} botsSidebarDensity="comfortable" dismissedRunErrorIds={new Set()} displayedRunError={null}
        draggedBotId={null} setDraggedBotId={() => undefined} botMenu={botMenu} setBotMenu={setBotMenu} reorderRosterBot={() => undefined}
        activeSnapshot={null} userId={userId} activeThreadId={shown?.includes("task=") ? shown.split("task=")[1] : undefined}
        onOpenConversation={(_, botId, threadId) => setShown(`/app/${botId}?task=${threadId}`)} conversationClient={() => rpc}
        botMenuContent={botMenu?.kind === "bot" ? <BotContextMenu viaButton={botMenu.viaButton} bot={space.bots.find(bot => bot.id === botMenu.id) ?? mico}
          conversationsUnread={unread} sections={[]} onClose={() => setBotMenu(null)} onTogglePinned={() => { togglePin(botMenu.id, !pins.has(botMenu.id)); setBotMenu(null); }}
          onMoveToSection={() => undefined} onCreateSection={() => undefined} onToggleUnread={() => { setBotMenu(null); setUnread(true); }}
          onEdit={() => undefined} onDuplicate={() => undefined} onClear={() => undefined} onArchive={() => undefined} onDelete={() => undefined}
          onMarkAllRead={() => { setBotMenu(null); setUnread(false); }} /> : null} />
    </aside>
    <main className="flex min-w-0 flex-1 flex-col p-4">
      <p data-testid="opened" className="text-sm text-muted-foreground">{shown ?? "Main chat"}</p>
      <div className="flex-1 overflow-auto">
        <p className="mx-auto max-w-[42rem] text-sm">The main chat with Existing Mico.</p>
        <MainWaits />
      </div>
    </main>
    <aside data-testid="fixture-panel" className="flex h-[36rem] shrink-0 flex-col border-t border-border bg-background lg:h-auto lg:w-[24rem] lg:border-s lg:border-t-0">
      <ConversationsPane botName="Existing Mico" rows={rows} draftOpen={false} currentId={shown?.split("task=")[1]}
        beside={beside} canBeside onOpen={target => { updateBeside(scope, state => closeBeside(state, target)); setShown(`/app/mico?task=${target}`); }}
        onNewConversation={() => setShown("/app/mico?draft=1")} onShow={id => updateBeside(scope, state => showBeside(state, id))}
        onToggleBeside={id => updateBeside(scope, state => state.ids.includes(id) ? closeBeside(state, id) : openBeside(state, id))}
        onCloseBeside={id => updateBeside(scope, state => closeBeside(state, id))} onClose={() => undefined}
        renderConversation={row => <SideConversationView key={row.threadId} botId="mico" threadId={row.threadId} title={row.title}
          micoName="Existing Mico" client={bind(row.threadId)}
          onOpenInChat={() => { updateBeside(scope, state => closeBeside(state, row.threadId)); setShown(`/app/mico?task=${row.threadId}`); }}
          onClose={() => updateBeside(scope, state => closeBeside(state, row.threadId))} />} />
    </aside>
    <Toaster />
  </div></I18nProvider>;
}
createRoot(document.getElementById("root")!).render(<Preview />);
