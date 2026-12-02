import { z } from "zod";

export const NATIVE_SCREEN_JPEG_LIMIT = 512_000;
const coordinate = z.number().min(0).max(1);
const point = { x: coordinate, y: coordinate };
const session = { sessionId: z.string().uuid() };

export const NativeScreenInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), ...point, button: z.enum(["left", "right"]), count: z.union([z.literal(1), z.literal(2)]) }).strict(),
  z.object({ kind: z.literal("drag"), from: z.object(point).strict(), to: z.object(point).strict() }).strict(),
  z.object({ kind: z.literal("wheel"), ...point, steps: z.number().int().min(-3).max(3) }).strict(),
  z.object({ kind: z.literal("key"), key: z.string().min(1).max(32), code: z.string().max(32), shift: z.boolean(), control: z.boolean(), alt: z.boolean() }).strict(),
]);

export const NativeScreenRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z.object({ action: z.literal("open"), ...session }).strict(),
  z.object({ action: z.literal("frame"), ...session }).strict(),
  z.object({ action: z.literal("control"), ...session }).strict(),
  z.object({ action: z.literal("release"), ...session }).strict(),
  z.object({ action: z.literal("input"), ...session, input: NativeScreenInputSchema }).strict(),
  z.object({ action: z.literal("close"), ...session }).strict(),
]);

export const NativeScreenResultSchema = z.object({
  state: z.enum(["unsupported", "available", "unavailable", "no-picture", "denied", "busy", "closed", "viewing", "controlling"]),
  jpeg: z.string().max(NATIVE_SCREEN_JPEG_LIMIT).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
  cursor: z.object(point).optional(),
});

export type NativeScreenInput = z.infer<typeof NativeScreenInputSchema>;
export type NativeScreenRequest = z.infer<typeof NativeScreenRequestSchema>;
export type NativeScreenResult = z.infer<typeof NativeScreenResultSchema>;
