// The data shapes the client hands out. They keep murmur-sync-client's field names
// (userid, onlinesecs, txt, "0"/"1"/"2" ACL keys...) so code written against it keeps
// working; src/mapping.ts converts the gateway's JSON into them.

export type MumbleUser = {
  /** Session ID. This identifies the connection to the server. */
  session: number;
  /** User ID. -1 if the user is anonymous. */
  userid: number;
  /** Is user muted by the server? */
  mute: boolean;
  /** Is user deafened by the server? If true, this implies mute. */
  deaf: boolean;
  /** Is the user suppressed by the server? This means the user is not muted, but does not have speech privileges in the current channel. */
  suppress: boolean;
  /** Is the user a priority speaker? */
  prioritySpeaker: boolean;
  /** Is the user self-muted? */
  selfMute: boolean;
  /** Is the user self-deafened? If true, this implies mute. */
  selfDeaf: boolean;
  /** Is the User recording? */
  recording: boolean;
  /** Channel ID the user is in. Matches MumbleChannel.id. */
  channel: number;
  /** The name of the user. */
  name: string;
  /** Seconds user has been online. */
  onlinesecs: number;
  /** Average transmission rate in bytes per second over the last few seconds. */
  bytespersec: number;
  /**
   * Client version, packed the legacy way: major in the upper 16 bits, then 8 bits of
   * minor and 8 bits of patch. Version 1.2.3 = 0x010203. 0 if unknown.
   * See versionString for the readable form.
   */
  version: number;
  /** Client version as "major.minor.patch", or null if unknown. */
  versionString: string | null;
  release: string;
  /** Client OS. */
  os: string;
  /** Client OS Version. */
  osversion: string;
  /** Plugin Identity. This will be the user's unique ID inside the current game. */
  identity: string;
  context: string;
  /** User comment. Shown as tooltip for this user. */
  comment: string;
  /** Client address as 16 bytes (IPv6; IPv4 is mapped as ::ffff:a.b.c.d). Empty if unknown. */
  address: number[];
  /** Client address as a string, e.g. "192.168.1.10". Null if unknown. */
  ip: string | null;
  /** TCP only. True until UDP connectivity is established. */
  tcponly: boolean;
  /** Idle time. This is how many seconds it is since the user last spoke. Other activity is not counted. */
  idlesecs: number;
  /** UDP Ping Average. */
  udpPing: number;
  /** TCP Ping Average. */
  tcpPing: number;
};

export type MumbleChannel = {
  /** Channel ID. This is unique per channel, and the root channel is always id 0. */
  id: number;
  /** Name of the channel. There can not be two channels with the same parent that has the same name. */
  name: string;
  /** ID of parent channel, or -1 if this is the root channel. */
  parent: number;
  /** List of id of linked channels. */
  links: number[];
  /** Description of channel. Shown as tooltip for this channel. */
  description: string;
  /** Channel is temporary, and will be removed when the last user leaves it. */
  temporary: boolean;
  /** Position of the channel which is used in Client for sorting. */
  position: number;
};

export type TextMessage = {
  /** Sessions (connected users) who were sent this message. */
  sessions: number[];
  /** Channels who were sent this message. */
  channels: number[];
  /** Channels whose trees were sent this message. */
  trees: number[];
  /** The contents of the message. */
  text: string;
};

export type MumbleACLList = {
  /** Does the ACL apply to this channel? */
  applyHere: boolean;
  /** Does the ACL apply to subchannels? */
  applySubs: boolean;
  /** Is this ACL inherited from a parent channel? Read-only. */
  inherited: boolean;
  /** ID of user this ACL applies to. -1 if using a group name. */
  userid: number;
  /** Group this ACL applies to. Blank if using userid. */
  group: string;
  /** Binary mask of privileges to allow. */
  allow: number;
  /** Binary mask of privileges to deny. */
  deny: number;
};

export type MumbleGroupList = {
  /** Group name */
  name: string;
  /** Is this group inherited from a parent channel? Read-only. */
  inherited: boolean;
  /** Does this group inherit members from parent channels? */
  inherit: boolean;
  /** Can subchannels inherit members from this group? */
  inheritable: boolean;
  /** List of users to add to the group. */
  add: number[];
  /** List of inherited users to remove from the group. */
  remove: number[];
  /** Current members of the group, including inherited members. Read-only. */
  members: number[];
};

export type MumbleACL = {
  /** List of ACLs on the channel. This will include inherited ACLs. */
  "0": MumbleACLList[];
  /** List of groups on the channel. This will include inherited groups. */
  "1": MumbleGroupList[];
  /** Does this channel inherit ACLs from the parent channel? */
  "2": boolean;
  /** Same as "0". */
  acls: MumbleACLList[];
  /** Same as "1". */
  groups: MumbleGroupList[];
  /** Same as "2". */
  inherit: boolean;
};

export type MumbleBan = {
  /** Banned address as 16 bytes (IPv6; IPv4 is mapped). */
  address: number[];
  /** Banned address as a string. */
  ip: string | null;
  /** Number of bits in ban to apply. */
  bits: number;
  /** Username associated with ban. */
  name: string;
  /** Hash of banned user. */
  hash: string;
  /** Reason for ban. */
  reason: string;
  /** Date ban was applied in unix time format. */
  start: number;
  /** Duration of ban. */
  duration: number;
};

export type MumbleLogEntry = {
  /** Timestamp in UNIX time_t */
  timestamp: number;
  /** The log message. */
  txt: string;
};

export interface Server {
  /** Virtual server ID. */
  id: number;
  /** is the server is running */
  running: boolean;
  /** total connected clients */
  users: number;
  /** total uptime in seconds */
  uptime_seconds: number;
  /** length of the log */
  log_length: number;
  /** version */
  version: string;
}

export interface Tree {
  c: MumbleChannel;
  children: Tree[];
  users: MumbleUser[];
}

export interface ContextAction {
  /** Action to be performed */
  action: string;
  /** User which initiated the action */
  user: MumbleUser;
  /** If nonzero, session of target user */
  session: number;
  /** If not -1, id of target channel */
  channel: number;
}

export interface Config {
  [key: string]: string;
}

export interface UserInfo {
  UserName: string;
  UserLastActive: string;
  UserEmail?: string;
  UserComment?: string;
  UserHash?: string;
}

export interface MumbleUpdate {
  users: MumbleUser[];
  channels: MumbleChannel[];
}

// murmur-sync-client declared these as globals; keep them global so existing
// annotations like `(user: MumbleUser) => ...` compile without new imports.
declare global {
  type MumbleUser = import("./types.js").MumbleUser;
  type MumbleChannel = import("./types.js").MumbleChannel;
  type TextMessage = import("./types.js").TextMessage;
  type MumbleACL = import("./types.js").MumbleACL;
  type MumbleACLList = import("./types.js").MumbleACLList;
  type MumbleGroupList = import("./types.js").MumbleGroupList;
  type MumbleBan = import("./types.js").MumbleBan;
  type MumbleLogEntry = import("./types.js").MumbleLogEntry;
  type Tree = import("./types.js").Tree;
  type ContextAction = import("./types.js").ContextAction;
  type Config = import("./types.js").Config;
  type UserInfo = import("./types.js").UserInfo;
}
