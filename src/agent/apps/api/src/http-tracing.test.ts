import { once } from "node:events";
import { createServer } from "node:http";
import { createLogger, parseTraceparent } from "@mycellios/logging";
import { requestLogging } from "@mycellios/logging/hono";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { createHttpTracing } from "./http-tracing.js";

afterEach(() => vi.unstubAllEnvs());

it.each(["OTEL_EXPORTER_OTLP_ENDPOINT", "MYCELLIOS_HOSTED_API_OTLP_ENDPOINT"])(
  "exports the API span with Hono's correlation IDs when using %s",
  async (setting) => {
    const requests: Array<{ path: string | undefined; body: string }> = [];
    const server = createServer((request, response) => {
      request.setEncoding("utf8");
      let body = "";
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        requests.push({ path: request.url, body });
        response.setHeader("content-type", "application/json");
        response.end("{}");
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing receiver port");
      vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
      vi.stubEnv("MYCELLIOS_HOSTED_API_OTLP_ENDPOINT", "");
      vi.stubEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "");
      vi.stubEnv(setting, `http://127.0.0.1:${address.port}`);
      const logger = createLogger({ service: "api", sinks: [] });
      const tracing = createHttpTracing(logger);
      if (!tracing) throw new Error("Missing HTTP tracing provider");
      const app = new Hono();
      app.use("*", requestLogging(logger, tracing.startSpan));
      app.get("/things/:id", (c) => c.json({ ok: true }, 500));
      const traceId = "a".repeat(32);
      const parentSpanId = "b".repeat(16);
      const response = await app.request("/things/private-value?token=secret", {
        headers: { traceparent: `00-${traceId}-${parentSpanId}-01`, "x-request-id": "canary-1" },
      });
      await tracing.shutdown();
      const responseTrace = parseTraceparent(response.headers.get("traceparent") ?? undefined);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.path).toBe("/v1/traces");
      expect(requests[0]?.body).not.toContain("private-value");
      expect(requests[0]?.body).not.toContain("secret");
      const data = JSON.parse(requests[0]!.body);
      const resource = data.resourceSpans[0];
      expect(resource.resource.attributes).toContainEqual({
        key: "service.name",
        value: { stringValue: "mycellios-agent-api" },
      });
      expect(resource.scopeSpans[0].spans[0]).toMatchObject({
        name: "GET /things/:id",
        traceId,
        spanId: responseTrace?.spanId,
        parentSpanId,
        status: { code: 2 },
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);
