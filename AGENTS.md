# ts-mumble-gateway-client: guide for coding agents

Read this before you write code that uses this library. It explains what the
library talks to, the mental model you need to use it correctly, the full API,
and the mistakes that are easy to make. The source is small (about 1,800 lines in
`src/`). When this guide and the code disagree, trust the code, and say so.

## 1. What this is

There are three pieces:

```
Mumble clients ──► Murmur (Mumble server) ◄──Ice──► MumbleGateway ◄──HTTP + SignalR──► this library ──► your code
```

- **Murmur** is the Mumble voice server. People connect to it with the Mumble app.
- **MumbleGateway** is a .NET service that sits next to Murmur. It has two parts:
  - a **REST API** under `/api` for reading and changing server state;
  - a **SignalR hub** at `/hub` that pushes live events, such as user connected,
    user muted or message sent.

  It also decides who may log in to Murmur, using its own list of "auth users".
- **This library** (`ts-mumble-gateway-client`, also called mgc) wraps both. It keeps
  a live in-memory copy of who is online and which channels exist, raises typed
  events as things change, and gives you objects with methods (`user.setMute(true)`,
  `channel.sendMessage("hi")`). It is a drop-in replacement for an older library,
  `murmur-sync-client`. That's why some names look odd (`userid`, `onlinesecs`,
  `txt`): they're kept for compatibility.

You don't talk to Murmur directly and you don't need Ice. Everything goes
through the gateway.

## 2. Your token and the connection URL

The gateway refuses every request without a valid API token, so your person was
given a personal one. Put it in the URL as the username:

```ts
import MumbleSync from "ts-mumble-gateway-client";
const mumble = new MumbleSync("http://TOKEN@gateway-host:8000");
```

Equivalently, pass `{ token }` in the options (`new MumbleSync("http://gateway-host:8000", { token })`).

The library strips the token from the URL and sends it as `Authorization: Bearer`
on REST calls and through SignalR's access-token option on the hub. `baseUrl`,
error messages and logs never contain it.

Rules for you:
- **Never hard-code the token or commit it.** Read it from the environment, for example
  `MUMBLE_GATEWAY_URL=http://TOKEN@host:8000` in a `.env` that is gitignored.
  (Bun loads `.env` automatically.)
- **The token is all-access.** There are no scopes. Anything this guide describes,
  including the destructive operations in section 8, works with it.
- A wrong or revoked token gives:
  - **REST:** `MumbleApiError` with `status === 401`.
  - **Hub:** an `Events.Disconnected` event (the error mentions 401), and the
    library keeps retrying forever. A bad token therefore looks like "never becomes
    ready", not like a crash. If `Ready` never fires, check the token first.
- Revoking a token doesn't drop a hub connection that is already open. It applies
  the next time that connection connects.

## 3. Installing

`dist/` is not in git, so a fresh clone has only `src/`.

```sh
cd ts-mumble-gateway-client
bun install
bun run build          # makes dist/esm and dist/cjs (needed for Node, not for Bun)
```

Then, in the consuming project:

```sh
bun add ../ts-mumble-gateway-client        # or: npm install ../ts-mumble-gateway-client
```

- **Bun** imports `src/*.ts` directly (the `bun` export condition), so no build is needed.
- **Node:** ESM `import` gets `dist/esm` and CommonJS `require` gets `dist/cjs`. It
  works on Node 22 and up, and on TypeScript with `NodeNext` or `bundler` resolution.
- `file:` dependencies are often copied, not linked, into `node_modules`. After you
  change or update the clone, rebuild it, then reinstall it in the consumer
  (`rm -rf node_modules/ts-mumble-gateway-client && bun install`). Don't run `bun add`
  again: if the spec is written differently, it adds a duplicate key to `package.json`.

## 4. The mental model (read this part carefully)

### 4.1 Sessions vs user IDs

Every connected person has two numbers:

| Field | Meaning | Stable? |
|---|---|---|
| `user.session` | ID of this **connection**. | A new one on every reconnect. |
| `user.userid` | ID of the **registered account**. | Stable across reconnects. **`-1` for anonymous users.** |

- Use **`userid`** to recognise a person ("is this Alice?") and anything you
  store long-term.
