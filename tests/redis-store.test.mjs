import test from "node:test";
import assert from "node:assert/strict";
import { createRedisStore, redisConfig } from "../lib/redis-store.mjs";
import { createApiHandler } from "../netlify/functions/api.mjs";
import { createFakeUpstash } from "./fake-upstash.mjs";

const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0] || "";
const post = (handler, url, body, { ip = "203.0.113.40", cookie = "" } = {}) => handler(new Request(`https://orbit.test${url}`, { method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": ip, cookie }, body: JSON.stringify(body) }));

test("Redis config accepts Upstash and Vercel Marketplace environment names", () => {
  assert.deepEqual(redisConfig({ UPSTASH_REDIS_REST_URL: "https://db.upstash.io/", UPSTASH_REDIS_REST_TOKEN: " upstash-token " }), { url: "https://db.upstash.io", token: "upstash-token", prefix: "turbochat:v1:" });
  assert.deepEqual(redisConfig({ KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "kv-token", TURBOCHAT_REDIS_PREFIX: "custom:" }), { url: "https://kv.example", token: "kv-token", prefix: "custom:" });
  assert.equal(redisConfig({}), null);
  assert.equal(redisConfig({ UPSTASH_REDIS_REST_URL: "https://db.upstash.io" }), null);
  assert.equal(redisConfig({ UPSTASH_REDIS_REST_URL: "ftp://db", UPSTASH_REDIS_REST_TOKEN: "token" }), null);
  assert.equal(redisConfig({ UPSTASH_REDIS_REST_URL: "https://db.example", UPSTASH_REDIS_REST_TOKEN: "token", TURBOCHAT_REDIS_PREFIX: "bad prefix*" }).prefix, "turbochat:v1:");
});

test("Redis store keeps keys in its prefix and supports text, JSON, list, delete, and atomic counters", async () => {
  const redis = await createFakeUpstash({ token: "adapter-token" });
  try {
    const store = createRedisStore({ url: redis.url, token: redis.token, prefix: "app:test:" });
    await store.set("plain", "value");
    await store.setJSON("state", { rooms: ["global"], count: 2 });
    await store.setJSON("messages/global/000-one", { id: "one" });
    await store.setJSON("messages/global/001-two", { id: "two" });
    await store.setJSON("other/plain", { id: "other" });
    assert.equal(await store.get("plain"), "value");
    assert.deepEqual(await store.get("state", { type: "json" }), { rooms: ["global"], count: 2 });
    assert.equal(await store.get("missing"), null);
    assert.equal(await store.get("missing", { type: "json" }), null);
    assert.deepEqual((await store.list({ prefix: "messages/global/" })).blobs.map(blob => blob.key).sort(), ["messages/global/000-one", "messages/global/001-two"]);
    assert.deepEqual((await store.list()).blobs.map(blob => blob.key).sort(), ["messages/global/000-one", "messages/global/001-two", "other/plain", "plain", "state"]);
    assert.equal(redis.records.has("app:test:state"), true);
    assert.equal([...redis.records.keys()].some(key => key.startsWith("state")), false, "adapter keys stay inside the prefix");
    await store.delete("plain");
    assert.equal(await store.get("plain"), null);
    const first = await store.increment("rate/write:198.51.100.1", 60000);
    const second = await store.increment("rate/write:198.51.100.1", 60000);
    assert.equal(first.count, 1); assert.equal(second.count, 2);
    assert.ok(first.resetAt > Date.now() && second.resetAt >= first.resetAt);
    redis.advance(60001);
    assert.equal((await store.increment("rate/write:198.51.100.1", 60000)).count, 1, "an expired window starts over");
  } finally { await redis.close(); }
});

test("Redis store reports HTTP and Redis failures instead of returning empty data", async () => {
  const badFetch = async () => new Response(JSON.stringify({ error: "proxy refused" }), { status: 500 });
  const store = createRedisStore({ url: "https://redis.example", token: "token", fetchImpl: badFetch });
  await assert.rejects(() => store.get("state"), /status 500/);
  const errorFetch = async () => new Response(JSON.stringify({ error: "WRONGTYPE" }), { status: 200 });
  const rejected = createRedisStore({ url: "https://redis.example", token: "token", fetchImpl: errorFetch });
  await assert.rejects(() => rejected.list({ prefix: "messages/" }), /WRONGTYPE/);
  const broken = createRedisStore({ url: "https://redis.example", token: "token", fetchImpl: async () => new Response(JSON.stringify({ result: "not-an-array" }), { status: 200 }) });
  await assert.rejects(() => broken.list({ prefix: "messages/" }), /unexpected list/);
});

test("rate limits are shared across separate hosted instances when Redis is connected", async () => {
  const redis = await createFakeUpstash({ token: "rate-token" });
  try {
    const config = { url: redis.url, token: redis.token, prefix: "rate-test:" };
    const first = createApiHandler(() => createRedisStore(config));
    const second = createApiHandler(() => createRedisStore(config));
    const ip = "203.0.113.41";
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await post(first, "/api/login", { email: "nobody@example.invalid", password: "wrong-password" }, { ip })).status, 401);
    const blockedOnOtherInstance = await post(second, "/api/login", { email: "nobody@example.invalid", password: "wrong-password" }, { ip });
    assert.equal(blockedOnOtherInstance.status, 429, "the next request on a second warm instance sees the same counter");
    assert.ok(Number(blockedOnOtherInstance.headers.get("retry-after")) > 0);
    assert.equal((await post(second, "/api/login", { email: "nobody@example.invalid", password: "wrong-password" }, { ip: "203.0.113.42" })).status, 401, "another address keeps its own counter");

    const account = { name: "Redis User", email: "redis-user@example.invalid", password: "isolated-redis-password", guestId: "redis-guest" };
    assert.equal((await post(first, "/api/register", account, { ip: "203.0.113.43" })).status, 201);
    const resetIp = "203.0.113.44";
    for (let attempt = 0; attempt < 9; attempt++) assert.equal((await post(first, "/api/login", { email: account.email, password: "wrong-password" }, { ip: resetIp })).status, 401);
    const signedIn = await post(second, "/api/login", { email: account.email, password: account.password }, { ip: resetIp });
    assert.equal(signedIn.status, 200, "a correct sign-in still fits the remaining attempt and resets the window");
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await post(second, "/api/login", { email: account.email, password: "wrong-password" }, { ip: resetIp })).status, 401);
    assert.equal((await post(first, "/api/login", { email: account.email, password: "wrong-password" }, { ip: resetIp })).status, 429, "the shared count restarts after a successful sign-in");
    assert.equal((await post(first, "/api/typing", { guestId: "write-limit-guest", channel: "global", typing: true }, { ip: "203.0.113.45" })).status, 202);
    assert.equal((await post(first, "/api/voice/leave", { guestId: "write-limit-guest", room: "global", peerId: "missing-peer" }, { ip: "203.0.113.45" })).status, 200, "voice leave is not rate limited");

    const cookie = cookieOf(signedIn);
    const sent = await post(first, "/api/messages", { channel: "global", text: "Saved in Redis", clientMessageId: "redis-delivery" }, { ip: "203.0.113.46", cookie });
    assert.equal(sent.status, 201);
    const message = (await sent.json()).message;
    const replay = await post(second, "/api/messages", { channel: "global", text: "Saved in Redis", clientMessageId: "redis-delivery" }, { ip: "203.0.113.46", cookie });
    assert.equal(replay.status, 200); assert.equal((await replay.json()).message.id, message.id);
    assert.equal((await post(second, "/api/messages/edit", { channel: "global", messageId: message.id, text: "Edited in Redis" }, { ip: "203.0.113.46", cookie })).status, 200);
    const history = await (await second(new Request("https://orbit.test/api/messages?channel=global&guestId=redis-reader"))).json();
    const found = history.messages.find(item => item.id === message.id);
    assert.equal(found.text, "Edited in Redis"); assert.equal(found.owned, false);
    assert.equal((await post(second, "/api/messages/delete", { channel: "global", messageId: message.id }, { ip: "203.0.113.46", cookie })).status, 200);
    assert.equal((await (await first(new Request("https://orbit.test/api/messages?channel=global&guestId=redis-reader"))).json()).messages.some(item => item.id === message.id), false, "ordered history and its tombstone work through Redis");
  } finally { await redis.close(); }
});

