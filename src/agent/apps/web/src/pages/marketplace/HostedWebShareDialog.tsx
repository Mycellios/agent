import { useLingui } from "@lingui/react/macro";
import {
  type HostedWebMemberRole,
  type HostedWebSharing,
  HostedWebSharingSet,
  type HostedWebVisibility,
} from "@mycellios/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  NativeSelect,
  NativeSelectOption,
} from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { createSpaceRpc } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

type SharingClient = Pick<ReturnType<typeof createSpaceRpc>["webs"], "sharing">;

/**
 * Who may open an app (specs/hosted-web-platform/spec.md, Sharing and roles), for its owner:
 * only them, everyone in its Space, chosen Space members with a role each, or anyone through
 * the public address. Modelled on the Mico share form; changes apply on everyone's next call.
 */
export function HostedWebShareDialog({
  siteId,
  client,
  open,
  onOpenChange,
  onSaved,
}: {
  siteId: string;
  client: SharingClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (sharing: HostedWebSharing) => void;
}) {
  const { t } = useLingui();
  const [loaded, setLoaded] = useState<HostedWebSharing | null>(null);
  const [visibility, setVisibility] = useState<HostedWebVisibility>("private");
  const [spaceRole, setSpaceRole] = useState<HostedWebMemberRole>("view");
  const [roles, setRoles] = useState<Record<string, HostedWebMemberRole | "">>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const adopt = (sharing: HostedWebSharing) => {
    setLoaded(sharing);
    setVisibility(sharing.visibility);
    setSpaceRole(sharing.spaceRole);
    setRoles(Object.fromEntries(sharing.people.map((person) => [person.userId, person.role ?? ""])));
  };
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(null);
    client.sharing
      .get({ id: siteId })
      .then((sharing) => {
        if (active) adopt(sharing);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, [client, siteId, open, attempt]);
  const roleLabels: Record<HostedWebMemberRole, string> = {
    view: t`Can view`,
    interact: t`Can use`,
    edit: t`Can edit and publish`,
  };
  const members = Object.entries(roles)
    .filter((entry): entry is [string, HostedWebMemberRole] => entry[1] !== "")
    .map(([userId, role]) => ({ userId, role }));
  const parsed = HostedWebSharingSet.safeParse({ id: siteId, visibility, spaceRole, members });
  async function save() {
    if (!parsed.success || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await client.sharing.set(parsed.data);
      adopt(next);
      onSaved?.(next);
      onOpenChange(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const people = loaded?.people ?? [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>{t`Share app`}</DialogTitle>
        <DialogDescription>
          {t`Choose who can open the published app. Publishing a new version keeps this choice.`}
        </DialogDescription>
        {!loaded && !error ? <p role="status">{t`Loading…`}</p> : null}
        {loaded ? (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label className="grid gap-1 text-sm">
              {t`Who can open this app`}
              <NativeSelect
                value={visibility}
                onChange={(event) => setVisibility(event.target.value as HostedWebVisibility)}
              >
                <NativeSelectOption value="private">{t`Only you`}</NativeSelectOption>
                {loaded.spaceShared ? (
                  <>
                    <NativeSelectOption value="space">{t`Everyone in this Space`}</NativeSelectOption>
                    <NativeSelectOption value="people">{t`Selected people`}</NativeSelectOption>
                  </>
                ) : null}
                <NativeSelectOption value="public">{t`Anyone with the link`}</NativeSelectOption>
              </NativeSelect>
            </label>
            {visibility === "public" ? (
              <p className="text-sm">
                {t`Anyone can open the public address without signing in, and copy its files. Do not include keys or private information.`}
              </p>
            ) : null}
            {visibility === "space" ? (
              <label className="grid gap-1 text-sm">
                {t`Everyone in this Space`}
                <NativeSelect
                  value={spaceRole}
                  onChange={(event) => setSpaceRole(event.target.value as HostedWebMemberRole)}
                >
                  {(["view", "interact", "edit"] as const).map((role) => (
                    <NativeSelectOption key={role} value={role}>
                      {roleLabels[role]}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
            ) : null}
            {loaded.spaceShared && visibility !== "private" ? (
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium">
                  {visibility === "people" ? t`People` : t`People with their own role`}
                </legend>
                {people.length === 0 ? (
                  <p className="text-sm">{t`Nobody else is in this Space yet.`}</p>
                ) : (
                  people.map((person) => {
                    const name = person.name || t`Member`;
                    return (
                    <label key={person.userId} className="flex items-center justify-between gap-2 text-sm">
                      <span>{name}</span>
                      <NativeSelect
                        aria-label={t`Role for ${name}`}
                        value={roles[person.userId] ?? ""}
                        onChange={(event) =>
                          setRoles((current) => ({
                            ...current,
                            [person.userId]: event.target.value as HostedWebMemberRole | "",
                          }))
                        }
                      >
                        <NativeSelectOption value="">{t`No access`}</NativeSelectOption>
                        {(["view", "interact", "edit"] as const).map((role) => (
                          <NativeSelectOption key={role} value={role}>
                            {roleLabels[role]}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    </label>
                    );
                  })
                )}
              </fieldset>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                {t`Cancel`}
              </Button>
              <Button type="submit" disabled={busy || !parsed.success}>
                {t`Save sharing`}
              </Button>
            </div>
          </form>
        ) : null}
        {error ? (
          <div role="alert" className="grid gap-2">
            <p>{error}</p>
            {!loaded ? (
              <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
                {t`Try again`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
