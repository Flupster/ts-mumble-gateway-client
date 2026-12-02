# ts-mumble-gateway-client

A TypeScript client for **MumbleGateway**, a service that exposes a Mumble (Murmur)
server over HTTP. It keeps a live, typed copy of who's online and which channels
exist, raises events as things change, and lets you act on users and channels:

```ts
import MumbleSync, { Events } from "ts-mumble-gateway-client";

const mumble = new MumbleSync(process.env.MUMBLE_GATEWAY_URL!); // http://TOKEN@host:8000

mumble.on(Events.UserConnected, (user) => user.sendMessage(`Welcome, ${user.name}!`));
mumble.on(Events.UserChannelChanged, (user, to, from) => console.log(`${user.name}: ${from.name} -> ${to.name}`));

await mumble.waitUntilReady();
console.log(`${mumble.sessions.size} people online`);
```

It suits Discord bridges, chat bots, moderation tools, stats, and anything else
that needs to watch or drive a Mumble server.

> **Coding agents:** read [AGENTS.md](AGENTS.md) before writing code against this
> library. It's the full guide: how the pieces fit together, the data model,
> every event and method, pitfalls, and which calls are destructive.

## How it works

```
Mumble app ──► Murmur ◄──► MumbleGateway ◄── REST (/api) + SignalR (/hub) ──► this library ──► your code
```

The gateway runs next to Murmur, so you never talk to Murmur directly. This
library uses the gateway's REST API for reads and actions, and its SignalR hub for
live events. It also keeps an in-memory cache of users and channels up to date
from those events and from a full snapshot the gateway sends every 10 seconds.

## Requirements

- A running MumbleGateway and an **API token** for it. Tokens are issued by
  whoever runs the gateway.
- **Bun**, or **Node 22+**.

## Install

The package isn't on npm. Install it from GitHub.

**Bun** runs the TypeScript source directly:

```sh
bun add github:Flupster/ts-mumble-gateway-client
```

**Node** needs the compiled `dist/`, which isn't committed. Clone the repo and build
it, then install the folder:

```sh
git clone https://github.com/Flupster/ts-mumble-gateway-client
cd ts-mumble-gateway-client && bun install && bun run build && cd -
npm install ./ts-mumble-gateway-client
```

ESM (`import`) and CommonJS (`require`) both work, with types for TypeScript's
`NodeNext` and `bundler` resolution.

## Connecting

Put your token in the URL as the username:

```ts
const mumble = new MumbleSync("http://TOKEN@gateway-host:8000");
// or
const mumble = new MumbleSync("http://gateway-host:8000", { token });
```

Keep the token out of your code. Use an environment variable, such as
`MUMBLE_GATEWAY_URL` in a gitignored `.env` (Bun loads `.env` automatically).

The token is sent as an `Authorization: Bearer` header, and it never appears in
`baseUrl`, error messages or logs. A wrong token shows up in two ways:
- REST calls throw `MumbleApiError` with status `401`.
- The hub raises `Events.Disconnected` and keeps retrying, so `Ready` never fires.

Options:

| Option | Default | |
|---|---|---|
| `token` | from the URL | API token. |
| `timeout` | `5000` | REST timeout in ms. |
| `autoConnect` | `true` | Connect to the hub straight away; otherwise call `connect()`. |
| `logLevel` | `LogLevel.None` | SignalR's own logging. `LogLevel` is exported. |

The connection reconnects by itself, forever, with backoff. `Events.Disconnected`
fires once per outage and `Events.Reconnected` fires when the connection is back.
A fresh snapshot follows a reconnect. Call `close()` to stop.

## Users and channels

```ts
mumble.users      // Map<userid, User>: one entry per registered account (their newest session)
mumble.sessions   // Map<session, User>: every connection, including anonymous users
mumble.channels   // Map<id, Channel>: the root channel is 0

mumble.getUserByName("Alice");
mumble.getUserByUserId(42);
mumble.getChannelByName("AFK");
```

- **`userid`** identifies an account and is stable across reconnects. It's `-1`
  for anonymous users.
- **`session`** identifies one connection. It's new each time someone connects,
  and it's what actions are addressed to.

`User` and `Channel` objects are snapshots, replaced on every update. Keep IDs
rather than objects, and look up the current object when you need fresh data.
The maps are empty until `Ready`.

## Doing things

