import type { NodeEnrollmentBundle } from "./node-control.js";

/**
 * Stages of one explicit contribution setup or repair, in order. Desktop measures the first
 * three itself; the elevated installer reports the rest through its progress file.
 */
export const DESKTOP_RUNTIME_SETUP_STAGES = [
  "downloading-runtime",
  "verifying",
  "awaiting-approval",
  "installing-runtime",
  "preparing-system",
  "pairing",
  "starting-service",
  "downloading-gpu",
  "installing-gpu",
  "checking-gpu",
  "finishing",
] as const;
export type DesktopRuntimeSetupStage = (typeof DESKTOP_RUNTIME_SETUP_STAGES)[number];

/** Schema of the content-free progress file the elevated installer writes beside its pairing file. */
export const DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA = "mycellios-desktop-setup-progress/1";
/** Upper bound for that file; anything larger is ignored, never parsed. */
export const DESKTOP_RUNTIME_SETUP_PROGRESS_MAX_BYTES = 512;

export interface DesktopRuntimeSetupProgress {
  stage: DesktopRuntimeSetupStage;
  /**
   * Whole percent of this stage, only when it was measured (bytes of a download).
   * Absent for stages whose duration nobody can measure; never estimated.
   */
  percent?: number;
}

/** Strict reader for a progress record; anything else (including extra fields) is no progress. */
export function parseDesktopRuntimeSetupProgress(value: unknown): DesktopRuntimeSetupProgress | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => !["schema", "stage", "percent"].includes(key))) return null;
  if (record.schema !== undefined && record.schema !== DESKTOP_RUNTIME_SETUP_PROGRESS_SCHEMA) return null;
  const stage = record.stage;
  if (typeof stage !== "string" || !(DESKTOP_RUNTIME_SETUP_STAGES as readonly string[]).includes(stage)) return null;
  const percent = record.percent;
  if (percent === undefined || percent === null) return { stage: stage as DesktopRuntimeSetupStage };
  if (typeof percent !== "number" || !Number.isInteger(percent) || percent < 0 || percent > 100) return null;
  return { stage: stage as DesktopRuntimeSetupStage, percent };
}

/** Native capability used by the same contribution screen in browser and Desktop. */
export interface DesktopRuntimeStatus {
  supported: boolean;
  installed: boolean;
  enrolled: boolean;
  nodeId: string | null;
  version: string | null;
  installing: boolean;
  /**
   * The enrolled Windows runtime predates signed component updates and the
   * pinned runtime can lift it once (specs/node-runtime-auto-update,
   * Activation step 5). Older Desktop builds omit it.
   */
  upgradeAvailable?: boolean;
  /**
   * Windows: an identity remains but its program or service is missing, so only a
   * repair (resume of that identity) applies. Older Desktop builds omit it.
   */
  repairable?: boolean;
  /**
   * The stage of the setup or repair running now, while `installing`; null or absent
   * otherwise. Older Desktop builds omit it.
   */
  setup?: DesktopRuntimeSetupProgress | null;
}

export interface DesktopRuntimeBridge {
  status(): Promise<DesktopRuntimeStatus>;
  /** Explicit, privileged read of an existing identity; never enrollment or ownership transfer. */
  identify?(): Promise<DesktopRuntimeStatus>;
  /** A short-lived account grant; never a filesystem path supplied by a page. */
  enroll(bundle: NodeEnrollmentBundle): Promise<DesktopRuntimeStatus>;
  /** Windows: reinstall the program and resume the existing identity with a fresh pairing. Absent in older releases. */
  repair?(bundle: NodeEnrollmentBundle): Promise<DesktopRuntimeStatus>;
  /** Explicit, privileged one-time runtime upgrade that keeps the existing identity. */
  upgrade?(): Promise<DesktopRuntimeStatus>;
}
