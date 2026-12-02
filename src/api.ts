import type { AuthUser } from "./auth.js";
import {
  toAcl,
  toBan,
  toChannel,
  toLogEntry,
  toServer,
  toTree,
  toUser,
  toUserInfo,
  type GatewayAcl,
  type GatewayBan,
  type GatewayChannel,
  type GatewayLogEntry,
  type GatewayRegistration,
  type GatewayServer,
  type GatewayTree,
  type GatewayUser,
} from "./mapping.js";
import type {
  Config,
  MumbleACL,
  MumbleBan,
  MumbleChannel,
  MumbleLogEntry,
  MumbleUser,
  Server,
  Tree,
  UserInfo,
} from "./types.js";

export enum ContextActionScope {
  ServerContext = 1,
  ChannelContext = 2,
  UserContext = 4,
}

export interface MumbleApiOptions {
  /** Request timeout in milliseconds. Default 5000. */
  timeout?: number;
  /** API token. Defaults to the one in the URL, as in http://TOKEN@host:8000. */
  token?: string;
}

/** RFC 7807 problem details, as MumbleGateway returns them for errors. */
export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  [key: string]: unknown;
}

/**
 * A non-2xx response from the gateway. `response` mirrors the axios error shape
 * (`e.response.status`, `e.response.data`) that murmur-sync-client threw.
 */
export class MumbleApiError extends Error {
  readonly status: number;
  readonly problem: ProblemDetails | null;
  readonly response: { status: number; data: unknown };

  constructor(method: string, url: string, status: number, data: unknown) {
    const problem = data && typeof data === "object" ? (data as ProblemDetails) : null;
    const reason = problem?.detail ?? problem?.title ?? (typeof data === "string" && data ? data : "");
    super(`${method} ${url} failed with ${status}${reason ? `: ${reason}` : ""}`);
    this.name = "MumbleApiError";
    this.status = status;
    this.problem = problem;
    this.response = { status, data };
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const path = (strings: TemplateStringsArray, ...values: (string | number)[]) =>
  strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(String(values[i])) : ""), "");

/** Typed wrapper over MumbleGateway's REST API (/api). Same methods as murmur-sync-client's MumbleApi. */
export default class MumbleApi {
  /** The gateway's base URL without credentials, e.g. http://localhost:8000. */
  readonly baseUrl: string;
  timeout: number;
  readonly #token: string | undefined;

  /** @param hostname the gateway's URL, with the API token as the username: http://TOKEN@localhost:8000 */
  constructor(hostname: string, options: MumbleApiOptions = {}) {
    const { baseUrl, token } = parseGatewayUrl(hostname);
    this.baseUrl = baseUrl;
    this.#token = options.token ?? token;
    this.timeout = options.timeout ?? 5000;
  }

  // Server stuff
  async getServer(): Promise<Server> {
    return toServer(await this.request<GatewayServer>("GET", "/server"));
  }

  async getServerId(): Promise<number> {
    return (await this.request<GatewayServer>("GET", "/server")).id;
  }

  async getTree(): Promise<Tree> {
    return toTree(await this.request<GatewayTree>("GET", "/server/tree"));
  }

  async getBans(): Promise<MumbleBan[]> {
    return (await this.request<GatewayBan[]>("GET", "/server/bans")).map(toBan);
  }

  /** Log entries, newest first. Omit count for everything from offset on. */
  async getLog(offset = 0, count?: number): Promise<MumbleLogEntry[]> {
    const query = new URLSearchParams({ offset: String(offset) });
    if (count !== undefined) query.set("count", String(count));
    return (await this.request<GatewayLogEntry[]>("GET", `/server/log?${query}`)).map(toLogEntry);
  }

  /** User IDs to names. Unknown IDs map to "". */
  async getUsernames(ids: number[]): Promise<Record<string, string>> {
    const response = await this.request<{ names: Record<string, string> }>("POST", "/registrations/lookup", { ids });
    return response.names;
  }

  /** Names to user IDs. Unknown names map to a negative ID. */
  async getUserids(usernames: string[]): Promise<Record<string, number>> {
    const response = await this.request<{ ids: Record<string, number> }>("POST", "/registrations/lookup", {
      names: usernames,
    });
    return response.ids;
  }

  /** Registered users in Murmur's database, user ID to name. filter is a SQL LIKE pattern (% wildcard). */
  async getRegisteredUsers(filter = ""): Promise<Record<string, string>> {
    const users = await this.request<{ userId: number; name: string }[]>(
      "GET",
      `/registrations?${new URLSearchParams({ filter })}`,
    );
    return Object.fromEntries(users.map((u) => [String(u.userId), u.name]));
  }

