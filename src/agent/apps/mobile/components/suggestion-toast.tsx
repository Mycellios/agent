import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  captureApiRequestContext,
  currentApiBase,
  rpc,
  subscribeSessionRejected,
} from "../lib/api";
import { currentSessionGeneration } from "../lib/session";
import { useI18n } from "../lib/i18n";
import { getLiveNotificationSettings } from "../lib/live-notifications";
import { native } from "../lib/native";
import { closeSettingsSheet } from "../lib/settings-sheet";
import { onSuggestion } from "../lib/suggestion-notice";
import { SettingsRow } from "./settings-group";

export function SuggestionToast() {
  const { t } = useI18n();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const [open, setOpen] = useState<(() => void) | null>(null);
  useEffect(() => {
    let epoch = 0;
    let activeId: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      epoch++;
      clearTimeout(timer);
      setOpen(null);
    };
    const remove = onSuggestion((target, readId) => {
      if (readId && readId !== activeId) return;
      clear();
      if (!target || AppState.currentState !== "active") return;
      const current = epoch;
      const { spaceId, id } = target;
      activeId = id;
      void (async () => {
        const requestContext = await captureApiRequestContext(spaceId);
        const valid = () =>
          current === epoch &&
          AppState.currentState === "active" &&
          requestContext.apiBase === currentApiBase() &&
          requestContext.sessionGeneration === currentSessionGeneration();
        if (!valid() || !(await getLiveNotificationSettings()).messages) return;
        const result = await rpc<{ id: string } | null>(
          "preferences/followUpNotice",
          { action: "show", id },
          { requestContext, skipSpaceAuthRecovery: true },
        );
        if (!valid() || result?.id !== id) return;
        setOpen(() => () => {
          if (!valid()) return clear();
          clear();
          closeSettingsSheet();
          router.push({
            pathname: "/(settings)/proactivity",
            params: { spaceId, followUps: "list" },
          });
        });
        timer = setTimeout(clear, 12000);
      })().catch(() => undefined);
    });
    const session = subscribeSessionRejected(clear);
    const state = AppState.addEventListener("change", clear);
    return () => {
      epoch++;
      clearTimeout(timer);
      remove();
      session();
      state.remove();
    };
  }, [router]);
  if (!open) return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        position: "absolute",
        top: top + 8,
        left: 16,
        right: 16,
        backgroundColor: native.page,
        borderRadius: 16,
      }}
    >
      <SettingsRow
        title={t("You have a private suggestion.")}
        value={t("Open")}
        onPress={open}
      />
    </View>
  );
}
