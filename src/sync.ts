import { EventEmitter } from "node:events";
import { HubConnectionBuilder, HubConnectionState, LogLevel } from "@microsoft/signalr";
import MumbleApi, { parseGatewayUrl } from "./api.js";
import MumbleAuth from "./auth.js";
import MumbleEventManager, { Events as ManagerEvents } from "./events.js";
import HubSocket, { SocketEvents } from "./socket.js";
import Channel from "./models/channel.js";
import Server from "./models/server.js";
import User from "./models/user.js";
import type { MumbleChannel, MumbleUser, TextMessage } from "./types.js";

export type ContextActionData = {
  action: string;
  /** The user who clicked the action. */
  issuer: User;
  /** The target user. Only set for user-scoped actions (undefined otherwise, as in murmur-sync-client). */
  user: User;
  /** The target channel. Only set for channel-scoped actions (undefined otherwise, as in murmur-sync-client). */
  channel: Channel;
};

export enum Events {
  AuthAttempt = "authAttempt",

  UserConnected = "userConnected",
  UserStateChanged = "userStateChanged",
  UserDisconnected = "userDisconnected",
  UserTextMessage = "userTextMessage",
  ChannelCreated = "channelCreated",
  ChannelStateChanged = "channelStateChanged",
  ChannelRemoved = "channelRemoved",

  UserChannelChanged = "userChannelChanged",
  UserMuteChanged = "userMuteChanged",
  UserDeafChanged = "userDeafChanged",
  UserSuppressChanged = "userSuppressChanged",
  UserSelfMuteChanged = "userSelfMuteChanged",
  UserSelfDeafChanged = "userSelfDeafChanged",
  UserPrioritySpeakerChanged = "userPrioritySpeakerChanged",
  UserRecordingChanged = "userRecordingChanged",
  UserCommentChanged = "userCommentChanged",
  UserNameChanged = "userNameChanged",

  Ready = "ready",

  /** Connection to the gateway lost or couldn't be made; it keeps retrying. Once per outage. */
  Disconnected = "disconnected",
  /** Connection to the gateway re-established. A fresh snapshot follows. */
  Reconnected = "reconnected",

  All = "*",
}

export interface MumbleSyncOptions {
  /** REST request timeout in milliseconds. Default 5000. */
  timeout?: number;
  /** API token. Defaults to the one in the URL, as in http://TOKEN@host:8000. */
  token?: string;
  /** SignalR client log level. Default LogLevel.None: connection problems are reported by the Disconnected event. */
  logLevel?: LogLevel;
  /** Connect to the hub straight away. Default true; otherwise call connect(). */
  autoConnect?: boolean;
}

interface MumbleSync {
  /** Authentication attempt to the server */
  on(event: Events.AuthAttempt, listener: (username: string, password: string) => void): this;
  /** User connected to the server */
  on(event: Events.UserConnected, listener: (user: User) => void): this;
  /** User disconnected from the server */
  on(event: Events.UserDisconnected, listener: (user: User) => void): this;
  /** User state changed, example: channel changed, name changed, muted, deafened... etc etc */
  on(event: Events.UserStateChanged, listener: (user: User, oldUser: User) => void): this;
  /** User sent a message */
  on(event: Events.UserTextMessage, listener: (user: User, message: TextMessage) => void): this;
  /** A channel was created */
  on(event: Events.ChannelCreated, listener: (channel: Channel) => void): this;
  /** A channel was removed */
  on(event: Events.ChannelRemoved, listener: (channel: Channel) => void): this;
  /** A channel state changed, example: name changed, description changed... etc etc */
  on(event: Events.ChannelStateChanged, listener: (channel: Channel, oldChannel: Channel) => void): this;
  /** User changed channel */
  on(event: Events.UserChannelChanged, listener: (user: User, newChannel: Channel, oldChannel: Channel) => void): this;
  /** User was muted */
  on(event: Events.UserMuteChanged, listener: (user: User) => void): this;
  /** User was deafened */
  on(event: Events.UserDeafChanged, listener: (user: User) => void): this;
  /** User became suppressed */
  on(event: Events.UserSuppressChanged, listener: (user: User) => void): this;
  /** User muted themselves */
  on(event: Events.UserSelfMuteChanged, listener: (user: User) => void): this;
  /** User deafened themselves */
  on(event: Events.UserSelfDeafChanged, listener: (user: User) => void): this;
  /** User became a priority speaker */
  on(event: Events.UserPrioritySpeakerChanged, listener: (user: User) => void): this;
  /** User started recording */
  on(event: Events.UserRecordingChanged, listener: (user: User) => void): this;
  /** User changed their comment */
  on(event: Events.UserCommentChanged, listener: (user: User) => void): this;
  /** User changed their name */
  on(event: Events.UserNameChanged, listener: (user: User) => void): this;

