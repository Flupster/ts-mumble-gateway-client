import { afterEach, beforeEach, expect, test } from "bun:test";
import MumbleSync, { ContextActionScope, Events, LogLevel } from "../src/index";
import { FakeGateway, gatewayChannel, gatewayUser } from "./fake-gateway";

let gateway: FakeGateway;
let sync: MumbleSync;

const root = gatewayChannel();
const lobby = gatewayChannel({ id: 1, name: "Lobby", parent: 0 });

beforeEach(() => {
  gateway = new FakeGateway();
  gateway.snapshot = {
    users: [gatewayUser({ session: 10, userId: 1, name: "alice" }), gatewayUser({ session: 11, userId: 2, name: "bob" })],
    channels: [root, lobby],
  };
});

afterEach(async () => {
  await sync?.close();
  gateway.stop();
});

function connect(url = gateway.url) {
  sync = new MumbleSync(url, { logLevel: LogLevel.None });
  return sync;
}

/** Resolves with the args of the next emit of event. */
function next(event: string) {
  return new Promise<unknown[]>((resolve) => sync.once(event, (...args: unknown[]) => resolve(args)));
}

test("ready fires on the first snapshot, with users keyed by user ID", async () => {
  connect();
  await next(Events.Ready);

  expect(sync.ready).toBe(true);
  expect([...sync.users.keys()].sort()).toEqual([1, 2]);
  expect(sync.users.get(1)!.session).toBe(10);
  expect([...sync.sessions.keys()].sort()).toEqual([10, 11]);
  expect(sync.channels.get(1)!.name).toBe("Lobby");
  expect(sync.users.get(1)!.getChannel().name).toBe("Root");
});

test("double logins and anonymous users: users holds the newest session, sessions holds them all", async () => {
  gateway.snapshot.users.push(
    gatewayUser({ session: 30, userId: -1, name: "anon-a" }),
    gatewayUser({ session: 31, userId: -1, name: "anon-b" }),
  );
  connect();
  await sync.waitUntilReady();

  expect(sync.users.get(-1)?.name).toBe("anon-b");
  expect(sync.getUsersByUserId(-1).map((u) => u.name).sort()).toEqual(["anon-a", "anon-b"]);
  expect(sync.sessions.size).toBe(4);

  // Alice logs in again: users points at the new session.
  const connected = next(Events.UserConnected);
  gateway.send("userConnected", { state: gatewayUser({ session: 40, userId: 1, name: "alice" }) });
  await connected;
  expect(sync.users.get(1)?.session).toBe(40);

  // Her new session leaves: users falls back to the one still connected.
  let disconnected = next(Events.UserDisconnected);
  gateway.send("userDisconnected", { state: gatewayUser({ session: 40, userId: 1, name: "alice" }) });
  await disconnected;
  expect(sync.users.get(1)?.session).toBe(10);

  // A state change on the older session doesn't steal the entry back from a newer one.
  gateway.send("userConnected", { state: gatewayUser({ session: 41, userId: 1, name: "alice" }) });
  await next(Events.UserConnected);
  gateway.send("userStateChanged", { state: gatewayUser({ session: 10, userId: 1, name: "alice", mute: true }) });
  await next(Events.UserStateChanged);
  expect(sync.users.get(1)?.session).toBe(41);
  expect(sync.sessions.get(10)?.mute).toBe(true);

  // Both gone: so is she.
  gateway.send("userDisconnected", { state: gatewayUser({ session: 41, userId: 1, name: "alice" }) });
  await next(Events.UserDisconnected);
  disconnected = next(Events.UserDisconnected);
  gateway.send("userDisconnected", { state: gatewayUser({ session: 10, userId: 1, name: "alice" }) });
  await disconnected;
  expect(sync.users.has(1)).toBe(false);
  expect(sync.getUserBySession(10)).toBeUndefined();
});

test("user state changes raise the derived events", async () => {
  connect();
  await sync.waitUntilReady();

  const all: string[] = [];
  sync.on(Events.All, (type) => all.push(type));
  const moved = next(Events.UserChannelChanged);

  gateway.send("userStateChanged", { state: gatewayUser({ session: 10, name: "renamed", channel: 1, selfMute: true }) });
  const [user, newChannel, oldChannel] = (await moved) as [{ name: string }, { name: string }, { name: string }];

  expect(user.name).toBe("renamed");
  expect(newChannel.name).toBe("Lobby");
  expect(oldChannel.name).toBe("Root");
  expect(all).toEqual([
    Events.UserStateChanged,
    Events.UserChannelChanged,
    Events.UserSelfMuteChanged,
    Events.UserNameChanged,
  ]);
});

