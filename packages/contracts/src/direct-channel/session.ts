import {
  DIRECT_CHANNEL_VERSION,
  DIRECT_HANDSHAKE_MS,
  DIRECT_IDLE_MS,
  DIRECT_KEEPALIVE_MS,
  DIRECT_SESSION_AUTH_MS,
  type DirectCapabilities,
  type DirectControlFrame,
  type DirectPermission,
  type DirectRefusalCode,
  type DirectTicketClaims,
  directRolePermissions,
  directTranscript,
  negotiateDirectCapabilities,
  parseDirectControlFrame,
} from "../../../../../contracts/direct-device-channel.js";
import {
  type DirectKeyPair,
  randomDirectNonce,
  readDirectTicket,
  signDirect,
  verifyDirect,
  verifyDirectTicket,
} from "./crypto.js";
import { DirectEventCursor, DirectEventLog } from "./events.js";
import {
  DirectFileError,
  type DirectFileOffer,
  type DirectFileReceiver,
  DirectFileTransfers,
} from "./files.js";
import { DirectListeners, type DirectPorts } from "./ports.js";
import { type DirectMethods, DirectRpcClient, DirectRpcServer } from "./rpc.js";

export const DIRECT_FULL_CAPABILITIES: DirectCapabilities = { rpc: 1, events: 1, files: 1 };

export class DirectSessionError extends Error {
  constructor(readonly code: DirectRefusalCode | "closed" | "unsupported") {
    super(code);
    this.name = "DirectSessionError";
  }
}

/** Ticket ids already used on this PC, kept until they expire (bounded). */
export class DirectReplayGuard {
  private readonly used = new Map<string, number>();
  constructor(private readonly max = 10_000) {}
  use(jti: string, expiresAt: number, now: number): boolean {
    for (const [id, expiry] of this.used) if (expiry <= now) this.used.delete(id);
    if (this.used.has(jti) || this.used.size >= this.max) return false;
    this.used.set(jti, expiresAt + 60_000);
    return true;
  }
}

interface Fingerprints {
  /** The client's DTLS certificate fingerprint (sdpFingerprint of its SDP). */
  client: string;
  /** The PC's. */
  pc: string;
}

function sendControl(ports: DirectPorts, frame: DirectControlFrame): void {
  try {
    ports.control.send(JSON.stringify(frame));
  } catch {
    // Closed; the session's close handler reports it.
  }
}

function closePorts(ports: DirectPorts): void {
  for (const port of Object.values(ports)) {
    try {
      port.close();
    } catch {
      // Already closed.
    }
  }
}

/** What a method sees of the session that called it. */
export interface DirectHostSessionApi {
  readonly claims: DirectTicketClaims | undefined;
  readonly permissions: ReadonlySet<DirectPermission>;
  publish(topic: string, permission: DirectPermission, data?: unknown): number | undefined;
  sendFile(
    bytes: Uint8Array,
    meta: { name: string; mime?: string; ref?: string },
  ): Promise<{ fileId?: string }>;
  close(code?: DirectRefusalCode): void;
}

export interface DirectHostContext {
  session: DirectHostSessionApi;
  claims: DirectTicketClaims;
}

export interface DirectHostOptions<C extends object> {
  ports: DirectPorts;
  pc: { deviceId: string; accountId: string; key: DirectKeyPair };
  /** The API's ticket keys (kid → public key), learned from the PC's own authenticated registration. */
  ticketKeys(): ReadonlyMap<string, string>;
  fingerprints: Fingerprints;
  replay: DirectReplayGuard;
  methods: DirectMethods<DirectHostContext & C>;
  context(): C;
  files?: DirectFileReceiver;
  caps?: DirectCapabilities;
  now?: () => number;
  /** Keepalive and expiry timers; tests drive them through tick(). */
  timers?: boolean;
  onOpen?(session: DirectHostSessionApi): void;
  onClose?(code?: DirectRefusalCode): void;
}

/**
 * The PC's end of one direct session. It speaks first (`hello` with a nonce), admits only a
 * client whose ticket the API signed for this PC and account and who signs the transcript with
 * the ticket's client key, then signs the same transcript with its own device key. Until then
 * the rpc, events and files channels are ignored.
 */
export class DirectHostSession<C extends object = object> implements DirectHostSessionApi {
  private state: "new" | "hello" | "open" | "closed" = "new";
  private nonce = "";
  private clientNonce = "";
  private claimsValue?: DirectTicketClaims;
  private permissionSet: ReadonlySet<DirectPermission> = new Set();
  private authAt = 0;
  private lastSeen = 0;
  private caps: DirectCapabilities = {};
  private rpc?: DirectRpcServer<DirectHostContext & C>;
  private events?: DirectEventLog;
  private files?: DirectFileTransfers;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private keepalive?: ReturnType<typeof setInterval>;
  private readonly stop: (() => void)[] = [];
  private readonly now: () => number;

