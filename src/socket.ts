import { EventEmitter } from "node:events";
import { HubConnectionState, type HubConnection } from "@microsoft/signalr";

/** Socket lifecycle events, named as socket.io names them. */
export const SocketEvents = {
  Connect: "connect",
  Disconnect: "disconnect",
  ConnectError: "connect_error",
  Error: "error",
} as const;

const lifecycle = new Set<string>(Object.values(SocketEvents));

/** Every event the gateway's hub sends. */
export const hubEvents = [
  "update",
  "userConnected",
  "userDisconnected",
  "userStateChanged",
  "userTextMessage",
  "channelCreated",
  "channelRemoved",
  "channelStateChanged",
  "context",
  "authAttempt",
] as const;

type Listener = (...args: any[]) => void;

/**
 * The gateway's SignalR connection behind the socket.io-style surface that
 * murmur-sync-client exposed as `sync.socket`: on/off/once for hub events and
 * connect/disconnect/connect_error, onAny, connected and id. The raw SignalR
 * connection is `hub`.
 */
export default class HubSocket {
  readonly hub: HubConnection;
  private readonly lifecycleEvents = new EventEmitter();
  private readonly anyListeners = new Set<(event: string, ...args: any[]) => void>();
  private readonly wrappers = new Map<string, Map<Listener, Listener>>();

  constructor(hub: HubConnection) {
    this.hub = hub;
    // SignalR has no catch-all handler, so feed onAny from every known event.
    for (const event of hubEvents) {
      hub.on(event, (...args: unknown[]) => {
        for (const listener of this.anyListeners) listener(event, ...args);
      });
    }
  }

  /** Whether the connection is up. */
  get connected() {
    return this.hub.state === HubConnectionState.Connected;
  }

  /** The connection's ID, while connected. */
  get id() {
    return this.hub.connectionId ?? undefined;
  }

  on(event: string, listener: Listener): this {
    if (lifecycle.has(event)) {
      this.lifecycleEvents.on(event, listener);
      return this;
    }

    // SignalR treats a handler's return value as a client result; always return undefined.
    const wrapper: Listener = (...args) => {
      listener(...args);
    };
    let byListener = this.wrappers.get(event);
    if (!byListener) this.wrappers.set(event, (byListener = new Map()));
    byListener.set(listener, wrapper);
    this.hub.on(event, wrapper);
    return this;
  }

  once(event: string, listener: Listener): this {
    const once: Listener = (...args) => {
      this.off(event, once);
      listener(...args);
    };
    return this.on(event, once);
  }

  /** Removes a listener, or every listener for the event if none is given. */
  off(event: string, listener?: Listener): this {
    if (lifecycle.has(event)) {
      if (listener) this.lifecycleEvents.off(event, listener);
      else this.lifecycleEvents.removeAllListeners(event);
      return this;
    }

    const byListener = this.wrappers.get(event);
    if (!byListener) return this;
    const targets = listener ? [listener] : [...byListener.keys()];
    for (const target of targets) {
      const wrapper = byListener.get(target);
      if (wrapper) this.hub.off(event, wrapper);
      byListener.delete(target);
    }
    return this;
  }

  /** Listens to every hub event, as (event, ...args). */
  onAny(listener: (event: string, ...args: any[]) => void): this {
    this.anyListeners.add(listener);
    return this;
  }

  offAny(listener?: (event: string, ...args: any[]) => void): this {
    if (listener) this.anyListeners.delete(listener);
    else this.anyListeners.clear();
    return this;
  }

  /** @internal Raised by MumbleSync as the connection changes. */
  emitLifecycle(event: (typeof SocketEvents)[keyof typeof SocketEvents], ...args: unknown[]) {
    // EventEmitter throws on an unheard "error"; socket.io doesn't.
    if (this.lifecycleEvents.listenerCount(event) > 0) this.lifecycleEvents.emit(event, ...args);
  }
}
