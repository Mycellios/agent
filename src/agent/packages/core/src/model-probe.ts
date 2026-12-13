export type ModelProbeState = {
  models: string[];
  baseUrl: string | null;
  probing: boolean;
};

export const initialModelProbeState: ModelProbeState = {
  models: [],
  baseUrl: null,
  probing: false,
};

/** Keep only the latest probe, including when its connection changes or its screen closes. */
export function createModelProbe(onChange: (state: ModelProbeState) => void) {
  let revision = 0;
  return {
    invalidate() {
      revision += 1;
    },
    reset() {
      revision += 1;
      onChange(initialModelProbeState);
    },
    async probe<Result extends { models: string[] }>(options: {
      baseUrl: string;
      apiKey: string;
      request: (input: { baseUrl: string; apiKey?: string }) => Promise<Result>;
      onSuccess: (models: string[], result: Result) => void;
      onError: (error: unknown) => void;
    }) {
      const baseUrl = options.baseUrl.trim();
      if (!baseUrl) return;
      const requestRevision = ++revision;
      onChange({ models: [], baseUrl: null, probing: true });
      // Catalog lookup is read-only. Retry one timed-out lookup without
      // requiring another key edit, but never loop or retry a rejected key.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const result = await options.request({
            baseUrl,
            apiKey: options.apiKey.trim() || undefined,
          });
          const { models } = result;
          if (requestRevision !== revision) return;
          onChange({ models, baseUrl, probing: false });
          options.onSuccess(models, result);
          return;
        } catch (error) {
          if (requestRevision !== revision) return;
          const message = error instanceof Error ? error.message.toLowerCase() : "";
          const timeout = message.includes("timed out") || message.includes("timeout");
          if (attempt === 0 && timeout) continue;
          onChange(initialModelProbeState);
          options.onError(error);
          return;
        }
      }
    },
  };
}