  constructor(private readonly options: DirectHostOptions<C>) {
    this.now = options.now ?? Date.now;
  }

  get claims(): DirectTicketClaims | undefined {
    return this.claimsValue;
  }

  get permissions(): ReadonlySet<DirectPermission> {
    return this.permissionSet;
  }

  get open(): boolean {
    return this.state === "open";
  }

  get capabilities(): DirectCapabilities {
    return { ...this.caps };
  }

  start(): void {
    if (this.state !== "new") return;
    const { ports } = this.options;
    this.state = "hello";
    this.nonce = randomDirectNonce();
    this.lastSeen = this.now();
    this.stop.push(ports.control.onMessage((data) => void this.receive(data)));
    for (const port of Object.values(ports)) this.stop.push(port.onClose(() => this.close()));
    sendControl(ports, {
      t: "hello",
      v: DIRECT_CHANNEL_VERSION,
      nonce: this.nonce,
      caps: this.options.caps ?? DIRECT_FULL_CAPABILITIES,
    });
    if (this.options.timers !== false) {
      this.handshakeTimer = setTimeout(() => this.refuse("timeout"), DIRECT_HANDSHAKE_MS);
      this.keepalive = setInterval(() => this.tick(), DIRECT_KEEPALIVE_MS);
      (this.keepalive as { unref?: () => void }).unref?.();
    }
  }

  /** Keepalive, head announcement and expiry: closes an idle session or one past its authentication. */
  tick(): void {
    if (this.state !== "open") return;
    const now = this.now();
    if (now - this.authAt > DIRECT_SESSION_AUTH_MS) {
      this.refuse("auth_expired");
      return;
    }
    if (now - this.lastSeen > DIRECT_IDLE_MS) {
      this.close();
      return;
    }
    sendControl(this.options.ports, { t: "ping" });
    this.events?.announceHead();
  }

  private refuse(code: DirectRefusalCode): void {
    if (this.state === "closed") return;
    sendControl(this.options.ports, { t: "refuse", code });
    this.close(code);
  }

  /** A checked ticket for this PC and account, or the refusal. */
  private async admit(ticket: string): Promise<DirectTicketClaims | DirectRefusalCode> {
    const { pc } = this.options;
    const verified = await verifyDirectTicket(ticket, this.options.ticketKeys(), this.now());
    if ("error" in verified) return verified.error;
    const { claims } = verified;
    if (claims.pc !== pc.deviceId || claims.pck !== pc.key.publicId) return "wrong_pc";
    if (claims.sub !== pc.accountId) return "wrong_account";
    return claims;
  }

  private transcript(kind: "client" | "pc" | "reauth", jti: string): string {
    return directTranscript(kind, {
      jti,
      pcNonce: this.nonce,
      clientNonce: this.clientNonce,
      clientFingerprint: this.options.fingerprints.client,
      pcFingerprint: this.options.fingerprints.pc,
    });
  }

  private async receive(data: string | Uint8Array): Promise<void> {
    if (this.state === "closed") return;
    let frame: DirectControlFrame;
    try {
      frame = parseDirectControlFrame(data);
    } catch {
      return this.refuse("bad_frame");
    }
    this.lastSeen = this.now();
    switch (frame.t) {
      case "auth":
        return this.auth(frame);
      case "reauth":
        return this.reauth(frame);
      case "ping":
        return sendControl(this.options.ports, { t: "pong" });
      case "pong":
        return;
      default:
        return this.refuse("bad_frame");
    }
  }

