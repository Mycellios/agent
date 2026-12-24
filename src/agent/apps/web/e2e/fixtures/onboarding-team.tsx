import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useRef, useState } from "react";
import { Composer } from "../../src/pages/shell/composer";
import type { Me } from "@mycellios/contracts";
import { rpcForSpace } from "../../src/lib/rpc";
import { FreeSetupNotice, useFreeSetup } from "../../src/pages/shell/free-setup";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { messages as spanish } from "../../src/locales/es/messages.po";
import { OnboardingPage } from "../../src/pages/Onboarding";
import "../../src/styles.css";

function CreatedTeam() {
  const team = useLocation().state?.firstTeam;
  const [me, setMe] = useState<Me>();
  const [rpc] = useState(() => rpcForSpace("fixture-space"));
  const setup = useFreeSetup(rpc, me ? null : team, false, setMe);
  const input = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState(false);
  const noop = () => undefined;
  if (!team) return <div data-testid="team-created">Profiles ready</div>;
  return (
    <div className="flex min-h-screen flex-col justify-end" data-testid="team-created" data-sent={sent}>
      {!me && <FreeSetupNotice {...setup} settings={noop} />}
      <Composer
        artifactTarget={{ botId: team.leadId }}
        activeName="Coordinator"
        draftKey={`bot:${team.leadId}`}
        enterToSend
        sendBlocked={!me}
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
