import { AsyncLocalStorage } from "node:async_hooks";
import type { SpanAttributes, TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AgentRunRequest } from "@mycellios/adapter-kit";

const current = new AsyncLocalStorage<TelemetryContext>();
/** Set inside a run whose request carries private text: content is never recorded there. */
const privateRun = new AsyncLocalStorage<true>();

/** Attributes that carry content; a private run exports none of them. */
const CONTENT_ATTRIBUTES = new Set(["pi.ai.prompt", "pi.ai.response", "pi.agent.tool.arguments", "pi.agent.tool.result"]);

function withoutContent(values: SpanAttributes | undefined): SpanAttributes | undefined {
  if (!values) return values;
  return Object.fromEntries(Object.entries(values).filter(([key]) => !CONTENT_ATTRIBUTES.has(key)));
}

/** A context whose spans (and their children) never carry content attributes. */
function metadataOnly(context: TelemetryContext): TelemetryContext {
  return {
    startSpan: (options, callback) =>
      context.startSpan({ ...options, attributes: withoutContent(options.attributes) }, (span) => callback(metadataOnlySpan(span))),
  };
}

function metadataOnlySpan(span: TelemetrySpan): TelemetrySpan {
  return {
    ...metadataOnly(span),
    addEvent: (name, attributes) => span.addEvent(name, withoutContent(attributes)),
    setAttributes: (attributes) => span.setAttributes(withoutContent(attributes) ?? {}),
    setStatus: (status) => span.setStatus(status),
  };
}
let exporter: Promise<{ context: TelemetryContext; shutdown(): Promise<void> }> | undefined;

/** Disabled deployments never load or initialize the OTel SDK. */
export async function withPiTelemetry<T>(
  request: Pick<AgentRunRequest, "botId" | "runId" | "routineId" | "privateContent">,
  work: (span?: TelemetrySpan) => Promise<T>,
): Promise<T> {
  // A run with private text records metadata only, in every span it starts (privateContent).
  if (request.privateContent && !privateRun.getStore()) return privateRun.run(true, () => withPiTelemetry(request, work));
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) return work();
  exporter ??= import("./pi-telemetry-otel.js").then(({ createPiTelemetryExporter }) =>
    createPiTelemetryExporter(),
  );
  let telemetry: TelemetryContext;
  try {
    telemetry = (await exporter).context;
    if (privateRun.getStore()) telemetry = metadataOnly(telemetry);
  } catch {
    // Invalid optional observability configuration must not fail a run or log headers.
    return work();
  }
  return telemetry.startSpan(
    {
      name: "rakazo.agent.run",
      attributes: {
        "rakazo.bot.id": request.botId,
        "rakazo.run.id": request.runId,
        "rakazo.routine.id": request.routineId ?? undefined,
      },
    },
    (span) => current.run(span, () => work(span)),
  );
}

export function withPiTelemetrySpan<T>(
  name: string,
  attributes: SpanAttributes,
  work: (span?: TelemetrySpan) => Promise<T>,
): Promise<T> {
  const parent = current.getStore();
  if (!parent) return work();
  return parent.startSpan({ name, attributes }, (span) => current.run(span, () => work(span)));
}

export async function shutdownPiTelemetry(): Promise<void> {
  if (!exporter) return;
  try {
    await (await exporter).shutdown();
  } catch {
    /* Export failures are best effort. */
  }
  exporter = undefined;
}

/** Content serialization is optional and must never interrupt model/tool execution. */
export function recordPiTelemetryContent(
  span: TelemetrySpan | undefined,
  key: string,
  value: unknown,
): void {
  if (!span || process.env.OTEL_CAPTURE_CONTENT !== "true" || privateRun.getStore()) return;
  try {
    span.setAttributes({ [key]: JSON.stringify(value) });
  } catch {
    /* Non-serializable content is omitted. */
  }
}