- Every action goes through **`session`** (mute, move, message, kick). The model
  methods handle that for you.

Two maps hold online users:

- `mumble.users: Map<userid, User>` has one entry per account. If someone is connected
  twice, it holds their **newest** session. If that session leaves, it falls back to the
  remaining one. All anonymous users share key `-1`, so only the newest of them
  appears here.
- `mumble.sessions: Map<session, User>` has **every connection**. Use it when you need
  "everyone online" (for example counting people, or iterating a channel's occupants).

Helpers:
- `getUserByUserId(id)`
- `getUserBySession(s)`
- `getUsersByUserId(id)`: every session of that account.
- `getUserByName(name)`: exact and case-sensitive.
- `getChannelByName(name)`: the first match. Names are only unique under the same parent.

### 4.2 The cache is a snapshot that gets replaced

- On connect, the gateway sends a full `update` snapshot of users and channels. It
  sends another one **every 10 seconds**.
- Each snapshot **replaces every `User` and `Channel` object** in the maps. The maps
  themselves stay the same objects.
- Individual events (`userStateChanged` and so on) also replace the object for that
  user or channel.

This has three consequences:

- **Don't hold on to a `User` or `Channel` and expect its fields to update.** Objects
  are immutable snapshots. Their methods keep working (they act by session or ID),
  but their fields go stale. Keep the `session`, `userid` or channel `id`, and look up
  the current object when you need fresh data.
- **Writes don't update the cache synchronously.**
  - `await user.setMute(true)` resolves to the user's new state, as plain data
    (`MumbleUser`, not a `User` model).
  - The cache and the `UserMuteChanged` event follow shortly afterwards, when Murmur
    reports the change through the hub.
  - If you need the new state right away, use the return value.
- **Channels created through the API may not raise `ChannelCreated`** (Murmur 1.5
  doesn't send it), so they appear in `mumble.channels` only at the next snapshot,
  within 10 seconds. Use the return value: `channel.createSubChannel(name)` returns a
  `Channel` model, and `api.createChannel(name, parent)` returns plain data.

### 4.3 Lifecycle

```ts
const mumble = new MumbleSync(process.env.MUMBLE_GATEWAY_URL!); // connects immediately (autoConnect)
await mumble.waitUntilReady();   // first snapshot has arrived; maps are populated
// ... use it ...
await mumble.close();            // stop; otherwise it keeps the process alive and reconnects forever
```

- `Events.Ready` fires **once**: the first time data arrives. It doesn't fire again
  after a reconnect.
- When the gateway or network goes away, `Events.Disconnected` fires once per outage,
  and the library retries with backoff (0s, 1s, 2s, 4s, 8s, then every 10s), forever.
  - `Events.Reconnected` fires when it's back.
  - A fresh snapshot follows, so the maps correct themselves.
  - Events that happened during the outage are **not** replayed. If you need them,
    diff the state yourself.
- **Before Ready the maps are empty.** Don't treat "user not found" as meaningful
  before `waitUntilReady()` resolves.
- The REST API works independently of the hub. `mumble.api.*` calls work even before
  Ready, and even when the hub is down.
- **Gateway responses while Murmur is down:** REST calls fail with `503`, and the hub
  stays connected but quiet. When Murmur comes back, the gateway reconnects to it.
- **For a one-off script** (read something, change something, exit), you can skip the
  hub entirely and just use the REST client:
  ```ts
  import { MumbleApi } from "ts-mumble-gateway-client";
  const api = new MumbleApi(process.env.MUMBLE_GATEWAY_URL!);
  console.log(await api.getUsers());
  ```
  Alternatively, `new MumbleSync(url, { autoConnect: false })` gives you `.api`
  without opening the hub.

### 4.4 Everyone shares one gateway

Several people's programs can connect to the same gateway with different tokens.
The hub **broadcasts every event to every connected client**:
- other programs' context-action clicks;
- every login attempt, **including the plaintext password**.

So:
- **Namespace your context-action names**, for example `"alicebot:shake"`, not
  `"shake"`. Otherwise two programs both react to each other's buttons. Also never use
  an action name equal to an `Events` value (`"ready"`, `"userConnected"`, ...). Action
  events are emitted on the same emitter.
- **Never log, store or forward `AuthAttempt` passwords**, or the passwords returned
  by `auth.getUsers()`. Only use the username, if you need anything at all.
- Other programs may be changing the same server. Expect state you didn't cause.

## 5. Events

Subscribe with `mumble.on(Events.X, handler)`. It's a Node `EventEmitter`, so `once`
and `off` work too. Listener arguments are model objects (`User`, `Channel`) unless
noted.

| Event | Arguments | Notes |
|---|---|---|
| `Ready` | none | Once, the first snapshot. |
| `Disconnected` | `error?: Error` | Once per outage. It keeps retrying. |
| `Reconnected` | none | A snapshot follows. |
| `UserConnected` | `user` | |
| `UserDisconnected` | `user` | Already removed from the maps when this fires. |
| `UserStateChanged` | `user, oldUser` | Any change. `oldUser` is the cached previous state. If there was none, it is the same object as `user`, and no derived events fire. |
| `UserChannelChanged` | `user, newChannel, oldChannel` | Derived from a state change. |
| `UserMuteChanged`, `UserDeafChanged`, `UserSuppressChanged`, `UserSelfMuteChanged`, `UserSelfDeafChanged`, `UserPrioritySpeakerChanged`, `UserRecordingChanged`, `UserCommentChanged`, `UserNameChanged` | `user` | Derived. Read the new value from `user`. |
| `UserTextMessage` | `user, message` | `message.text` is **HTML**, as Mumble sends it. `message.sessions`, `channels` and `trees` say where it went. |
| `ChannelCreated` | `channel` | Not always sent for API-created channels (see 4.2). |
| `ChannelRemoved` | `channel` | |
| `ChannelStateChanged` | `channel, oldChannel` | |
| `AuthAttempt` | `username, password` | Someone tried to log in to Murmur. See 4.4. |
| `All` (`"*"`) | `type: string, args: unknown[]` | Every event above. Useful for debugging. |
| *your action name* | `{ action, issuer, user, channel }` | A context-action click (section 6). |

Derived events are computed by comparing `user` with `oldUser`, so one state change
can fire several of them.

## 6. Context actions (right-click menu items)

You can add an entry to a user's right-click menu in their Mumble client. When they
click it, you get an event named after the action.

```ts
import MumbleSync, { ContextActionScope, Events } from "ts-mumble-gateway-client";

const ACTION = "alicebot:wave";

async function offer(user: User) {
  await user.addContextAction(ACTION, "Wave at them", ContextActionScope.UserContext);
}

mumble.on(Events.Ready, () => mumble.sessions.forEach(offer));
mumble.on(Events.UserConnected, offer);

mumble.on(ACTION, ({ issuer, user, channel }) => {
  // issuer: who clicked. user: the target (UserContext only). channel: the target (ChannelContext only).
  if (user) user.sendMessage(`${issuer.name} waves at you`);
});
```

Facts you must design around:
- **The action is added to one person's menu** (the `user` you call it on), not to
  everyone's. To give everyone the item, call it for each session.
- **Scope** says where the item appears in the clicker's client:
  - `ServerContext` (1): the server's menu.
  - `ChannelContext` (2): a channel's menu.
  - `UserContext` (4): a user's menu.

  You can combine scopes with `|`. Depending on scope, `user` or `channel` in the
  event is `undefined`.
- **Registrations are lost when that person disconnects.** Register again on
  `UserConnected`, as above.
- **Registrations are also lost when the gateway restarts.** Its callback identity
  changes, so old menu items stop doing anything. A restart looks like a hub
  `Disconnected` followed by `Reconnected`. To stay robust, register again for
  everyone on `Reconnected` too:
  ```ts
  mumble.on(Events.Reconnected, async () => {
    await new Promise((r) => setTimeout(r, 1000)); // let the post-reconnect snapshot land
    mumble.sessions.forEach(offer);
  });
  ```
  Registering the same action twice for a session is harmless.
- **Gate who gets the item yourself**, for example only users in some group. The
  gateway doesn't restrict it.

## 7. API reference

### MumbleSync

Created with `new MumbleSync(url, options?)`. The options are:
- `timeout`: REST timeout in ms. Default 5000.
- `token`
- `logLevel`: SignalR log level. Default `LogLevel.None`. `LogLevel` is exported.
- `autoConnect`: default true.

| Member | |
|---|---|
| `users`, `sessions`, `channels` | Maps (section 4.1). `channels` is keyed by channel ID. The root channel is `0`. |
| `ready`, `connected` | Booleans. |
| `connect()`, `close()`, `waitUntilReady()`, `update()` | `update()` forces a REST refresh of the maps. |
| `getUserByName`, `getUserByUserId`, `getUserBySession`, `getUsersByUserId`, `getChannelByName` | Lookups. Each returns `undefined` if there's no match. |
| `api` | `MumbleApi`, the raw REST client (below). |
| `auth` | `MumbleAuth` (section 8). |
| `server` | `Server` model. |
| `socket` | The hub connection with a socket.io-style surface. `socket.hub` is the raw SignalR `HubConnection`. Rarely needed. |

### User (model: fields of `MumbleUser` + methods)

Fields:
- `session`, `userid`, `name`, `channel` (the channel ID)
- `mute`, `deaf`, `suppress`: set by the server or an admin.
- `selfMute`, `selfDeaf`: set by the user.
- `prioritySpeaker`, `recording`, `comment`
- `onlinesecs`, `idlesecs`: idle means seconds since they last spoke.
- `version` (packed number), `versionString` ("1.5.0"), `release`, `os`, `osversion`
- `ip` (string) and `address` (16 bytes)
- `tcponly`, `udpPing`, `tcpPing`, `bytespersec`, `identity`, `context`

Each write method resolves to the **new state as plain data** (`MumbleUser`):
- `setMute`, `setDeaf`, `setSuppress`, `setPrioritySpeaker`
- `setChannel(channel | id)`: moves the user.
- `setName`, `setComment`

Other methods:
- `getChannel()`: a `Channel` from the cache. It can be `undefined` briefly after a
  channel is created.
- `sendMessage(html)`: a private message. The text is HTML, so escape user input.
- `kick(reason?)`
- `addContextAction(action, text, scope)`
- `addToGroup(group, channel = 0)`, `removeFromGroup(group, channel = 0)`: these are
  **temporary** group memberships, which last for this session only.
- `getChannelPermissions(channel)`: the effective bitmask.
- `hasPermissions(channel, bitmask)`: a boolean.
- Channel listening: `getListeningChannels()`, `isListening(channel)`,
  `listen(channel, on = true)`, `getListenerVolume(channel)`,
  `setListenerVolume(channel, v)`.
- `getCertificateList()`: base64 DER certificates.

### Channel (model: fields of `MumbleChannel` + methods)

Fields:
- `id`
- `name`
- `parent`: `-1` for the root channel.
- `links`: linked channel IDs.
- `description`
- `temporary`
- `position`

Methods:
- `getParent()`
- `getUsers()`: from the cache, covering every session in it.
- `setName`, `setDescription`, `setPosition`, `setParent`
- `setLinks(ids)`, `addLink(ch)`, `removeLink(ch)`
- `createSubChannel(name)`: returns a `Channel`.
- `delete()`
- `sendMessage(html, tree = false)`: when `tree` is true, sub-channels get the message too.
- `getACL()`
- `getListeners()`: users listening to the channel without being in it.
- `isUserListening(user)`, `setUserListening(user, on)`

### Server (`mumble.server`)

- `getInfo()`: returns `{ id, running, users, uptime_seconds, log_length, version }`.
- `getTree()`
- `getMotd()`
- `setMotd(text, resendToEveryone = false)`
- `setSuperuserPassword(pw)`: **dangerous**, see section 8.

### MumbleApi (`mumble.api`, or standalone `new MumbleApi(url, { token, timeout })`)

These take raw IDs (session, channel ID) and return plain data, not models.

| Area | Methods |
|---|---|
| Server | `getServer()`, `getServerId()`, `getTree()`, `getBans()`, `getLog(offset = 0, count?)` (newest first, fields `timestamp`, `txt`) |
| Online users | `getUsers()`, `getUser(session)`, `updateUserState(session, partial)`, `sendUserMessage`, `kickUser(session, reason)`, `getCertificateList`, `addUserToGroup`, `removeUserFromGroup`, `getUserPermissions`, `hasPermissions` |
| Channels | `getChannels()`, `getChannel(id)`, `createChannel(name, parentId)`, `updateChannelState(id, partial)`, `removeChannel(id)`, `sendChannelMessage(id, html, tree?)`, `getACL(id)` |
| Listening | `getListenerChannels(session)`, `getListenerUsers(channel)`, `getIsListening`, `addListener`, `removeListener`, `getListenerVolume`, `setListenerVolume` |
| Registered accounts (Murmur's database) | `getRegisteredUsers(filter?)` (SQL `LIKE`, `%` wildcard; returns `{ "id": "name" }`), `getRegisteredUser(id)`, `getUsernames(ids)`, `getUserids(names)` (unknown names map to a negative ID) |
| Config | `getConfig()`, `getDefaultConfig()`, `getConfKey(key)`, `setConfKey(key, value)`, `deleteConfKey(key)` |
| Misc | `sendWelcomeMessage(sessions)`, `addContextAction(...)`, `setSuperuserPassword` |
| Escape hatch | `request(method, path, body?)`: `path` is relative to `/api`. Use it for gateway endpoints the client doesn't wrap. |

**Partial updates:** `updateUserState` and `updateChannelState` only send the fields
you give. Allowed fields:
- user: `mute`, `deaf`, `suppress`, `prioritySpeaker`, `channel`, `name`, `comment`;
- channel: `name`, `parent`, `links`, `description`, `temporary`, `position`.

**Errors.** Every failed call throws `MumbleApiError` with:
- `status`: the HTTP status;
- `problem`: RFC 9457 problem details;
- `message`: includes the reason.

Common cases:
- `404` with `problem.type` such as `"InvalidSessionException"` or
  `"InvalidChannelException"`: the user has left or the channel is gone. This is
  normal and racy (users leave between your lookup and your call), so catch it.
- `400`: a bad request, such as an invalid name.
- `401`: a token problem.
- `503`: Murmur is down.
- A timeout throws a `TimeoutError` (`DOMException`), not `MumbleApiError`.

```ts
import { MumbleApiError } from "ts-mumble-gateway-client";
try {
  await user.setChannel(target);
} catch (e) {
  if (e instanceof MumbleApiError && e.status === 404) return; // they left
  throw e;
}
```

### Permission bits (Murmur's ACL values, for `hasPermissions`)

| Bit | Permission | Bit | Permission |
|---|---|---|---|
| `0x1` | Write (edit ACL) | `0x200` | TextMessage |
| `0x2` | Traverse | `0x400` | MakeTempChannel |
| `0x4` | Enter | `0x800` | Listen |
| `0x8` | Speak | `0x10000` | Kick (root only) |
| `0x10` | MuteDeafen | `0x20000` | Ban (root only) |
| `0x20` | Move | `0x40000` | Register (root only) |
| `0x40` | MakeChannel | `0x80000` | SelfRegister (root only) |
| `0x80` | LinkChannel | `0x100000` | ResetUserContent (root only) |
| `0x100` | Whisper | | |

### Types

`MumbleUser`, `MumbleChannel`, `TextMessage`, `MumbleACL`, `MumbleBan`,
`MumbleLogEntry`, `Tree`, `ContextAction`, `Config` and `UserInfo` are exported, and
are also declared as globals. `User`, `Channel`, `Server`, `MumbleApi`, `MumbleAuth`,
`MumbleApiError`, `Events`, `ContextActionScope`, `LogLevel` and `parseGatewayUrl`
are exported from the package root. The default export is `MumbleSync`.

## 8. Dangerous operations: ask your person first

These affect everyone on the server, and some can't be undone. Don't call them in
exploratory code, tests or "let me just check" scripts. Only call one when your
person has explicitly asked for that specific effect.

| Call | Why it's dangerous |
|---|---|
| `mumble.auth.flushCache()` / `api.flushAuthCache()` | **Deletes every auth user.** The gateway rejects logins from anyone not in that list, so **nobody can log in to Mumble** until the list is restored. There is no undo. |
| `auth.updateUsers([...])` / `api.updateAuthUser` | Inserts or **replaces** accounts by username, including their password, roles and ID. A typo overwrites someone's login. |
| `auth.deleteUser({ username })` | That person can no longer log in. |
| `auth.getUsers()` | Returns every account's **plaintext password**. Don't print, log or store the result. |
| `server.setSuperuserPassword()` | Changes the server admin password. |
| `setConfKey` / `deleteConfKey` / `server.setMotd` | Change live server configuration for everyone. |
| `removeChannel` / `channel.delete()` | Deletes the channel **and its sub-channels**, and moves everyone out. |
| `kick`, `setMute`, `setDeaf`, `setChannel` on real people | Real people notice. Mass actions in loops especially so. |

Read-only calls are always fine to use for exploration: `get*`, the maps, and events.

When you test against a real gateway, do it on a test server if your person has
one. Otherwise, restrict yourself to read-only calls and to changes on yourself
(your own session) or on channels you created, and clean them up afterwards.

## 9. Recipes

**A bot skeleton with clean shutdown.**
```ts
import MumbleSync, { Events } from "ts-mumble-gateway-client";

const mumble = new MumbleSync(process.env.MUMBLE_GATEWAY_URL!);
mumble.on(Events.Disconnected, (e) => console.warn("gateway down, retrying:", e?.message));
mumble.on(Events.Reconnected, () => console.info("gateway back"));
mumble.on(Events.UserConnected, (u) => console.info(`${u.name} joined`));
mumble.on(Events.UserChannelChanged, (u, to, from) => console.info(`${u.name}: ${from?.name} -> ${to?.name}`));

await mumble.waitUntilReady();
console.info(`${mumble.sessions.size} connections, ${mumble.channels.size} channels`);

process.on("SIGINT", async () => { await mumble.close(); process.exit(0); });
```

**Who's in each channel.**
```ts
for (const channel of mumble.channels.values()) {
  const names = channel.getUsers().map((u) => u.name);
  if (names.length) console.log(channel.name, names);
}
```

**Reply to chat commands.** The text is HTML, so strip tags before matching, and
escape before echoing.
```ts
const strip = (html: string) => html.replace(/<[^>]*>/g, "").trim();
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

mumble.on(Events.UserTextMessage, (user, message) => {
  const text = strip(message.text);
  if (text === "!ping") user.sendMessage("pong");
  if (text.startsWith("!echo ")) user.sendMessage(esc(text.slice(6)));
});
```

**Act on a person by account, safely.**
```ts
const alice = mumble.getUserByUserId(42);       // newest session, or undefined if offline
if (alice) await alice.setChannel(mumble.getChannelByName("AFK")!).catch(ignore404);
```

**Track time online per account.** Key by `userid`, and skip `-1` (anonymous).
```ts
mumble.on(Events.UserDisconnected, (u) => { if (u.userid >= 0) record(u.userid, u.onlinesecs); });
```

## 10. Developing the library itself

If your person asks you to change this library, not just use it:

```sh
bun install
bun test        # unit tests against an in-process fake gateway (test/fake-gateway.ts); no network
bun check       # type check
bun run build   # dist/esm + dist/cjs with .d.ts
```

- `src/mapping.ts` converts the gateway's JSON into the old field names. If the
  gateway adds a field, map it there and add it to `src/types.ts`.
- `src/sync.ts` owns the cache and events, `src/api.ts` owns REST, and
  `src/socket.ts` wraps SignalR. Hub handlers must return `undefined`, because SignalR
  treats a returned value as a client result.
- Keep compatibility with `murmur-sync-client` names and signatures. Existing bots
  rely on them. Add things; don't rename them.
- `test/live.test.ts` runs against a real gateway and Murmur. It creates and deletes
  an auth user and a channel named `mgc-live`. **Don't run it against a server people
  use**, and it needs `MGC_GATEWAY_URL` and `MGC_MUMBLE` set, so it is skipped by default.
- The gateway's own docs (endpoints, hub payloads, token management) are in
  MumbleGateway's README, which you may not have. Tokens are issued by the gateway's
  operator, not through this library.
