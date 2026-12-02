import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import MumbleApi, { ContextActionScope, httpBaseUrl, MumbleApiError } from "../src/api";
import { FakeGateway, gatewayChannel, gatewayUser } from "./fake-gateway";

const gateway = new FakeGateway();
const api = new MumbleApi(gateway.url);
afterAll(() => gateway.stop());
beforeEach(() => void gateway.requests.splice(0));

// Each old method name, the gateway route it should call, and with what body.
const writes: [string, () => Promise<unknown>, string, unknown][] = [
  ["updateUserState", () => api.updateUserState(5, { mute: true, comment: "c" }), "PATCH /users/5", { mute: true, comment: "c" }],
  ["sendUserMessage", () => api.sendUserMessage(5, "hi"), "POST /users/5/messages", { text: "hi" }],
  ["kickUser", () => api.kickUser(5, "bye now"), "DELETE /users/5?reason=bye+now", undefined],
  ["addUserToGroup", () => api.addUserToGroup(5, 2, "a b"), "PUT /users/5/groups/2/a%20b", undefined],
  ["removeUserFromGroup", () => api.removeUserFromGroup(5, 0, "admin"), "DELETE /users/5/groups/0/admin", undefined],
  ["removeChannel", () => api.removeChannel(3), "DELETE /channels/3", undefined],
  ["sendChannelMessage", () => api.sendChannelMessage(3, "yo", true), "POST /channels/3/messages", { text: "yo", tree: true }],
  ["updateAuthUser", () => api.updateAuthUser([{ id: 1, username: "a", password: "p", roles: [], displayName: "A" }]), "PUT /auth/users", [{ id: 1, username: "a", password: "p", roles: [], displayName: "A" }]],
  ["deleteAuthUser", () => api.deleteAuthUser({ username: "floppy" }), "DELETE /auth/users/floppy", undefined],
  ["flushAuthCache", () => api.flushAuthCache(), "DELETE /auth/users", undefined],
  ["setConfKey", () => api.setConfKey("welcometext", "hello"), "PUT /config/welcometext", { value: "hello" }],
  ["deleteConfKey", () => api.deleteConfKey("welcometext"), "DELETE /config/welcometext", undefined],
  ["sendWelcomeMessage", () => api.sendWelcomeMessage([1, 2]), "POST /server/welcome-message", { sessions: [1, 2] }],
  ["addContextAction", () => api.addContextAction(5, "poke", "Poke", ContextActionScope.UserContext), "POST /context-actions", { session: 5, action: "poke", text: "Poke", scope: 4 }],
  ["setSuperuserPassword", () => api.setSuperuserPassword("pw"), "PUT /server/superuser-password", { password: "pw" }],
  ["addListener", () => api.addListener(5, 3), "PUT /users/5/listening/3", undefined],
  ["removeListener", () => api.removeListener(5, 3), "DELETE /users/5/listening/3", undefined],
  ["setListenerVolume", () => api.setListenerVolume(5, 3, 0.5), "PUT /users/5/listening/3/volume", { adjustment: 0.5 }],
];

describe("writes call the gateway's routes", () => {
  test.each(writes)("%s", async (_name, call, route, body) => {
    await call();
    const { method, path, body: sent } = gateway.last();
    expect(`${method} ${path}`).toBe(route);
    expect(sent).toEqual(body);
  });
});

test("updateUserState only sends fields the gateway can change", async () => {
  gateway.reply("PATCH /users/5", gatewayUser({ session: 5, mute: true }));
  const user = await api.updateUserState(5, { mute: true, session: 9, onlinesecs: 1 } as never);
  expect(gateway.last().body).toEqual({ mute: true });
  expect(user.mute).toBe(true);
});

