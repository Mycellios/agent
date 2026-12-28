import { useLingui } from "@lingui/react/macro";
import {
  ATTACHMENT_MAX_COUNT,
  attachmentMaxBytes,
  type ThreadSnapshot,
} from "@mycellios/contracts";
import { inferAttachmentMimeType, resolveComposerSendPlan } from "@mycellios/core";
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
import type { DashboardChatTarget } from "./DashboardChat";
import type { PendingAttachment } from "./shell/chat-shared";
import { Composer } from "./shell/composer";

export function DashboardComposer({
  client,
  name,
  target,
  scope,
  draftKey,
  snapshot,
  running,
  enterToSend = true,
  bind,
  onCreated,
  onSettings,
}: {
  client: RpcClient;
  name: string;
  target: DashboardChatTarget;
  scope: string;
  draftKey: string;
  snapshot: ThreadSnapshot | null;
  running: boolean;
  enterToSend?: boolean;
  bind: (thread: string) => RpcClient;
  onCreated: (thread: string) => void;
  onSettings?: () => void;
}) {
  const { t } = useLingui();
  const { botId, task, fresh } = target;
  const [dismissed, setDismissed] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<PendingAttachment[]>([]);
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
        if (!list?.length || sending) return false;
        if (input.current) input.current.value = "";
        const next = Array.from(list);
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
        setFiles((current) => [
          ...current,
          ...next.map((file) => ({ id: newClientId(), threadKey: draftKey, file })),
        ]);
        return true;
      }}
      onRemoveAttachment={(file) =>
        setFiles((current) => current.filter((item) => item.id !== file.id))
      }
      onStop={async () => {
        try {
          await client.threads.stop({ botId });
        } catch (cause) {
          setError(errorText(cause, t`Could not stop the run.`));
        }
      }}
      onSend={async (text, mentions, clientNonce, delivery) => {
        if (sending || (!fresh && !snapshot)) return false;
        const plan = resolveComposerSendPlan({ text, mentions, hasAttachments: !!files.length });
        if (!plan.shouldSend) return false;
        setSending(true);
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
          if (!fresh) await client.threads.send({ botId, ...message });
          else {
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
            if (mounted.current) onCreated(result.threadId);
          }
          setFiles([]);
          return true;
        } catch (cause) {
          setError(errorText(cause, t`Could not send the message. Try again.`));
          return false;
        } finally {
          setSending(false);
        }
      }}
    />
  );
}
