import type { Server } from "node:http";

export function modelService(key: string, upstream?: typeof fetch): Server;
