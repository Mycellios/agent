import { Trans, useLingui } from "@lingui/react/macro";
import type { SpaceArchive } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useState } from "react";
import { SettingsGroup } from "../components/SettingsRows";
import { downloadArtifactBytes } from "../lib/artifact-open";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/**
 * Export of the account's Micos and their data (specs/agent-space-export). It downloads what the
 * server returns, and says when something was left out.
 */
export function SpaceExportSection({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const exportLabel = t`Export account Micos`;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SpaceArchive | null>(null);

  async function exportSpace() {
    if (pending) return;
    setPending(true);
    setError(null);
    setResult(null);
    try {
      const archive = await rpc.spaces.export({ spaceId });
      downloadArtifactBytes(
        `mycellios-account-${archive.exportedAt.slice(0, 10)}.json`,
        "application/json",
        new TextEncoder().encode(JSON.stringify(archive)),
      );
      setResult(archive);
    } catch (err) {
      setError(errorText(err, t`Could not export your Micos. Try again.`));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="space-y-3" data-testid="space-export">
      <SettingsGroup>
        <div className="space-y-3 px-4 py-4">
          <p className="text-[13.5px] font-medium">
            {exportLabel}
          </p>
          <p className="max-w-prose text-[12.5px] leading-relaxed text-muted-foreground">
            <Trans>Download your account Micos with their conversations, memory, skills and routines. Keys and connections are excluded.</Trans>
          </p>
          <Button
            variant="outline"
            className="rounded-full"
            disabled={pending}
            onClick={() => void exportSpace()}
          >
            {pending ? <Trans>Exporting…</Trans> : exportLabel}
          </Button>
          {error ? (
            <p role="alert" className="text-[12.5px] text-destructive">
              {error}
            </p>
          ) : null}
          {result ? (
            <p role="status" className="text-[12.5px] text-muted-foreground">
              {result.complete ? (
                <Trans>The export is downloaded.</Trans>
              ) : (
                <Trans>
                  The export is downloaded, but it hit a size or time limit, so some older messages
                  or large files were left out. The file lists what is missing.
                </Trans>
              )}
            </p>
          ) : null}
        </div>
      </SettingsGroup>
    </section>
  );
}
