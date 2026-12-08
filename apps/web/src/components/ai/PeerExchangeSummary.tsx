import { Plural, Trans } from "@lingui/react/macro";
import { GroupAvatar } from "@mycellios/ui-web";
import { ChevronRight } from "lucide-react";
import type { PeerExchange } from "../../lib/peer-exchange-groups";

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
    <div className="flex justify-start py-0.5" data-testid="peer-exchange">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-h-11 w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 pe-1.5 text-start text-xs text-muted-foreground outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:min-h-7"
      >
        <ChevronRight
          aria-hidden
          size={14}
          strokeWidth={1.8}
          className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
        />
        {members.length ? <span aria-hidden="true"><GroupAvatar members={members.slice(0, 3)} size={20} /></span> : null}
        <span className="min-w-0 wrap-anywhere" dir="auto">
          {names
            ? <Plural value={count} one={`# message with ${names}`} other={`# messages with ${names}`} />
            : <Trans>Messages</Trans>}
          {includesActivity ? <> · <Trans>Activity</Trans></> : null}
        </span>
      </button>
    </div>
  );
}