  async getRegisteredUser(userid: number): Promise<UserInfo> {
    return toUserInfo(await this.request<GatewayRegistration>("GET", path`/registrations/${userid}`));
  }

  // User stuff
  async getUsers(): Promise<MumbleUser[]> {
    return (await this.request<GatewayUser[]>("GET", "/users")).map(toUser);
  }

  async getUser(session: number): Promise<MumbleUser> {
    return toUser(await this.request<GatewayUser>("GET", path`/users/${session}`));
  }

  /** Changes mute, deaf, suppress, prioritySpeaker, channel, name and/or comment. Returns the new state. */
  async updateUserState(session: number, user: Partial<MumbleUser>): Promise<MumbleUser> {
    const { mute, deaf, suppress, prioritySpeaker, channel, name, comment } = user;
    const body = { mute, deaf, suppress, prioritySpeaker, channel, name, comment };
    return toUser(await this.request<GatewayUser>("PATCH", path`/users/${session}`, body));
  }

  async sendUserMessage(session: number, message: string): Promise<void> {
    await this.request("POST", path`/users/${session}/messages`, { text: message });
  }

  async kickUser(session: number, reason: string): Promise<void> {
    await this.request("DELETE", `${path`/users/${session}`}?${new URLSearchParams({ reason })}`);
  }

  /** The user's certificate chain, DER-encoded as base64. Empty if they have none. */
  async getCertificateList(session: number): Promise<string[]> {
    return this.request<string[]>("GET", path`/users/${session}/certificates`);
  }

  async addUserToGroup(session: number, channel: number, group: string): Promise<void> {
    await this.request("PUT", path`/users/${session}/groups/${channel}/${group}`);
  }

  async removeUserFromGroup(session: number, channel: number, group: string): Promise<void> {
    await this.request("DELETE", path`/users/${session}/groups/${channel}/${group}`);
  }

  /** The user's effective permission bitmask in the channel. */
  async getUserPermissions(session: number, channel: number): Promise<number> {
    return (await this.request<{ effective: number }>("GET", path`/users/${session}/permissions/${channel}`)).effective;
  }

  async hasPermissions(session: number, channel: number, bitmask: number): Promise<boolean> {
    const response = await this.request<{ allowed: boolean | null }>(
      "GET",
      `${path`/users/${session}/permissions/${channel}`}?check=${bitmask}`,
    );
    return response.allowed === true;
  }

  // Channel stuff
  async getChannels(): Promise<MumbleChannel[]> {
    return (await this.request<GatewayChannel[]>("GET", "/channels")).map(toChannel);
  }

  async getChannel(id: number): Promise<MumbleChannel> {
    return toChannel(await this.request<GatewayChannel>("GET", path`/channels/${id}`));
  }

  /** Changes name, parent, links, description, temporary and/or position. Returns the new state. */
  async updateChannelState(id: number, channel: Partial<MumbleChannel>): Promise<MumbleChannel> {
    const { name, parent, links, description, temporary, position } = channel;
    const body = { name, parent, links, description, temporary, position };
    return toChannel(await this.request<GatewayChannel>("PATCH", path`/channels/${id}`, body));
  }

  async createChannel(name: string, parent: number): Promise<MumbleChannel> {
    return toChannel(await this.request<GatewayChannel>("POST", "/channels", { name, parent }));
  }

  async removeChannel(id: number): Promise<void> {
    await this.request("DELETE", path`/channels/${id}`);
  }

  async sendChannelMessage(id: number, message: string, tree = false): Promise<void> {
    await this.request("POST", path`/channels/${id}/messages`, { text: message, tree });
  }

  async getACL(id: number): Promise<MumbleACL> {
    return toAcl(await this.request<GatewayAcl>("GET", path`/channels/${id}/acl`));
  }

  // Auth stuff
  async getAuthUsers(): Promise<AuthUser[]> {
    return this.request<AuthUser[]>("GET", "/auth/users");
  }

  /** Inserts or replaces users by username. Others are left alone. */
  async updateAuthUser(users: AuthUser[]): Promise<void> {
    await this.request("PUT", "/auth/users", users);
  }

  async deleteAuthUser(user: Pick<AuthUser, "username">): Promise<void> {
    await this.request("DELETE", path`/auth/users/${user.username}`);
  }

