type Controls = { health: boolean; readiness: boolean; revision: boolean };
export function ataulaControls(evidence: unknown): Controls;
export function verifyAtaulaDecision(
  decision: unknown,
  challenge: string,
  expected: Controls | undefined,
): void;
