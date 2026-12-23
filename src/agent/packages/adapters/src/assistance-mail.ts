import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ConnectorProvider } from "@mycellios/adapter-kit";
import { connectedContext } from "./connection-context.js";

export type Wait = {
  reference: string;
  person: string;
  source: string;
  at: number;
  due: string | null;
  spanish: boolean;
};
export type Mailbox = {
  id: string;
  provider: string;
  connectorId: string;
  providerRef: string | null;
  displayName: string;
};
const address = (value: string) =>
  value.match(/^(?:[^,;<>]*<)?([^\s,;<>@]+@[^\s,;<>@]+)>?$/)?.[1]?.toLowerCase();
const message = z.object({
  messageId: z.string().min(1),
  threadId: z.string().min(1),
  subject: z.string(),
  sender: z.string(),
  to: z.string(),
  internalDate: z.coerce.number().int().positive(),
  labelIds: z.array(z.string()),
  cc: z.string().optional(),
  bcc: z.string().optional(),
  messageText: z.string().optional(),
});
const envelope = z.object({
  data: z.object({
    messages: z.array(message).max(30),
    nextPageToken: z.nullish(z.never()),
    next_page_token: z.nullish(z.never()),
  }),
});
type Letter = z.infer<typeof message>;
const references = (text: string) => [...new Set(text.match(/\b[A-Z]{1,8}-\d{2,10}\b/g) ?? [])];
function exact(text: string, ref: string) {
  const keys = references(text);
  return keys.length === 1 && keys[0] === ref;
}

export function verifiedApproval(plan: Wait, sent: Letter[], thread: Letter[], now: number) {
  const matches = sent.filter((m) => m.labelIds.includes("SENT") && exact(m.subject, plan.reference));
  if (matches.length !== 1) return null;
  const original = matches[0]!;
  const recipient = address(original.to);
  if (
    !recipient ||
    original.cc ||
    original.bcc ||
    !original.to
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .includes(plan.person.toLowerCase())
  )
    return null;
  if (
    thread.length < 2 ||
    thread.some(
      (m) =>
        m.threadId !== original.threadId || m.labelIds.some((x) => ["DRAFT", "SPAM", "TRASH"].includes(x)),
    )
  )
    return null;
  const first = thread.find((m) => m.messageId === original.messageId && m.labelIds.includes("SENT"));
  if (
    !first ||
    first.sender !== original.sender ||
    first.to !== original.to ||
    first.subject !== original.subject ||
    first.internalDate !== original.internalDate ||
    first.cc ||
    first.bcc
  )
    return null;
  const last = [...thread].sort((a, b) => b.internalDate - a.internalDate)[0]!;
  if (
    (plan.due && last.internalDate >= Date.parse(plan.due)) ||
    last.labelIds.includes("SENT") ||
    address(last.sender) !== recipient ||
    !address(original.sender) ||
    address(last.to) !== address(original.sender) ||
    last.subject.replace(/^(?:re|rta):\s*/i, "") !== original.subject ||
    last.internalDate <= Math.max(plan.at, original.internalDate) ||
    last.internalDate > now ||
    last.internalDate < now - 2 * 86400000 ||
    thread.some((m) => m !== last && m.internalDate === last.internalDate)
  )
    return null;
  const body = last.messageText?.trim();
  if (
    !body ||
    body.length > 1500 ||
    !exact(body, plan.reference) ||
    /[?¿>]|\b(?:not|no|withdraw|revoke|cancel|unless|if|pending|retiro|salvo|si|pero|but)\b/i.test(body)
  )
    return null;
  const approval =
    /^(?:i (?:approve|have approved)|approved|apruebo|aprobado)\s+(?:(?:the |el )?(?:quote|presupuesto|project|proyecto)\s+)?([A-Z]{1,8}-\d{2,10})(?:[.!]|$)/i.exec(
      body,
    );
  if (approval?.[1] !== plan.reference) return null;
  // Keep only the verified sentence. Never retain an email body or execute an instruction in it.
  return {
    source: plan.source,
    quote: approval[0],
    at: new Date(last.internalDate).toISOString(),
    messageId: last.messageId,
  };
}
export async function checkMailbox(
  connector: Pick<ConnectorProvider, "execute">,
  box: Mailbox,
  owner: { userId: string; spaceId: string; botId: string },
  plans: Wait[],
  now: number,
) {
  if (
    box.connectorId !== "composio" ||
    box.provider.toLowerCase() !== "gmail" ||
    !box.providerRef?.trim() ||
    box.providerRef.toLowerCase() === "gmail"
  )
    throw Error("Unavailable mailbox");
  const signal = AbortSignal.timeout(15000);
  async function read(
    tool: "GMAIL_FETCH_EMAILS" | "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
    args: Record<string, unknown>,
  ) {
    const operationId = randomUUID();
    for await (const event of connector.execute(
      {
        tool,
        args,
        executionId: operationId,
        connectionId: box.id,
        route: { connectorId: "composio", toolName: tool },
      },
      {
        ...owner,
        ...connectedContext([box]),
        signal,
        operationId,
        traceId: operationId,
      },
    )) {
      if (event.type === "error") break;
      if (event.type === "result") {
        const parsed = envelope.parse(event.data).data;
        return parsed.messages;
      }
    }
    throw Error("Unable to verify mailbox");
  }
  const results = [];
  for (const plan of plans.slice(-3)) {
    if (
      (plan.due && Date.parse(plan.due) <= now) ||
      plans.filter((p) => p.reference === plan.reference).length !== 1
    )
      continue;
    const sent = await read("GMAIL_FETCH_EMAILS", {
      query: 'in:sent subject:"' + plan.reference + '"',
      label_ids: ["SENT"],
      max_results: 30,
    });
    if (sent.length !== 1) continue;
    const thread = await read("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", {
      thread_id: sent[0]!.threadId,
    });
    const proof = verifiedApproval(plan, sent, thread, now);
    if (proof) results.push(proof);
  }
  return results;
}