  private async auth(frame: Extract<DirectControlFrame, { t: "auth" }>): Promise<void> {
    if (this.state !== "hello") return this.refuse("bad_frame");
    if (frame.v !== DIRECT_CHANNEL_VERSION) return this.refuse("unsupported_version");
    const claims = await this.admit(frame.ticket);
    if (typeof claims === "string") return this.refuse(claims);
    this.clientNonce = frame.nonce;
    if (!(await verifyDirect(claims.ck, this.transcript("client", claims.jti), frame.sig)))
      return this.refuse("bad_signature");
    if (!this.options.replay.use(claims.jti, claims.exp, this.now()))
      return this.refuse("ticket_replayed");
    if (this.state !== "hello") return;
    clearTimeout(this.handshakeTimer);
    this.claimsValue = claims;
    this.permissionSet = new Set(directRolePermissions(claims.role));
    this.caps = negotiateDirectCapabilities(
      frame.caps,
      this.options.caps ?? DIRECT_FULL_CAPABILITIES,
    );
    this.authAt = this.now();
    const sig = await signDirect(this.options.pc.key.privateKey, this.transcript("pc", claims.jti));
    if (this.state !== "hello") return;
    this.state = "open";
    const { ports } = this.options;
    const permissions = () => this.permissionSet;
    if (this.caps.rpc)
      this.rpc = new DirectRpcServer(
        ports.rpc,
        this.options.methods,
        () => ({ ...this.options.context(), session: this as DirectHostSessionApi, claims }),
        permissions,
      );
    if (this.caps.events) this.events = new DirectEventLog(ports.events, permissions);
    if (this.caps.files) {
      const store = this.options.files;
      this.files = new DirectFileTransfers(ports.files, "pc", {
        // Uploads need the role's write permission and a store that takes them.
        admit: (offer) =>
          !this.permissionSet.has("files.write")
            ? "forbidden"
            : store
              ? store.admit(offer)
              : "unavailable",
        complete: async (offer, bytes) => (store ? store.complete(offer, bytes) : undefined),
      });
    }
    sendControl(ports, {
      t: "welcome",
      caps: this.caps,
      permissions: [...this.permissionSet],
      sig,
    });
    this.options.onOpen?.(this);
  }

  private async reauth(frame: Extract<DirectControlFrame, { t: "reauth" }>): Promise<void> {
    if (this.state !== "open" || !this.claimsValue) return this.refuse("bad_frame");
    const current = this.claimsValue;
    const claims = await this.admit(frame.ticket);
    if (typeof claims === "string") return this.refuse(claims);
    if (claims.ck !== current.ck || claims.role !== current.role || claims.dev !== current.dev)
      return this.refuse("bad_ticket");
    if (!(await verifyDirect(claims.ck, this.transcript("reauth", claims.jti), frame.sig)))
      return this.refuse("bad_signature");
    if (!this.options.replay.use(claims.jti, claims.exp, this.now()))
      return this.refuse("ticket_replayed");
    if (this.state !== "open") return;
    this.claimsValue = claims;
    this.authAt = this.now();
    sendControl(this.options.ports, { t: "reauthed", exp: this.authAt + DIRECT_SESSION_AUTH_MS });
  }

  /** Sends an event to this session if its role may read it; returns its number. */
  publish(topic: string, permission: DirectPermission, data?: unknown): number | undefined {
    return this.state === "open" ? this.events?.publish(topic, permission, data) : undefined;
  }

  /** Sends a file to the client (a download it asked for through rpc). */
  sendFile(
    bytes: Uint8Array,
    meta: { name: string; mime?: string; ref?: string },
  ): Promise<{ fileId?: string }> {
    if (this.state !== "open" || !this.files)
      return Promise.reject(new DirectFileError("unavailable"));
    return this.files.send(bytes, meta);
  }

  close(code?: DirectRefusalCode): void {
    if (this.state === "closed") return;
    this.state = "closed";
    clearTimeout(this.handshakeTimer);
    clearInterval(this.keepalive);
    this.rpc?.close();
    this.events?.close();
    this.files?.close();
    for (const stop of this.stop.splice(0)) stop();
    closePorts(this.options.ports);
    this.options.onClose?.(code);
  }
}

export interface DirectClientOptions {
  ports: DirectPorts;
  ticket: string;
  key: DirectKeyPair;
  fingerprints: Fingerprints;
  caps?: DirectCapabilities;
  timers?: boolean;
  handshakeMs?: number;
}

/**
 * The phone's or browser's end. It trusts the PC key named in the ticket the API issued for
 * this client key (and, at the connector, the key it pinned before); a PC that cannot sign the
 * transcript with that key never receives a call.
 */
export class DirectClientSession {
  readonly rpc: DirectRpcClient;
  private readonly cursor?: DirectEventCursor;
  private readonly files?: DirectFileTransfers;
  private readonly downloads = new Map<
    string,
    {
      resolve(value: { bytes: Uint8Array; offer: DirectFileOffer }): void;
      reject(error: Error): void;
    }
  >();
  private readonly eventListeners = new DirectListeners<[string, unknown, number]>();
  private readonly resetListeners = new DirectListeners<[number]>();
  private readonly closeListeners = new DirectListeners<[string | undefined]>();
  private readonly stop: (() => void)[] = [];
  private keepalive?: ReturnType<typeof setInterval>;
  private lastSeen = Date.now();
  private closedCode: string | undefined | null = null;
  private reauthWaiter?: { resolve(exp: number): void; reject(error: Error): void };

