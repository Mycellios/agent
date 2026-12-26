import { Plural, Trans } from "@lingui/react/macro";
import { GroupAvatar } from "@mycellios/ui-web";
import type { PeerExchange } from "../../lib/peer-exchange-groups";
import { ActivityRow } from "./ActivityRow";

/** One folded row for a run of messages between Micos; the rows show when it opens. */
export function PeerExchangeSummary({
  count,
  peers,
  includesActivity,
  peerBot,
  locale,
  open,
  onToggle,
}: {
  count: number;
  peers: PeerExchange["peers"];
  includesActivity: boolean;
  peerBot: (id: string) => { color: string } | undefined;
  locale: string;
  open: boolean;
  onToggle: () => void;
}) {
  const names = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(peers.map(peer => peer.name));
  const members = peers.flatMap(peer => {
    const bot = peerBot(peer.id);
    return bot ? [{ botId: peer.id, name: peer.name, color: bot.color }] : [];
  });
  return (
    <div data-testid="peer-exchange">
      <ActivityRow
        compact
        truncateLabel
        expanded={open}
        onToggle={onToggle}
        avatar={members.length ? (
          <span aria-hidden="true" className="shrink-0"><GroupAvatar members={members.slice(0, 3)} size={20} /></span>
        ) : undefined}
        label={<>
          {names
            ? <Plural value={count} one={`# message with ${names}`} other={`# messages with ${names}`} />
            : <><Trans>Messages</Trans> · {count}</>}
          {includesActivity ? <> · <Trans>Activity</Trans></> : null}
        </>}
      />
    </div>
  );
}
