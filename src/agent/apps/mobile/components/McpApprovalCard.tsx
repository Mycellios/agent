import type { MessageBlock } from "@mycellios/contracts";
import { typeScale } from "@mycellios/ui-tokens";
import { useEffect, useRef, useState } from "react";
import type { ViewProps } from "react-native";
import { Alert, StyleSheet, Text, View } from "react-native";
import { rpc } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { native, useMobileTokens } from "../lib/native";
import { useThreadReadOnly } from "../lib/thread-read-only";
import { errorText } from "../lib/user-error";
import { NativeActionButton } from "./native-action-button";

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  badge: { alignItems: "center", borderRadius: 8, height: 28, justifyContent: "center", width: 28 },
  badgeText: { fontSize: 12, fontWeight: "600" },
  card: {
    maxWidth: 576,
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
  },
  description: { ...typeScale.secondary, opacity: 0.75 },
  header: { alignItems: "center", flexDirection: "row", gap: 12 },
  headline: { flex: 1, gap: 2 },
  summary: typeScale.caption,
  title: typeScale.cardTitle,
});

export function McpApprovalCard({
  botId,
  threadId,
  block,
  accessibilityActions,
  onAccessibilityAction,
}: {
  botId: string;
  threadId?: string;
  block: Extract<MessageBlock, { kind: "mcp_approval" }>;
  accessibilityActions?: ViewProps["accessibilityActions"];
  onAccessibilityAction?: ViewProps["onAccessibilityAction"];
}) {
  const { t } = useI18n();
  const readOnly = useThreadReadOnly();
  const tokens = useMobileTokens();
  const [localStatus, setLocalStatus] = useState<"pending" | "connected" | "dismissed">("pending");
  const [pendingAction, setPendingAction] = useState<"approve" | "dismiss" | null>(null);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => {
    setLocalStatus("pending");
    setPendingAction(null);
    return () => {
      attempt.current?.abort();
      attempt.current = null;
    };
  }, [botId, threadId, block.serverId, block.status, block.needsOAuth, block.endpoint, readOnly]);
  const status = block.status && block.status !== "pending" ? block.status : localStatus;
  const summary = block.endpoint || block.transport;

  async function submit(action: "approve" | "dismiss") {
    if (readOnly || status !== "pending" || attempt.current) return;
    if (action === "approve" && block.needsOAuth) return;
    const controller = new AbortController();
    attempt.current = controller;
    setPendingAction(action);
    try {
      await rpc(
        action === "approve" ? "mcp/assignments/approve" : "mcp/assignments/dismiss",
        { botId, serverId: block.serverId, threadId },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setLocalStatus(action === "approve" ? "connected" : "dismissed");
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      Alert.alert(
        action === "approve" ? t("Could not approve this server") : t("Could not complete action"),
        errorText(reason, t("Please try again.")),
      );
    } finally {
      if (attempt.current === controller) {
        attempt.current = null;
        setPendingAction(null);
      }
    }
  }

  return (
    <View
      accessibilityLabel={t("Connect MCP server {name}", { name: block.name })}
      style={[styles.card, { backgroundColor: native.fill }]}
    >
      <View style={styles.header}>
        <View style={[styles.badge, { backgroundColor: native.fillPressed }]}>
          <Text style={[styles.badgeText, { color: tokens.foreground }]}>M</Text>
        </View>
        <View style={styles.headline}>
          <Text
            accessibilityActions={accessibilityActions}
            onAccessibilityAction={onAccessibilityAction}
            style={[styles.title, { color: tokens.foreground }]}
          >
            {t("Connect MCP server {name}", { name: block.name })}
          </Text>
          <Text style={[styles.summary, { color: tokens.mutedForeground }]} numberOfLines={2}>
            {summary}
          </Text>
        </View>
      </View>
      {status !== "pending" ? (
        <Text
          style={{
            color: status === "connected" ? tokens.success : tokens.mutedForeground,
            ...typeScale.secondary,
          }}
        >
          {status === "connected"
            ? t("Connected.")
            : t("Dismissed. Reconnect anytime from MCP settings.")}
        </Text>
      ) : !readOnly ? (
        <>
          <Text style={[styles.description, { color: tokens.foreground }]}>
            {block.needsOAuth
              ? t("Finish MCP authorization in the web app.")
              : t("Approve this server to let your agent use its tools.")}
          </Text>
          <View style={styles.actions}>
            {!block.needsOAuth ? (
              <NativeActionButton
                label={t("Approve")}
                fill={false}
                disabled={pendingAction !== null}
                onPress={() => void submit("approve")}
              />
            ) : null}
            <NativeActionButton
              label={t("Not now")}
              prominence="secondary"
              disabled={pendingAction !== null}
              onPress={() => void submit("dismiss")}
            />
          </View>
        </>
      ) : null}
    </View>
  );
}