  private constructor(
    private readonly options: DirectClientOptions,
    private claimsValue: DirectTicketClaims,
    private readonly nonces: { pc: string; client: string },
    readonly capabilities: DirectCapabilities,
    readonly permissions: ReadonlySet<DirectPermission>,
  ) {
    const { ports } = options;
    this.rpc = new DirectRpcClient(ports.rpc);
    if (capabilities.events)
      this.cursor = new DirectEventCursor(ports.events, {
        event: (topic, data, seq) => this.eventListeners.emit(topic, data, seq),
        reset: (seq) => this.resetListeners.emit(seq),
      });
    if (capabilities.files)
      this.files = new DirectFileTransfers(ports.files, "client", {
        // Only downloads this client asked for; the PC cannot push files unasked.
        admit: (offer) => (offer.ref && this.downloads.has(offer.ref) ? null : "unexpected"),
        complete: async (offer, bytes) => {
          const waiter = offer.ref ? this.downloads.get(offer.ref) : undefined;
          if (offer.ref) this.downloads.delete(offer.ref);
          waiter?.resolve({ bytes, offer });
          return undefined;
        },
      });
    this.stop.push(ports.control.onMessage((data) => this.receive(data)));
    for (const port of Object.values(ports)) this.stop.push(port.onClose(() => this.close()));
    if (options.timers !== false) {
      this.keepalive = setInterval(() => this.tick(), DIRECT_KEEPALIVE_MS);
      (this.keepalive as { unref?: () => void }).unref?.();
    }
  }

