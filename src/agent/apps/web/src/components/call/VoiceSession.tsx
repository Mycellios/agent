import { type ReactNode, useCallback, useRef, useState } from "react";
import type { ManagedPickup } from "../../lib/call-session";
import type { RpcClient } from "../../lib/rpc";
import { VoiceConversation, type VoiceGroup } from "./VoiceConversation";

type Target = {
  id: string;
  name: string;
  color: string;
  busyMessageMode?: "queue" | "steer" | null;
  group?: VoiceGroup;
  rpc: RpcClient;
  spaceId?: string | null;
  taskThreadId?: string;
  pickup?: ManagedPickup;
};

type Surface = { hidden: boolean; transcribe?: boolean; ready?: boolean };
type Navigation = { settings(): void; chat(target: Target): void };

export interface VoiceSessionControls {
  target: Target | null;
  closing: boolean;
  open(target: Target): void;
  close(): void;
  setSurface(surface: Surface): void;
  navigation: { current: Navigation | null };
}

// A task switch remounts the review workspace. Keep the transport outside it,
// bound to the account, Space and RPC client that actually placed the call.
export function VoiceSession({
  accountId,
  children,
}: {
  accountId: string;
  children(session: VoiceSessionControls): ReactNode;
}) {
  const [session, setSession] = useState<{
    target: Target;
    closing: boolean;
    reveal: number;
    epoch: number;
  } | null>(null);
  const [surface, setSurface] = useState<Surface>({ hidden: false });
  const navigation = useRef<Navigation | null>(null);
  const epoch = useRef(0);
  const open = useCallback((target: Target) => {
    const next = ++epoch.current;
    setSession((current) => {
      if (
        current &&
        !current.closing &&
        !target.pickup &&
        current.target.id === target.id &&
        current.target.spaceId === target.spaceId &&
        current.target.group?.id === target.group?.id &&
        current.target.taskThreadId === target.taskThreadId
      )
        return { ...current, reveal: current.reveal + 1 };
      return { target, closing: false, reveal: 0, epoch: next };
    });
  }, []);
  const close = useCallback(
    () => setSession((current) => current && { ...current, closing: true }),
    [],
  );
  const target = session?.target ?? null;
  return (
    <>
      {children({
        target,
        closing: session?.closing ?? false,
        open,
        close,
        navigation,
        setSurface,
      })}
      {session && target && (
        <VoiceConversation
          key={session.epoch}
          bot={target}
          group={target.group}
          accountId={accountId}
          rpc={target.rpc}
          spaceId={target.spaceId}
          taskThreadId={target.group ? undefined : target.taskThreadId}
          pickup={target.pickup}
          reveal={session.reveal}
          hidden={surface.hidden}
          closing={session.closing}
          transcribe={surface.transcribe}
          voiceReady={surface.ready}
          onClose={() => setSession((current) => (current?.target === target ? null : current))}
          onSettings={() => {
            setSession(null);
            navigation.current?.settings();
          }}
          onOpenChat={target.group ? undefined : () => navigation.current?.chat(target)}
        />
      )}
    </>
  );
}
