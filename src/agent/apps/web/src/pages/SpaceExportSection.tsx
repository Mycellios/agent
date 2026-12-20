import { Trans, useLingui } from "@lingui/react/macro";
import type { SpaceArchive } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useState } from "react";
import { SettingsGroup } from "../components/SettingsRows";
import { downloadArtifactBytes } from "../lib/artifact-open";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/** A file name that works on every OS: the Space's name in plain characters and the date. */
export function spaceArchiveFileName(spaceName: string, exportedAt: string): string {
  const name =
    spaceName
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 40) || "project";
  return `mycellios-project-${name}-${exportedAt.slice(0, 10)}.json`;
}

/**
 * Owner-only export of the Space being edited (specs/agent-space-export). The server checks the
 * role again; this only downloads what it returns, and says when something was left out.
 */
export function SpaceExportSection({ spaceId, spaceName, account }: { spaceId: string; spaceName: string; account?: boolean }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const exportLabel = account ? t`Export account Micos` : t`Export project`;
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
        account ? `mycellios-account-${archive.exportedAt.slice(0, 10)}.json` : spaceArchiveFileName(spaceName, archive.exportedAt),
        "application/json",
        new TextEncoder().encode(JSON.stringify(archive)),
      );
      setResult(archive);
    } catch (err) {
      setError(errorText(err, t`Could not export this project. Try again.`));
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
            {account ? <Trans>Download your account Micos with their conversations, memory, skills and routines. Projects, keys and connections are excluded.</Trans> : <Trans>
              Download this project's Micos, skills, routines, workflows, memory notes and
              conversations as a file. Keys, sign-ins and connections are never included. To copy
              the project to another server, import its Micos there from this file.
            </Trans>}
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
