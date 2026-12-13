import { WebSocketServer } from "ws";

/**
 * A WebSocket server that never listens on its own: the HTTP server hands it upgraded
 * sockets. Frames above 64 KiB are refused by the library before they reach any handler.
 */
export function createNoServerWebSocketServer(): WebSocketServer {
  return new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
}