  /** The sync is ready to use and has data */
  on(event: Events.Ready, listener: () => void): this;
  /** Lost (or couldn't make) the connection to the gateway. Once per outage; it keeps retrying. */
  on(event: Events.Disconnected, listener: (error?: Error) => void): this;
  /** Reconnected to the gateway */
  on(event: Events.Reconnected, listener: () => void): this;

  /** All events */
  on(event: Events.All, listener: (type: string, data: unknown[]) => void): this;

  /** Context action event, under the action's name */
  on(event: string, listener: (data: ContextActionData) => void): this;
}

/**
 * Keeps a live copy of the server's users and channels from MumbleGateway's hub,
 * and raises events as they change.
 */
class MumbleSync extends EventEmitter {
  /** The connection to the gateway's /hub, with a socket.io-style API. The raw SignalR connection is socket.hub. */
  readonly socket: HubSocket;
  readonly manager: MumbleEventManager;
  readonly api: MumbleApi;
  readonly auth: MumbleAuth;
  readonly server: Server;
  /**
   * Connected users, by registered user ID, as in murmur-sync-client. Someone
   * connected more than once appears under their newest session. Anonymous users
   * all have ID -1, so only the newest of them is here; see `sessions`.
   */
  readonly users = new Map<number, User>();
  /** Every connection, by session ID: includes each anonymous user and every session of a user connected twice. */
  readonly sessions = new Map<number, User>();
  /** Channels, by channel ID. */
  readonly channels = new Map<number, Channel>();
  ready = false;

  private closed = false;
  private outage = false;
  private starting: Promise<void> | null = null;

  /** @param hostname the gateway's URL, with the API token as the username: http://TOKEN@localhost:8000 */
  constructor(hostname: string, options: MumbleSyncOptions = {}) {
    super();
    const parsed = parseGatewayUrl(hostname);
    const baseUrl = parsed.baseUrl;
    const token = options.token ?? parsed.token;

    const hub = new HubConnectionBuilder()
      // SignalR sends the token as a Bearer header, or as ?access_token= where it can't (WebSockets).
      .withUrl(`${baseUrl}/hub`, token ? { accessTokenFactory: () => token } : {})
      .withAutomaticReconnect({ nextRetryDelayInMilliseconds: (r) => retryDelay(r.previousRetryCount) })
      .configureLogging(options.logLevel ?? LogLevel.None)
      .build();
    this.socket = new HubSocket(hub);
    this.manager = new MumbleEventManager(this.socket);
    this.api = new MumbleApi(baseUrl, { timeout: options.timeout, token });
    this.auth = new MumbleAuth(this);
    this.server = new Server(this);

    this.handleEvents();
    this.on(Events.UserStateChanged, this.stateChangeHandler.bind(this));

    if (options.autoConnect ?? true) void this.connect();
  }

  /** The raw SignalR connection. Same as socket.hub. */
  get connection() {
    return this.socket.hub;
  }

  /** Whether the hub connection is currently up. */
  get connected() {
    return this.socket.connected;
  }

  /**
   * Connects to the hub, retrying until it succeeds or close() is called.
   * Resolves once connected; the Ready event follows with the first snapshot.
   */
  connect(): Promise<void> {
    this.closed = false;
    this.starting ??= this.startLoop().finally(() => (this.starting = null));
    return this.starting;
  }

