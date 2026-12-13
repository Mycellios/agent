import {
  probeOpenAiCompatibleModels,
  type AntseedModelCapabilities,
} from "../../../packages/adapters/src/pi-openai-compatible-provider.js";

export const PAIRED_ANTSEED_BASE_URL = "http://127.0.0.1:8379/v1";

const MAX_CATALOG_MODELS = 512;
const MAX_MODEL_ID_LENGTH = 256;

/** A credential probe for the gateway running on this Desktop. */
export async function probePairedAntseedCatalog(
  apiKey: string,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<AntseedModelCapabilities[]> {
  if (!/^[!-~]{1,4096}$/.test(apiKey)) throw new Error("Invalid AntSeed gateway key.");

  let authenticationRejected = false;
  const catalog = new Map<string, AntseedModelCapabilities>();
  try {
    await probeOpenAiCompatibleModels(
      { baseUrl: PAIRED_ANTSEED_BASE_URL, apiKey },
      fetchImpl,
      signal,
      {
        allowPrivate: true,
        onResponseStatus: (status) => {
          authenticationRejected = status === 401 || status === 403;
        },
        onAntseedCapabilities: (models) => {
          for (const model of models) {
            if (model.id.length <= MAX_MODEL_ID_LENGTH && /^[^\x00-\x1f\x7f]+$/.test(model.id)) {
              catalog.set(model.id, model);
              if (catalog.size === MAX_CATALOG_MODELS) break;
            }
          }
        },
      },
    );
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (authenticationRejected) throw new Error("AntSeed rejected the gateway key.");
    throw new Error("Could not read the AntSeed catalog on this Desktop.");
  }
  return [...catalog.values()];
}
