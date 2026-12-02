import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import MumbleSync, { Events, LogLevel, MumbleApiError } from "../src/index";
import type User from "../src/models/user";
import { MumbleClient } from "./mumble-client";

// End-to-end against a running MumbleGateway. Skipped unless MGC_GATEWAY_URL is set:
//   MGC_GATEWAY_URL=http://127.0.0.1:8000 MGC_MUMBLE=127.0.0.1:64738 bun test live
// It adds (then removes) an auth user "mgc-live" and a channel "mgc-live", and logs in
// to Mumble as that user. Don't point it at a server people are using.

const gatewayUrl = process.env.MGC_GATEWAY_URL;
const [mumbleHost = "127.0.0.1", mumblePort = "64738"] = (process.env.MGC_MUMBLE ?? "").split(":").filter(Boolean);
const authUser = { id: 9001, username: "mgc-live", password: "mgc-live-pw", displayName: "MGC-Live", roles: ["admin"] };

describe.skipIf(!gatewayUrl)("live gateway", () => {
  let sync: MumbleSync;
  let client: MumbleClient | undefined;

  const next = <T extends unknown[]>(event: string, where: (...args: T) => boolean = () => true) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), 10_000);
      const listener = (...args: unknown[]) => {
        if (!where(...(args as T))) return;
        clearTimeout(timer);
        sync.off(event, listener);
        resolve(args as T);
      };
      sync.on(event, listener);
    });

  beforeAll(async () => {
    sync = new MumbleSync(gatewayUrl!, { logLevel: LogLevel.Warning });
    await sync.waitUntilReady();
  });

  afterAll(async () => {
    client?.close();
    await sync.auth.deleteUser(authUser).catch(() => {});
    const leftover = sync.getChannelByName("mgc-live");
    if (leftover) await leftover.delete().catch(() => {});
    await sync.close();
  });

  test("server info and config", async () => {
    const info = await sync.api.getServer();
    expect(info.running).toBe(true);
    expect(await sync.api.getServerId()).toBe(info.id);
    expect(typeof (await sync.server.getMotd())).toBe("string");
    expect(sync.channels.get(0)?.parent).toBe(-1);
    expect(sync.api.getConfKey("welcometext")).resolves.toBeString();
  });

  test("auth users round trip", async () => {
    await sync.auth.updateUsers([authUser]);
    expect(await sync.auth.getUsers()).toContainEqual(authUser);
    await sync.auth.deleteUser(authUser);
    expect((await sync.auth.getUsers()).map((u) => u.username)).not.toContain("mgc-live");
    await sync.auth.updateUsers([authUser]);
  });

  test("login raises authAttempt and userConnected, keyed by session", async () => {
    const attempt = next<[string, string]>(Events.AuthAttempt, (name) => name === "mgc-live");
    const connected = next<[User]>(Events.UserConnected, (u) => u.userid === authUser.id);

    client = await MumbleClient.connect(mumbleHost, Number(mumblePort), authUser.username, authUser.password);

    expect(await attempt).toEqual(["mgc-live", "mgc-live-pw"]);
    const [user] = await connected;
    expect(user.session).toBe(client.session);
    expect(user.name).toBe("MGC-Live");
    expect(user.versionString).toBe("1.5.0");
    expect(user.version).toBe(0x010500);
    expect(user.ip).toBeString();
    expect(user.address).toHaveLength(16);
    expect(sync.users.get(client.session)?.name).toBe("MGC-Live");
  });

  test("model methods change state and the derived events follow", async () => {
    const user = sync.users.get(client!.session)!;

    const muted = next<[User]>(Events.UserMuteChanged, (u) => u.session === user.session);
    await user.setMute(true);
    expect((await muted)[0].mute).toBe(true);

    const commented = next<[User]>(Events.UserCommentChanged, (u) => u.session === user.session);
    const comment = `from mgc ${Date.now()}`; // Murmur keeps comments across logins
    await user.setComment(comment);
    expect((await commented)[0].comment).toBe(comment);

    expect(await user.getChannelPermissions(0)).toBeNumber();
    expect(await user.hasPermissions(sync.channels.get(0)!, 0x1)).toBe(true); // admin role -> Write on root
    expect(await user.getCertificateList()).toEqual([]);
  });

  test("channels: create, move a user in, listen, link, delete", async () => {
    const root = sync.channels.get(0)!;
    const channel = await root.createSubChannel("mgc-live");
    expect(channel.parent).toBe(0);
    const user = sync.users.get(client!.session)!;

    const moved = next<[User, unknown, unknown]>(Events.UserChannelChanged, (u) => u.session === user.session);
    await user.setChannel(channel);
    expect((await moved)[0].channel).toBe(channel.id);

    await user.setChannel(0);
    await user.listen(channel, true);
    expect(await user.isListening(channel)).toBe(true);
    expect(await channel.isUserListening(user)).toBe(true);
    expect((await channel.getListeners()).map((u) => u?.session)).toContain(user.session);
    await user.setListenerVolume(channel, 0.5);
    expect(await user.getListenerVolume(channel)).toBe(0.5);
    await channel.setUserListening(user, false);
    expect(await user.isListening(channel)).toBe(false);

    const acl = await channel.getACL();
    expect(acl["2"]).toBe(true);

    await channel.delete();
    await expect(sync.api.getChannel(channel.id)).rejects.toBeInstanceOf(MumbleApiError);
  });

  test("text messages and context actions reach the sync", async () => {
    const message = next<[User, TextMessage]>(Events.UserTextMessage, (u) => u.session === client!.session);
    client!.sendChannelMessage(0, "hello from mgc");
    const [from, text] = await message;
    expect(from.name).toBe("MGC-Live");
    expect(text.text).toBe("hello from mgc");
    expect(text.channels).toEqual([0]);

    // Adding works; clicking it needs a real Mumble client, so the event isn't covered here.
    await sync.users.get(client!.session)!.addContextAction("mgc-poke", "Poke", 4);
  });

  test("errors come back as MumbleApiError with Murmur's exception name", async () => {
    const error = (await sync.api.getUser(999_999).catch((e) => e)) as MumbleApiError;
    expect(error).toBeInstanceOf(MumbleApiError);
    expect(error.status).toBe(404);
    expect(error.problem?.type).toBe("InvalidSessionException");
  });

  test("kick raises userDisconnected", async () => {
    const user = sync.users.get(client!.session)!;
    const gone = next<[User]>(Events.UserDisconnected, (u) => u.session === user.session);
    await user.kick("bye");
    await gone;
    expect(sync.users.has(user.session)).toBe(false);
    client = undefined;
  });
});
