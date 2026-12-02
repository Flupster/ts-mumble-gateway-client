import type { Server, ServerWebSocket } from "bun";
import type { GatewayChannel, GatewayUser } from "../src/mapping";

const RS = "\x1e"; // SignalR record separator

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  authorization: string | null;
}

type Reply = { status?: number; body?: unknown };

/**
 * Stands in for MumbleGateway: records REST calls and answers them from canned
 * replies, and speaks SignalR's JSON hub protocol so tests can push events.
 */
export class FakeGateway {
  readonly requests: RecordedRequest[] = [];
  private readonly replies = new Map<string, Reply>();
  private readonly sockets = new Set<ServerWebSocket<unknown>>();
  private readonly server: Server<unknown>;
  private handshakeWaiters: (() => void)[] = [];

  /** Snapshot sent as "update" when a hub client connects, like the real hub. */
  snapshot: { users: GatewayUser[]; channels: GatewayChannel[] } = { users: [], channels: [] };

  /** @param token if set, every request must carry it, as the real gateway requires (else 401). */
  constructor(port = 0, readonly token?: string) {
    this.server = Bun.serve({
      port,
      fetch: async (req, server) => {
        const url = new URL(req.url);
        if (this.token !== undefined && !this.authorized(req, url)) {
          return new Response(null, { status: 401, headers: { "WWW-Authenticate": 'Basic realm="MumbleGateway"' } });
        }
        if (url.pathname === "/hub/negotiate") {
          return Response.json({
            negotiateVersion: 1,
            connectionId: "fake",
            connectionToken: "fake-token",
            availableTransports: [{ transport: "WebSockets", transferFormats: ["Text", "Binary"] }],
          });
        }
        if (url.pathname === "/hub") {
          return server.upgrade(req, { data: undefined }) ? undefined : new Response("upgrade failed", { status: 400 });
        }

        const text = await req.text();
        const path = url.pathname.replace(/^\/api/, "") + url.search;
        this.requests.push({
          method: req.method,
          path,
          body: text ? JSON.parse(text) : undefined,
          authorization: req.headers.get("authorization"),
        });

        const reply = this.replies.get(`${req.method} ${path}`) ?? this.defaultReply(req.method, path);
        const status = reply.status ?? 200;
        if (reply.body === undefined) return new Response(null, { status });
        const contentType = status >= 400 ? "application/problem+json" : "application/json";
        return new Response(JSON.stringify(reply.body), { status, headers: { "Content-Type": contentType } });
      },
      websocket: {
        open: (ws) => void this.sockets.add(ws),
        close: (ws) => void this.sockets.delete(ws),
        message: (ws, message) => {
          for (const frame of String(message).split(RS)) {
            if (frame.includes('"protocol"')) {
              ws.send("{}" + RS);
              this.sendTo(ws, "update", this.snapshot);
              this.handshakeWaiters.splice(0).forEach((resolve) => resolve());
            }
          }
        },
      },
    });
  }

  // PATCH answers with an entity, like the real gateway; anything else unset is 204.
  private defaultReply(method: string, path: string): Reply {
    const user = /^\/users\/(\d+)$/.exec(path);
    if (method === "PATCH" && user) return { body: gatewayUser({ session: Number(user[1]) }) };
    const channel = /^\/channels\/(\d+)$/.exec(path);
    if (method === "PATCH" && channel) return { body: gatewayChannel({ id: Number(channel[1]) }) };
    return { status: 204 };
  }

  // Same rules as the gateway: Bearer anywhere, ?access_token= on the hub only.
  private authorized(req: Request, url: URL) {
    if (req.headers.get("authorization") === `Bearer ${this.token}`) return true;
    return url.pathname.startsWith("/hub") && url.searchParams.get("access_token") === this.token;
  }

  get port() {
    return this.server.port!;
  }

  get url() {
    return `http://localhost:${this.server.port}`;
  }

  /** Sets the reply for "METHOD /path?query" (path relative to /api). Unset routes get 204. */
  reply(route: string, body?: unknown, status = 200) {
    this.replies.set(route, { body, status });
  }

  /** The last recorded request, or throws. */
  last() {
    const request = this.requests.at(-1);
    if (!request) throw new Error("no requests recorded");
    return request;
  }

  /** Resolves when the next hub client completes its handshake. */
  nextHandshake() {
    return new Promise<void>((resolve) => this.handshakeWaiters.push(resolve));
  }

  /** Invokes a client method on every connected hub client. */
  send(target: string, ...args: unknown[]) {
    for (const ws of this.sockets) this.sendTo(ws, target, ...args);
  }

  /** Drops every hub connection, as a gateway restart would. */
  dropConnections() {
    for (const ws of this.sockets) ws.close(1011, "gone");
  }

  stop() {
    this.server.stop(true);
  }

  private sendTo(ws: ServerWebSocket<unknown>, target: string, ...args: unknown[]) {
    ws.send(JSON.stringify({ type: 1, target, arguments: args }) + RS);
  }
}

let nextSession = 1;

export function gatewayUser(overrides: Partial<GatewayUser> = {}): GatewayUser {
  return {
    session: nextSession++,
    userId: -1,
    name: "user",
    channel: 0,
    mute: false,
    deaf: false,
    suppress: false,
    prioritySpeaker: false,
    selfMute: false,
    selfDeaf: false,
    recording: false,
    onlineSeconds: 10,
    idleSeconds: 2,
    bytesPerSecond: 0,
    version: "1.5.0",
    release: "1.5.0",
    os: "Linux",
    osVersion: "6",
    identity: "",
    context: "",
    comment: "",
    address: "192.168.1.10",
    tcpOnly: false,
    udpPing: 1.5,
    tcpPing: 2.5,
    ...overrides,
  };
}

export function gatewayChannel(overrides: Partial<GatewayChannel> = {}): GatewayChannel {
  return { id: 0, name: "Root", parent: -1, links: [], description: "", temporary: false, position: 0, ...overrides };
}