test("Vercel function reports missing storage clearly and serves the API when Redis variables are set", async () => {
  const vercel = await import("../api/index.mjs");
  const saved = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN, kvUrl: process.env.KV_REST_API_URL, kvToken: process.env.KV_REST_API_TOKEN };
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  const redis = await createFakeUpstash({ token: "vercel-token" });
  try {
    const missing = await vercel.default.fetch(new Request("https://turbochat.test/api/health"));
    assert.equal(missing.status, 503);
    const missingBody = await missing.json();
    assert.equal(missingBody.ok, false); assert.equal(missingBody.service, "orbit-vercel"); assert.match(missingBody.error, /Upstash Redis/);
    process.env.KV_REST_API_URL = redis.url; process.env.KV_REST_API_TOKEN = redis.token;
    const health = await vercel.default.fetch(new Request("https://turbochat.test/api/health"));
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true); assert.equal(healthBody.service, "orbit-hosted"); assert.equal(healthBody.release, "turbochat-21");
    const me = await vercel.default.fetch(new Request("https://turbochat.test/api/me"));
    assert.equal(me.status, 200); assert.deepEqual(await me.json(), { user: null, isAdmin: false, sessionEnded: false });
    const registered = await post(vercel.default.fetch.bind(vercel.default), "/api/register", { name: "Vercel User", email: "vercel-user@example.invalid", password: "isolated-vercel-password", guestId: "vercel-guest" });
    assert.equal(registered.status, 201);
    assert.ok(cookieOf(registered));
  } finally {
    await redis.close();
    for (const [key, value] of Object.entries({ UPSTASH_REDIS_REST_URL: saved.url, UPSTASH_REDIS_REST_TOKEN: saved.token, KV_REST_API_URL: saved.kvUrl, KV_REST_API_TOKEN: saved.kvToken })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("batched Redis reads preserve JSON, text, missing values, order and the configured prefix", async () => {
  const redis = await createFakeUpstash();
  try {
    const store = createRedisStore({ ...redis, prefix: "batch:" });
    await store.setJSON("one", { name: "Mira" });
    await store.setJSON("two", { name: "River" });
    assert.deepEqual(await store.getMany([], { type: "json" }), []);
    assert.deepEqual(await store.getMany(["two", "missing", "one", "two"], { type: "json" }), [
      { name: "River" }, null, { name: "Mira" }, { name: "River" }
    ]);
    assert.deepEqual(await store.getMany(["one"]), ['{"name":"Mira"}']);
    assert.equal(redis.counts.get("MGET"), 2);
    const many = await store.getMany(Array.from({ length: 513 }, () => "one"));
    assert.equal(many.length, 513);
    assert.equal(redis.counts.get("MGET"), 5);
    const bad = createRedisStore({ ...redis, fetchImpl: async () => Response.json({ result: [] }) });
    await assert.rejects(bad.getMany(["one"]), /multi-key response/);
  } finally { await redis.close(); }
});

test("parallel hosted sends keep every event and presence, conflicting delivery retries reject the second body", async () => {
  const redis = await createFakeUpstash();
  try {
    const store = () => createRedisStore({ ...redis, prefix: "parallel:" });
    // Different module instances have independent memory maps, matching
    // separate function workers that coordinate exclusively through Redis.
    const handlers = await Promise.all(Array.from({ length: 3 }, async (_, i) => {
      const worker = await import(`../lib/hosted-api.mjs?worker=${i}`);
      return worker.createApiHandler(store);
    }));
    const read = async path => (await handlers[0](new Request("https://orbit.test/api/" + path))).json();
    const send = (n, text) => post(handlers[n % handlers.length], "/api/messages", {
      text, channel: "global", guestId: "speaker", clientMessageId: "message-" + n
    });
    await read("health");
    const tasks = Array.from({ length: 8 }, (_, n) => send(n, "Text " + n));
    const sent = await Promise.all(tasks);
    assert.ok(sent.every(response => response.status === 201));
    const result = await read("updates?guestId=reader");
    const deliveries = result.events.filter(e => e.type === "message");
    assert.equal(new Set(deliveries.map(e => e.seq)).size, 8, "no duplicate event cursors across hosts");
    assert.equal(new Set(deliveries.map(e => e.message.text)).size, 8);
    const history = await read("messages?channel=global&guestId=reader");
    assert.equal(history.messages.length, 8);
    const conflict = await Promise.all(["A", "B"].map((text, index) => post(handlers[index], "/api/messages", {
      text, channel: "global", guestId: "speaker", clientMessageId: "simultaneous"
    })));
    assert.deepEqual(conflict.map(r => r.status).sort(), [201, 409]);
    const presence = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      post(handlers[index % 3], "/api/presence", { guestName: "Guest " + index, guestId: "person-" + index })));
    assert.ok(presence.every(response => response.ok));
    const db = await store().get("state", { type: "json" });
    assert.equal(Object.keys(db.presence).length, 6);
    assert.equal([...redis.records.keys()].some(k => k.includes("locks/")), false);
  } finally { await redis.close(); }
});

