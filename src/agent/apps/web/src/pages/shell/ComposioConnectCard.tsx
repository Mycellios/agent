import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@mycellios/contracts";
import { appConnectedInput, COMPOSIO_CONNECT_ID } from "@mycellios/core";
import { useEffect, useRef, useState } from "react";
import { BuiCard, SuccessPop } from "../../components/ai/primitives";
import { connectBuiltinIntegration } from "../../lib/connect-builtin-integration";
import { connectMcpOauth } from "../../lib/mcp-connect";
import { rpc } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";
import { BuiltinConnectBody } from "../marketplace/BuiltinConnectBody";
import { BUILTIN_INTEGRATIONS } from "../marketplace/builtin-integrations";

function Logo({ src, name, size }: { src: string | null; name: string; size: number }) {
  const [broken, setBroken] = useState(false);
  const box = { width: size, height: size };
  return src && !broken ? (
    <img
      src={src}
      alt=""
      style={box}
      className="shrink-0 rounded-[10px] bg-favicon-plate object-contain p-1"
      onError={() => setBroken(true)}
    />
  ) : (
    <span
      style={box}
      className="grid shrink-0 place-items-center rounded-[10px] bg-muted text-[15px] text-foreground"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * Composio in the chat: the same sign-in-first connection as Integrations, without leaving the conversation.
 * Connecting registers the account, gives this Mico access to it and wakes the Mico so it can carry on
 * with the app the person was talking about.
 */
export function ComposioConnectCard({
  botId,
  threadId,
  messageId,
  block,
}: {
  botId: string;
  threadId: string;
  messageId?: string;
  block: Extract<MessageBlock, { kind: "app_connect" }>;
}) {
  const { t } = useLingui();
  const app = BUILTIN_INTEGRATIONS.find((item) => item.slug === COMPOSIO_CONNECT_ID);
  const [localStatus, setLocalStatus] = useState<"pending" | "connected">(block.status);
  const [appKey, setAppKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const status = block.status === "connected" ? "connected" : localStatus;
  useEffect(() => () => attempt.current?.abort(), []);
  if (!app) return null;

  async function connect(key?: string) {
    if (!app || attempt.current) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setSigningIn(!key);
    setError(null);
    try {
      const done = await connectBuiltinIntegration(app, rpc, key, connectMcpOauth, {
        signal: controller.signal,
      });
      if (!done || controller.signal.aborted) return;
      const server = (await rpc.mcp.servers.list()).find(
        (item) => item.endpoint === app.endpoint && item.enabled,
      );
      if (controller.signal.aborted) return;
      if (!server) throw new Error(t`Could not connect Composio`);
      // Pressing Connect on this card is the person's choice to let this Mico use Composio.
      await rpc.mcp.assignments.approve(
        { botId, serverId: server.id, threadId },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setAppKey("");
      setLocalStatus("connected");
      await rpc.onboarding
        .appConnected(appConnectedInput(botId, threadId, block, messageId))
        .catch(() => undefined);
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorText(reason, t`Could not connect Composio`));
    } finally {
      if (attempt.current === controller) {
        attempt.current = null;
        setBusy(false);
        setSigningIn(false);
      }
    }
  }

  const forApp = block.forApp;
  return (
    <BuiCard
      role="group"
      aria-label={t`Composio connection`}
      className="w-full max-w-[440px] space-y-4 px-4 py-3.5"
      data-testid="composio-connect-card"
    >
      <div className="flex items-center gap-3.5">
        <Logo src={block.logo} name="Composio" size={40} />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-foreground">{t`Connect Composio`}</span>
          <span className="block text-[13px] text-muted-foreground">
            {t`One connection for Gmail, Slack, Discord, Google Sheets and thousands more apps.`}
          </span>
        </span>
        {status === "connected" ? <SuccessPop label={t`Connected`} /> : null}
      </div>
      {forApp ? (
        <div
          className="flex items-center gap-2 rounded-[10px] bg-muted px-3 py-2 text-[13px] text-foreground"
          data-testid="composio-for-app"
        >
          <Logo src={forApp.logo} name={forApp.name} size={24} />
          <span>{t`It is what lets me use ${forApp.name} for you.`}</span>
        </div>
      ) : null}
      {status === "connected" ? null : (
        <BuiltinConnectBody
          app={app}
          withGuide={false}
          busy={busy}
          signingIn={signingIn}
          appKey={appKey}
          error={error}
          onKeyChange={setAppKey}
          onSignIn={() => void connect()}
          onCancelSignIn={() => attempt.current?.abort()}
          onSubmitKey={() => void connect(appKey)}
        />
      )}
    </BuiCard>
  );
}
