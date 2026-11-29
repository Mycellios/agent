import { useLingui } from "@lingui/react/macro";
import type { PrivateMico, PrivateMicosBridge } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { privateMicosBridge } from "../lib/private-micos";

/**
 * Private Micos beside the cloud Micos in the sidebar (specs/private-mico/spec.md). The list
 * comes only from Desktop's private bridge; a row opens the Private chat with its id kept in
 * memory, never in the URL or in a request to a server.
 */
export function PrivateMicosRoster({ onOpen, mini = false, bridge = privateMicosBridge() }: {
  onOpen(micoId: string): void;
  mini?: boolean;
  bridge?: PrivateMicosBridge;
}) {
  const { t } = useLingui();
  const [micos, setMicos] = useState<PrivateMico[]>([]);

  useEffect(() => {
    if (!bridge) return;
    let current = true;
    const load = async () => {
      const status = await bridge.status();
      const list = status.available ? await bridge.list() : [];
      if (current) setMicos(list);
    };
    void load().catch(() => { if (current) setMicos([]); });
    const stop = bridge.onEvent((event) => { if (event.type === "changed") void load().catch(() => undefined); });
    return () => {
      current = false;
      stop();
    };
  }, [bridge]);

  if (!bridge || !micos.length) return null;
  return (
    <section aria-label={t`Private Micos`} data-testid="private-micos-roster" className="mt-2 flex flex-col gap-0.5">
      {mini ? null : (
        <h3 className="flex items-center gap-1.5 px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
          <Lock className="size-3" aria-hidden />
          {t`Private on this PC`}
        </h3>
      )}
      {micos.map((mico) => {
        const name = mico.name;
        return (
          <Button
            key={mico.id}
            type="button"
            variant="ghost"
            data-private-mico
            title={mini ? t`${name} (private)` : undefined}
            aria-label={t`${name}, private Mico on this PC`}
            className={`h-9 w-full gap-2 px-2 font-normal ${mini ? "justify-center" : "justify-start"}`}
            onClick={() => onOpen(mico.id)}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium" aria-hidden>
              {name.trim().charAt(0).toUpperCase() || "M"}
            </span>
            {mini ? null : (
              <>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </>
            )}
          </Button>
        );
      })}
    </section>
  );
}
