// MumbleGateway's JSON shapes, and conversions into the murmur-sync-client shapes in types.ts.

import type {
  ContextAction,
  MumbleACL,
  MumbleBan,
  MumbleChannel,
  MumbleLogEntry,
  MumbleUpdate,
  MumbleUser,
  Server,
  TextMessage,
  Tree,
  UserInfo,
} from "./types.js";

export interface GatewayUser {
  session: number;
  userId: number;
  name: string;
  channel: number;
  mute: boolean;
  deaf: boolean;
  suppress: boolean;
  prioritySpeaker: boolean;
  selfMute: boolean;
  selfDeaf: boolean;
  recording: boolean;
  onlineSeconds: number;
  idleSeconds: number;
  bytesPerSecond: number;
  version: string | null;
  release: string;
  os: string;
  osVersion: string;
  identity: string;
  context: string;
  comment: string;
  address: string | null;
  tcpOnly: boolean;
  udpPing: number;
  tcpPing: number;
}

export type GatewayChannel = MumbleChannel;

export interface GatewayTree {
  channel: GatewayChannel;
  children: GatewayTree[];
  users: GatewayUser[];
}

export interface GatewayBan {
  address: string | null;
  bits: number;
  name: string;
  hash: string;
  reason: string;
  start: number;
  duration: number;
}

export interface GatewayAcl {
  acls: {
    applyHere: boolean;
    applySubs: boolean;
    inherited: boolean;
    userId: number;
    group: string;
    allow: number;
    deny: number;
  }[];
  groups: {
    name: string;
    inherited: boolean;
    inherit: boolean;
    inheritable: boolean;
    add: number[];
    remove: number[];
    members: number[];
  }[];
  inherit: boolean;
}

export interface GatewayServer {
  id: number;
  running: boolean;
  users: number;
  uptimeSeconds: number;
  logLength: number;
  version: string;
}

export interface GatewayRegistration {
  userId: number;
  name: string | null;
  email: string | null;
  comment: string | null;
  hash: string | null;
  lastActive: string | null;
}

export interface GatewayLogEntry {
  timestamp: number;
  text: string;
}

export interface GatewayUpdate {
  users: GatewayUser[];
  channels: GatewayChannel[];
}

export interface GatewayContext {
  action: string;
  user: GatewayUser;
  session: number;
  channel: number;
}

export function toUser(u: GatewayUser): MumbleUser {
  return {
    session: u.session,
    userid: u.userId,
    mute: u.mute,
    deaf: u.deaf,
    suppress: u.suppress,
    prioritySpeaker: u.prioritySpeaker,
    selfMute: u.selfMute,
    selfDeaf: u.selfDeaf,
    recording: u.recording,
    channel: u.channel,
    name: u.name,
    onlinesecs: u.onlineSeconds,
    bytespersec: u.bytesPerSecond,
    version: packLegacyVersion(u.version),
    versionString: u.version,
    release: u.release,
    os: u.os,
    osversion: u.osVersion,
    identity: u.identity,
    context: u.context,
    comment: u.comment,
    address: addressBytes(u.address),
    ip: u.address,
    tcponly: u.tcpOnly,
    idlesecs: u.idleSeconds,
    udpPing: u.udpPing,
    tcpPing: u.tcpPing,
  };
}

export function toChannel(c: GatewayChannel): MumbleChannel {
  return {
    id: c.id,
    name: c.name,
    parent: c.parent,
    links: [...c.links],
    description: c.description,
    temporary: c.temporary,
    position: c.position,
  };
}

export function toTree(t: GatewayTree): Tree {
  return { c: toChannel(t.channel), children: t.children.map(toTree), users: t.users.map(toUser) };
}

export function toBan(b: GatewayBan): MumbleBan {
  return {
    address: addressBytes(b.address),
    ip: b.address,
    bits: b.bits,
    name: b.name,
    hash: b.hash,
    reason: b.reason,
    start: b.start,
    duration: b.duration,
  };
}

export function toAcl(a: GatewayAcl): MumbleACL {
  const acls = a.acls.map(({ userId, ...rest }) => ({ ...rest, userid: userId }));
  const groups = a.groups.map((g) => ({ ...g }));
  return { "0": acls, "1": groups, "2": a.inherit, acls, groups, inherit: a.inherit };
}

export function toServer(s: GatewayServer): Server {
  return {
    id: s.id,
    running: s.running,
    users: s.users,
    uptime_seconds: s.uptimeSeconds,
    log_length: s.logLength,
    version: s.version,
  };
}

export function toUserInfo(r: GatewayRegistration): UserInfo {
  const info: UserInfo = { UserName: r.name ?? "", UserLastActive: r.lastActive ?? "" };
  if (r.email != null) info.UserEmail = r.email;
  if (r.comment != null) info.UserComment = r.comment;
  if (r.hash != null) info.UserHash = r.hash;
  return info;
}

export function toLogEntry(e: GatewayLogEntry): MumbleLogEntry {
  return { timestamp: e.timestamp, txt: e.text };
}

export function toUpdate(u: GatewayUpdate): MumbleUpdate {
  return { users: u.users.map(toUser), channels: u.channels.map(toChannel) };
}

export function toContext(c: GatewayContext): ContextAction {
  return { action: c.action, user: toUser(c.user), session: c.session, channel: c.channel };
}

export function toTextMessage(m: TextMessage): TextMessage {
  return { sessions: [...m.sessions], channels: [...m.channels], trees: [...m.trees], text: m.text };
}

/** "1.5.0" -> 0x010500, the packing murmur-sync-client exposed. Minor and patch are capped at 255. */
export function packLegacyVersion(version: string | null): number {
  if (!version) return 0;
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  return ((major & 0xffff) << 16) | (Math.min(minor, 255) << 8) | Math.min(patch, 255);
}

/**
 * An IP string as the 16-byte array Murmur uses (and murmur-sync-client exposed):
 * IPv6, with IPv4 mapped as ::ffff:a.b.c.d. Empty if missing or unparseable.
 */
export function addressBytes(ip: string | null): number[] {
  if (!ip) return [];
  if (!ip.includes(":")) {
    const v4 = parseIPv4(ip);
    return v4 ? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...v4] : [];
  }
  return parseIPv6(ip) ?? [];
}

function parseIPv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return bytes.every((b) => b >= 0 && b <= 255) ? bytes : null;
}

function parseIPv6(ip: string): number[] | null {
  const address = ip.split("%")[0] ?? ""; // drop any zone id
  const halves = address.split("::");
  if (halves.length > 2) return null;

  const words = (part: string | undefined): number[] | null => {
    if (!part) return [];
    const out: number[] = [];
    const groups = part.split(":");
    for (const [i, group] of groups.entries()) {
      if (i === groups.length - 1 && group.includes(".")) {
        const v4 = parseIPv4(group); // trailing embedded IPv4, e.g. ::ffff:1.2.3.4
        if (!v4) return null;
        out.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else if (/^[0-9a-f]{1,4}$/i.test(group)) {
        out.push(Number.parseInt(group, 16));
      } else {
        return null;
      }
    }
    return out;
  };

  const head = words(halves[0]);
  const tail = words(halves[1]);
  if (!head || !tail) return null;

  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;

  return [...head, ...Array<number>(halves.length === 1 ? 0 : missing).fill(0), ...tail].flatMap((w) => [
    w >> 8,
    w & 0xff,
  ]);
}