test("reads map responses to the old shapes", async () => {
  gateway.reply("GET /server", { id: 1, running: true, users: 0, uptimeSeconds: 5, logLength: 1, version: "1.5.0" });
  gateway.reply("GET /users", [gatewayUser({ session: 2, userId: 4 })]);
  gateway.reply("GET /channels", [gatewayChannel()]);
  gateway.reply("POST /channels", gatewayChannel({ id: 9, name: "new", parent: 0 }));
  gateway.reply("GET /server/bans", [{ address: "10.0.0.1", bits: 128, name: "x", hash: "", reason: "r", start: 1, duration: 0 }]);
  gateway.reply("GET /server/log?offset=0&count=2", [{ timestamp: 1, text: "hello" }]);
  gateway.reply("GET /registrations?filter=", [{ userId: 1, name: "alice" }]);
  gateway.reply("GET /registrations/1", { userId: 1, name: "alice", email: null, comment: null, hash: "h", lastActive: "now" });
  gateway.reply("GET /config/welcometext", { key: "welcometext", value: "hi" });
  gateway.reply("GET /users/5/permissions/0", { effective: 7, allowed: null });
  gateway.reply("GET /users/5/permissions/0?check=1", { effective: 7, allowed: true });
  gateway.reply("GET /users/5/listening/3/volume", { adjustment: 0.25 });
  gateway.reply("GET /users/5/certificates", ["AAEC"]);

  expect(await api.getServer()).toMatchObject({ uptime_seconds: 5, log_length: 1 });
  expect(await api.getServerId()).toBe(1);
  expect((await api.getUsers())[0]).toMatchObject({ session: 2, userid: 4 });
  expect((await api.getChannels())[0]!.name).toBe("Root");
  expect(await api.createChannel("new", 0)).toMatchObject({ id: 9, parent: 0 });
  expect(gateway.last().body).toEqual({ name: "new", parent: 0 });
  expect((await api.getBans())[0]).toMatchObject({ ip: "10.0.0.1", address: expect.any(Array) });
  expect(await api.getLog(0, 2)).toEqual([{ timestamp: 1, txt: "hello" }]);
  expect(await api.getRegisteredUsers()).toEqual({ "1": "alice" });
  expect(await api.getRegisteredUser(1)).toEqual({ UserName: "alice", UserLastActive: "now", UserHash: "h" });
  expect(await api.getConfKey("welcometext")).toBe("hi");
  expect(await api.getUserPermissions(5, 0)).toBe(7);
  expect(await api.hasPermissions(5, 0, 1)).toBe(true);
  expect(await api.getListenerVolume(5, 3)).toBe(0.25);
  expect(await api.getCertificateList(5)).toEqual(["AAEC"]);
});

test("lookups go through /registrations/lookup", async () => {
  gateway.reply("POST /registrations/lookup", { names: { "1": "alice" }, ids: { alice: 1 } });

  expect(await api.getUsernames([1])).toEqual({ "1": "alice" });
  expect(gateway.last().body).toEqual({ ids: [1] });
  expect(await api.getUserids(["alice"])).toEqual({ alice: 1 });
  expect(gateway.last().body).toEqual({ names: ["alice"] });
});

test("getIsListening: 204 is true, a plain 404 is false, an unknown session throws", async () => {
  gateway.reply("GET /users/5/listening/3", undefined, 204);
  gateway.reply("GET /users/5/listening/4", { status: 404, type: "https://tools.ietf.org/html/rfc9110#section-15.5.5" }, 404);
  gateway.reply("GET /users/9/listening/3", { status: 404, type: "InvalidSessionException", title: "No such session." }, 404);

  expect(await api.getIsListening(5, 3)).toBe(true);
  expect(await api.getIsListening(5, 4)).toBe(false);
  expect(api.getIsListening(9, 3)).rejects.toBeInstanceOf(MumbleApiError);
});

test("errors carry the status and problem details, also under response", async () => {
  gateway.reply("GET /users/99", { status: 404, title: "No such session.", type: "InvalidSessionException" }, 404);

  const error = (await api.getUser(99).catch((e) => e)) as MumbleApiError;
  expect(error).toBeInstanceOf(MumbleApiError);
  expect(error.status).toBe(404);
  expect(error.response.status).toBe(404);
  expect(error.problem?.type).toBe("InvalidSessionException");
  expect(error.message).toContain("No such session.");
});

test("httpBaseUrl accepts http(s), ws(s) and bare host:port", () => {
  expect(httpBaseUrl("ws://127.0.0.1:8000")).toBe("http://127.0.0.1:8000");
  expect(httpBaseUrl("wss://mumble.example/")).toBe("https://mumble.example");
  expect(httpBaseUrl("localhost:8000")).toBe("http://localhost:8000");
  expect(httpBaseUrl("https://x.test//")).toBe("https://x.test");
});