```ts
const user = mumble.getUserByName("Alice")!;
await user.setChannel(mumble.getChannelByName("AFK")!);
await user.setMute(true);
await user.sendMessage("<b>Hi!</b>"); // messages are HTML
await user.kick("bye");

const channel = mumble.channels.get(0)!;
const sub = await channel.createSubChannel("Gaming");
await sub.sendMessage("Welcome", true); // true: sub-channels get it too
await sub.delete();

await mumble.server.getInfo();          // { id, running, users, uptime_seconds, log_length, version }
await mumble.server.setMotd("Welcome!");
```

Writes resolve with the new state as plain data. The cache and the matching
event follow a moment later, once Murmur reports the change.

Failed calls throw `MumbleApiError`, with `status` and `problem` (RFC 9457 problem
details). A `404` usually means the user left or the channel is gone, which is
normal, so catch it:

```ts
import { MumbleApiError } from "ts-mumble-gateway-client";

await user.setChannel(afk).catch((e) => {
  if (!(e instanceof MumbleApiError && e.status === 404)) throw e;
});
```

## Events

| Event | Arguments |
|---|---|
| `Ready` | none. Fires once, when the first snapshot arrives. |
| `Disconnected`, `Reconnected` | `error?`, none |
| `UserConnected`, `UserDisconnected` | `user` |
| `UserStateChanged` | `user, oldUser` |
| `UserChannelChanged` | `user, newChannel, oldChannel` |
| `UserMuteChanged`, `UserDeafChanged`, `UserSuppressChanged`, `UserSelfMuteChanged`, `UserSelfDeafChanged`, `UserPrioritySpeakerChanged`, `UserRecordingChanged`, `UserCommentChanged`, `UserNameChanged` | `user` |
| `UserTextMessage` | `user, message`: `message.text` is HTML |
| `ChannelCreated`, `ChannelRemoved` | `channel` |
| `ChannelStateChanged` | `channel, oldChannel` |
| `AuthAttempt` | `username, password`: a Mumble login attempt |
| `All` | `type, args`: every event |

## Context menu actions

You can add items to a user's right-click menu in their Mumble client. A click
raises an event named after the action:

```ts
import { ContextActionScope } from "ts-mumble-gateway-client";

const offer = (user: User) => user.addContextAction("mybot:wave", "Wave", ContextActionScope.UserContext);
mumble.on(Events.Ready, () => mumble.sessions.forEach(offer));
mumble.on(Events.UserConnected, offer);

mumble.on("mybot:wave", ({ issuer, user }) => user?.sendMessage(`${issuer.name} waves at you`));
```

Menu items belong to one connection. They're lost when that user disconnects,
and when the gateway restarts, so add them again on `UserConnected` and
`Reconnected`. Every program connected to the gateway receives every click, so
prefix your action names.

## REST only

For scripts that read or change something and exit, skip the live connection:

```ts
import { MumbleApi } from "ts-mumble-gateway-client";

const api = new MumbleApi(process.env.MUMBLE_GATEWAY_URL!);
console.log(await api.getUsers());
```

`MumbleApi` covers the whole gateway, including:
- server info, log and bans;
- users, channels, ACLs and listeners;
- registered accounts and config;
- the gateway's login list.

`api.request(method, path, body)` calls any endpoint directly.

## Be careful

A gateway token can do everything the gateway can, and the server is shared with
real people. Some calls are destructive:
- `auth.flushCache()` deletes every login, so nobody can sign in to Mumble.
- `channel.delete()` also deletes every sub-channel.
- `setSuperuserPassword` and the config setters change the server for everyone.

`AuthAttempt` and `auth.getUsers()` expose plaintext passwords. Don't log them.
See [AGENTS.md](AGENTS.md#8-dangerous-operations-ask-your-person-first) for the
full list.

## Development

```sh
bun install
bun test          # unit tests against an in-process fake gateway
bun check         # type check
bun run build     # dist/esm and dist/cjs, with .d.ts
```

CI runs the type check, tests and build on every pull request. Changes to `main`
go through pull requests.

`test/live.test.ts` runs against a real gateway and Murmur. It creates and
deletes a login and a channel called `mgc-live`, so don't point it at a server
people use. It's skipped unless `MGC_GATEWAY_URL` is set:

```sh
MGC_GATEWAY_URL=http://TOKEN@127.0.0.1:8000 MGC_MUMBLE=127.0.0.1:64738 bun test live
```