test("connect, disconnect and text messages", async () => {
  connect();
  await sync.waitUntilReady();

  const connected = next(Events.UserConnected);
  gateway.send("userConnected", { state: gatewayUser({ session: 12, userId: 5, name: "floppy" }) });
  await connected;
  expect(sync.getUserByName("floppy")?.session).toBe(12);
  expect(sync.getUsersByUserId(5).map((u) => u.session)).toEqual([12]);
  expect(sync.getUserByUserId(5)?.session).toBe(12);
  expect(sync.users.get(5)?.name).toBe("floppy");

  const message = next(Events.UserTextMessage);
  gateway.send("userTextMessage", {
    state: gatewayUser({ session: 12, userId: 5, name: "floppy" }),
    message: { sessions: [], channels: [0], trees: [], text: "hello" },
  });
  const [from, text] = (await message) as [{ name: string }, unknown];
  expect(from.name).toBe("floppy");
  expect(text).toEqual({ sessions: [], channels: [0], trees: [], text: "hello" });

  const disconnected = next(Events.UserDisconnected);
  gateway.send("userDisconnected", { state: gatewayUser({ session: 12, userId: 5, name: "floppy" }) });
  expect(((await disconnected)[0] as { session: number }).session).toBe(12);
  expect(sync.users.has(5)).toBe(false);
  expect(sync.users.size).toBe(2);
  expect(sync.sessions.has(12)).toBe(false);
});

test("channel events keep the channel map current", async () => {
  connect();
  await sync.waitUntilReady();

  const created = next(Events.ChannelCreated);
  gateway.send("channelCreated", { state: gatewayChannel({ id: 2, name: "AFK", parent: 0 }) });
  await created;
  expect(sync.getChannelByName("AFK")?.id).toBe(2);

  const changed = next(Events.ChannelStateChanged);
  gateway.send("channelStateChanged", { state: gatewayChannel({ id: 2, name: "Away", parent: 0 }) });
  const [channel, old] = (await changed) as [{ name: string }, { name: string }];
  expect([channel.name, old.name]).toEqual(["Away", "AFK"]);

  const removed = next(Events.ChannelRemoved);
  gateway.send("channelRemoved", { state: gatewayChannel({ id: 2, name: "Away", parent: 0 }) });
  expect(((await removed)[0] as { name: string }).name).toBe("Away");
  expect(sync.channels.has(2)).toBe(false);
});

test("context actions are emitted under the action name", async () => {
  connect();
  await sync.waitUntilReady();

  const poke = next("poke");
  gateway.send("context", { action: "poke", user: gatewayUser({ session: 10 }), session: 11, channel: -1 });
  const [data] = (await poke) as [{ action: string; issuer: { session: number }; user: { session: number }; channel: unknown }];

  expect(data.action).toBe("poke");
  expect(data.issuer.session).toBe(10);
  expect(data.user.session).toBe(11);
  expect(data.channel).toBeUndefined();
});

test("authAttempt passes username and password as two arguments", async () => {
  connect();
  await sync.waitUntilReady();

  const attempt = next(Events.AuthAttempt);
  gateway.send("authAttempt", { username: "floppy", password: "test" });
  expect(await attempt).toEqual(["floppy", "test"]);
});

test("updates replace the caches, dropping users that left unnoticed", async () => {
  connect();
  await sync.waitUntilReady();
  const usersMap = sync.users;

  const updated = new Promise<void>((resolve) => sync.manager.once("update", () => resolve()));
  gateway.send("update", { users: [gatewayUser({ session: 11, userId: 2 })], channels: [root] });
  await updated;

  expect([...sync.users.keys()]).toEqual([2]);
  expect([...sync.sessions.keys()]).toEqual([11]);
  expect(sync.users).toBe(usersMap);
  expect(sync.channels.has(1)).toBe(false);
});

