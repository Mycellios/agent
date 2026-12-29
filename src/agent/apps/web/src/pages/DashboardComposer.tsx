import { useLingui } from "@lingui/react/macro";
import {
  ATTACHMENT_MAX_COUNT,
  attachmentMaxBytes,
  type ThreadSnapshot,
} from "@mycellios/contracts";
import { inferAttachmentMimeType, isModelRequiredSendError, resolveComposerSendPlan } from "@mycellios/core";
import { toast } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { newClientId } from "../lib/client-id";
import { writeComposerDraft } from "../lib/composer-draft";
import { sendFirstMessage } from "../lib/new-conversation";
import { readFileAsBase64 } from "../lib/pending-attachments";
import { canPrepareImage, prepareImage } from "../lib/prepare-image";
import type { RpcClient } from "../lib/rpc";
import { forgetNewConversationRequest, newConversationRequest } from "../lib/thread-tabs";
import { errorText } from "../lib/user-error";
import type { DashboardChatTarget, DashboardModelState, DraftAttachments } from "./DashboardChat";
import { Composer } from "./shell/composer";

export function DashboardComposer({
  client,
  name,
  model,
  target,
  scope,
  draftKey,
  draftAttachments,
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
  scope: string;
  draftKey: string;
  draftAttachments: DraftAttachments;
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
  const attachmentKey = JSON.stringify([scope, botId, task ?? null, snapshot?.threadId ?? null]);
  const files = draftAttachments.files[attachmentKey] ?? [];
  const sending = draftAttachments.isSending(attachmentKey);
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
      activeName={name}
      enterToSend={enterToSend}
      newConversation={fresh}
      artifactTarget={{ botId }}
      running={running}
      busyMessages={running}
      approval={
        snapshot ? { botId, taskThreadId: task, mode: snapshot.approvalMode ?? null } : undefined
      }
      sending={sending}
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
      attachmentNotice={null}
      onAttachmentPick={(list) => {
        if (!list?.length || draftAttachments.isSending(attachmentKey)) return false;
        const next = Array.from(list);
        if (input.current) input.current.value = "";
        if (
          next.length + files.length > ATTACHMENT_MAX_COUNT ||
          next.some(
            (file) =>
              !inferAttachmentMimeType(file.name, file.type) ||
              (file.size > attachmentMaxBytes(null) && !canPrepareImage(file)),
          )
        ) {
          setError(t`Skipped ${next.map((file) => file.name).join(", ")}`);
          return false;
        }
        const picked = next.map((file) => ({ id: newClientId(), threadKey: draftKey, file }));
        draftAttachments.update(attachmentKey, current => [...current, ...picked]);
        return true;
      }}
      onRemoveAttachment={(file) =>
        draftAttachments.update(attachmentKey, current => current.filter(item => item.id !== file.id))
      }
      onStop={async () => {
        try {
          await client.threads.stop({ botId });
        } catch (cause) {
          setError(errorText(cause, t`Could not stop the run.`));
        }
      }}
      onSend={async (text, mentions, clientNonce, delivery) => {
        if (model.blocked || (!fresh && !snapshot)) return false;
        const plan = resolveComposerSendPlan({ text, mentions, hasAttachments: !!files.length });
        if (!plan.shouldSend || !draftAttachments.beginSend(attachmentKey)) return false;
        model.onRetry();
        setError(null);
        try {
          const artifactIds: string[] = [];
          for (const pending of files) {
            const mimeType = inferAttachmentMimeType(pending.file.name, pending.file.type);
            if (!mimeType) throw Error(t`Unsupported file type: ${pending.file.name}`);
            const file = await prepareImage(pending.file);
            const artifact = await client.artifacts.create({
              botId,
              name: pending.file.name,
              mimeType,
              contentBase64: await readFileAsBase64(file),
            });
            artifactIds.push(artifact.id);
          }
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
            const requestScope = JSON.stringify(["dashboard", scope, botId]);
            const result = await sendFirstMessage({
              botId,
              rpc: client,
              bind,
              message,
              requestKey: newConversationRequest(requestScope, botId),
            });
            if (result.status === "failed") {
              if (!result.keepRequest) forgetNewConversationRequest(requestScope);
              throw result.error;
            }
            forgetNewConversationRequest(requestScope);
            if (result.status === "unconfirmed") {
              toast.error(
                t`Could not confirm the first message. Check the new conversation and send it again if it is missing.`,
              );
              writeComposerDraft(`bot:${botId}:task:${result.threadId}`, text);
            }
            if (mounted.current) {
              if (result.status === "sent") onSent(result.runId, result.threadId);
              onCreated(result.threadId);
            }
          }
          const sent = new Set(files.map(file => file.id));
          draftAttachments.update(attachmentKey, current => current.filter(file => !sent.has(file.id)));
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