  /** Resolves once the first snapshot has arrived (immediately if it already has). */
  waitUntilReady(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve) => this.once(Events.Ready, () => resolve()));
  }

  /** Disconnects from the hub and stops reconnecting. */
  async close() {
    this.closed = true;
    await this.socket.hub.stop();
  }

  /** Forces an update of the user/channel cache */
  async update() {
    const [users, channels] = await Promise.all([this.api.getUsers(), this.api.getChannels()]);
    this.applySnapshot(users, channels);
  }

  /** Finds a connected user by name (case-sensitive). */
  getUserByName(name: string) {
    return [...this.sessions.values()].find((user) => user.name === name);
  }

  /** Finds a connected user by registered user ID. Same as `users.get(userid)`. */
  getUserByUserId(userid: number) {
    return this.users.get(userid);
  }

  /** Finds a connection by session ID. Same as `sessions.get(session)`. */
  getUserBySession(session: number) {
    return this.sessions.get(session);
  }

  /** Every connection with this user ID: several if they're connected more than once (or for -1, anonymous). */
  getUsersByUserId(userid: number) {
    return [...this.sessions.values()].filter((user) => user.userid === userid);
  }

  /** Finds a channel by name. */
  getChannelByName(name: string) {
    return [...this.channels.values()].find((channel) => channel.name === name);
  }

  private async startLoop() {
    for (let attempt = 0; !this.closed; attempt++) {
      try {
        await this.socket.hub.start();
        this.outage = false;
        this.socket.emitLifecycle(SocketEvents.Connect);
        return;
      } catch (error) {
        if (this.closed || this.socket.hub.state !== HubConnectionState.Disconnected) return;
        this.socket.emitLifecycle(SocketEvents.ConnectError, error);
        this.disconnected(error as Error);
        await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)));
      }
    }
  }

  /** Adds or updates a connection. users points at the newest session for each user ID. */
  private track(user: User) {
    this.sessions.set(user.session, user);
    const current = this.users.get(user.userid);
    if (!current || current.session <= user.session) this.users.set(user.userid, user);
  }

  /** Removes a connection; if it was the one in users, falls back to that user's newest other session. */
  private untrack(session: number) {
    const user = this.sessions.get(session);
    if (!user) return;
    this.sessions.delete(session);
    if (this.users.get(user.userid)?.session !== session) return;

    const remaining = this.getUsersByUserId(user.userid).sort((a, b) => b.session - a.session)[0];
    if (remaining) this.users.set(user.userid, remaining);
    else this.users.delete(user.userid);
  }

  private disconnected(error?: Error) {
    if (this.outage) return;
    this.outage = true;
    this.socket.emitLifecycle(SocketEvents.Disconnect, error?.message ?? "transport close");
    this.emit(Events.Disconnected, error);
  }

  private applySnapshot(users: MumbleUser[], channels: MumbleChannel[]) {
    // Replace contents rather than the maps, so references to them stay valid.
    this.sessions.clear();
    this.users.clear();
    for (const state of users) this.track(new User(state, this));
    this.channels.clear();
    for (const channel of channels) this.channels.set(channel.id, new Channel(channel, this));
  }

  private handleEvents() {
    const hub = this.socket.hub;
    hub.onreconnecting((error) => this.disconnected(error));
    hub.onreconnected(() => {
      this.outage = false;
      this.socket.emitLifecycle(SocketEvents.Connect);
      this.emit(Events.Reconnected);
    });
    hub.onclose((error) => {
      // Automatic reconnect never gives up, so this is close() or the server ending the connection.
      if (this.closed) return;
      this.disconnected(error);
      void this.connect();
    });

    // users
    this.manager.on(ManagerEvents.UserConnected, (state) => {
      const user = new User(state, this);
      this.track(user);
      this.emit(Events.UserConnected, user);
    });

    this.manager.on(ManagerEvents.UserDisconnected, (state) => {
      const user = new User(state, this);
      this.untrack(state.session);
      this.emit(Events.UserDisconnected, user);
    });

    this.manager.on(ManagerEvents.UserStateChanged, (state) => {
      const user = new User(state, this);
      // Without a cached copy there's nothing to compare, so the user stands in for
      // their old self: no derived events fire, and oldUser is never undefined.
      const oldUser = this.sessions.get(state.session) ?? user;
      this.track(user);
      this.emit(Events.UserStateChanged, user, oldUser);
    });

    this.manager.on(ManagerEvents.UserTextMessage, (state, message) => {
      const user = this.sessions.get(state.session) ?? new User(state, this);
      this.emit(Events.UserTextMessage, user, message);
    });

    // Channels
    this.manager.on(ManagerEvents.ChannelCreated, (state) => {
      const channel = new Channel(state, this);
      this.channels.set(state.id, channel);
      this.emit(Events.ChannelCreated, channel);
    });

    this.manager.on(ManagerEvents.ChannelRemoved, (state) => {
      const channel = this.channels.get(state.id) ?? new Channel(state, this);
      this.channels.delete(state.id);
      this.emit(Events.ChannelRemoved, channel);
    });

    this.manager.on(ManagerEvents.ChannelStateChanged, (state) => {
      const channel = new Channel(state, this);
      const oldChannel = this.channels.get(state.id) ?? channel;
      this.channels.set(state.id, channel);
      this.emit(Events.ChannelStateChanged, channel, oldChannel);
    });

    // Misc
    this.manager.on(ManagerEvents.Context, (context) => {
      const action = context.action;
      const issuer = this.sessions.get(context.user.session) ?? new User(context.user, this);
      const user = context.session > 0 ? this.sessions.get(context.session) : undefined;
      const channel = context.channel >= 0 ? this.channels.get(context.channel) : undefined;
      this.emit(action, { action, issuer, user, channel } as ContextActionData);
    });

    this.manager.on(ManagerEvents.AuthAttempt, (username, password) => {
      this.emit(Events.AuthAttempt, username, password);
    });

    this.manager.on(ManagerEvents.Update, (update) => {
      this.applySnapshot(update.users, update.channels);

      if (!this.ready) {
        this.ready = true;
        this.emit(Events.Ready);
      }
    });
  }

  private stateChangeHandler(user: User, oldUser: User) {
    if (user.channel !== oldUser.channel) {
      this.emit(Events.UserChannelChanged, user, user.getChannel(), oldUser.getChannel());
    }

    if (user.mute !== oldUser.mute) {
      this.emit(Events.UserMuteChanged, user);
    }

    if (user.deaf !== oldUser.deaf) {
      this.emit(Events.UserDeafChanged, user);
    }

    if (user.suppress !== oldUser.suppress) {
      this.emit(Events.UserSuppressChanged, user);
    }

    if (user.selfMute !== oldUser.selfMute) {
      this.emit(Events.UserSelfMuteChanged, user);
    }

    if (user.selfDeaf !== oldUser.selfDeaf) {
      this.emit(Events.UserSelfDeafChanged, user);
    }

    if (user.prioritySpeaker !== oldUser.prioritySpeaker) {
      this.emit(Events.UserPrioritySpeakerChanged, user);
    }

    if (user.recording !== oldUser.recording) {
      this.emit(Events.UserRecordingChanged, user);
    }

    if (user.comment !== oldUser.comment) {
      this.emit(Events.UserCommentChanged, user);
    }

    if (user.name !== oldUser.name) {
      this.emit(Events.UserNameChanged, user);
    }
  }

  override emit(type: string | symbol, ...args: unknown[]) {
    super.emit(Events.All, type, args);
    return super.emit(type, ...args) || super.emit("", ...args);
  }
}

/** 0s, 1s, 2s, 4s, 8s, then every 10s. */
function retryDelay(previousRetries: number) {
  return previousRetries === 0 ? 0 : Math.min(1000 * 2 ** (previousRetries - 1), 10_000);
}

export default MumbleSync;
