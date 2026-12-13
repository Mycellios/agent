import { I18nProvider } from "@lingui/react";
import { useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import type { RpcClient } from "../../src/lib/rpc";
import { SpaceRpcProvider } from "../../src/lib/space-rpc";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { Composer } from "../../src/pages/shell/composer";
import "../../src/styles.css";

const noop = () => {};
function Fixture() {
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState("");
  const rows = useRef<{ messageId: string; text: string; createdAt: string }[]>([]);
  const client = useMemo(() => ({ threads: { queue: async () => [...rows.current] } }) as unknown as RpcClient, []);
  return <SpaceRpcProvider spaceId="fixture-space" client={client}>
    <main className="flex min-h-dvh flex-col bg-background"><div className="flex flex-1 items-center justify-center text-center text-2xl text-foreground" style={{padding:24}}>
      Hola, ¿en qué te ayudo hoy?</div>
      <Composer artifactTarget={{ botId: "fixture-mico" }} activeName="Mico"
        busyMessageMode="queue" pendingAttachments={[]} attachmentNotice={null} sendError={null}
        onOpenModels={noop} onOpenConnections={noop} runError={null} runErrorId={null}
        onRunErrorPresented={noop} onDismissError={noop} sending={sending}
        fileInputRef={useRef<HTMLInputElement>(null)} onAttachmentPick={() => true}
        onRemoveAttachment={noop} onStop={async () => {}} draftKey="fixture-busy-composer" enterToSend
        onAskAside={text => setReceipt(`aside:${text}`)}
        onSend={async (text, _mentions, nonce, mode) => {
          setSending(true);
          await new Promise(resolve => setTimeout(resolve, 20));
          if (mode === "queue") rows.current.push({ messageId: nonce, text, createdAt: new Date().toISOString() });
          setReceipt(`${mode}:${text}`); setSending(false); return true;
        }} />
      <output data-testid="delivery-receipt" className="sr-only">{receipt}</output>
    </main>
  </SpaceRpcProvider>;
}
applyResolvedAppearance(new URLSearchParams(location.search).get("theme")==="dark"?"dark":"light");
void bootstrapI18n("es").then(() => createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient()}><I18nProvider i18n={i18n}><Fixture /></I18nProvider></QueryClientProvider>));
