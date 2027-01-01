import {
  DEFAULT_FOLLOW_UP_SETTINGS,
  type AssistanceOffer,
  type AssistanceUpdate,
  type AssistanceView,
  type Bot,
  type MorningBriefState,
  type OpenLoopsState,
  type ProactiveLookState,
  type ProactiveLookUpdate,
} from "@mycellios/contracts";
import type { RpcClient } from "../../src/lib/rpc";

// Local settings fixture. All updates live in memory. No connector, model or job runs.
export function proactivityFixture(longNames = false, fresh = false) {
  const bots = ["Luna", "Atlas", "Vega"].map((name, i) => ({
    id: "b" + i,
    name: longNames ? name + " · " + "Investigación".repeat(8) : name,
    color: "green",
    spaceId: "fixture",
    agentEngine: "pi",
    notifyOnFinish: true,
  })) as Bot[];
  const calls: string[] = [];
  const now = Date.now();
  const time = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const shared = {
    available: true,
    enabled: true,
    pausedReason: null,
    unreadable: false,
    nextRunAt: time(2),
  };
  const offer = (
    kind: AssistanceOffer["kind"],
    title: string,
    draft: string,
    due: string | null = null,
  ): AssistanceOffer => ({
    id: kind,
    kind,
    title,
    draft,
    due,
    laterUntil: null,
    notBefore: null,
    useful: false,
    sources: [{ id: kind, at: time(-1), quote: title }],
  });
  const view: AssistanceView = {
    revision: 1,
    canPin: true,
    planHistory: fresh
      ? []
      : [
          {
            id: "budget",
            version: "v3",
            kind: "completed",
            at: now - 3_600_000,
            title: "Enviar el presupuesto",
            before: "Tengo que enviar el presupuesto esta tarde.",
            after: "Ya envié el presupuesto.",
          },
        ],
    settings: { ...DEFAULT_FOLLOW_UP_SETTINGS },
    primaryId: "b0",
    includeOtherMicos: true,
    zone: "Europe/Madrid",
    available: true,
    notify: true,
    alertsEnabled: true,
    canConnectChat: fresh,
    confirm: false,
    canUseActiveAccount: true,
    controls: { contact: true, limit: 10000, reserve: 0, pace: "normal", mailboxId: null },
    bots: bots.map(({ id, name }) => ({
      id,
      name,
      model: "Automático",
      version: "v",
      canStartDaily: id !== "b0",
    })),
    mailboxes: [{ id: "personal", name: "Trabajo", version: "v", personal: true }],
    githubAccounts: [{ id: "code", name: "Trabajo", version: "v", personal: true }],
    mailStatus: "off",
    checkedAt: null,
    spent: 1500,
    held: 0,
    used: 2500,
    budget: 10000,
    canCheck: false,
    offers: [
      offer(
        "conflict",
        "Se solapan dos reuniones",
        "¿Podemos pasar la revisión de diseño a mañana por la mañana?",
        time(3),
      ),
      offer(
        "waiting",
        "Falta la confirmación de la imprenta",
        "Hola, ¿me confirmáis si las pruebas estarán listas el jueves?",
      ),
      offer(
        "goal",
        "Preparar la presentación del equipo",
        "Revisar las tres decisiones que necesitan aprobación.",
      ),
      offer(
        "commitment",
        "Reservar una sala para el taller",
        "¿Sigue libre la sala para ocho personas?",
        time(52),
      ),
      {
        ...offer("idea", "Retomar el guion del vídeo", "Probar un comienzo más corto."),
        laterUntil: now + 7_200_000,
      },
    ],
    history: [{ at: now, kind: "idea", id: "idea", action: "later" }],
  };
  view.offers[0]!.planChange = {
    id: "meeting-plan",
    version: "v2",
    kind: "updated",
    at: now,
    title: "Revisión de diseño",
    before: "Tenemos la revisión de diseño mañana.",
    after: "La revisión pasa a hoy, a la misma hora que la reunión de equipo.",
  };
  const supportedEventSources: ProactiveLookState["supportedEventSources"] = [
    "gmail",
    "calendar",
    "outlook_mail",
    "outlook_calendar",
  ];
  if (fresh) {
    view.primaryId = null;
    view.controls.contact = false;
    view.offers = [];
    view.history = [];
    view.mailboxes = [];
    view.githubAccounts = [];
    view.spent = view.held = view.used = 0;
  }
  const personal = "a".repeat(128);
  const work = "b".repeat(128);
  const team = "c".repeat(128);
  const looks = new Map<string, ProactiveLookState>([
    [
      "b0",
      {
        ...shared,
        supportedEventSources,
        sourceOptions: supportedEventSources,
        jarvisName: "Mi Jarvis",
        jarvisAvailable: ["jmail", "jchat"],
        jarvisSources: [],
        accountOptions: [
          {
            source: "gmail",
            accountId: personal,
            label: "Personal",
            checked: true,
            available: true,
          },
          {
            source: "gmail",
            accountId: work,
            label: longNames ? "Trabajo".repeat(12) : "Trabajo",
            checked: false,
            available: true,
          },
          {
            source: "calendar",
            accountId: personal,
            label: "Personal",
            checked: true,
            available: true,
          },
          {
            source: "outlook_mail",
            accountId: team,
            label: "Equipo",
            checked: false,
            available: true,
          },
          {
            source: "outlook_calendar",
            accountId: team,
            label: "Equipo",
            checked: false,
            available: true,
          },
        ],
        eventsOnly: false,
        timezone: view.zone,
        routineId: "r0",
        every: "every_4h",
        focus: "Cambios de horario y mensajes que esperan respuesta",
        eventSources: ["gmail", "calendar"],
        looksToday: 3,
        dailyLimit: 24,
        recentEvents: [{ source: "calendar", outcome: "changed", at: time(-1) }],
      },
    ],
  ]);
  if (fresh) looks.clear();
  const look = (botId: string): ProactiveLookState =>
    looks.get(botId) ?? {
      ...shared,
      supportedEventSources,
      sourceOptions: fresh ? [] : ["outlook_mail", "outlook_calendar"],
      eventsOnly: false,
      nextRunAt: null,
      enabled: false,
      every: "daily",
      focus: "",
      eventSources: [],
      routineId: null,
      looksToday: 0,
      dailyLimit: 24,
    };
  const evenings = new Map<string, OpenLoopsState>();
  const evening = (botId: string): OpenLoopsState =>
    evenings.get(botId) ?? {
      ...shared,
      hour: 19,
      timezone: view.zone,
      routineId: "loop" + botId,
      lastCheckAt: time(-13),
    };
  const morning: MorningBriefState = {
    ...shared,
    botId: "b0",
    hour: 8,
    timezone: view.zone,
    days: "weekdays",
    lastBriefAt: time(-7),
  };
  const snapshot = () => structuredClone(view);
  const client = {
    preferences: {
      assistance: async () => snapshot(),
      followUpNotice: async () => null,
      updateAssistance: async ({ revision, change }: AssistanceUpdate) => {
        if (revision !== view.revision) throw Error("stale");
        calls.push(change.kind);
        if (change.kind === "topics") {
          view.settings = change.settings;
          view.zone = change.zone ?? view.zone;
        } else if (change.kind === "alerts") {
          view.alertsEnabled = change.enabled;
          if (change.enabled && view.primaryId) view.controls.contact = true;
        } else if (change.kind === "connectChat") {
          view.primaryId = change.botId;
          view.canConnectChat = false;
          view.linkedChat = true;
          view.includeOtherMicos = true;
          view.controls.contact = !!view.alertsEnabled;
        } else if (change.kind === "select") {
          view.primaryId = change.botId;
          view.canConnectChat = !view.primaryId;
          view.linkedChat = false;
          view.includeOtherMicos = false;
          view.offers = [];
          view.history = [];
          view.planHistory = [];
          view.controls = { ...view.controls, contact: false, mailboxId: null };
          view.githubId = null;
          view.inbox = false;
          view.drafts = false;
          view.mailStatus = "off";
        } else if (change.kind === "otherMicos") view.includeOtherMicos = change.enabled;
        else if (change.kind === "controls") view.controls = change.controls;
        else if (change.kind === "pin") {
          const item = view.offers.find((row) => row.id === change.id);
          if (!item) throw Error("stale");
          item.pinned = change.enabled;
        } else if (change.kind === "restore") {
          const current = view.offers.find((row) => row.planChange?.id === change.id);
          const closed = view.planHistory?.find((row) => row.id === change.id);
          if (current?.planChange && current.planChange.version === change.version) {
            const previous = offer(
              "commitment",
              current.planChange.title,
              "Preparar las opciones de diseño para mañana.",
              time(27),
            );
            Object.assign(current, previous, { id: current.id });
            delete current.planChange;
          } else if (closed && closed.version === change.version) {
            view.planHistory = view.planHistory?.filter((row) => row.id !== closed.id);
            view.offers.unshift({
              ...offer(
                "commitment",
                closed.title,
                "Te adjunto el presupuesto para que lo revises.",
                time(1),
              ),
              id: closed.id,
            });
          } else throw Error("stale");
        } else if (change.kind === "rate") {
          const item = view.offers.find((row) => row.id === change.id)!;
          if (change.action === "later") item.laterUntil = Date.now() + 7_200_000;
          else if (change.action === "useful") item.useful = true;
          else view.offers = view.offers.filter((row) => row !== item);
          view.history.push({
            id: item.id,
            kind: item.kind,
            action: change.action,
            at: Date.now(),
          });
        } else if (change.kind === "reset") view.history = [];
        else if (change.kind === "inbox" || change.kind === "drafts")
          view[change.kind] = change.enabled;
        else if (
          change.kind === "github" ||
          (change.kind === "activeAccount" && change.id === "code")
        ) {
          view.githubId = change.id;
          view.githubAvailable = !!change.id;
        } else if (change.kind === "activeAccount" || change.kind === "personalMail") {
          view.controls.mailboxId = change.id;
          view.mailStatus = "pending";
        } else if (change.kind === "signal") view.signalEnabled = change.enabled;
        view.revision++;
        return snapshot();
      },
    },
    proactive: {
      status: async ({ botId }: { botId: string }) => look(botId),
      update: async ({ botId, ...patch }: ProactiveLookUpdate) => {
        if (patch.onlyIfNew && looks.has(botId)) throw Error("stale");
        const { watch, includeAccounts, ...rest } = patch;
        if (rest.jarvisSources) {
          if (watch || (look(botId).accountOptions && !includeAccounts)) {
            throw Error("A Jarvis change must preserve the account list and its permissions");
          }
          calls.push(["jarvis", botId, ...rest.jarvisSources].join(":"));
        } else {
          calls.push(
            watch
              ? ["source", botId, watch.source, watch.accountId].filter(Boolean).join(":")
              : "look:" + botId,
          );
        }
        const next = { ...look(botId), ...rest, timezone: view.zone };
        if (watch) {
          const sources = new Set(next.eventSources);
          if (next.accountOptions) {
            const account = next.accountOptions.find(
              (item) => item.source === watch.source && item.accountId === watch.accountId,
            );
            if (!account) throw Error("Unknown account");
            next.accountOptions = next.accountOptions.map((item) =>
              item === account ? { ...item, checked: watch.enabled } : item,
            );
          }
          const selected = next.accountOptions
            ? next.accountOptions.some((item) => item.source === watch.source && item.checked)
            : watch.enabled;
          if (selected) sources.add(watch.source);
          else sources.delete(watch.source);
          next.eventSources = Array.from(sources);
          if (!next.routineId) next.eventsOnly = true;
        }
        if (rest.jarvisSources?.length && !next.routineId) next.eventsOnly = true;
        if (next.eventsOnly && (watch || rest.jarvisSources)) {
          next.enabled = Boolean(next.eventSources?.length || next.jarvisSources?.length);
        }
        if (next.enabled) {
          next.routineId = "r-" + botId;
          next.nextRunAt = next.eventsOnly ? null : time(2);
        }
        looks.set(botId, next);
        view.bots.find((bot) => bot.id === botId)!.canStartDaily = false;
        return next;
      },
      runNow: async () => ({ runId: "fixture" }),
    },
    openLoops: {
      status: async ({ botId }: { botId: string }) => evening(botId),
      update: async ({ botId, ...patch }: Partial<OpenLoopsState> & { botId: string }) => {
        const next = { ...evening(botId), ...patch };
        evenings.set(botId, next);
        view.bots.find((bot) => bot.id === botId)!.canStartDaily =
          next.enabled && !looks.has(botId);
        return next;
      },
      runNow: async () => ({ nothing: true }),
    },
    morningBrief: {
      status: async () => morning,
      update: async (patch: Partial<MorningBriefState>) => ({ ...Object.assign(morning, patch) }),
    },
  } as unknown as RpcClient;
  return { client, bots, calls };
}
