import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "@mycellios/logging";
import type { StartRequestSpan } from "@mycellios/logging/hono";
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

export function createHttpTracing(logger: Logger) {
  const tracesEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  const endpoint =
    tracesEndpoint ||
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() ||
    process.env.MYCELLIOS_HOSTED_API_OTLP_ENDPOINT?.trim();
  if (!endpoint) return undefined;
  const url = URL.parse(endpoint);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    logger.warn("api tracing endpoint is invalid");
    return undefined;
  }
  if (!tracesEndpoint) url.pathname = `${url.pathname.replace(/\/$/, "")}/v1/traces`;

  // Reuse the IDs already carried by request logs, Sentry and response headers.
  // This provider is private so Sentry can keep its own global instrumentation.
  const requestIds = new AsyncLocalStorage<Parameters<StartRequestSpan>[1]>();
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      "service.name": "mycellios-agent-api",
      "deployment.environment.name": process.env.SENTRY_ENVIRONMENT?.trim() || "production",
      ...(process.env.GIT_SHA ? { "service.version": process.env.GIT_SHA } : {}),
    }),
    idGenerator: {
      generateTraceId: () => requestIds.getStore()!.traceId,
      generateSpanId: () => requestIds.getStore()!.spanId,
    },
    spanProcessors: [
      new BatchSpanProcessor(new OTLPTraceExporter({ url: url.href, timeoutMillis: 2_000 }), {
        maxQueueSize: 1_024,
        maxExportBatchSize: 256,
        exportTimeoutMillis: 2_500,
      }),
    ],
  });
  const tracer = provider.getTracer("mycellios.agent.http");
  const startSpan: StartRequestSpan = (method, ids) => {
    const parent = ids.parentSpanId
      ? trace.setSpanContext(ROOT_CONTEXT, {
          traceId: ids.traceId,
          spanId: ids.parentSpanId,
          traceFlags: TraceFlags.SAMPLED,
          isRemote: true,
        })
      : ROOT_CONTEXT;
    const span = requestIds.run(ids, () => tracer.startSpan(method, { kind: SpanKind.SERVER }, parent));
    span.setAttribute("http.request.method", method);
    span.setAttribute("request.id", ids.requestId);
    return (route, status) => {
      if (route) {
        span.updateName(`${method} ${route}`);
        span.setAttribute("http.route", route);
      }
      span.setAttribute("http.response.status_code", status);
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    };
  };
  return {
    startSpan,
    async shutdown() {
      try {
        await provider.shutdown();
      } catch {
        logger.warn("api tracing shutdown failed");
      }
    },
  };
}
