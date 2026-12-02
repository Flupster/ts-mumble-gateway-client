import { EventEmitter } from "node:events";
import {
  toChannel,
  toContext,
  toTextMessage,
  toUpdate,
  toUser,
  type GatewayChannel,
  type GatewayContext,
  type GatewayUpdate,
  type GatewayUser,
} from "./mapping.js";
import type HubSocket from "./socket.js";
import type { ContextAction, MumbleChannel, MumbleUpdate, MumbleUser, TextMessage } from "./types.js";

export enum Events {
  AuthAttempt = "authAttempt",
  Update = "update",
  Context = "context",
  UserConnected = "userConnected",
  UserStateChanged = "userStateChanged",
  UserDisconnected = "userDisconnected",
  UserTextMessage = "userTextMessage",
  ChannelCreated = "channelCreated",
  ChannelStateChanged = "channelStateChanged",
  ChannelRemoved = "channelRemoved",
}

interface MumbleEventManager {
  on(event: Events.AuthAttempt, listener: (username: string, password: string) => void): this;
  on(event: Events.Update, listener: (update: MumbleUpdate) => void): this;
  on(event: Events.Context, listener: (event: ContextAction) => void): this;
  on(event: Events.UserConnected, listener: (user: MumbleUser) => void): this;
  on(event: Events.UserDisconnected, listener: (user: MumbleUser) => void): this;
  on(event: Events.UserStateChanged, listener: (user: MumbleUser) => void): this;
  on(event: Events.UserTextMessage, listener: (user: MumbleUser, message: TextMessage) => void): this;
  on(event: Events.ChannelCreated, listener: (channel: MumbleChannel) => void): this;
  on(event: Events.ChannelRemoved, listener: (channel: MumbleChannel) => void): this;
  on(event: Events.ChannelStateChanged, listener: (channel: MumbleChannel) => void): this;
}

/**
 * Turns the gateway's hub events into murmur-sync-client's raw events: payloads are
 * unwrapped from { state, message } and converted to the old field names.
 */
class MumbleEventManager extends EventEmitter {
  /** The connection to the gateway's /hub. */
  readonly socket: HubSocket;

  constructor(socket: HubSocket) {
    super();
    this.socket = socket;

    const on = <T>(event: Events, handler: (payload: T) => void) => socket.on(event, handler);

    on<{ username: string; password: string }>(Events.AuthAttempt, (e) =>
      this.emit(Events.AuthAttempt, e.username, e.password),
    );
    on<GatewayUpdate>(Events.Update, (e) => this.emit(Events.Update, toUpdate(e)));
    on<GatewayContext>(Events.Context, (e) => this.emit(Events.Context, toContext(e)));

    for (const event of [Events.UserConnected, Events.UserStateChanged, Events.UserDisconnected]) {
      on<{ state: GatewayUser }>(event, (e) => this.emit(event, toUser(e.state)));
    }
    on<{ state: GatewayUser; message: TextMessage }>(Events.UserTextMessage, (e) =>
      this.emit(Events.UserTextMessage, toUser(e.state), toTextMessage(e.message)),
    );

    for (const event of [Events.ChannelCreated, Events.ChannelStateChanged, Events.ChannelRemoved]) {
      on<{ state: GatewayChannel }>(event, (e) => this.emit(event, toChannel(e.state)));
    }
  }
}

export default MumbleEventManager;
