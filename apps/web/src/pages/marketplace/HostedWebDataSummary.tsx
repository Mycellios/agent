import type { HostedWebDbSummary } from "@mycellios/contracts";
import { Disclosure } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { createSpaceRpc } from "../../lib/rpc";
import { issue } from "./hosted-web-files";

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

/**
 * Read-only counts of an app's `db` data for its owner and editors: shared collections and how
 * many documents each holds, plus how many private documents viewers keep. Never values.
 */
export function HostedWebDataSummary({
  client,
  siteId,
  published,
}: {
  client: ReturnType<typeof createSpaceRpc>;
  siteId: string;
  published: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<HostedWebDbSummary | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || !published) return;
    let live = true;
    client.webs.db
      .summary({ id: siteId, preview: false })
      .then((value) => {
        if (live) {
          setSummary(value);
          setError("");
        }
      })
      .catch((cause) => {
        if (live) setError(issue(cause));
      });
    return () => {
      live = false;
    };
  }, [client, open, siteId, published]);
  return (
    <Disclosure className="hw-history" summary="Datos" open={open} onOpenChange={setOpen}>
      {!published ? (
        <p className="hw-caption">Publica la app para ver los datos que guardan las personas.</p>
      ) : error ? (
        <p className="hw-error" role="alert">
          {error}
        </p>
      ) : !summary ? (
        <p className="hw-caption">Cargando…</p>
      ) : (
        <>
          <p className="hw-caption">
            {summary.docs} documentos · {size(summary.bytes)}
            {summary.personalDocs ? ` · ${summary.personalDocs} privados de las personas` : ""}
          </p>
          {summary.collections.length ? (
            <ol className="hw-history-list">
              {summary.collections.map((row) => (
                <li key={row.path}>
                  <div>
                    <strong>{row.path}</strong>
                    <small>{row.docs} documentos</small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="hw-caption">Todavía no hay datos compartidos.</p>
          )}
        </>
      )}
    </Disclosure>
  );
}
