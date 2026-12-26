/**
 * The Claude Code and Codex sign-ins of a Mico's own PC as Automatic routes: subscriptions the
 * person already pays for, used through that PC's CLI with its usual tools and approvals.
 */
import type { NativeEngineState } from "@mycellios/adapter-kit";
import type { ModelRoleChoice } from "@mycellios/contracts";
import { LOCAL_ENGINE_ORDER } from "./native-agent-runtime.js";

export type PcSessionEngine = (typeof LOCAL_ENGINE_ORDER)[number];

/** A CLI on the PC runs its own configured model. */
export const PC_SESSION_MODEL = "default";

const ENGINE_LABELS: Record<PcSessionEngine, string> = { claude: "Claude Code", codex: "Codex" };

/** The engine of a PC route, as native turns record their provider (`native-<engine>`). */
export function pcSessionEngine(provider: string): PcSessionEngine | undefined {
  return LOCAL_ENGINE_ORDER.find((engine) => provider === `native-${engine}`);
}

/** Only the engines that PC confirmed are installed and signed in. No answer offers none. */
export function pcSessionRoutes(state: NativeEngineState | undefined): ModelRoleChoice[] {
  return LOCAL_ENGINE_ORDER.filter((engine) => state?.engines?.includes(engine) &&
    state.signedIn?.includes(engine) && !state.signedOut.includes(engine))
    .map((engine) => ({ provider: `native-${engine}`, modelId: PC_SESSION_MODEL }));
}

/** How a chat names a route: PC sessions by their program, the rest by provider and model. */
export function routeLabel(provider: string, modelId: string): string {
  const engine = pcSessionEngine(provider);
  return engine ? `${ENGINE_LABELS[engine]} (PC)` : `${provider}/${modelId}`;
}
