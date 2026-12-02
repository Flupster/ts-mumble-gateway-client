# ts-mumble-gateway-client (mgc)

A client for [MumbleGateway](../MumbleGateway), and a drop-in replacement for
`murmur-sync-client`. It has the same classes, methods, events and data field
names (`userid`, `onlinesecs`, `txt`, ...), but talks to MumbleGateway's REST
API (`/api`) and SignalR hub (`/hub`) instead of mumble-sync-server.

```ts
import MumbleSync, { Events } from "ts-mumble-gateway-client";

const mumble = new MumbleSync("http://TOKEN@127.0.0.1:8000");

mumble.on(Events.Ready, () => console.log(`${mumble.users.size} users online`));
mumble.on(Events.UserConnected, (user) => user.sendMessage(`Welcome, ${user.name}!`));
mumble.on(Events.UserChannelChanged, (user, to, from) => console.log(`${user.name}: ${from.name} -> ${to.name}`));
```

Coding agents (and people new to this): read [AGENTS.md](AGENTS.md), a full guide
to how this works and how to use it safely.

## Authentication

MumbleGateway needs an API token for everything; see its README for adding tokens.
Put the token in the URL as the username, `http://TOKEN@host:8000`, or pass
`{ token }` in the options of `MumbleSync` or `MumbleApi`.

The client takes the token out of the URL, because `fetch` refuses URLs that contain
credentials, and sends it:
- as `Authorization: Bearer` on REST calls;
- through SignalR's access-token option on the hub, so it goes as a header or as
  `?access_token=` for WebSockets.

`baseUrl`, error messages and logs never include it.

With a missing or wrong token:
- REST calls throw a `MumbleApiError` with status `401`.
- The hub raises `Disconnected` (the error mentions 401) and keeps retrying. Tokens
  are managed by hand, so a token added later gets picked up on the next retry.

## Migrating from murmur-sync-client

Replace `murmur-sync-client` with `ts-mumble-gateway-client` everywhere, including
type-only deep imports such as `murmur-sync-client/dist/models/user`, which still
resolve. Then point it at the gateway, with your API token in the URL
(`http://TOKEN@host:8000`). Both ESM and CommonJS work, including
CommonJS on Node versions that can't `require()` ESM. These are the differences
worth knowing:

- **`sync.users` is still keyed by user ID**, so `sync.users.get(userid)` works as
  before. The cases that used to break are handled now:
  - Someone connected twice appears under their newest session. If that session
    leaves, they fall back to the remaining one instead of disappearing.
  - Anonymous users all share ID `-1`, so only the newest is in `users`.
  - The new `sync.sessions` map holds every connection, by session ID.
  - Helpers: `getUserBySession()`, `getUsersByUserId()` (every session),
    `getUserByName()` and `getChannelByName()`.
- **The types are real now.** murmur-sync-client didn't ship its global types, so
  `MumbleChannel`, `MumbleUser` and the rest were `any` for consumers, which hid
  mistakes. For example, `const c: Channel = await api.createChannel(...)` compiled,
  but the value is plain channel data, not a `Channel` model. Annotate it as
  `MumbleChannel`, or use `channel.createSubChannel(name)`, which returns a model.
- **`sync.socket` is a SignalR connection** behind a socket.io-style surface:
  - `on`, `off`, `once` and `onAny` work for hub events.
  - `connect`, `disconnect` and `connect_error` fire as before.
  - `connected` and `id` are there.
  - The raw `HubConnection` is `socket.hub`.
  - socket.io-only methods (`emit`, `io`, ...) are gone.
- **Write methods resolve to data, not axios responses.** For example,
  `user.setMute(true)` resolves to the user's new state, and most others to `undefined`.
- **Errors are `MumbleApiError`**:
  - `status` and `problem` carry the gateway's problem details. `problem.type` is
    Murmur's exception name, e.g. `InvalidSessionException`.
  - `e.response.status` still works, as with axios.
  - `sendWelcomeMessage` no longer swallows failures.
- **`api.instance` (axios) is gone.** Use `api.request(method, path, body)` for raw
  calls; `path` is relative to `/api`.
- **Field changes:**
  - `user.version` is still the packed number (`0x010500`), and `user.versionString`
    is `"1.5.0"`.
  - `user.address` and `ban.address` are still 16-byte arrays, and `ip` is the
    readable string.
  - `getCertificateList()` returns base64 DER certificates (`string[]`) instead
    of a Python string.
  - `TextMessage` has `trees` (the old type said `tree`; the data always had `trees`).
- **Fixed bugs:**
  - `user.listen(channel, true)` used to add the listener and then remove it again.
  - `channel.isUserListening()` and `channel.setUserListening()` passed their
    arguments the wrong way round.
  - `removeLink` with a channel that isn't linked removed the last link.
- **Connection handling:**
  - It reconnects forever with backoff (up to 10 s), and a fresh snapshot follows
    each reconnect.
  - New events: `Events.Disconnected` (once per outage) and `Events.Reconnected`.
  - SignalR's own logging is off by default. Pass `{ logLevel: LogLevel.Warning }`
    to see it.
- **New options and methods:**
  - Options: `new MumbleSync(url, { timeout, logLevel, autoConnect })`.
  - Connection: `sync.connect()`, `sync.close()`, `sync.waitUntilReady()`.
  - API: `api.getLog()`, `api.getUser()`, `api.getChannel()`, `api.deleteConfKey()`.
  - Models: `channel.getACL()`, `channel.getListeners()`, `channel.getUsers()`,
    `user.isListening()`, `server.getInfo()`.
- **Global types:** the old global types (`MumbleUser`, `MumbleChannel`,
  `TextMessage`, ...) are still declared globally, and are also exported.

The gateway's auth user `DELETE /api/auth/users/{username}` and `GET /api/server`
`id` back `auth.deleteUser()` and `api.getServerId()`, so use a gateway from
commit `ae4fec3` onward.

## Development

```sh
bun install
bun test            # unit tests, against an in-process fake gateway
bun check           # type check
bun run build       # dist/esm and dist/cjs, each with .d.ts
```

- **Bun** imports `src/` directly, through the `bun` export condition.
- **Node** needs `dist/`, so run `bun run build` first. `prepack` also runs it.
  - `import` gets `dist/esm`.
  - `require` gets `dist/cjs`. A `{"type": "commonjs"}` marker there tells
    TypeScript's `NodeNext` resolution to read those declarations as CommonJS.
  - The CommonJS build is tested type-checking with TypeScript 5.1–5.9 and running
    on Node 22.2.

### Live tests

`test/live.test.ts` runs against a real gateway and Murmur:
- It logs in through Mumble's protocol.
- It adds and removes an auth user and a channel named `mgc-live`.
- It is skipped unless `MGC_GATEWAY_URL` is set.

Don't point it at a server people are using.

```sh
MGC_GATEWAY_URL=http://TOKEN@127.0.0.1:8000 MGC_MUMBLE=127.0.0.1:64738 bun test live
```
