import { t } from "@lingui/core/macro";
import { userFacingLabel } from "@mycellios/core";

export function spaceLabel(name: string | null | undefined): string {
  return userFacingLabel({ name }, t`Project`);
}

export function selectedSpaceLabel(
  spaces: readonly { id: string; name: string; isDefault?: boolean }[],
  spaceId: string | null,
  absent = "Mycellios",
): string {
  const current = spaces.find((space) => space.id === spaceId);
  return current?.isDefault ? t`Account` : current ? spaceLabel(current.name) : absent;
}