test("stale Redis writers cannot overwrite a new owner's state after the write lease expires", async () => {
  const redis = await createFakeUpstash();
  try {
    const store = createRedisStore({ ...redis, prefix: "lease:" });
    const first = await store.acquireLock("state-write", 1000);
    await store.setJSONIfLocked(first, "state", { version: 1 });
    redis.advance(1200);
    const second = await store.acquireLock("state-write", 1000);
    await store.setJSONIfLocked(second, "state", { version: 2 });
    await assert.rejects(store.setJSONIfLocked(first, "state", { version: 0 }), { status: 503 });
    assert.equal(await store.releaseLock(first), false);
    assert.deepEqual(await store.get("state", { type: "json" }), { version: 2 });
    assert.equal(await store.releaseLock(second), true);
  } finally { await redis.close(); }
});

test("quiet guest polls batch account tombstones and keep deleted accounts out of the roster", async () => {
  const redis = await createFakeUpstash();
  try {
    const store = createRedisStore({ ...redis, prefix: "quiet:" });
    const handler = createApiHandler(() => store);
    const users = Array.from({ length: 100 }, (_, i) => ({ id: "account" + i, name: "User " + i, username: "member" + i }));
    await store.setJSON("state", { users, presence: {}, events: [] });
    const get = async () => (await handler(new Request("https://orbit.test/api/updates?guestId=viewer"))).json();
    await get();
    await store.set("auth/deleted-users/account2", "yes");
    redis.counts.clear();
    const snapshot = await get();
    assert.equal(snapshot.registeredCount, 99);
    assert.equal(redis.counts.get("MGET"), 1);
    assert.equal(redis.counts.get("GET"), 1);
  } finally { await redis.close(); }
});
