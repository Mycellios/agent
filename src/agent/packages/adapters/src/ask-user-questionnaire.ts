import { APP_LAUNCH_MARKER, AgentQuestions, LOCATION_REASON_MAX_LENGTH } from "@mycellios/contracts";
import { ASK_LOCATION_TOOL, PLAN_CARD_TOOL } from "@mycellios/core";
import { OFFER_APP_TOOL, resolveAppLaunchOffer } from "./app-launch-offers.js";
import { planCardQuestionnaire } from "./plan-card.js";

/** Scope the tool budget and avoid shared vendor keys. A keyword cannot authorize a render. */
export function isStudioTurn(prompt: string) {
  return prompt.startsWith(APP_LAUNCH_MARKER) ||
    /\b(?:videos?|vídeos?|animaci[oó]n|animation|reels?|shorts?)\b/iu.test(prompt);
}

/** Prioritize the visual picker without making natural-language matches an
 * authorization decision. Only an actual tool call can ask for the card. */
export function studioTurnHint(prompt: string, tools: readonly { name: string }[]) {
  if (!tools.some(tool => tool.name === OFFER_APP_TOOL) || !isStudioTurn(prompt)) return null;
  return "<mycellios_turn_style>For a request to make an animated video or open the video studio, call offer_app directly with appId io.mycellios.demo.video-studio and suggestions. Do not preface it or promise to open it. If the card was already answered, follow that decision and do not offer it again. For other tasks answer normally.</mycellios_turn_style>";
}

/** Same form payload for API and native models; old string choices remain compatible. */
export function askUserQuestionnaire(args: Record<string, unknown>) {
  if (args.questions !== undefined) {
    if (!Array.isArray(args.questions)) throw new Error("ask_user questions must be an array");
    const questions = AgentQuestions.parse(args.questions.map((raw, index) => {
      if (!raw || typeof raw !== "object") throw new Error("ask_user requires question objects");
      const question = raw as Record<string, unknown>;
      return { ...question, id: question.id ?? `question-${index + 1}`,
        options: normalizeOptions(question.options ?? []) };
    }));
    return { text: typeof args.question === "string" && args.question.trim() ? args.question : questions[0]!.question, questions };
  }
  const options = normalizeOptions(args.options ?? []);
  // Explicit empty or single choice lists are usually a malformed tool call.
  if (args.options !== undefined && options.length < 2)
    throw new Error("ask_user requires two to four unique, non-empty options");
  const questions = AgentQuestions.parse([{ id: "question-1", question: args.question,
    options, ...(args.multiSelect === true ? { multiSelect: true } : {}) }]);
  const actions = options.map(({ id, label }) => ({ id, label }));
  // Keep the old event shape for simple choices and existing continuation receipts.
  return { text: questions[0]!.question, ...(actions.length ? { actions } : {}),
    ...(options.some(option => option.description) || args.multiSelect === true || !options.length ? { questions } : {}) };
}

function normalizeOptions(value: unknown) {
  if (!Array.isArray(value)) throw new Error("ask_user options must be an array");
  return value.map((raw, index) => {
    const option = typeof raw === "string" ? { label: raw.trim() } : raw;
    if (!option || typeof option !== "object") throw new Error("ask_user requires valid options");
    return { ...(option as Record<string, unknown>), id: `choice-${index + 1}` } as {
      id: string; label: string; description?: string;
    };
  });
}

const PAUSING_ASK_TOOLS = new Set(["ask_user", ASK_LOCATION_TOOL, PLAN_CARD_TOOL, OFFER_APP_TOOL]);

/** Tools that pause the turn on a card until the user answers. */
export function isPausingAskTool(name: string): boolean {
  return PAUSING_ASK_TOOLS.has(name);
}

/** The card ask_location pauses on: why the Mico needs the place, and nothing else. */
export function askLocationQuestionnaire(args: Record<string, unknown>) {
  const reason = typeof args.reason === "string" ? args.reason.trim() : "";
  if (!reason) throw new Error("ask_location requires a short reason");
  return { text: reason.slice(0, LOCATION_REASON_MAX_LENGTH), location: true as const };
}

/** The card offer_app pauses on: the offered app's frozen declaration, never the model's own markup. */
export function offerAppQuestionnaire(args: Record<string, unknown>, hasRenderer = false) {
  const appId = typeof args.appId === "string" ? args.appId.trim() : "";
  // The runtime may be on another machine. This is only a proposal. The executor
  // builds the real card from the current lease, never from this provisional digest.
  const offer = resolveAppLaunchOffer(appId, args.suggestions, process.env, hasRenderer ? { id: "proposal" } : undefined);
  if (!offer) throw new Error(`offer_app cannot offer "${appId.slice(0, 80)}": unknown app or cards are off`);
  return { text: offer.launch.summary, appLaunch: offer };
}

/** The ask event for a pausing tool: an ask_user form, a location card or a plan card. */
export function pausingQuestionnaire(name: string, args: Record<string, unknown>, hasRenderer = false) {
  if (name === PLAN_CARD_TOOL) return planCardQuestionnaire(args);
  if (name === ASK_LOCATION_TOOL) return askLocationQuestionnaire(args);
  if (name === OFFER_APP_TOOL) return offerAppQuestionnaire(args, hasRenderer);
  return askUserQuestionnaire(args);
}
