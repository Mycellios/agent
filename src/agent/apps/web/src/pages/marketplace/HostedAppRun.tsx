import { Trans, useLingui } from "@lingui/react/macro";
import type { HostedWebCard } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { hifaStoreEnabled } from "../../lib/hifa-store";
import { createSpaceRpc, selectedSpaceId } from "../../lib/rpc";
import { HostedAppFrame } from "./HostedAppFrame";
import "./hosted-webs.css";

const SPACE_ID = /^[a-zA-Z0-9_-]{1,160}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type State =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "failed" }
  | { kind: "ready"; site: HostedWebCard };

/**
 * `/app/run/:siteId`: only the published revision of one app and the host bridge, without
 * the Shell around it (specs/hosted-web-platform/spec.md, phase 1). It sits behind the same
 * sign-in gate as the Store and reads the app through `webs.card`, which applies the Store's
 * Space membership check and returns published apps only. Desktop app windows reuse it later.
 */
export function HostedAppRunPage() {
  const { t } = useLingui();
  const { siteId = "" } = useParams();
  const [params] = useSearchParams();
  // Pin every read and bridge call to the Space this page opened in. A Desktop app window names
  // its Space (`?space=`), so it does not follow the main window; webs.card still checks it.
  const requestedSpace = params.get("space");
  const spaceId = requestedSpace && SPACE_ID.test(requestedSpace) ? requestedSpace : selectedSpaceId();
  const client = useMemo(() => createSpaceRpc(spaceId), [spaceId]);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // A paused Store also pauses its apps' direct links.
    if (!hifaStoreEnabled() || !UUID.test(siteId)) {
      setState({ kind: "missing" });
      return;
    }
    let active = true;
    setState({ kind: "loading" });
    client.webs
      .card({ id: siteId })
      .then((site) => {
        if (active) setState(site ? { kind: "ready", site } : { kind: "missing" });
      })
      .catch(() => {
        if (active) setState({ kind: "failed" });
      });
    return () => {
      active = false;
    };
  }, [client, siteId, attempt]);
  useEffect(() => {
    if (state.kind !== "ready") return;
    // Back in the account pages, the window must say Mycellios again.
    const title = document.title;
    document.title = state.site.title;
    return () => {
      document.title = title;
    };
  }, [state]);
  if (state.kind === "ready")
    return (
      <main className="hw-run">
        <HostedAppFrame key={state.site.id} site={state.site} client={client.webs} className="hw-run-frame" />
      </main>
    );
  return (
    <main className="hw-run hw-run-message">
      {state.kind === "loading" ? (
        <LoadingSkeleton label={t`Opening app…`} layout="detail" className="mx-auto w-full max-w-3xl p-6" />
      ) : state.kind === "missing" ? (
        <p role="alert">
          <Trans>This app is not published or you cannot open it from here.</Trans>
        </p>
      ) : (
        <div role="alert">
          <p>
            <Trans>The app could not be opened.</Trans>
          </p>
          <Button variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      )}
    </main>
  );
}