test("model methods call the API for that user or channel", async () => {
  connect();
  await sync.waitUntilReady();
  const user = sync.users.get(1)!; // session 10
  const channel = sync.channels.get(1)!;

  await user.listen(channel, true);
  expect(gateway.last()).toMatchObject({ method: "PUT", path: "/users/10/listening/1" });
  await user.listen(channel, false);
  expect(gateway.last()).toMatchObject({ method: "DELETE", path: "/users/10/listening/1" });
  await channel.setUserListening(user, true);
  expect(gateway.last()).toMatchObject({ method: "PUT", path: "/users/10/listening/1" });
  await user.setChannel(channel);
  expect(gateway.last()).toMatchObject({ method: "PATCH", path: "/users/10", body: { channel: 1 } });
  await user.addContextAction("poke", "Poke", ContextActionScope.UserContext);
  expect(gateway.last()).toMatchObject({ path: "/context-actions", body: { session: 10, scope: 4 } });
  await channel.addLink(sync.channels.get(0)!);
  expect(gateway.last()).toMatchObject({ method: "PATCH", path: "/channels/1", body: { links: [0] } });

  await sync.server.setMotd("hello", true);
  expect(gateway.requests.slice(-2).map((r) => `${r.method} ${r.path}`)).toEqual([
    "PUT /config/welcometext",
    "POST /server/welcome-message",
  ]);
  expect(gateway.last().body).toEqual({ sessions: [10, 11] });

  // Models don't drag the sync along when serialized.
  expect(JSON.parse(JSON.stringify(user)).session).toBe(10);
});

test("reconnects after the gateway drops the connection and gets a fresh snapshot", async () => {
  connect();
  await sync.waitUntilReady();

  const disconnected = next(Events.Disconnected);
  const reconnected = next(Events.Reconnected);
  const handshake = gateway.nextHandshake();
  gateway.snapshot = { users: [gatewayUser({ session: 20, userId: 7 })], channels: [root] };
  gateway.dropConnections();
  await disconnected;
  await handshake;
  await reconnected;

  await Bun.sleep(50);
  expect([...sync.users.keys()]).toEqual([7]);
});

test("keeps trying until the gateway is up", async () => {
  const { port, url } = gateway;
  gateway.stop();
  connect(url);

  const disconnects: unknown[] = [];
  sync.on(Events.Disconnected, (error) => disconnects.push(error));
  await Bun.sleep(1300); // a few failed attempts
  expect(sync.connected).toBe(false);
  expect(disconnects).toHaveLength(1);

  gateway = new FakeGateway(port);
  gateway.snapshot = { users: [], channels: [root] };
  await sync.waitUntilReady();
  expect(sync.connected).toBe(true);
}, 10_000);

test("socket keeps socket.io's surface: connect, onAny, on/off for hub events", async () => {
  connect();
  const connected = new Promise<void>((resolve) => sync.socket.on("connect", () => resolve()));
  await connected;
  expect(sync.socket.connected).toBe(true);
  await sync.waitUntilReady();

  const any: unknown[][] = [];
  sync.socket.onAny((event, ...args) => any.push([event, ...args]));
  const raw: unknown[] = [];
  const listener = (payload: unknown) => raw.push(payload);
  sync.socket.on("authAttempt", listener);

  const attempt = next(Events.AuthAttempt);
  gateway.send("authAttempt", { username: "a", password: "b" });
  await attempt;
  await Bun.sleep(20); // SignalR runs an event's handlers one after another, asynchronously
  expect(any).toEqual([["authAttempt", { username: "a", password: "b" }]]);
  expect(raw).toEqual([{ username: "a", password: "b" }]);

  sync.socket.off("authAttempt", listener);
  const again = next(Events.AuthAttempt);
  gateway.send("authAttempt", { username: "c", password: "d" });
  await again;
  await Bun.sleep(20);
  expect(raw).toHaveLength(1);
  expect(any).toHaveLength(2);
});

test("socket raises disconnect and connect around a gateway restart", async () => {
  connect();
  await sync.waitUntilReady();

  const events: string[] = [];
  sync.socket.on("disconnect", () => events.push("disconnect"));
  sync.socket.on("connect", () => events.push("connect"));
  const reconnected = next(Events.Reconnected);
  gateway.dropConnections();
  await reconnected;

  expect(events).toEqual(["disconnect", "connect"]);
});

test("a state change for an uncached user passes them as their own old state, with no derived events", async () => {
  connect();
  await sync.waitUntilReady();

  const all: string[] = [];
  sync.on(Events.All, (type) => all.push(type));
  const changed = next(Events.UserStateChanged);
  gateway.send("userStateChanged", { state: gatewayUser({ session: 99, channel: 1, mute: true }) });
  const [user, oldUser] = (await changed) as [{ session: number }, unknown];

  expect(oldUser).toBe(user);
  expect(all).toEqual([Events.UserStateChanged]);
});
