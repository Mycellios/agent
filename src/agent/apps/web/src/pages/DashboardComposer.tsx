import { useLingui } from "@lingui/react/macro";
import { ATTACHMENT_MAX_BYTES, type ThreadSnapshot } from "@mycellios/contracts";
import { isModelRequiredSendError, resolveComposerSendPlan } from "@mycellios/core";
import { toast } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { useChatAttachments } from "../lib/chat-attachments";
import { writeComposerDraft } from "../lib/composer-draft";
import { sendFirstMessage } from "../lib/new-conversation";
import type { RpcClient } from "../lib/rpc";
import { forgetNewConversationRequest, newConversationRequest } from "../lib/thread-tabs";
import { uploadChatFiles } from "../lib/upload-chat-files";
import { errorText } from "../lib/user-error";
import type { DashboardChatTarget, DashboardModelState } from "./DashboardChat";
import { Composer } from "./shell/composer";

export function DashboardComposer({
  client,
  name,
  model,
  target,
  conversationScope,
  draftKey,
  maxUploadSizeBytes = ATTACHMENT_MAX_BYTES,
  snapshot,
  running,
  enterToSend = true,
  bind,
  onCreated,
  onSent,
  onSettings,
}: {
  client: RpcClient;
  name: string;
  model: DashboardModelState;
  target: DashboardChatTarget;
  conversationScope: string;
  draftKey: string;
  maxUploadSizeBytes?: number;
  snapshot: ThreadSnapshot | null;
  running: boolean;
  enterToSend?: boolean;
  bind: (thread: string) => RpcClient;
  onCreated: (thread: string) => void;
  onSent: (runId: string, threadId: string) => void;
  onSettings?: () => void;
}) {
  const { t } = useLingui();
  const { botId, task, fresh } = target;
  const [dismissed, setDismissed] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const draftAttachments = useChatAttachments();
  const attachmentKey = JSON.stringify([draftKey, snapshot?.threadId ?? null]);
  const { files, notice, sending } = draftAttachments.get(attachmentKey);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const settings = () => onSettings?.();
  return (
    <Composer
      draftKey={draftKey}
      retryKey={attachmentKey}
      activeName={name}
      enterToSend={enterToSend}
      newConversation={fresh}
      artifactTarget={{ botId }}
      running={running}
      busyMessages={running}
      approval={
        snapshot ? { botId, taskThreadId: task, mode: snapshot.approvalMode ?? null } : undefined
      }
      sending={sending || stopping}
      sendBlocked={model.blocked}
      sendError={error}
      onDismissError={() => {
        setError(null);
        setDismissed(snapshot?.run?.id);
      }}
      onOpenModels={settings}
      onOpenConnections={settings}
      runError={
        snapshot?.run?.status === "failed" && snapshot.run.id !== dismissed
          ? (snapshot.run.error ?? null)
          : null
      }
      runErrorId={snapshot?.run?.id ?? null}
      onRunErrorPresented={() => {}}
      fileInputRef={input}
      pendingAttachments={files}
      attachmentNotice={notice}
      onAttachmentPick={(list) => {
        if (!list?.length) return false;
        const { added } = draftAttachments.pick(attachmentKey, list, maxUploadSizeBytes);
        if (input.current) input.current.value = "";
        return added > 0;
      }}
      onRemoveAttachment={(file) => draftAttachments.discard(attachmentKey, [file])}
      onStop={async () => {
        setError(null);
        setStopping(true);
        try {
          await client.threads.stop({ botId });
        } catch (cause) {
          setError(errorText(cause, t`Could not stop the run.`));
        } finally {
          setStopping(false);
        }
      }}
      onSend={async (text, mentions, clientNonce, delivery) => {
        if (model.blocked || (!fresh && !snapshot)) return false;
        const plan = resolveComposerSendPlan({ text, mentions, hasAttachments: !!files.length });
        if (!plan.shouldSend || !draftAttachments.beginSend(attachmentKey)) return false;
        model.onRetry();
        setError(null);
        try {
          const artifactIds = await uploadChatFiles(
            client,
            { botId },
            files,
            clientNonce,
            maxUploadSizeBytes,
          );
          const message = {
            clientNonce,
            delivery,
            text: plan.trimmed || undefined,
            mentions: plan.mentionPayload.length ? plan.mentionPayload : undefined,
            artifactIds: artifactIds.length ? artifactIds : undefined,
          };
          if (!fresh) {
            const sent = await client.threads.send({ botId, ...message });
            if (mounted.current && snapshot) onSent(sent.runId, snapshot.threadId);
          } else {
            // The full chat may retry an opening whose first response was lost here.
            const result = await sendFirstMessage({
              botId,
              rpc: client,
              bind,
              message,
              requestKey: newConversationRequest(conversationScope, botId),
            });
            if (result.status === "failed") {
              if (!result.keepRequest) forgetNewConversationRequest(conversationScope);
              throw result.error;
            }
            forgetNewConversationRequest(conversationScope);
            if (result.status === "unconfirmed") {
              toast.error(
                t`Could not confirm the first message. Check the new conversation and send it again if it is missing.`,
              );
              const nextKey = `bot:${botId}:task:${result.threadId}`;
              writeComposerDraft(nextKey, text);
              draftAttachments.move(
                attachmentKey,
                JSON.stringify([nextKey, result.threadId]),
                files,
              );
            }
            if (mounted.current) {
              if (result.status === "sent") onSent(result.runId, result.threadId);
              onCreated(result.threadId);
            }
            if (result.status === "unconfirmed") return true;
          }
          draftAttachments.discard(attachmentKey, files);
          return true;
        } catch (cause) {
          if (isModelRequiredSendError(cause)) {
            if (mounted.current) model.onRefusal();
            return false;
          }
          setError(errorText(cause, t`Could not send the message. Try again.`));
          return false;
        } finally {
          draftAttachments.endSend(attachmentKey);
        }
      }}
    />
  );
}
