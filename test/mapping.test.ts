import { describe, expect, test } from "bun:test";
import { addressBytes, packLegacyVersion, toAcl, toServer, toTree, toUser, toUserInfo } from "../src/mapping";
import { gatewayChannel, gatewayUser } from "./fake-gateway";

describe("packLegacyVersion", () => {
  test.each([
    ["1.2.3", 0x010203],
    ["1.5.634", 0x0105ff], // patch capped at 255, as Mumble's legacy field does
    [null, 0],
    ["", 0],
  ])("%p -> %p", (version, packed) => {
    expect(packLegacyVersion(version)).toBe(packed);
  });
});

describe("addressBytes", () => {
  test("maps IPv4 into IPv6", () => {
    expect(addressBytes("192.168.1.10")).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 192, 168, 1, 10]);
  });

  test("parses IPv6 with ::", () => {
    expect(addressBytes("2001:db8::1")).toEqual([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(addressBytes("::1")).toEqual([...Array(15).fill(0), 1]);
    expect(addressBytes("::")).toEqual(Array(16).fill(0));
  });

  test("parses full IPv6 and embedded IPv4", () => {
    expect(addressBytes("1:2:3:4:5:6:7:8")).toEqual([0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0, 7, 0, 8]);
    expect(addressBytes("::ffff:10.0.0.1")).toEqual(addressBytes("10.0.0.1"));
  });

  test("returns [] for missing or invalid addresses", () => {
    expect(addressBytes(null)).toEqual([]);
    expect(addressBytes("300.1.1.1")).toEqual([]);
    expect(addressBytes("1::2::3")).toEqual([]);
    expect(addressBytes("1:2:3")).toEqual([]);
  });
});

test("toUser uses murmur-sync-client's field names", () => {
  const user = toUser(gatewayUser({ session: 7, userId: 3, onlineSeconds: 60, idleSeconds: 5, bytesPerSecond: 9 }));

  expect(user).toMatchObject({
    session: 7,
    userid: 3,
    onlinesecs: 60,
    idlesecs: 5,
    bytespersec: 9,
    osversion: "6",
    tcponly: false,
    version: 0x010500,
    versionString: "1.5.0",
    ip: "192.168.1.10",
  });
  expect(user.address).toHaveLength(16);
  expect(user).not.toHaveProperty("userId");
});

test("toTree renames channel to c, recursively", () => {
  const tree = toTree({
    channel: gatewayChannel(),
    users: [gatewayUser({ userId: 1 })],
    children: [{ channel: gatewayChannel({ id: 1, parent: 0 }), children: [], users: [] }],
  });

  expect(tree.c.id).toBe(0);
  expect(tree.users[0]!.userid).toBe(1);
  expect(tree.children[0]!.c.parent).toBe(0);
});

test("toAcl exposes both numeric and named keys", () => {
  const acl = toAcl({
    acls: [{ applyHere: true, applySubs: true, inherited: false, userId: -1, group: "admin", allow: 1, deny: 0 }],
    groups: [{ name: "admin", inherited: false, inherit: true, inheritable: true, add: [1], remove: [], members: [1] }],
    inherit: true,
  });

  expect(acl["0"][0]).toMatchObject({ userid: -1, group: "admin" });
  expect(acl["1"][0]!.members).toEqual([1]);
  expect(acl["2"]).toBe(true);
  expect(acl.acls).toBe(acl["0"]);
});

test("toServer and toUserInfo use the old names", () => {
  expect(toServer({ id: 1, running: true, users: 2, uptimeSeconds: 3, logLength: 4, version: "1.5.0" })).toEqual({
    id: 1,
    running: true,
    users: 2,
    uptime_seconds: 3,
    log_length: 4,
    version: "1.5.0",
  });
  expect(
    toUserInfo({ userId: 1, name: "alice", email: null, comment: "hi", hash: null, lastActive: "2026-01-01" }),
  ).toEqual({ UserName: "alice", UserLastActive: "2026-01-01", UserComment: "hi" });
});
