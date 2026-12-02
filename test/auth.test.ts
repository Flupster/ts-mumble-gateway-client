import { afterEach, describe, expect, test } from "bun:test";
import MumbleSync, { Events, LogLevel, MumbleApi, MumbleApiError, parseGatewayUrl } from "../src/index";
import { FakeGateway, gatewayChannel, gatewayUser } from "./fake-gateway";

describe("parseGatewayUrl", () => {
  test.each([
    ["http://tok@localhost:8000", "http://localhost:8000", "tok"],
    ["http://tok@localhost:8000/", "http://localhost:8000", "tok"],
    ["https://tok@gw.example/mumble/", "https://gw.example/mumble", "tok"],
    ["http://:tok@localhost:8000", "http://localhost:8000", "tok"], // token as the password
    ["ws://tok@127.0.0.1:8000", "http://127.0.0.1:8000", "tok"],
    ["tok@localhost:8000", "http://localhost:8000", "tok"], // bare host
    ["http://a%2Fb%40c@localhost:8000", "http://localhost:8000", "a/b@c"], // percent-encoded
    ["http://localhost:8000", "http://localhost:8000", undefined],
  ])("%s", (input, baseUrl, token) => {
    expect(parseGatewayUrl(input)).toEqual({ baseUrl, token });
  });
});

describe("REST requests", () => {
  let gateway: FakeGateway;
  afterEach(() => gateway.stop());

  test("send the URL's token as a Bearer header, and keep it out of the URL", async () => {
    gateway = new FakeGateway(0, "s3cret");
    gateway.reply("GET /channels", [gatewayChannel()]);
    const api = new MumbleApi(gateway.url.replace("http://", "http://s3cret@"));

    expect(api.baseUrl).not.toContain("s3cret");
    expect(await api.getChannels()).toHaveLength(1);
    expect(gateway.last().authorization).toBe("Bearer s3cret");
  });

  test("options.token overrides the URL's", async () => {
    gateway = new FakeGateway(0, "right");
    gateway.reply("GET /channels", []);
    const api = new MumbleApi(gateway.url.replace("http://", "http://wrong@"), { token: "right" });
    expect(await api.getChannels()).toEqual([]);
  });

  test("a missing or wrong token is a 401 MumbleApiError, without the token in the message", async () => {
    gateway = new FakeGateway(0, "right");

    const missing = (await new MumbleApi(gateway.url).getChannels().catch((e) => e)) as MumbleApiError;
    expect(missing).toBeInstanceOf(MumbleApiError);
    expect(missing.status).toBe(401);

    const wrong = (await new MumbleApi(gateway.url.replace("http://", "http://wrong@"))
      .getChannels()
      .catch((e) => e)) as MumbleApiError;
    expect(wrong.status).toBe(401);
    expect(wrong.message).not.toContain("wrong@");
  });

  test("no token, no Authorization header", async () => {
    gateway = new FakeGateway();
    gateway.reply("GET /channels", []);
    await new MumbleApi(gateway.url).getChannels();
    expect(gateway.last().authorization).toBeNull();
  });
});

describe("hub", () => {
  let gateway: FakeGateway;
  let sync: MumbleSync | undefined;
  afterEach(async () => {
    await sync?.close();
    sync = undefined;
    gateway.stop();
  });

  test("connects with the URL's token", async () => {
    gateway = new FakeGateway(0, "s3cret");
    gateway.snapshot = { users: [gatewayUser({ session: 1, userId: 3 })], channels: [gatewayChannel()] };
    sync = new MumbleSync(gateway.url.replace("http://", "http://s3cret@"), { logLevel: LogLevel.None });

    await sync.waitUntilReady();
    expect(sync.users.get(3)?.session).toBe(1);

    gateway.reply("GET /server", { id: 1, running: true, users: 1, uptimeSeconds: 1, logLength: 0, version: "1.5" });
    await sync.api.getServer();
    expect(gateway.last().authorization).toBe("Bearer s3cret");
  });

  test("with a wrong token it reports Disconnected and keeps retrying (a token may be added by hand)", async () => {
    gateway = new FakeGateway(0, "right");
    sync = new MumbleSync(gateway.url.replace("http://", "http://wrong@"), { logLevel: LogLevel.None });

    const error = await new Promise<Error | undefined>((resolve) => sync!.once(Events.Disconnected, resolve));
    expect(String(error)).toContain("401");
    expect(sync.ready).toBe(false);
  });
});
