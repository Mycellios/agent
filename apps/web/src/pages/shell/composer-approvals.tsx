import { useLingui } from "@lingui/react/macro";
import type { ApprovalMode } from "@mycellios/contracts";
import {
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@mycellios/ui-web";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";

type Choice = ApprovalMode | "default";

/**
 * The conversation's own approval choice, tucked into the composer's add menu.
 * It wins over the account/Space mode for this chat only, so an automated
 * conversation can run without changing what every other chat asks.
 */
export function ComposerApprovals({ botId, taskThreadId, mode, onDone }: {
  botId: string;
  taskThreadId?: string;
  /** This conversation's override; null follows the account/Space mode. */
  mode: ApprovalMode | null;
  onDone?: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [value, setValue] = useState<Choice>(mode ?? "default");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = value === "default"
    ? t`Default`
    : value === "ask"
      ? t`Ask`
      : value === "auto"
        ? t`Auto`
        : t`Never ask`;
  const choose = async (next: string) => {
    const choice = (next === "ask" || next === "auto" || next === "never" ? next : "default") as Choice;
    if (choice === value || saving) return;
    const previous = value;
    setValue(choice);
    setSaving(true);
    setError(null);
    onDone?.();
    try {
      await rpc.threads.setApprovalMode({
        botId,
        ...(taskThreadId ? { taskThreadId } : {}),
        mode: choice === "default" ? null : choice,
      });
    } catch (cause) {
      setValue(previous);
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger className="min-h-8 gap-2">
      <ShieldCheck size={15} aria-hidden="true" />
      {t`Approvals`}
      <span className="ms-auto max-w-24 truncate text-xs text-muted-foreground">{label}</span>
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-56">
      <DropdownMenuRadioGroup value={value} onValueChange={next => void choose(next)}>
        <DropdownMenuRadioItem value="default" disabled={saving} className="min-h-8">{t`Default`}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="ask" disabled={saving} className="min-h-8">{t`Ask`}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="auto" disabled={saving} className="min-h-8">{t`Auto`}</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="never" disabled={saving} className="min-h-8">{t`Never ask`}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      {error ? <p role="alert" className="px-2 py-1.5 text-xs text-destructive">{error}</p> : null}
    </DropdownMenuSubContent>
  </DropdownMenuSub>;
}
