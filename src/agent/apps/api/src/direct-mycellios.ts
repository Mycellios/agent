import { createHash } from "node:crypto";
import { createOpenAiCompatibleFetch, readMycelliosAccount } from "@mycellios/adapters";
import { OPENAI_COMPATIBLE_PROVIDER_ID, productBrand, type Actor, type DirectHistory, type DirectModel } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { readMycelliosChatModels } from "./mycellios-model-catalog.js";
import { ownedMycelliosConnection } from "./mycellios-owned-connection.js";
import type { RouterDeps } from "./router.js";

export class DirectReplyPending extends Error {}

const zero = (value: string) => /^0(?:\.0+)?$/.test(value);

// The account catalog grants access for this single selection. Never mutate a
// Mico's enabled models or forward arbitrary compatible-provider headers.
export async function directMycellios(deps: RouterDeps, actor: Actor, signal?: AbortSignal) {
  const owned = await ownedMycelliosConnection(deps, actor.userId);
  if (!owned?.saved.apiKey || new Headers(owned.saved.headers).get("x-mycellios-funding") !== "contribution-credits") return null;
  const { apiKey, maxTokens, contextWindow } = owned.saved;
  const credentialId = owned.credential.id;
  const entries = await readMycelliosChatModels(apiKey, { fetch: deps.modelConnectionFetch, signal, credentialId });
  const choices = entries.flatMap(entry => {
    const price = entry.mycelliosPricing;
    if (!price || !entry.id.startsWith("mycellios/managed/") || entry.id.length > 300) return [];
    const free = zero(price.input) && zero(price.output) && zero(price.request ?? "0");
    if (free && entry.mycelliosProcessing !== "external") return [];
    const billing = free ? "free" as const : "credits" as const;
    return [{ id: entry.id, label: entry.label, priceLabel: entry.billing, provider: OPENAI_COMPATIBLE_PROVIDER_ID, credentialId, billing }];
  });
  return {
    choices,
    async answer(model: DirectModel, chat: string, revision: number, messages: DirectHistory["messages"], signal: AbortSignal) {
      const choice = choices.find(c => c.id === model.id && c.provider === model.provider &&
        c.credentialId === model.credentialId && c.billing === model.billing);
      if (!choice) throw new ORPCError("FORBIDDEN");
      const entry = entries.find(e => e.id === choice.id)!;
      const baseUrl = productBrand.apiBaseUrl;
      let ceiling = 0;
      if (choice.billing === "credits") {
        const account = await readMycelliosAccount({ baseUrl, apiKey }, { fetch: deps.modelConnectionFetch, signal });
        if (!account?.contributionFundingSupported) throw new Error("Wallet unavailable");
        ceiling = account.availableMicrounits ?? account.balanceMicrounits - (account.reservedMicrounits ?? 0);
        if (ceiling <= 0) throw new Error("Insufficient Credits");
      }
      const body = JSON.stringify({
        model: model.id, messages: messages.map(({ role, text }) => ({ role, content: text })),
        max_tokens: Math.min(4096, maxTokens ?? 4096, entry.outputLimit ?? 4096, (entry.contextWindow ?? contextWindow ?? 4097) - 1),
      });
      const transport = createOpenAiCompatibleFetch(deps.modelConnectionFetch);
      const headers = new Headers({ authorization: 'Bearer ' + apiKey, "content-type": "application/json",
        "x-mycellios-funding": "contribution-credits" });
      const post = async (path: string, limit: number, attempt = 0): Promise<unknown> => {
        const response = await transport(baseUrl + path, { method: "POST", redirect: "error", headers, body, signal });
        if (response.status !== 200) {
          if (path === "/chat/completions" && (response.status === 409 || response.status === 202)) {
            const receipt = z.object({ status: z.literal("released"), requestId: z.string().min(1) })
              .safeParse(await readBoundedJsonResponse<unknown>(response, 16384, signal).catch(() => null));
            // The coordinator replays released reservations forever. Advance only after
            // an explicit release, preserving the same cap and deterministic retry chain.
            if (receipt.success && attempt < 2) {
              const previous = headers.get("idempotency-key")!;
              headers.set("idempotency-key", "direct-" + createHash("sha256").update(previous).digest("hex"));
              return post(path, limit, attempt + 1);
            }
            if (!receipt.success && response.status === 202) throw new DirectReplyPending();
          } else {
            await response.body?.cancel().catch(() => undefined);
          }
          throw new Error("Managed request refused or pending");
        }
        return readBoundedJsonResponse<unknown>(response, limit, signal);
      };
      // The coordinator owns the hold and settlement. Bind the exact quote to
      // this request's ceiling, including zero, and never replay a pending call.
      const { maximumMicrounits } = z.object({ maximumMicrounits: z.number().int().safe().nonnegative() })
        .parse(await post("/managed/quote", 65536));
      if (maximumMicrounits > ceiling) throw new Error("Quote exceeds available Credits");
      headers.set("x-mycellios-max-credit-microunits", String(maximumMicrounits));
      headers.set("idempotency-key", "direct-" + createHash("sha256")
        .update(JSON.stringify([actor.userId, actor.spaceId, chat, revision, credentialId, body])).digest("hex"));
      const reply = z.object({ choices: z.array(z.object({ finish_reason: z.enum(["stop", "length"]),
        message: z.object({ role: z.literal("assistant"), content: z.string().trim().min(1).max(64000) }) })).length(1) })
        .parse(await post("/chat/completions", 1048576));
      return reply.choices[0]!.message.content;
    },
  };
}
