import type { createThreadEvents } from "@mycellios/db";
type Events = ReturnType<typeof createThreadEvents>;
export function withModelCapture(events: Events, directory: string | undefined,
  warn: (code: string) => void): Events;
