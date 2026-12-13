import type { DemoVideoFormat, DemoVideoRequest } from "@mycellios/adapter-kit";
import { ATTACHMENT_MAX_BYTES } from "@mycellios/contracts";
import { isIP } from "node:net";
import { z } from "zod";
import { isBlockedHostname } from "./web-ssrf.js";

/** Spoken respellings the voice needs; captions keep the written name. */
const PRONUNCIATIONS = { Mico: "Meeko" } as const;
export const DEMO_VIDEO_FORMATS = [
  "16x9",
  "9x16",
  "1x1",
] as const satisfies readonly DemoVideoFormat[];
export const DEMO_VIDEO_MAX_SCENES = 16;

const selector = z.string().min(1).max(500);
const ms = (max: number) => z.number().finite().nonnegative().max(max);
const coordinate = z.number().finite().min(-10_000).max(10_000);
const target = z.union([selector, z.object({ x: coordinate, y: coordinate }).strict()]);
const timing = {
  ms: ms(15_000).positive().optional(),
  after: ms(15_000).optional(),
  focus: target.optional(),
};
const action = z.union([
  z.object({ click: selector, ...timing }).strict(),
  z.object({ hover: selector, ...timing }).strict(),
  z.object({ move: target, ...timing }).strict(),
  z.object({ scroll: z.union([coordinate, selector]), ...timing }).strict(),
  z
    .object({
      type: z
        .object({
          selector,
          text: z.string().max(2000),
          submit: z.boolean().optional(),
          replace: z.boolean().optional(),
        })
        .strict(),
      ...timing,
    })
    .strict(),
  z.object({ press: z.string().min(1).max(40), selector: selector.optional(), ...timing }).strict(),
  z.object({ wait: ms(15_000) }).strict(),
]);

/** A page of the recorded site: a path on the same origin, never another site. */
const scenePath = z
  .string()
  .max(500)
  .regex(/^\/(?!\/)[^\s\\]*$/, "a path on the same site, starting with a single /");

const scene = z
  .object({
    url: scenePath.optional(),
    caption: z.string().max(300).optional(),
    voiceover: z.string().trim().min(1).max(600).optional(),
    actions: z.array(action).max(24).optional(),
    focus: selector.optional(),
    motion: z.boolean().optional(),
    zoom: z.number().min(1).max(4).optional(),
  })
  .strict();

/**
 * A host the recorder may be pointed at: never localhost or an internal name, and no IP literal that
 * is not public (private, loopback, link-local, CGNAT, metadata, or outside IPv6 global unicast).
 * The render service checks again after DNS; this keeps an obvious request off the wire.
 */
export function isPublicSiteHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isBlockedHostname(host)) return false;
  // 192.88.99.0/24 (6to4 relay anycast) is not a site either.
  if (isIP(host) === 4 && host.startsWith("192.88.99.")) return false;
  if (isIP(host) === 6) {
    const [first = 0, second = 0] = host.split(":").map((part) => Number.parseInt(part || "0", 16));
    if (first < 0x2000 || first > 0x3fff || first === 0x2002) return false;
    if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false;
    if (first === 0x3fff && second < 0x1000) return false;
  }
  return true;
}

const publicSite = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      // The parser drops the default port, so a port left is an explicit non-default one.
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.hash &&
        url.port === "" &&
        isPublicSiteHost(url.hostname)
      );
    } catch {
      return false;
    }
  }, "a public https address on the default port, without credentials");

/** The model-facing make_demo_video arguments for a new recording. */
export const demoVideoToolInputSchema = z
  .object({
    url: publicSite,
    title: z.string().trim().min(1).max(120).optional(),
    scenes: z.array(scene).min(1).max(DEMO_VIDEO_MAX_SCENES),
    format: z.enum(DEMO_VIDEO_FORMATS).optional(),
    voice: z.boolean().optional(),
  })
  .strict();
export type DemoVideoToolInput = z.infer<typeof demoVideoToolInputSchema>;

/** Polling an existing recording uses the job id alone. */
export const demoVideoPollInputSchema = z.object({ jobId: z.string().min(1).max(200) }).strict();

/**
 * The service screenplay for the tool's input. It never sets `storage` or `allowThirdParty`, so the
 * recorded page signs in as no one and loads only from its own site; the coordinator rejects both
 * anyway. English is the only language and Mico is always spoken as "Meeko".
 */
export function demoVideoRequestFromInput(input: DemoVideoToolInput): DemoVideoRequest {
  const url = new URL(input.url);
  const screenplay = {
    title: input.title ?? url.hostname,
    ...(input.voice
      ? { voice: { enabled: true, lang: "en", pronounce: { ...PRONUNCIATIONS } } }
      : {}),
    scenes: input.scenes.map((item) => ({
      ...(item.url ? { url: item.url } : {}),
      ...(item.caption ? { caption: item.caption } : {}),
      ...(item.voiceover ? { voiceover: item.voiceover } : {}),
      ...(item.actions?.length ? { actions: item.actions } : {}),
      ...(item.focus ? { focus: item.focus } : {}),
      ...(item.motion ? { motion: true } : {}),
      ...(item.zoom !== undefined ? { zoom: item.zoom } : {}),
    })),
  };
  return {
    url: url.href,
    screenplay,
    formats: [input.format ?? "16x9"],
    voice: Boolean(input.voice),
    // Always web quality at a size a chat attachment holds; the coordinator sets the quality.
    maxBytes: ATTACHMENT_MAX_BYTES,
  };
}

/** What the price card tells the person is about to be recorded. */
export function describeDemoVideo(request: DemoVideoRequest): string {
  const screenplay = request.screenplay as {
    title?: string;
    scenes?: Array<{ caption?: string; url?: string }>;
  };
  const scenes = screenplay.scenes ?? [];
  const lines = [
    `Record a demo of ${request.url}`,
    `Title: ${screenplay.title ?? ""}`,
    `${scenes.length} ${scenes.length === 1 ? "scene" : "scenes"} · ${request.formats.join(", ")} · ${
      request.voice ? "with voiceover" : "no voiceover"
    }`,
  ];
  for (const [index, item] of scenes.entries()) {
    const label = item.caption ?? item.url;
    if (label) lines.push(`${index + 1}. ${label}`);
  }
  return lines.join("\n").slice(0, 4000);
}
