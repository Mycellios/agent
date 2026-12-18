import { isOpenAiCompatibleProvider } from "@mycellios/contracts";
import { mycelliosApiBaseUrl } from "./mycellios-api.js";

export function creditBackup(provider: string, modelId: string, route: {
  baseUrl?: string; headers?: Record<string, string>; apiKey?: string;
}) {
  const headers = new Headers(route.headers);
  return !headers.has("x-mycellios-max-credit-microunits") && !headers.has("idempotency-key") &&
    isOpenAiCompatibleProvider(provider) && modelId.startsWith("mycellios/managed/") &&
    modelId !== "mycellios/managed/free" && !!route.apiKey && !!mycelliosApiBaseUrl(route.baseUrl ?? "") &&
    headers.get("x-mycellios-funding") === "contribution-credits";
}