  static async connect(options: DirectClientOptions): Promise<DirectClientSession> {
    const { ports } = options;
    const claims = readDirectTicket(options.ticket);
    if (claims.ck !== options.key.publicId) throw new DirectSessionError("bad_ticket");
    const frames: DirectControlFrame[] = [];
    let wake: (() => void) | undefined;
    let closed = false;
    const offMessage = ports.control.onMessage((data) => {
      try {
        frames.push(parseDirectControlFrame(data));
      } catch {
        frames.push({ t: "refuse", code: "bad_frame" });
      }
      wake?.();
    });
    const offClose = ports.control.onClose(() => {
      closed = true;
      wake?.();
    });
    const deadline = Date.now() + (options.handshakeMs ?? DIRECT_HANDSHAKE_MS);
    const next = async (): Promise<DirectControlFrame> => {
      while (!frames.length) {
        if (closed) throw new DirectSessionError("closed");
        const left = deadline - Date.now();
        if (left <= 0) throw new DirectSessionError("timeout");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, left);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
      }
      return frames.shift()!;
    };
    try {
      const hello = await next();
      if (hello.t === "refuse") throw new DirectSessionError(hello.code);
      if (hello.t !== "hello") throw new DirectSessionError("bad_frame");
      if (hello.v !== DIRECT_CHANNEL_VERSION) throw new DirectSessionError("unsupported_version");
      const nonce = randomDirectNonce();
      const transcript = (kind: "client" | "pc") =>
        directTranscript(kind, {
          jti: claims.jti,
          pcNonce: hello.nonce,
          clientNonce: nonce,
          clientFingerprint: options.fingerprints.client,
          pcFingerprint: options.fingerprints.pc,
        });
      const caps = options.caps ?? DIRECT_FULL_CAPABILITIES;
      sendControl(ports, {
        t: "auth",
        v: DIRECT_CHANNEL_VERSION,
        ticket: options.ticket,
        nonce,
        caps,
        sig: await signDirect(options.key.privateKey, transcript("client")),
      });
      const welcome = await next();
      if (welcome.t === "refuse") throw new DirectSessionError(welcome.code);
      if (welcome.t !== "welcome") throw new DirectSessionError("bad_frame");
      if (!(await verifyDirect(claims.pck, transcript("pc"), welcome.sig)))
        throw new DirectSessionError("bad_signature");
      // Never more than offered, and never more than the ticket's role allows.
      const allowed = new Set(directRolePermissions(claims.role));
      const permissions = new Set(welcome.permissions.filter((p) => allowed.has(p)));
      return new DirectClientSession(
        options,
        claims,
        { pc: hello.nonce, client: nonce },
        negotiateDirectCapabilities(welcome.caps, caps),
        permissions,
      );
    } catch (error) {
      closePorts(ports);
      throw error instanceof DirectSessionError ? error : new DirectSessionError("bad_frame");
    } finally {
      offMessage();
      offClose();
    }
  }

  get claims(): DirectTicketClaims {
    return this.claimsValue;
  }

  get closed(): boolean {
    return this.closedCode !== null;
  }

  private tick(): void {
    if (Date.now() - this.lastSeen > DIRECT_IDLE_MS) {
      this.close("timeout");
      return;
    }
    sendControl(this.options.ports, { t: "ping" });
  }

  private receive(data: string | Uint8Array): void {
    let frame: DirectControlFrame;
    try {
      frame = parseDirectControlFrame(data);
    } catch {
      return;
    }
    this.lastSeen = Date.now();
    if (frame.t === "ping") sendControl(this.options.ports, { t: "pong" });
    else if (frame.t === "refuse") this.close(frame.code);
    else if (frame.t === "reauthed") {
      this.reauthWaiter?.resolve(frame.exp);
      this.reauthWaiter = undefined;
    }
  }

  /** Presents a fresh ticket for the same client key before DIRECT_SESSION_AUTH_MS runs out. */
  async reauth(ticket: string): Promise<number> {
    if (this.closed) throw new DirectSessionError("closed");
    const claims = readDirectTicket(ticket);
    if (claims.ck !== this.options.key.publicId || claims.pck !== this.claimsValue.pck)
      throw new DirectSessionError("bad_ticket");
    const sig = await signDirect(
      this.options.key.privateKey,
      directTranscript("reauth", {
        jti: claims.jti,
        pcNonce: this.nonces.pc,
        clientNonce: this.nonces.client,
        clientFingerprint: this.options.fingerprints.client,
        pcFingerprint: this.options.fingerprints.pc,
      }),
    );
    const exp = await new Promise<number>((resolve, reject) => {
      this.reauthWaiter?.reject(new DirectSessionError("closed"));
      this.reauthWaiter = { resolve, reject };
      sendControl(this.options.ports, { t: "reauth", ticket, sig });
    });
    this.claimsValue = claims;
    return exp;
  }

  call<T = unknown>(
    method: string,
    params?: unknown,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    return this.rpc.call<T>(method, params, options);
  }

  onEvent(listener: (topic: string, data: unknown, seq: number) => void): () => void {
    return this.eventListeners.add(listener);
  }

  /** The PC could not replay what this client missed: reload state through rpc. */
  onReset(listener: (seq: number) => void): () => void {
    return this.resetListeners.add(listener);
  }

  onClose(listener: (code: string | undefined) => void): () => void {
    if (this.closedCode !== null) {
      listener(this.closedCode);
      return () => undefined;
    }
    return this.closeListeners.add(listener);
  }

  get eventPosition(): number {
    return this.cursor?.position ?? 0;
  }

  upload(bytes: Uint8Array, meta: { name: string; mime?: string }): Promise<{ fileId?: string }> {
    if (!this.files || !this.permissions.has("files.write"))
      return Promise.reject(new DirectFileError("unavailable"));
    return this.files.send(bytes, meta);
  }

  /** Asks the PC for one of its files and receives it on the files channel. */
  async download(
    fileId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ bytes: Uint8Array; name: string; mime?: string }> {
    if (!this.files || !this.permissions.has("files.read"))
      throw new DirectFileError("unavailable");
    if (this.downloads.has(fileId)) throw new DirectFileError("busy");
    const received = new Promise<{ bytes: Uint8Array; offer: DirectFileOffer }>(
      (resolve, reject) => {
        this.downloads.set(fileId, { resolve, reject });
      },
    );
    // A failed call settles the download below; never leave its rejection unobserved.
    received.catch(() => undefined);
    try {
      await this.rpc.call("files.get", { fileId }, options);
      const { bytes, offer } = await received;
      return offer.mime
        ? { bytes, name: offer.name, mime: offer.mime }
        : { bytes, name: offer.name };
    } finally {
      this.downloads.delete(fileId);
    }
  }

  close(code?: string): void {
    if (this.closedCode !== null) return;
    this.closedCode = code;
    clearInterval(this.keepalive);
    this.rpc.close();
    this.cursor?.close();
    this.files?.close();
    for (const waiter of this.downloads.values()) waiter.reject(new DirectFileError("closed"));
    this.downloads.clear();
    this.reauthWaiter?.reject(new DirectSessionError("closed"));
    for (const stop of this.stop.splice(0)) stop();
    closePorts(this.options.ports);
    this.closeListeners.emit(code);
    this.closeListeners.clear();
  }
}
