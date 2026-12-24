import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useEffect, useRef, useState } from "react";
import { Composer } from "../../src/pages/shell/composer";
import type { Bot, Me } from "@mycellios/contracts";
import { rpcForSpace } from "../../src/lib/rpc";
import { ChatPreferences } from "../../src/pages/onboarding/FirstRunPreferences";
import { defaultTeamLead, FreeSetupNotice, useDeviceSetup, useFreeSetup, useChatWelcome, usesMainModel } from "../../src/pages/shell/free-setup";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { messages as spanish } from "../../src/locales/es/messages.po";
import { OnboardingPage } from "../../src/pages/Onboarding";
import "../../src/styles.css";

function CreatedTeam() {
  const [me, setMe] = useState<Me>();
  const [bots, setBots] = useState<Bot[]>([]);
  const [rpc] = useState(() => rpcForSpace("fixture-space"));
  useEffect(() => {
    void Promise.all([rpc.me(), rpc.bots.list()]).then(([account, profiles]) => {
      setBots(profiles);
      setMe(account);
    });
  }, [rpc]);
  const lead = defaultTeamLead(bots);
  const active = lead ?? bots[0];
  const blocked = Boolean(active && me?.needsModel && usesMainModel(active));
  const team = blocked && active && me ? { ...me, leadId: active.id } : null;
  const device = useDeviceSetup(rpc, me, blocked ? active : null, async (botId, patch) => {
    const updated = await rpc.bots.update({ botId, ...patch });
    setBots(current => current.map(bot => bot.id === updated.id ? updated : bot));
  });
  const setup = useFreeSetup(rpc, team, device.busy, setMe, Boolean(lead), me);
  useChatWelcome(rpc, me, active, Boolean(lead || active?.modelProvider === "device"), async () => undefined);
  const input = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState(false);
  const noop = () => undefined;
  if (!me) return null;
  if (!active) return <div data-testid="team-created">Single Mico setup</div>;
  if (!usesMainModel(active) && active.modelProvider !== "device") return <div data-testid="team-created">Profiles ready</div>;
  return (
    <div className="flex min-h-screen flex-col justify-end" data-testid="team-created" data-sent={sent}>
      {!me.billingEnabled && <ChatPreferences onImport={noop} />}
      {blocked && <FreeSetupNotice {...setup} device={device} settings={noop} />}
      <Composer
        artifactTarget={{ botId: active.id }}
        activeName="Coordinator"
        draftKey={`bot:${active.id}`}
        enterToSend
        sendBlocked={blocked}
        running={false}
        pendingAttachments={[]}
        attachmentNotice={null}
        sendError={null}
        onOpenModels={noop}
        onOpenConnections={noop}
        runError={null}
        runErrorId={null}
        onRunErrorPresented={noop}
        onDismissError={noop}
        sending={false}
        fileInputRef={input}
        onAttachmentPick={() => false}
        onRemoveAttachment={noop}
        onSend={async () => { setSent(true); return true; }}
        onStop={async () => undefined}
      />
    </div>
  );
}

// Actual application page; the runner owns all RPCs and blocks external traffic.
const locale = new URLSearchParams(location.search).get("lang") === "es" ? "es" : "en";
i18n.load(locale, locale === "es" ? spanish : {});
i18n.activate(locale);
createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    <MemoryRouter initialEntries={[new URLSearchParams(location.search).get("start") ?? "/onboarding"]}>
      <Routes>
        <Route path="/onboarding/:step?" element={<OnboardingPage />} />
        <Route path="/app/:botId?" element={<CreatedTeam />} />
      </Routes>
    </MemoryRouter>
  </I18nProvider>,
);
