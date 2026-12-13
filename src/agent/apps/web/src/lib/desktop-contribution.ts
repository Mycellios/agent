import { fetchAuthCapabilities } from "./auth-capabilities";
import type { desktopBridge } from "./desktop";

export type ContributionRuntime = NonNullable<NonNullable<ReturnType<typeof desktopBridge>>["runtime"]>;

/** An identity whose program or service is missing; older Desktops report only the program. */
export function needsContributionRepair(local: { enrolled: boolean; installed: boolean; repairable?: boolean }) {
  return local.enrolled && (local.repairable ?? !local.installed);
}

export async function readDesktopContribution(runtime: ContributionRuntime) {
  // A local/password-only server cannot authorize the contributor linked to a Mycellios account.
  if (!(await fetchAuthCapabilities()).sso) return null;
  try {
    return await runtime.status();
  } catch (error) {
    if (error instanceof Error && error.message.includes("Contribution requires the Mycellios application")) return null;
    throw error;
  }
}
