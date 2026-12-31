import { useLingui } from "@lingui/react/macro";
import { Button, Dialog, DialogContent, DialogTitle, Input } from "@mycellios/ui-web";
import { Bell, Check, Plug, Settings, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { colorForeground } from "../lib/general-preferences";
import type { SavedServer } from "../lib/server-connections";
import { SERVER_COLORS, serverColor, serverDisplayName } from "../lib/server-connections";
import { NotificationsPanel } from "../pages/settings/NotificationsPanel";
import { settingsMatch } from "../pages/settings/navigation";
import { SettingsGroup, SettingsRow } from "./SettingsRows";
import "./server-connections.css";

function ServerColors({
  label,
  saved,
  value,
  disabled,
  onChange,
}: {
  label: string;
  saved: string;
  value: string;
  disabled: boolean;
  onChange(color: string): void;
}) {
  const { t } = useLingui();
  const names = [t`Green`, t`Orange`, t`Blue`, t`Purple`, t`Red`, t`Grey`];
  // Keep the original spelling on a rename, including mixed-case hex values.
  const choices = SERVER_COLORS.map((hex, index) => ({
    color: saved.toLowerCase() === hex ? saved : hex,
    name: names[index]!,
  }));
  if (!choices.some((choice) => choice.color === saved))
    choices.push({ color: saved, name: t`Custom` });
  return (
    <fieldset aria-label={label} className="rk-settings-swatches min-w-0">
      {choices.map(({ color, name }) => (
        <Button
          key={color}
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={name}
          title={name}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
        >
          <span
            className="grid place-items-center"
            style={{ backgroundColor: color, color: colorForeground(color) }}
          >
            {value === color && <Check aria-hidden className="size-[14px]" strokeWidth={3} />}
          </span>
        </Button>
      ))}
    </fieldset>
  );
}

export function ServerConnectionSettings({ server, current, userId, initial = "general", canEdit, onSave, onManage, onClose }: {
  server: SavedServer; current: boolean; userId: string | null;
  initial?: "general" | "notifications"; canEdit: boolean;
  onSave(identity: { name: string; color: string }): Promise<void>;
  onManage(): Promise<void>; onClose(): void;
}) {
  const { t } = useLingui();
  const displayName = serverDisplayName(server),
    savedColor = serverColor(server);
  const [section, setSection] = useState<"general" | "notifications" | "connection">(initial);
  const [search, setSearch] = useState("");
  const [name, setName] = useState(displayName), [color, setColor] = useState(savedColor);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const alive = useRef(true), lock = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const dirty = name.trim() !== displayName || color !== savedColor;
  const identity = t`Identity`,
    nameLabel = t`Server name`,
    colorLabel = t`Server color`;
  const addressLabel = t`Server address`,
    statusLabel = current ? t`Current server` : t`Saved server`;
  const manageLabel = current ? t`Manage connection` : t`Connect`;
  const notificationScope = current ? userId : null;
  // Index translated field labels only. Connection details and drafts stay out of search.
  const items = [
    {
      id: "general",
      label: t`General`,
      icon: Settings,
      keywords: [identity, nameLabel, colorLabel].join(" "),
    },
    {
      id: "notifications",
      label: t`Notifications`,
      icon: Bell,
      keywords: notificationScope
        ? [
            t`Notifications on this device`,
            t`Show message previews`,
            t`Notification sound`,
            t`Pause on this device`,
            t`Server notifications`,
            t`Replies in task conversations`,
            t`Show push previews`,
            t`Pause on all devices`,
            t`Notifications by Mico`,
          ].join(" ")
        : t`Connect`,
    },
    {
      id: "connection",
      label: t`Connection`,
      icon: Plug,
      keywords: [addressLabel, statusLabel, manageLabel].join(" "),
    },
  ] as const;
  const matches = items.filter((item) => settingsMatch(item, search));

  async function save() {
    if (!canEdit || !dirty || !name.trim() || busy || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setDiscard(false);
    try { await onSave({ name: name.trim(), color }); if (alive.current) onClose(); }
    catch { if (alive.current) setError(t`Could not save this preference.`); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  async function manage() {
    if (busy || lock.current) return;
    lock.current = true; setBusy(true); setError(""); setDiscard(false);
    try { await onManage(); if (alive.current) onClose(); }
    catch { if (alive.current) setError(t`Finish active tasks, save drafts and end calls before changing servers.`); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  function requestClose(discardChanges = false) {
    if (busy || lock.current) return false;
    if (dirty && !discardChanges) {
      setDiscard(true);
      return false;
    }
    onClose();
    return true;
  }
  function cancelEdits() {
    setName(displayName);
    setColor(savedColor);
    setDiscard(false);
    setError("");
  }

  return <Dialog open onOpenChange={(open, details) => { if (!open && !requestClose()) details.cancel(); }}>
    <DialogContent className="rk-server-settings" showCloseButton={false}>
      <aside className="rk-server-settings-nav">
        <DialogTitle className="flex items-center gap-2 px-2 text-sm font-normal">
          <span className="rk-server-mark" aria-hidden style={{ backgroundColor: color }} />
          <span className="min-w-0" dir="auto">{displayName}</span>
        </DialogTitle>
        <Input aria-label={t`Search settings`} placeholder={t`Search settings`} value={search} onChange={e => setSearch(e.target.value)} className="mt-4 mb-2 h-8 rounded-full text-xs" />
        <nav aria-label={t`Server settings`}>
          {matches.map(item => (
            <Button key={item.id} variant="ghost" className="w-full justify-start gap-2 text-start text-sm font-normal"
              aria-current={section === item.id ? "page" : undefined} disabled={busy} onClick={() => setSection(item.id)}>
              <item.icon aria-hidden size={15} /><span className="min-w-0">{item.label}</span>
            </Button>
          ))}
          {!matches.length && <p role="status" className="px-2 py-2 text-sm text-muted-foreground">{t`No settings found.`}</p>}
        </nav>
      </aside>
      <div className="rk-server-settings-body">
        <header className="flex items-center justify-between gap-2 border-b border-border px-5 py-3">
          <span className="min-w-0 text-sm">{items.find(item => item.id === section)?.label}</span>
          <Button variant="ghost" size="icon" aria-label={t`Close`} disabled={busy} onClick={() => requestClose()}><X size={17}/></Button>
        </header>
        <div className="rk-server-settings-scroll">
          {section === "general" && <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-6">
            <SettingsGroup title={identity}>
              <SettingsRow label={<label htmlFor="server-display-name">{nameLabel}</label>} description={t`How this connection appears on this device.`}
                control={<Input id="server-display-name" className="w-56 max-w-full" maxLength={80} value={name} disabled={busy || !canEdit} onChange={e => setName(e.target.value)} />} />
              <SettingsRow label={colorLabel} description={t`Recognize each connection at a glance.`}
                control={<ServerColors label={colorLabel} saved={savedColor} value={color} disabled={busy || !canEdit} onChange={setColor} />} />
            </SettingsGroup>
            <p className="text-xs leading-relaxed text-muted-foreground">{t`Connection names and colors stay on this device.`}</p>
            {canEdit && dirty && <div className="rk-server-actions flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={cancelEdits}>{t`Cancel`}</Button>
              <Button type="submit" disabled={busy || !name.trim()}>{busy ? t`Saving…` : t`Save`}</Button>
            </div>}
          </form>}
          {section === "notifications" && (notificationScope
            ? <NotificationsPanel scope={notificationScope} serverName={displayName} onBusyChange={setBusy} />
            : <SettingsGroup><SettingsRow label={t`Connect to this server to manage notifications.`} control={<Button variant="outline" onClick={() => void manage()} disabled={busy}>{t`Connect`}</Button>} /></SettingsGroup>)}
          {section === "connection" && <div className="space-y-6">
            <SettingsGroup title={t`Connection`}>
              <SettingsRow label={addressLabel}><code className="mt-2 block break-all text-xs text-muted-foreground">{server.serverUrl}</code></SettingsRow>
              <SettingsRow label={statusLabel} description={t`Each server keeps its own sign-in, conversations and permissions.`}
                control={<Button variant="outline" disabled={busy} onClick={() => void manage()}>{manageLabel}</Button>} />
            </SettingsGroup>
            <p className="text-xs text-muted-foreground">{t`Changing a connection never moves or deletes your conversations.`}</p>
          </div>}
          {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
          {discard && dirty && !busy && <div role="alert" className="mt-4 rounded-lg border border-border p-4">
            <p className="text-sm">{t`Discard unsaved connection changes?`}</p>
            <div className="rk-server-actions mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => setDiscard(false)}>{t`Keep editing`}</Button>
              <Button onClick={() => requestClose(true)}>{t`Discard changes`}</Button>
            </div>
          </div>}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
