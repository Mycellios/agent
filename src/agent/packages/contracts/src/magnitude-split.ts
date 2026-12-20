// Deliberately outside the device catalog. The tail sees model activations.
export const MAGNITUDE_SPLIT_ID = "mycellios-magnitude-split-lfm2.5-1.2b";
export const MAGNITUDE_MOE_ID = "mycellios-magnitude-split-lfm2-8b-a1b";

export function isMagnitudeSplitId(id: unknown): id is typeof MAGNITUDE_SPLIT_ID | typeof MAGNITUDE_MOE_ID {
  return id === MAGNITUDE_SPLIT_ID || id === MAGNITUDE_MOE_ID;
}

export function isMagnitudeLoopback(url?: string | null): boolean {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/?$/.test(url ?? "");
}
