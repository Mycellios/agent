/**
 * Contribution power levels (specs/contribution-gpu-autosetup). Each level is a preset
 * of the node's existing owner limits, applied through a `set-limits` command: CPU
 * ceiling, share of the detected GPU memory offered and parallel work. RAM, disk and
 * temperature keep the owner's values. Shared by the Agent API and the node bootstrap.
 */
export const CONTRIBUTION_POWER_PRESETS = {
  light: { maxCpuPercent: 30, gpuMemoryShare: 0.35, maxConcurrency: 1 },
  balanced: { maxCpuPercent: 60, gpuMemoryShare: 0.6, maxConcurrency: 1 },
  max: { maxCpuPercent: 90, gpuMemoryShare: 0.9, maxConcurrency: 2 },
} as const;

export type ContributionPowerLevel = keyof typeof CONTRIBUTION_POWER_PRESETS;

/** A new node starts at Medium. */
export const DEFAULT_CONTRIBUTION_POWER: ContributionPowerLevel = "balanced";

/** The GPU memory a level offers, in whole MiB; 0 when the accelerator memory is unknown. */
export function contributionGpuMemoryMiB(level: ContributionPowerLevel, detectedMiB: number): number {
  return Number.isFinite(detectedMiB) && detectedMiB > 0 ? Math.floor(detectedMiB * CONTRIBUTION_POWER_PRESETS[level].gpuMemoryShare) : 0;
}
