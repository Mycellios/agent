import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ComputerStatus } from "@mycellios/contracts";
import { Monitor } from "lucide-react";
import type { ReactNode } from "react";

export function LocalComputerState({ children, fullWindow }: { children?: ReactNode; fullWindow?: boolean }) {
  return (
    <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
      <Monitor className="size-6 text-muted-foreground" aria-hidden />
      <div className="space-y-1">
        <p className="text-sm font-medium text-foreground"><Trans>Local computer</Trans></p>
        <p className="text-sm text-muted-foreground">
          {fullWindow
            ? <Trans>Open the computer to view its screen when the PC supports sharing.</Trans>
            : <Trans>This computer has no live preview. Follow the Mico’s activity in the chat.</Trans>}
        </p>
      </div>
      {children}
    </div>
  );
}

export function computerPlaceholder(
  state: ComputerStatus["state"] | undefined,
  booting: boolean,
  label: string,
) {
  if (state === "booting" || booting) return t`Booting live desktop…`;
  if (state === "running") return label;
  if (state === "suspended") return t`Computer is asleep. Open it to wake.`;
  if (state === "error") return t`Computer failed to boot`;
  return t`Computer is stopped`;
}

export function computerLabel(mode: ComputerStatus["mode"] | undefined, botName: string) {
  return mode === "team" || !mode ? t`Team Computer` : t`${botName}’s computer`;
}