  /** Deletes every auth user. */
  async flushAuthCache(): Promise<void> {
    await this.request("DELETE", "/auth/users");
  }

  // Config stuff
  async getConfig(): Promise<Partial<Config>> {
    return this.request<Config>("GET", "/config");
  }

  async getDefaultConfig(): Promise<Partial<Config>> {
    return this.request<Config>("GET", "/config/default");
  }

  async getConfKey(key: string): Promise<string> {
    return (await this.request<{ value: string }>("GET", path`/config/${key}`)).value;
  }

  async setConfKey(key: string, value: string): Promise<void> {
    await this.request("PUT", path`/config/${key}`, { value });
  }

  /** Unsets a key, so the server falls back to its default. */
  async deleteConfKey(key: string): Promise<void> {
    await this.request("DELETE", path`/config/${key}`);
  }

  // Other stuff
  async sendWelcomeMessage(sessionids: number[]): Promise<void> {
    await this.request("POST", "/server/welcome-message", { sessions: sessionids });
  }

  async addContextAction(session: number, action: string, text: string, scope: ContextActionScope): Promise<void> {
    await this.request("POST", "/context-actions", { session, action, text, scope });
  }

  async setSuperuserPassword(password: string): Promise<void> {
    await this.request("PUT", "/server/superuser-password", { password });
  }

  /** Channels the user is listening to. */
  async getListenerChannels(session: number): Promise<number[]> {
    return this.request<number[]>("GET", path`/users/${session}/listening`);
  }

  /** Sessions of users listening to the channel. */
  async getListenerUsers(channel: number): Promise<number[]> {
    return this.request<number[]>("GET", path`/channels/${channel}/listeners`);
  }

  async getIsListening(session: number, channel: number): Promise<boolean> {
    try {
      await this.request("GET", path`/users/${session}/listening/${channel}`);
      return true;
    } catch (e) {
      // A plain 404 means "not listening". Unknown sessions/channels are also 404, but
      // typed with Murmur's exception name (e.g. "InvalidSessionException").
      if (e instanceof MumbleApiError && e.status === 404 && isGenericNotFound(e.problem)) return false;
      throw e;
    }
  }

  async addListener(session: number, channel: number): Promise<void> {
    await this.request("PUT", path`/users/${session}/listening/${channel}`);
  }

  async removeListener(session: number, channel: number): Promise<void> {
    await this.request("DELETE", path`/users/${session}/listening/${channel}`);
  }

  async getListenerVolume(session: number, channel: number): Promise<number> {
    return (await this.request<{ adjustment: number }>("GET", path`/users/${session}/listening/${channel}/volume`))
      .adjustment;
  }

  async setListenerVolume(session: number, channel: number, adjustment: number): Promise<void> {
    await this.request("PUT", path`/users/${session}/listening/${channel}/volume`, { adjustment });
  }

  /** Sends a request to the gateway. path is relative to /api. Throws MumbleApiError on non-2xx. */
  async request<T = unknown>(method: Method, path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}/api${path}`;
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.#token) headers.Authorization = `Bearer ${this.#token}`;

    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeout),
    });

    const text = await response.text();
    let data: unknown = text;
    if (text && response.headers.get("content-type")?.includes("json")) data = JSON.parse(text);

    if (!response.ok) throw new MumbleApiError(method, url, response.status, data);
    return (text ? data : undefined) as T;
  }
}

function isGenericNotFound(problem: ProblemDetails | null): boolean {
  const type = problem?.type;
  return !type || type.startsWith("http");
}

/**
 * Splits a gateway URL into its base URL (no credentials, no trailing slash) and API token.
 * The token is the URL's username, as in http://TOKEN@localhost:8000, or its password if
 * there's no username. Accepts http(s)://, ws(s):// or a bare host:port.
 */
export function parseGatewayUrl(hostname: string): { baseUrl: string; token: string | undefined } {
  let raw = hostname.trim();
  if (raw.startsWith("ws://")) raw = "http://" + raw.slice(5);
  else if (raw.startsWith("wss://")) raw = "https://" + raw.slice(6);
  else if (!/^https?:\/\//.test(raw)) raw = "http://" + raw;

  const url = new URL(raw);
  const token = decodeURIComponent(url.username) || decodeURIComponent(url.password) || undefined;
  return { baseUrl: (url.origin + url.pathname).replace(/\/+$/, ""), token };
}

/** The gateway's base URL, without credentials or a trailing slash. */
export function httpBaseUrl(hostname: string): string {
  return parseGatewayUrl(hostname).baseUrl;
}
