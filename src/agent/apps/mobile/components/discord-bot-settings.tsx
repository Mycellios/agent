import type { Bot, DiscordBotConnection } from "@mycellios/contracts";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Linking, StyleSheet, Text, TextInput, View } from "react-native";
import { rpc } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { native, useThemedStyles } from "../lib/native";
import { MenuPicker } from "./menu-picker";
import { NativeActionButton } from "./native-action-button";
import { SettingsGroup, SettingsRow } from "./settings-group";

/**
 * A person's own Discord bot (specs/agent-discord-channel/spec.md), with the same RPCs as the
 * web settings. The token goes into a secure field once, leaves it before the request is sent
 * and is never read back: the server returns only the application name and setup links.
 */
export function DiscordBotSettings({
  bots,
  connections,
  busy,
  act,
  onError,
  onLink,
}: {
  bots: Bot[];
  connections: DiscordBotConnection[];
  busy: boolean;
  /** Runs a change and refreshes the screen, like every other action there. */
  act: (action: () => Promise<unknown>) => void;
  onError: (message: string) => void;
  onLink: (connection: DiscordBotConnection) => void;
}) {
  const { t } = useI18n();
  const styles = useThemedStyles(createStyles);
  const [micoId, setMicoId] = useState("");
  const [applicationId, setApplicationId] = useState("");
  const [botToken, setBotToken] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const selected = bots.find((bot) => bot.id === micoId)?.id ?? bots[0]?.id ?? "";
  const micoName = (id: string) => bots.find((bot) => bot.id === id)?.name;

  /** The server's owner-correctable reasons, in the person's language. */
  function failure(cause: unknown): string {
    const message = cause instanceof Error ? cause.message : "";
    const known: Record<string, string> = {
      "Enter the application ID from the Discord portal": t(
        "Enter the application ID from the Discord Developer Portal.",
      ),
      "Enter the bot token from the Discord portal": t(
        "Enter the bot token from the Discord Developer Portal.",
      ),
      "Discord did not accept this bot token": t("Discord did not accept this bot token."),
      "This bot token belongs to another application": t(
        "This bot token belongs to another application.",
      ),
      "Discord refused the /ask command for this bot": t(
        "Discord refused the commands for this bot.",
      ),
      "This Discord bot is already connected to another Mico.": t(
        "This Discord bot is already connected to another Mico.",
      ),
      "This is the deployment's own Discord bot": t("This is the deployment's own Discord bot."),
    };
    return known[message] ?? t("Couldn't update Discord settings");
  }

  function connect() {
    const token = botToken.trim();
    const application = applicationId.trim();
    if (!token || !application || !selected) return;
    // The token leaves the field before the request goes out, whatever Discord answers.
    setBotToken("");
    act(async () => {
      try {
        await rpc("messaging/discord/connect", {
          botId: selected,
          applicationId: application,
          botToken: token,
        });
        setApplicationId("");
      } catch (error) {
        onError(failure(error));
      }
    });
  }

  function copy(value: string) {
    void Clipboard.setStringAsync(value)
      .then(() => setCopied(value))
      .catch(() => setCopied(null));
  }

  const action = (label: string, onPress: () => void, destructive = false) => (
    <NativeActionButton
      label={label}
      prominence={destructive ? "destructive" : "quiet"}
      size="compact"
      fill={false}
      variant="text"
      disabled={busy}
      onPress={onPress}
    />
  );

  return (
    <SettingsGroup label={t("Discord (your own bot)")}>
      {connections.map((connection) => (
        <View key={connection.id}>
          <SettingsRow
            title={connection.name}
            detail={micoName(connection.botId)}
            trailing={
              <View style={styles.actions}>
                {action(t("Link DMs"), () => onLink(connection))}
                {action(
                  t("Disconnect"),
                  () => act(() => rpc("messaging/discord/remove", { id: connection.id })),
                  true,
                )}
              </View>
            }
          />
          <View style={styles.setup}>
            <Text style={styles.hint}>
              {t(
                "In the Discord Developer Portal, paste this address into Interactions Endpoint URL:",
              )}
            </Text>
            <Text selectable style={styles.url}>
              {connection.interactionsUrl}
            </Text>
            <View style={styles.actions}>
              {action(copied === connection.interactionsUrl ? t("Copied") : t("Copy"), () =>
                copy(connection.interactionsUrl),
              )}
              {action(t("Add to a server"), () => void Linking.openURL(connection.inviteUrl))}
            </View>
          </View>
        </View>
      ))}
      <View style={styles.form}>
        {bots.length > 1 ? (
          <MenuPicker
            label={t("Mico that answers on Discord")}
            choices={bots.map((bot) => ({ key: bot.id, label: bot.name }))}
            value={selected}
            onChange={setMicoId}
          />
        ) : null}
        <TextInput
          accessibilityLabel={t("Discord application ID")}
          placeholder={t("Application ID")}
          placeholderTextColor={native.tertiaryLabel}
          value={applicationId}
          onChangeText={setApplicationId}
          keyboardType="number-pad"
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
        />
        <TextInput
          accessibilityLabel={t("Discord bot token")}
          placeholder={t("Bot token")}
          placeholderTextColor={native.tertiaryLabel}
          value={botToken}
          onChangeText={setBotToken}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          style={styles.input}
        />
        <NativeActionButton
          label={t("Connect Discord bot")}
          prominence="quiet"
          disabled={busy || !selected || !applicationId.trim() || !botToken.trim()}
          onPress={connect}
        />
        <Text style={styles.hint}>
          {t(
            "The token is saved encrypted and never shown again. Your Mico answers direct messages to the bot and mentions of it in server channels you approve.",
          )}
        </Text>
      </View>
    </SettingsGroup>
  );
}

function createStyles() {
  return StyleSheet.create({
    actions: { flexDirection: "row", alignItems: "center", gap: 8 },
    setup: { gap: 6, paddingHorizontal: 12, paddingBottom: 8 },
    form: { gap: 8, padding: 12 },
    hint: { color: native.secondaryLabel, fontSize: 13, lineHeight: 18 },
    url: { color: native.label, fontSize: 13 },
    input: {
      minHeight: 48,
      borderRadius: 12,
      backgroundColor: native.fillPressed,
      color: native.label,
      paddingHorizontal: 14,
      fontSize: 15,
    },
  });
}
