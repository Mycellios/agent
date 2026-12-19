// Deliberately outside the device catalog. The tail sees model activations.
export const MAGNITUDE_SPLIT_ID = "mycellios-magnitude-split-lfm2.5-1.2b";

export function isMagnitudeLoopback(url?: string | null): boolean {
  return /^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/?$/.test(url ?? "");
}
