import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApiHandler } from "../netlify/functions/api.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const credentials = { name: "Session Check", email: "session-check@example.invalid", password: "isolated-test-password", guestId: "isolated-guest" };
const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0] || "";

function hostedFixture() {
  const records = new Map();
  const reads = [];
  const writes = [];
  const store = {
    async get(key, options = {}) { reads.push({ key, ...options }); const value = records.get(key); return value === undefined ? null : options.type === "json" ? JSON.parse(value) : value; },
    async set(key, value) { writes.push({ key }); records.set(key, value); },
    async setJSON(key, value) { writes.push({ key }); records.set(key, JSON.stringify(value)); },
    async delete(key) { writes.push({ key }); records.delete(key); },
    async list({ prefix }) { return { blobs: [...records.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; }
  };
  const storeConfigurations = [];
  const handler = createApiHandler(options => { storeConfigurations.push(options); return store; });
  const request = (url, body, cookie = "") => handler(new Request(`https://orbit.test${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { records, reads, writes, store, request, handler, storeConfigurations };
}

async function registerCleanupAccount(request, tag) {
  const data = { name: `Cleanup ${tag}`, email: `cleanup-${tag}@example.invalid`, password: "isolated-cleanup-password", guestId: `cleanup-${tag}` };
  const response = await request("/api/register", data);
  assert.equal(response.status, 201);
  return { data, cookie: cookieOf(response), user: (await response.json()).user };
}

async function checkUnknownPrivateChannels(request) {
  for (const channel of ["party-unknown", "channel-unknown", "voice-unknown"]) {
    for (const route of ["bootstrap", "messages"]) assert.equal((await request(`/api/${route}?channel=${channel}&guestId=unknown-space-guest`)).status, 403);
    for (const route of ["messages", "typing", "reactions", "voice/join", "voice/state", "voice/signal"]) {
      const response = await request(`/api/${route}`, { guestId: "unknown-space-guest", channel, room: channel, peerId: "unknown-space-peer", targetId: "unknown-target", text: "Do not make private IDs public", messageId: "unknown-message", emoji: "💜", signal: {} });
      assert.equal(response.status, 403, `${route} must deny missing private space ${channel}`);
    }
  }
}

test("ordinary hosted membership and message routes consistently request strong reads", async () => {
  const { request, records, store, reads, storeConfigurations } = hostedFixture();
  const guestId = "strong-space-owner";
  const { room } = await (await request("/api/parties", { guestId, name: "Immediate private conversation" })).json();
  const posted = await request("/api/messages", { guestId, channel: room.id, text: "Available immediately after creation" });
  assert.equal(posted.status, 201);
  const message = (await posted.json()).message;
  const loaded = await request(`/api/messages?channel=${room.id}&guestId=${guestId}`);
  assert.equal(loaded.status, 200);
  assert.equal((await loaded.json()).messages[0].id, message.id);
  assert.equal((await request(`/api/bootstrap?channel=${room.id}&guestId=${guestId}`)).status, 200);
  assert.equal((await request(`/api/updates?after=0&guestId=${guestId}`)).status, 200);
  assert.ok(storeConfigurations.length >= 5);
  assert.ok(storeConfigurations.every(options => options?.name === "orbit-chat" && options.consistency === "strong"), "ordinary requests must use the strong store, including message listings");
  const stateReads = reads.filter(read => read.key === "state"), messageReads = reads.filter(read => read.key.startsWith("messages/"));
  assert.ok(stateReads.length >= 5 && stateReads.every(read => read.consistency === "strong"));
  assert.ok(messageReads.length > 0 && messageReads.every(read => read.consistency === "strong"));

  await checkUnknownPrivateChannels(request);
  const state = JSON.parse(records.get("state"));
  state.events.push({ type: "message", channel: "channel-unknown", message: { id: "private-stale-message", text: "Never expose this" }, seq: ++state.nextEventSeq });
  state.events.push({ type: "voice", room: "voice-unknown", participants: [{ peerId: "private-peer", name: "Private caller" }], seq: ++state.nextEventSeq });
  await store.setJSON("state", state);
  const updates = (await (await request("/api/updates?after=0&guestId=unknown-space-guest")).json()).events;
  assert.ok(!updates.some(event => event.channel === "channel-unknown" || event.room === "voice-unknown"));
});

async function checkCleanupRejections(request) {
  assert.equal((await request("/api/parties/delete", { id: "party-unknown", confirmName: "Unknown" })).status, 401);
  assert.equal((await request("/api/account/delete", { password: "unused", confirmation: "DELETE" })).status, 401);
  const owner = await registerCleanupAccount(request, "rejections-owner"), visitor = await registerCleanupAccount(request, "rejections-visitor");
  const created = await request("/api/parties", { name: "Shared party" }, owner.cookie);
  assert.equal(created.status, 201);
  const { room, inviteCode } = await created.json();
  assert.equal(room.ownerId, undefined, "party responses hide the raw account id");
  assert.equal(room.owned, true);
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: "shared party" }, owner.cookie)).status, 400);
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, visitor.cookie)).status, 403);
  assert.equal((await request("/api/account/delete", { password: "wrong-password", confirmation: "DELETE" }, owner.cookie)).status, 401);
  assert.equal((await request("/api/account/delete", { password: owner.data.password, confirmation: "delete" }, owner.cookie)).status, 400);
  assert.equal((await request("/api/account/delete", { password: owner.data.password, confirmation: "DELETE" }, owner.cookie)).status, 409);
  assert.equal((await request("/api/parties/join", { id: room.id, inviteCode }, visitor.cookie)).status, 200);
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie)).status, 409);
  const author = await registerCleanupAccount(request, "rejections-author");
  assert.equal((await request("/api/messages", { channel: "global", text: "Keep authored content" }, author.cookie)).status, 201);
  assert.equal((await request("/api/account/delete", { password: author.data.password, confirmation: "DELETE" }, author.cookie)).status, 409);
  const serverOwner = await registerCleanupAccount(request, "rejections-server");
  assert.equal((await request("/api/servers", { name: "Keep this server" }, serverOwner.cookie)).status, 201);
  assert.equal((await request("/api/account/delete", { password: serverOwner.data.password, confirmation: "DELETE" }, serverOwner.cookie)).status, 409);
  await checkUnknownPrivateChannels(request);
  return { owner, room };
}

test("hosted cleanup rejects unauthorized, unconfirmed, shared, legacy, and used data", async () => {
  const { request, records, store } = hostedFixture();
  const { owner } = await checkCleanupRejections(request);
  const created = await request("/api/parties", { name: "Protected legacy party" }, owner.cookie);
  const { room } = await created.json();
  let state = JSON.parse(records.get("state"));
  delete state.parties.find(party => party.id === room.id).ownerId;
  await store.setJSON("state", state);
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie)).status, 409);
  const foreignParty = (await (await request("/api/parties", { name: "Protected foreign message" }, owner.cookie)).json()).room;
  await store.setJSON(`messages/${foreignParty.id}/20261029000000000-foreign`, { id: "foreign", userId: "another-account", text: "Keep someone else's message" });
  assert.equal((await request("/api/parties/delete", { id: foreignParty.id, confirmName: foreignParty.name }, owner.cookie)).status, 409);
  assert.ok(records.has(`messages/${foreignParty.id}/20261029000000000-foreign`));
  const durableAuthor = await registerCleanupAccount(request, "durable-author");
  await store.setJSON("messages/music/20261029000000000-durable", { id: "durable", userId: durableAuthor.user.id, text: "Not in the shared state cache" });
  assert.equal((await request("/api/account/delete", { password: durableAuthor.data.password, confirmation: "DELETE" }, durableAuthor.cookie)).status, 409);
});

test("hosted sole-party and unused-account cleanup resists stale state and old credentials", async () => {
  const { request, records, store, reads, storeConfigurations } = hostedFixture();
  const other = await registerCleanupAccount(request, "unchanged-other");
  const publicRoom = (await (await request("/api/rooms", { name: "Keep this public room" }, other.cookie)).json()).room;
  const otherMessage = (await (await request("/api/messages", { channel: publicRoom.id, text: "Keep this other-account text" }, other.cookie)).json()).message;
  const owner = await registerCleanupAccount(request, "complete-owner");
  const secondSession = cookieOf(await request("/api/login", owner.data));
  const { room, inviteCode } = await (await request("/api/parties", { name: "Delete only this private party" }, owner.cookie)).json();
  assert.equal((await request("/api/messages", { channel: room.id, text: "My disposable private text" }, owner.cookie)).status, 201);
  assert.equal((await request("/api/voice/join", { room: room.id, peerId: "cleanup-peer" }, owner.cookie)).status, 200);
  const staleState = JSON.parse(records.get("state")), oldProfile = JSON.parse(records.get(`auth/users/${owner.user.id}`));
  const oldSessions = [...records.entries()].filter(([key]) => key.startsWith("auth/sessions/"));
  const removed = await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).ok, true);
  assert.ok(![...records.keys()].some(key => key.startsWith(`messages/${room.id}/`)));
  const afterParty = JSON.parse(records.get("state"));
  assert.ok(!afterParty.parties.some(party => party.id === room.id));
  assert.equal(afterParty.messages[room.id], undefined);
  assert.ok(!afterParty.events.some(event => event.channel === room.id || event.room === room.id || event.room?.id === room.id));
  assert.ok(!Object.values(afterParty.voicePeers).some(peer => peer.room === room.id));

  await store.setJSON("state", staleState);
  for (const cookie of [owner.cookie, ""]) {
    assert.equal((await request(`/api/messages?channel=${room.id}`, null, cookie)).status, 403);
    assert.equal((await request(`/api/bootstrap?channel=${room.id}`, null, cookie)).status, 403);
    const events = (await (await request("/api/updates?after=0", null, cookie)).json()).events;
    assert.ok(!events.some(event => event.channel === room.id || event.room === room.id || event.room?.id === room.id));
  }
  assert.equal((await request("/api/parties/join", { id: room.id, inviteCode }, other.cookie)).status, 404);
  for (const route of ["messages", "typing", "reactions", "voice/join"]) assert.equal((await request(`/api/${route}`, { channel: room.id, room: room.id, peerId: "cleanup-peer", text: "Cannot resurrect" }, owner.cookie)).status, 403);
  assert.equal((await request("/api/bootstrap", null, owner.cookie)).status, 200);
  const deleted = await request("/api/account/delete", { password: owner.data.password, confirmation: "DELETE" }, owner.cookie);
  assert.equal(deleted.status, 200);
  assert.match(deleted.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(records.has(`auth/users/${owner.user.id}`), false);
  await store.setJSON("state", staleState);
  await store.setJSON(`auth/users/${owner.user.id}`, oldProfile);
  const emailHash = createHash("sha256").update(owner.data.email).digest("hex");
  await store.setJSON(`auth/emails/${emailHash}`, oldProfile);
  for (const [key, value] of oldSessions) await store.set(key, value);
  for (const cookie of [owner.cookie, secondSession]) assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
  assert.equal((await request("/api/login", owner.data)).status, 401);
  assert.equal((await request("/api/profile", { name: "Cannot restore", emoji: "✦" }, owner.cookie)).status, 401);
  const replacementData = { ...owner.data, password: "new-isolated-password" };
  const replacement = await request("/api/register", replacementData);
  assert.equal(replacement.status, 201);
  const newUser = (await replacement.json()).user;
  assert.notEqual(newUser.id, owner.user.id);
  await store.setJSON(`auth/emails/${emailHash}`, oldProfile); // A late old profile save must not replace the new login owner.
  assert.equal((await request("/api/login", owner.data)).status, 401);
  assert.equal((await (await request("/api/login", replacementData)).json()).user.id, newUser.id);
  assert.equal((await (await request("/api/login", other.data)).json()).user.id, other.user.id);
  const unchanged = await (await request(`/api/messages?channel=${publicRoom.id}`, null, other.cookie)).json();
  assert.deepEqual(unchanged.messages.find(message => message.id === otherMessage.id), otherMessage);
  const health = await (await request("/api/health")).json();
  assert.equal(health.release, "turbochat-21"); assert.equal(health.features.safeSelfCleanup, true);
  assert.equal((await (await request("/api/bootstrap")).json()).features.safeSelfCleanup, true);
  assert.ok(storeConfigurations.some(options => options?.consistency === "strong"));
  assert.ok(reads.filter(read => read.key.startsWith("deleted-parties/") || read.key.startsWith("auth/deleted-")).every(read => read.consistency === "strong"));
});

async function checkReplyContract(request) {
  const guestId = "reply-owner", sender = { guestId, guestName: "Original-author-".repeat(4) };
  const originalResponse = await request("/api/messages", { ...sender, channel: "global", text: "Original message content. ".repeat(16) });
  assert.equal(originalResponse.status, 201);
  const original = (await originalResponse.json()).message;
  assert.equal(original.replyTo, undefined, "ordinary messages retain their existing format");
  const expected = { id: original.id, user: original.user.slice(0, 32), text: original.text.slice(0, 180) };
  const response = await request("/api/messages", {
    guestId, guestName: "Reply author", channel: "global", text: "A reply with context", replyTo: original.id,
    replySnapshot: { id: "forged-id", user: "Forged author", text: "Forged original" }
  });
  assert.equal(response.status, 201);
  const reply = (await response.json()).message;
  assert.deepEqual(reply.replyTo, expected, "the server constructs the preview from the stored target");
  assert.equal(reply.replyTo.user.length, 32);
  assert.equal(reply.replyTo.text.length, 180);
  const history = await (await request(`/api/messages?channel=global&guestId=${guestId}`)).json();
  assert.deepEqual(history.messages.find(message => message.id === reply.id).replyTo, expected);

  const plain = await request("/api/messages", { guestId, channel: "global", text: "No reply selected", replyTo: "" });
  assert.equal(plain.status, 201);
  assert.equal((await plain.json()).message.replyTo, undefined);
  for (const replyTo of [null, {}, [], 42, true, "../other-channel", " target ", "x".repeat(101)]) {
    const invalid = await request("/api/messages", { guestId, channel: "global", text: "Invalid reply", replyTo });
    assert.equal(invalid.status, 400, `malformed reply target ${JSON.stringify(replyTo)} must be rejected`);
    assert.match((await invalid.json()).error, /valid message to reply/);
  }
  for (const [channel, replyTo] of [["global", "missing-message"], ["music", original.id]]) {
    const unavailable = await request("/api/messages", { guestId, channel, text: "Unavailable reply", replyTo });
    assert.equal(unavailable.status, 400);
    assert.match((await unavailable.json()).error, /no longer available in this conversation/);
  }

  const created = await request("/api/servers", { name: "Private replies", guestId });
  assert.equal(created.status, 201);
  const privateChannel = (await created.json()).server.channels[0].id;
  const privateOriginalResponse = await request("/api/messages", { guestId, channel: privateChannel, text: "Private original content" });
  assert.equal(privateOriginalResponse.status, 201);
  const privateOriginal = (await privateOriginalResponse.json()).message;
  const privateReplyResponse = await request("/api/messages", { guestId, channel: privateChannel, text: "Private reply", replyTo: privateOriginal.id });
  assert.equal(privateReplyResponse.status, 201);
  const privateReply = (await privateReplyResponse.json()).message;
  assert.equal(privateReply.replyTo.id, privateOriginal.id);
  assert.equal((await request(`/api/messages?channel=${privateChannel}&guestId=reply-outsider`)).status, 403);
  assert.equal((await request("/api/messages", { guestId: "reply-outsider", channel: privateChannel, text: "Unauthorized reply", replyTo: privateOriginal.id })).status, 403);
  const leakedReference = await request("/api/messages", { guestId: "reply-outsider", channel: "global", text: "Cross-channel reply", replyTo: privateOriginal.id });
  assert.equal(leakedReference.status, 400);
  assert.ok(!(await leakedReference.text()).includes(privateOriginal.text), "an unavailable reply error must not reveal private content");
  return { guestId, original, reply, expected, privateChannel, privateReply };
}

test("hosted replies persist trusted previews and reject invalid or inaccessible targets", async () => {
  const { request, records, store, reads } = hostedFixture();
  const { guestId, original, reply, expected, privateChannel, privateReply } = await checkReplyContract(request);
  const persisted = [...records.entries()].find(([key, value]) => key.startsWith("messages/global/") && JSON.parse(value).id === reply.id);
  assert.deepEqual(JSON.parse(persisted[1]).replyTo, expected);
  const ownUpdates = await (await request(`/api/updates?after=0&guestId=${guestId}`)).json();
  assert.deepEqual(ownUpdates.events.find(event => event.message?.id === reply.id).message.replyTo, expected);
  assert.equal(ownUpdates.events.find(event => event.message?.id === privateReply.id).message.replyTo.text, "Private original content");
  const outsiderUpdates = await (await request("/api/updates?after=0&guestId=reply-outsider")).json();
  assert.ok(!outsiderUpdates.events.some(event => event.channel === privateChannel));

  // The immutable message is authoritative even when a concurrent shared-state
  // save omitted it from the cached channel history.
  const state = JSON.parse(records.get("state"));
  state.messages.global = [];
  await store.setJSON("state", state);
  const fromBlob = await request("/api/messages", { guestId, channel: "global", text: "Reply to durable target", replyTo: original.id });
  assert.equal(fromBlob.status, 201);
  assert.deepEqual((await fromBlob.json()).message.replyTo, expected);
  assert.ok(reads.some(read => read.key.startsWith("messages/global/") && read.consistency === "strong"));
});

test('hosted API rejects JSON values that are not request objects before accessing storage', async () => {
  const { handler, records, reads } = hostedFixture();
  for (const data of [null, [], 'text', 42, true]) {
    const response = await handler(new Request('https://orbit.test/api/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    }));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /JSON object/);
  }
  assert.equal(records.size, 0);
  assert.equal(reads.length, 0);
});

test("hosted accounts retain sessions, reject bad passwords, and revoke on sign-out", async () => {
  const { request, records, reads } = hostedFixture();
  const created = await request("/api/register", credentials);
  assert.equal(created.status, 201);
  assert.match(created.headers.get("set-cookie"), /HttpOnly; SameSite=Lax.*Secure/);
  const cookie = cookieOf(created), user = (await created.json()).user;
  assert.equal((await (await request("/api/me", null, cookie)).json()).user.id, user.id);
  assert.equal((await request("/api/login", { ...credentials, password: "wrong-password" })).status, 401);
  const login = await request("/api/login", { ...credentials, email: credentials.email.toUpperCase() });
  assert.equal(login.status, 200);
  const newCookie = cookieOf(login);
  assert.notEqual(newCookie, cookie);
  assert.equal((await (await request("/api/me", null, newCookie)).json()).user.id, user.id);
  const logout = await request("/api/logout", {}, newCookie);
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await (await request("/api/me", null, newCookie)).json()).user, null);
  const authReads = reads.filter(read => read.key.startsWith("auth/"));
  assert.ok(authReads.length > 0 && authReads.every(read => read.consistency === "strong"));
  assert.ok(![...records.values()].some(value => value.includes(credentials.password)));
});

test("hosted legacy sessions migrate and cannot return after concurrent stale state writes", async () => {
  const { request, records, store } = hostedFixture();
  const created = await request("/api/register", credentials), user = (await created.json()).user;
  const token = randomBytes(32).toString("base64url"), cookie = `orbit_session=${token}`;
  const state = JSON.parse(records.get("state"));
  state.sessions = { [token]: user.id };
  await store.setJSON("state", state);
  await store.set(`auth/sessions/${token}`, user.id);
  assert.equal((await (await request("/api/me", null, cookie)).json()).user.id, user.id);
  assert.ok(JSON.parse(records.get(`auth/sessions/${token}`)).expiresAt > Date.now());
  assert.equal((await request("/api/logout", {}, cookie)).status, 200);
  await store.setJSON("state", state); // Another request saved its pre-logout snapshot.
  assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
  // An older in-flight legacy migration must not undo the separate revocation.
  await store.setJSON(`auth/sessions/${token}`, { userId: user.id, expiresAt: Date.now() + 10000 });
  assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
  const expired = randomBytes(32).toString("base64url");
  await store.setJSON(`auth/sessions/${expired}`, { userId: user.id, expiresAt: Date.now() - 1 });
  assert.equal((await (await request("/api/me", null, `orbit_session=${expired}`)).json()).user, null);
});

test("guest private servers survive bootstrap and remain inaccessible to other guests", async () => {
  const { request } = hostedFixture();
  const created = await request("/api/servers", { name: "Private test server", guestId: credentials.guestId });
  assert.equal(created.status, 201);
  const server = (await created.json()).server, channel = server.channels[0].id;
  const own = await request(`/api/bootstrap?channel=${channel}&guestId=${credentials.guestId}`);
  assert.equal(own.status, 200);
  assert.equal((await own.json()).servers[0].id, server.id);
  assert.equal((await request(`/api/messages?channel=${channel}&guestId=other-guest`)).status, 403);
  assert.equal((await request(`/api/messages?channel=${channel}&guestId=${credentials.guestId}`)).status, 200);
});

test("local sessions survive a server restart and stay revoked after a second restart", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-session-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    for (const data of [null, [], 'text', 42, true]) {
      const response = await fetch(`http://127.0.0.1:${port}/api/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /JSON object/);
    }
    const created = await request("/api/register", credentials);
    assert.equal(created.status, 201);
    const cookie = cookieOf(created), user = (await created.json()).user;
    assert.equal((await request("/api/login", { ...credentials, password: "wrong-password" })).status, 401);
    await stop(); await start();
    assert.equal((await (await request("/api/me", null, cookie)).json()).user.id, user.id);
    const persisted = await readFile(path.join(dataDir, "orbit.json"), "utf8");
    assert.ok(!persisted.includes(credentials.password));
    assert.ok(!persisted.includes(cookie.split("=")[1]));
    assert.equal((await request("/api/logout", {}, cookie)).status, 200);
    assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
    await stop(); await start();
    assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
    assert.equal((await request("/api/profile", { name: "Unauthorized", emoji: "✦" }, cookie)).status, 401);
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-session-")));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("local replies retain context after restart and broadcast only server-built previews", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-replies-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child, streamController;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    const { guestId, original, reply, expected, privateChannel } = await checkReplyContract(request);
    streamController = new AbortController();
    const stream = await fetch(`http://127.0.0.1:${port}/api/events?guestId=${guestId}&peerId=reply-stream-test`, { signal: streamController.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader(), decoder = new TextDecoder();
    const streamedReplyResponse = await request("/api/messages", { guestId, channel: "global", text: "A live reply", replyTo: original.id });
    assert.equal(streamedReplyResponse.status, 201);
    const streamedReply = (await streamedReplyResponse.json()).message;
    const timeout = setTimeout(() => streamController.abort(), 5000);
    try {
      let buffer = "", received;
      while (!received) {
        const { done, value } = await reader.read();
        assert.ok(!done, "the live stream must include the new reply");
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const event = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const json = event.split("\n").find(line => line.startsWith("data: "))?.slice(6);
          if (json) { const data = JSON.parse(json); if (data.message?.id === streamedReply.id) received = data; }
        }
      }
      assert.equal(received.type, "message");
      assert.equal(received.channel, "global");
      assert.deepEqual(received.message.replyTo, expected);
    } finally { clearTimeout(timeout); streamController.abort(); await reader.cancel().catch(() => {}); }
    await stop(); await start();
    const history = await (await request(`/api/messages?channel=global&guestId=${guestId}`)).json();
    assert.deepEqual(history.messages.find(message => message.id === reply.id).replyTo, expected);
    assert.equal((await request(`/api/messages?channel=${privateChannel}&guestId=reply-outsider`)).status, 403);
    const persisted = JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8"));
    assert.deepEqual(persisted.messages.global.find(message => message.id === streamedReply.id).replyTo, expected);
  } finally {
    streamController?.abort();
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-replies-")));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("local cleanup protects shared content and persists deletion independently of old state", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-cleanup-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    const { owner: protectedOwner } = await checkCleanupRejections(request);
    const legacy = (await (await request("/api/parties", { name: "Local legacy" }, protectedOwner.cookie)).json()).room;
    const foreign = (await (await request("/api/parties", { name: "Local foreign content" }, protectedOwner.cookie)).json()).room;
    await stop();
    const seeded = JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8"));
    delete seeded.parties.find(party => party.id === legacy.id).ownerId;
    seeded.messages[foreign.id] = [{ id: "foreign", userId: "another-user", text: "Never delete another person's text" }];
    await writeFile(path.join(dataDir, "orbit.json"), JSON.stringify(seeded)); await start();
    assert.equal((await request("/api/parties/delete", { id: legacy.id, confirmName: legacy.name }, protectedOwner.cookie)).status, 409);
    assert.equal((await request("/api/parties/delete", { id: foreign.id, confirmName: foreign.name }, protectedOwner.cookie)).status, 409);

    const owner = await registerCleanupAccount(request, "complete-local");
    const secondSession = cookieOf(await request("/api/login", owner.data));
    const { room } = await (await request("/api/parties", { name: "My local cleanup party" }, owner.cookie)).json();
    assert.equal((await request("/api/messages", { channel: room.id, text: "My own local text" }, owner.cookie)).status, 201);
    const staleState = await readFile(path.join(dataDir, "orbit.json"), "utf8");
    assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie)).status, 200);
    assert.equal((await request(`/api/messages?channel=${room.id}`, null, owner.cookie)).status, 403);
    const removed = await request("/api/account/delete", { password: owner.data.password, confirmation: "DELETE" }, owner.cookie);
    assert.equal(removed.status, 200); assert.match(removed.headers.get("set-cookie"), /Max-Age=0/);
    await stop(); await writeFile(path.join(dataDir, "orbit.json"), staleState); await start();
    for (const cookie of [owner.cookie, secondSession]) assert.equal((await (await request("/api/me", null, cookie)).json()).user, null);
    assert.equal((await request("/api/login", owner.data)).status, 401);
    assert.equal((await request(`/api/messages?channel=${room.id}`, null, owner.cookie)).status, 403);
    const otherMessages = (await (await request(`/api/messages?channel=${foreign.id}`, null, protectedOwner.cookie)).json()).messages;
    assert.equal(otherMessages[0].text, "Never delete another person's text");
    const replacementData = { ...owner.data, password: "new-local-isolated-password" };
    const replacement = await request("/api/register", replacementData);
    assert.equal(replacement.status, 201);
    assert.notEqual((await replacement.json()).user.id, owner.user.id);
    assert.equal((await request("/api/login", owner.data)).status, 401);
    assert.equal((await request("/api/login", replacementData)).status, 200);
    const health = await (await request("/api/health")).json();
    assert.equal(health.release, "turbochat-21"); assert.equal(health.features.safeSelfCleanup, true);
    assert.equal((await (await request("/api/bootstrap")).json()).features.safeSelfCleanup, true);
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("local server hides private files, guards reactions, and throttles login failures", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-hardening-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    const created = await request("/api/register", { name: "Hardening Check", email: "hardening@example.invalid", password: "isolated-hardening-password", guestId: "hardening-guest" });
    assert.equal(created.status, 201);
    const message = await request("/api/messages", { channel: "global", text: "Visible message", guestId: "hardening-guest" });
    const messageId = (await message.json()).message.id;
    assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "💜" })).status, 400, "Reactions need an identity");
    assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "  ", guestId: "hardening-guest" })).status, 400, "Reactions need an emoji");
    assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "💜", guestId: "hardening-guest" })).status, 200);
    assert.equal((await request("/api/messages", { channel: "global", text: "x".repeat(701), guestId: "hardening-guest" })).status, 400, "Long messages are rejected, not truncated");
    for (const pathname of ["/data/orbit.json", "/data/deletions.json", "/server.js", "/package.json", "/README.md", "/.git/config", "/tests/auth.test.mjs", "/netlify/functions/api.mjs"]) {
      assert.equal((await request(pathname)).status, 404, `${pathname} must not be served`);
    }
    for (const pathname of ["/", "/index.html", "/app.js", "/styles.css", "/assets/turbochat-icon.svg", "/media/slow-orbit.wav"]) {
      const fileResponse = await request(pathname);
      assert.equal(fileResponse.status, 200, `${pathname} stays public`);
      // Large media must be drained or cancelled, or the server never finishes this response.
      await fileResponse.body?.cancel();
    }
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await request("/api/login", { email: "hardening@example.invalid", password: "wrong-password" })).status, 401);
    const blocked = await request("/api/login", { email: "hardening@example.invalid", password: "isolated-hardening-password" });
    assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    const staleCookie = "orbit_session=expired-or-revoked-token";
    for (const [pathname, body] of [
      ["/api/messages", { channel: "global", text: "Stale text", guestId: "hardening-guest" }],
      ["/api/typing", { channel: "global", typing: true, guestId: "hardening-guest" }],
      ["/api/reactions", { channel: "global", messageId, emoji: "💜", guestId: "hardening-guest" }],
      ["/api/rooms", { name: "Stale room", guestId: "hardening-guest" }],
      ["/api/servers", { name: "Stale server", guestId: "hardening-guest" }],
      ["/api/music", { url: "https://example.invalid/song.mp3", guestName: "Stale" }],
      ["/api/voice/join", { room: "global", peerId: "stale-peer", guestId: "hardening-guest", guestName: "Stale" }]
    ]) {
      const response = await request(pathname, body, staleCookie);
      assert.equal(response.status, 401, `${pathname} must not silently act as a guest`);
      assert.match((await response.json()).error, /sign-in has ended/);
    }
    const channelOwner = { guestId: "channel-owner" };
    const { server: channelServer } = await (await request("/api/servers", { ...channelOwner, name: "Channel limit server" })).json();
    // The server counts as the first of the 30 space creations allowed per client address.
    for (let attempt = 0; attempt < 29; attempt++) assert.equal((await request("/api/servers/channels", { ...channelOwner, serverId: channelServer.id, name: `room-${attempt}`, type: "text" })).status, 201);
    const channelBlocked = await request("/api/servers/channels", { ...channelOwner, serverId: channelServer.id, name: "one-too-many", type: "text" });
    assert.equal(channelBlocked.status, 429, "Channel creation shares the space limit");
    assert.ok(Number(channelBlocked.headers.get("retry-after")) > 0);
    for (let attempt = 0; attempt < 30; attempt++) assert.equal((await request("/api/parties/join", { id: "party-missing", inviteCode: "wrong", guestId: "hardening-guest" })).status, 404);
    const joinBlocked = await request("/api/parties/join", { id: "party-missing", inviteCode: "wrong", guestId: "hardening-guest" });
    assert.equal(joinBlocked.status, 429, "Invite guesses are throttled");
    assert.ok(Number(joinBlocked.headers.get("retry-after")) > 0);
    // The first registration used one of the 20 attempts, so 19 duplicate probes fit.
    for (let attempt = 0; attempt < 19; attempt++) assert.equal((await request("/api/register", { name: "Duplicate Probe", email: "hardening@example.invalid", password: "another-isolated-password" })).status, 409, "A duplicate email is refused while attempts remain");
    const registerBlocked = await request("/api/register", { name: "Duplicate Probe", email: "hardening@example.invalid", password: "another-isolated-password" });
    assert.equal(registerBlocked.status, 429, "Repeated registration probes are throttled");
    assert.ok(Number(registerBlocked.headers.get("retry-after")) > 0);
    for (const emoji of ["toString", "valueOf"]) assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji, guestId: "hardening-guest" })).status, 400, `Reserved object key ${emoji} is not a reaction name`);
    assert.equal((await request("/api/voice/join", { room: "global", peerId: "__proto__", guestId: "hardening-guest", guestName: "Hardening" })).status, 400, "Reserved object keys are rejected as voice peer IDs");
    assert.equal((await request("/api/messages", { channel: "global", text: "Reserved client ID", clientMessageId: "constructor", guestId: "hardening-guest" })).status, 400, "Reserved object keys are rejected as delivery IDs");
    const reservedChannel = await request("/api/messages", { channel: "__proto__", text: "Channel fallback probe", guestId: "hardening-guest" });
    assert.equal(reservedChannel.status, 201, "A reserved channel name is treated as invalid, not as a storage key");
    const reservedProbe = (await reservedChannel.json()).message;
    const reservedHistory = (await (await request("/api/messages?channel=__proto__&guestId=hardening-guest")).json()).messages;
    assert.ok(reservedHistory.some(item => item.id === reservedProbe.id), "Invalid channel reads fall back to the public room");
    assert.equal((await request("/api/messages", { channel: "__proto__", text: "Unreadable", guestId: "" })).status, 400);
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-hardening-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("stale sign-in cookies get 401 on hosted writes instead of becoming guest content", async () => {
  const { request, records } = hostedFixture();
  assert.equal((await request("/api/messages", { channel: "global", text: "A real message", guestId: "write-guest" })).status, 201);
  const messageId = JSON.parse(records.get("state")).messages.global[0].id;
  const stale = "orbit_session=expired-or-revoked-token";
  const staleMe = await (await request("/api/me", null, stale)).json();
  assert.equal(staleMe.user, null); assert.equal(staleMe.sessionEnded, true, "a stale cookie is reported so the page can offer sign-out");
  assert.equal((await (await request("/api/me", null)).json()).sessionEnded, false);
  for (const [pathname, body] of [
    ["/api/messages", { channel: "global", text: "Stale text", guestId: "write-guest" }],
    ["/api/messages/edit", { channel: "global", messageId, text: "Stale edit", guestId: "write-guest" }],
    ["/api/typing", { channel: "global", typing: true, guestId: "write-guest" }],
    ["/api/reactions", { channel: "global", messageId, emoji: "💜", guestId: "write-guest" }],
    ["/api/rooms", { name: "Stale room", guestId: "write-guest" }],
    ["/api/parties", { name: "Stale party", guestId: "write-guest" }],
    ["/api/servers", { name: "Stale server", guestId: "write-guest" }],
    ["/api/music", { url: "https://example.invalid/song.mp3", guestName: "Stale" }],
    ["/api/voice/join", { room: "global", peerId: "stale-peer", guestId: "write-guest", guestName: "Stale" }]
  ]) {
    const response = await request(pathname, body, stale);
    assert.equal(response.status, 401, `${pathname} must not silently act as a guest`);
    assert.match((await response.json()).error, /sign-in has ended/);
  }
  const after = JSON.parse(records.get("state"));
  assert.equal(after.messages.global.length, 1, "no stale write reached the room");
  assert.equal(after.music, null, "no stale write changed the music");
  assert.deepEqual(after.voicePeers || {}, {}, "no stale voice join reached the roster");
  assert.equal((await request("/api/voice/leave", { room: "global", peerId: "stale-peer", guestId: "write-guest" }, stale)).status, 200, "leaving voice still works with an ended session");
});

test("hosted logout ignores unknown cookies and never clears a guest identity from the request body", async () => {
  const { request, records, writes } = hostedFixture();
  const victim = { guestId: "logout-victim", guestName: "Victim" };
  assert.equal((await request("/api/presence", victim)).status, 200);
  assert.equal((await request("/api/voice/join", { ...victim, room: "global", peerId: "logout-victim-peer" })).status, 200);
  const random = randomBytes(32).toString("base64url");
  const writesBefore = writes.length;
  const stale = await request("/api/logout", { guestId: victim.guestId }, `orbit_session=${random}`);
  assert.equal(stale.status, 200);
  assert.equal(writes.length, writesBefore, "an unknown cookie creates no records and rewrites no shared state");
  assert.match(stale.headers.get("set-cookie"), /Max-Age=0/);
  assert.deepEqual([...records.keys()].filter(key => key.includes(random)), [], "an unknown token creates no session or revocation record");
  let state = JSON.parse(records.get("state"));
  assert.ok(state.presence[`guest-${victim.guestId}`], "a stale logout must not remove a guest's presence");
  assert.ok(state.voicePeers["logout-victim-peer"], "a stale logout must not remove a guest's voice slot");
  const account = await registerCleanupAccount(request, "logout-actor");
  assert.equal((await request("/api/presence", { guestName: "Actor" }, account.cookie)).status, 200);
  assert.equal((await request("/api/logout", { guestId: victim.guestId }, account.cookie)).status, 200);
  state = JSON.parse(records.get("state"));
  assert.equal(state.presence[`user-${account.user.id}`], undefined, "account logout removes its own presence");
  assert.ok(state.presence[`guest-${victim.guestId}`], "account logout leaves the guest named in the body alone");
  assert.ok(state.voicePeers["logout-victim-peer"]);
  assert.equal((await (await request("/api/me", null, account.cookie)).json()).user, null, "the real session is still revoked");
});

test("hosted logout without presence or voice revokes the session without rewriting state", async () => {
  const { request, records, writes } = hostedFixture();
  const account = await registerCleanupAccount(request, "quiet-logout");
  const beforeWrites = writes.length, beforeState = records.get("state");
  const out = await request("/api/logout", {}, account.cookie);
  assert.equal(out.status, 200);
  assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal(records.get("state"), beforeState, "state content stays unchanged");
  const changes = writes.slice(beforeWrites);
  assert.equal(changes.filter(item => item.key === "state").length, 0, "an auth-only logout writes no state blob");
  assert.ok(changes.some(item => item.key.startsWith("auth/revoked-sessions/")), "the token still gets a revocation record");
  const me = await (await request("/api/me", null, account.cookie)).json();
  assert.equal(me.user, null); assert.equal(me.sessionEnded, true);
});

test("hosted login and registration revoke a previous live session cookie", async () => {
  const { request } = hostedFixture();
  const first = await registerCleanupAccount(request, "relogin-first");
  const second = await registerCleanupAccount(request, "relogin-second");
  const relogin = await request("/api/login", first.data, first.cookie);
  assert.equal(relogin.status, 200);
  const fresh = cookieOf(relogin);
  assert.notEqual(fresh, first.cookie);
  const oldMe = await (await request("/api/me", null, first.cookie)).json();
  assert.equal(oldMe.user, null, "the previous token is revoked when the browser signs in again");
  assert.equal(oldMe.sessionEnded, true);
  assert.equal((await (await request("/api/me", null, fresh)).json()).user.id, first.user.id);
  const switched = await request("/api/login", second.data, fresh);
  assert.equal(switched.status, 200);
  const secondCookie = cookieOf(switched);
  assert.equal((await (await request("/api/me", null, fresh)).json()).user, null, "signing in as another account revokes the old session");
  assert.equal((await (await request("/api/me", null, secondCookie)).json()).user.id, second.user.id);
  const thirdData = { name: "Cleanup third", email: "cleanup-relogin-third@example.invalid", password: "isolated-cleanup-password" };
  const third = await request("/api/register", thirdData, secondCookie);
  assert.equal(third.status, 201);
  assert.equal((await (await request("/api/me", null, secondCookie)).json()).user, null, "creating an account over a live session revokes it too");
});

test("hosted party removal sends a private room-delete event only to the owner", async () => {
  const { request, records } = hostedFixture();
  const owner = await registerCleanupAccount(request, "delete-event-owner");
  const outsider = await registerCleanupAccount(request, "delete-event-outsider");
  const { room } = await (await request("/api/parties", { name: "Notify my other tab" }, owner.cookie)).json();
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie)).status, 200);
  const stored = JSON.parse(records.get("state")).events.find(item => item.type === "room-delete");
  assert.deepEqual(stored.recipients, [`user-${owner.user.id}`], "stored event keeps the owner route internally");
  const ownerUpdates = await (await request("/api/updates?after=0", null, owner.cookie)).json();
  const event = ownerUpdates.events.find(item => item.type === "room-delete");
  assert.ok(event, "the owner's other tab can drop the deleted party");
  assert.equal(event.roomId, room.id); assert.equal(event.recipients, undefined);
  assert.equal(JSON.stringify(ownerUpdates).includes(owner.user.id), false, "the public event hides the raw account ID");
  const outsiderUpdates = await (await request("/api/updates?after=0", null, outsider.cookie)).json();
  assert.equal(outsiderUpdates.events.some(item => item.type === "room-delete"), false, "other accounts never receive the removal event");
  const guestUpdates = await (await request("/api/updates?after=0&guestId=delete-event-guest")).json();
  assert.equal(guestUpdates.events.some(item => item.type === "room-delete"), false, "guests never receive the removal event");
});

test("hosted heartbeats, voice state and room moves write only real changes", async () => {
  const { request, records } = hostedFixture();
  const state = () => JSON.parse(records.get("state"));
  assert.equal((await request("/api/presence", { guestId: "steady-guest", guestName: "Steady" })).status, 200);
  const firstSeq = state().nextEventSeq, firstSeenAt = state().presence["guest-steady-guest"].seenAt;
  assert.equal((await request("/api/presence", { guestId: "steady-guest", guestName: "Steady" })).status, 200);
  assert.equal(state().nextEventSeq, firstSeq, "an unchanged heartbeat adds no event");
  assert.equal(state().presence["guest-steady-guest"].seenAt, firstSeenAt, "a fresh unchanged heartbeat skips the state write");
  assert.equal((await request("/api/presence", { guestId: "steady-guest", guestName: "Renamed" })).status, 200);
  assert.equal(state().nextEventSeq, firstSeq + 1, "a renamed heartbeat still broadcasts");
  assert.equal((await request("/api/voice/join", { guestId: "steady-guest", room: "global", peerId: "steady-peer", guestName: "Renamed" })).status, 200);
  const joinedSeq = state().nextEventSeq, joinedSeenAt = state().voicePeers["steady-peer"].seenAt;
  const repeatedJoin = await request("/api/voice/join", { guestId: "steady-guest", room: "global", peerId: "steady-peer", guestName: "Renamed" });
  assert.equal(repeatedJoin.status, 200);
  assert.deepEqual((await repeatedJoin.json()).participants.map(item => item.peerId), ["steady-peer"], "a skipped heartbeat still returns the roster");
  assert.equal(state().voicePeers["steady-peer"].seenAt, joinedSeenAt, "a fresh unchanged voice join skips the state write");
  assert.equal(state().nextEventSeq, joinedSeq, "a repeated voice join adds no event");
  assert.equal((await request("/api/voice/state", { guestId: "steady-guest", room: "global", peerId: "steady-peer", muted: false, deafened: false })).status, 200);
  assert.equal(state().nextEventSeq, joinedSeq, "an unchanged voice state adds no event");
  assert.equal(state().voicePeers["steady-peer"].seenAt, joinedSeenAt, "an unchanged fresh voice state skips the state write");
  assert.equal((await request("/api/voice/state", { guestId: "steady-guest", room: "global", peerId: "steady-peer", muted: true, deafened: false })).status, 200);
  assert.equal(state().nextEventSeq, joinedSeq + 1, "a mute change still broadcasts");
  assert.equal((await request("/api/voice/join", { guestId: "replacement-guest", room: "global", peerId: "steady-peer", guestName: "Renamed" })).status, 409, "another identity cannot take a live peer slot");
  assert.equal(state().nextEventSeq, joinedSeq + 1, "a refused takeover adds no event");
  assert.equal((await request("/api/voice/join", { guestId: "steady-guest", room: "music", peerId: "steady-peer", guestName: "Renamed" })).status, 200);
  const movedEvents = state().events.slice(-2);
  assert.equal(movedEvents.length, 2);
  assert.ok(movedEvents.some(event => event.type === "voice" && event.room === "global" && event.participants.length === 0), "moving rooms clears the old roster");
  assert.ok(movedEvents.some(event => event.type === "voice" && event.room === "music" && event.participants.some(item => item.peerId === "steady-peer")), "the new room gets the roster");
});

test("hosted cleanup ignores deleted tombstones and logout removes presence and voice", async () => {
  const { request, records } = hostedFixture();
  const owner = await registerCleanupAccount(request, "tombstone-owner");
  const { room } = await (await request("/api/parties", { name: "Tombstone party" }, owner.cookie)).json();
  const posted = await (await request("/api/messages", { channel: room.id, text: "Delete me later" }, owner.cookie)).json();
  assert.equal((await request("/api/messages/delete", { channel: room.id, messageId: posted.message.id }, owner.cookie)).status, 200);
  assert.equal((await request("/api/parties/delete", { id: room.id, confirmName: room.name }, owner.cookie)).status, 200, "a deleted message tombstone does not block party cleanup");
  const globalPost = await (await request("/api/messages", { channel: "global", text: "Global text then delete" }, owner.cookie)).json();
  assert.equal((await request("/api/messages/delete", { channel: "global", messageId: globalPost.message.id }, owner.cookie)).status, 200);
  assert.equal((await request("/api/voice/join", { room: "global", peerId: "tombstone-peer" }, owner.cookie)).status, 200);
  assert.equal((await request("/api/account/delete", { password: owner.data.password, confirmation: "DELETE" }, owner.cookie)).status, 200, "deleted messages do not block account cleanup");
  let state = JSON.parse(records.get("state"));
  assert.equal(Object.values(state.voicePeers).some(peer => peer.peerId === "tombstone-peer"), false, "account cleanup removes the voice peer");
  assert.deepEqual(state.events.filter(event => event.type === "voice" && event.room === "global").at(-1).participants, [], "account cleanup announces the empty voice roster");

  const caller = await registerCleanupAccount(request, "logout-caller");
  assert.equal((await request("/api/presence", { guestName: "Caller" }, caller.cookie)).status, 200);
  assert.equal((await request("/api/voice/join", { room: "global", peerId: "logout-peer", guestName: "Caller" }, caller.cookie)).status, 200);
  assert.equal((await request("/api/logout", {}, caller.cookie)).status, 200);
  state = JSON.parse(records.get("state"));
  assert.equal(state.presence[`user-${caller.user.id}`], undefined, "logout removes presence");
  assert.equal(state.voicePeers["logout-peer"], undefined, "logout removes the voice peer");
  assert.deepEqual(state.events.filter(event => event.type === "voice" && event.room === "global").at(-1).participants, [], "logout announces the empty voice roster");
  const lastPresence = state.events.filter(event => event.type === "presence").at(-1);
  assert.equal(lastPresence.members.some(member => member.id === `user-${caller.user.id}`), false, "logout announces presence without the caller");
  const before = records.get("state");
  assert.equal((await request("/api/voice/leave", { room: "global", peerId: "missing-peer" }, caller.cookie)).status, 200);
  assert.equal(records.get("state"), before, "a no-op voice leave does not write state");
});

test("hosted reactions use the account name instead of client-supplied text", async () => {
  const { request, records } = hostedFixture();
  const account = await registerCleanupAccount(request, "reaction-name");
  assert.equal((await request("/api/messages", { channel: "global", text: "React to me", guestId: "reaction-guest" })).status, 201);
  const messageId = JSON.parse(records.get("state")).messages.global[0].id;
  assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "💜", guestName: "Impostor Name" }, account.cookie)).status, 200);
  const reactors = JSON.parse(records.get("state")).messages.global[0].reactions["💜"];
  assert.equal(reactors[0].name, account.user.name, "a signed-in reactor cannot pick another display name");
  assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "💜", guestName: "Guest Name", guestId: "reaction-guest" })).status, 200);
  const guestReactors = JSON.parse(records.get("state")).messages.global[0].reactions["💜"];
  assert.ok(guestReactors.some(item => item.name === "Guest Name"), "guests still show the name they typed");
});

test("local server exits on SIGTERM with a live stream open and keeps account reaction names", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-shutdown-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child, stream;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    const account = await registerCleanupAccount(request, "local-reaction");
    assert.equal((await request("/api/messages", { channel: "global", text: "Local react", guestId: "local-reactor" })).status, 201);
    const messageId = (await (await request("/api/messages?channel=global")).json()).messages[0].id;
    assert.equal((await request("/api/reactions", { channel: "global", messageId, emoji: "💜", guestName: "Impostor Name" }, account.cookie)).status, 200);
    const reactions = (await (await request("/api/messages?channel=global")).json()).messages[0].reactions["💜"];
    assert.equal(reactions[0].name, account.user.name, "the local server also trusts the account name");
    stream = await fetch(`http://127.0.0.1:${port}/api/events?guestId=shutdown-guest&name=Shutdown`);
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader(); await reader.read();
    const exited = once(child, "exit"); child.kill("SIGTERM");
    const result = await Promise.race([exited.then(([code]) => code), new Promise(resolve => setTimeout(() => resolve("timeout"), 4000))]);
    assert.notEqual(result, "timeout", "the server stops even while a live stream is open");
    child = null;
    await reader.cancel().catch(() => {});
  } finally {
    await stream?.body?.cancel?.().catch(() => {});
    if (child) { const exited = once(child, "exit"); child.kill(); await exited; }
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-shutdown-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("hosted profile changes refresh the voice roster name", async () => {
  const { request, records } = hostedFixture();
  const account = await registerCleanupAccount(request, "profile-voice");
  assert.equal((await request("/api/voice/join", { room: "global", peerId: "profile-peer" }, account.cookie)).status, 200);
  const joinedSeq = JSON.parse(records.get("state")).nextEventSeq;
  assert.equal((await request("/api/profile", { name: "New Voice Name", emoji: "✦", about: "", status: "online" }, account.cookie)).status, 200);
  const state = JSON.parse(records.get("state"));
  assert.equal(state.voicePeers["profile-peer"].name, "New Voice Name", "the voice peer keeps the new display name");
  assert.ok(state.events.slice(joinedSeq).some(event => event.type === "voice" && event.room === "global" && event.participants.some(item => item.peerId === "profile-peer" && item.name === "New Voice Name")), "other callers hear the new name");
});

test("local polling endpoints scope private events, presence and voice signals", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-polling-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const updates = async (guestId, after = 0, peerId = "") => (await (await request(`/api/updates?after=${after}&guestId=${guestId}&peerId=${peerId}`)).json());
  try {
    await start();
    const owner = "polling-owner", visitor = "polling-visitor";
    const { room } = await (await request("/api/parties", { guestId: owner, name: "Polling party" })).json();
    const ownBootstrap = await (await request(`/api/bootstrap?channel=${room.id}&guestId=${owner}`)).json();
    const listedParty = ownBootstrap.parties.find(item => item.id === room.id);
    assert.ok(listedParty, "a member still sees their party in bootstrap");
    assert.equal(listedParty.inviteCode, undefined, "bootstrap must not expose party invite codes");
    assert.equal(listedParty.memberKeys, undefined, "bootstrap must not expose member identity keys");
    assert.equal((await request("/api/messages", { guestId: owner, channel: room.id, text: "Only for the party" })).status, 201);
    const { server, inviteCode } = await (await request("/api/servers", { guestId: owner, name: "Polling server" })).json();
    assert.equal((await request("/api/servers/join", { guestId: visitor, id: server.id, inviteCode })).status, 200);
    const { server: privateServer } = await (await request("/api/servers", { guestId: owner, name: "Hidden server" })).json();
    await request("/api/servers/channels", { guestId: owner, serverId: privateServer.id, name: "secret", type: "text" });

    const ownerEvents = await updates(owner);
    assert.ok(ownerEvents.events.some(event => event.type === "message" && event.channel === room.id));
    assert.ok(ownerEvents.events.some(event => event.type === "server" && event.serverId === privateServer.id));
    const outsiderEvents = await updates("polling-outsider");
    assert.equal(outsiderEvents.events.some(event => event.channel === room.id), false, "Party events stay private");
    assert.equal(outsiderEvents.events.some(event => event.serverId === privateServer.id), false, "Server events stay private");
    assert.equal(outsiderEvents.events.some(event => event.serverId === server.id), false, "Joined-server events stay private too");
    assert.ok(outsiderEvents.nextSeq >= ownerEvents.nextSeq);

    assert.equal((await request("/api/presence", { guestName: "Nobody" })).status, 400);
    assert.equal((await request("/api/presence", { guestId: owner, guestName: "Polling owner" })).status, 200);
    const presence = await updates(owner);
    const ownPresence = presence.members.find(member => member.name === "Polling owner");
    assert.ok(ownPresence && ownPresence.you === true, "the caller's own presence is flagged");
    assert.notEqual(ownPresence.id, `guest-${owner}`, "presence uses an opaque member ID");
    assert.equal(JSON.stringify(presence).includes(`guest-${owner}`), false, "polling never exposes a guest identity key");
    const outsiderPresence = await updates(visitor);
    assert.equal(outsiderPresence.members.find(member => member.name === "Polling owner")?.you, false, "another caller is not marked as you");
    assert.equal((await request("/api/presence", { guestId: owner, guestName: "Polling owner" })).status, 200);
    assert.equal((await updates(owner)).nextSeq, presence.nextSeq, "an unchanged presence heartbeat adds no broadcast");
    assert.equal((await request("/api/presence", { guestId: owner, guestName: "Renamed owner" })).status, 200);
    const renamed = await updates(owner, presence.nextSeq);
    assert.ok(renamed.events.some(event => event.type === "presence" && event.members.some(member => member.name === "Renamed owner")), "a presence change still broadcasts");
    presence.nextSeq = renamed.nextSeq;

    assert.equal((await request("/api/voice/join", { guestId: owner, room: "global", peerId: "peer-owner", guestName: "Owner" })).status, 200);
    const joined = await request("/api/voice/join", { guestId: visitor, room: "global", peerId: "peer-visitor", guestName: "Visitor" });
    assert.equal(joined.status, 200);
    const roster = await joined.json();
    assert.deepEqual(roster.participants.map(item => item.peerId).sort(), ["peer-owner", "peer-visitor"]);
    const marked = await updates(owner, ownerEvents.nextSeq, "peer-owner");
    assert.ok(marked.events.some(event => event.type === "voice" && event.room === "global"));
    assert.equal((await request("/api/voice/signal", { guestId: visitor, room: "global", peerId: "peer-visitor", targetId: "peer-owner", signal: { candidate: "test" } })).status, 202);
    const forOwner = await updates(owner, 0, "peer-owner"), forVisitor = await updates(visitor, 0, "peer-visitor");
    const signal = forOwner.events.find(event => event.type === "signal");
    assert.equal(signal.to, "peer-owner"); assert.equal(signal.from, "peer-visitor");
    assert.equal(forVisitor.events.some(event => event.type === "signal"), false, "Signals reach only the target peer");
    const stolen = await updates("polling-outsider", 0, "peer-owner"), impersonated = await updates(visitor, 0, "peer-owner");
    assert.equal(stolen.events.some(event => event.type === "signal"), false, "Another guest cannot read a signal by naming the target peer");
    assert.equal(impersonated.events.some(event => event.type === "signal"), false, "A caller cannot read signals for a peer that belongs to someone else");
    assert.equal((await request("/api/voice/leave", { guestId: visitor, room: "global", peerId: "peer-visitor" })).status, 200);
    const afterLeave = await updates(owner, 0, "peer-owner");
    const voiceEvents = afterLeave.events.filter(event => event.type === "voice" && event.room === "global");
    assert.deepEqual(voiceEvents.at(-1).participants.map(item => item.peerId), ["peer-owner"]);
    assert.equal((await request("/api/voice/state", { guestId: owner, room: "global", peerId: "peer-owner", muted: false, deafened: false })).status, 200);
    assert.equal((await updates(owner, afterLeave.nextSeq, "peer-owner")).nextSeq, afterLeave.nextSeq, "an unchanged voice state adds no broadcast");
    assert.equal((await request("/api/voice/state", { guestId: owner, room: "global", peerId: "peer-owner", muted: true })).status, 200);
    const mutedEvents = await updates(owner, afterLeave.nextSeq, "peer-owner");
    assert.ok(mutedEvents.events.some(event => event.type === "voice" && event.room === "global" && event.participants.some(item => item.peerId === "peer-owner" && item.muted)), "a mute change still broadcasts");
    assert.equal((await request("/api/voice/join", { guestId: visitor, room: "global", peerId: "peer-owner", guestName: "Owner" })).status, 409, "another identity cannot take a live peer slot");
    const refused = await updates(owner, mutedEvents.nextSeq, "peer-owner");
    assert.equal(refused.nextSeq, mutedEvents.nextSeq, "a refused takeover adds no event");
    assert.equal((await request("/api/voice/join", { guestId: owner, room: "music", peerId: "peer-owner", guestName: "Owner" })).status, 200);
    const moved = await updates(owner, mutedEvents.nextSeq, "peer-owner");
    assert.ok(moved.events.some(event => event.type === "voice" && event.room === "global" && !event.participants.some(item => item.peerId === "peer-owner")), "moving rooms clears the old roster");
    assert.ok(moved.events.some(event => event.type === "voice" && event.room === "music" && event.participants.some(item => item.peerId === "peer-owner")), "the new room gets the roster");
    assert.equal((await updates(owner, 0, "peer-owner")).events.some(event => event.type === "signal"), false, "a signal from a room the peer already left is not returned");
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-polling-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("hosted public payloads replace guest identity keys with opaque member IDs and you flags", async () => {
  const { request, records } = hostedFixture();
  const owner = "privacy-owner-guest", visitor = "privacy-visitor-guest";
  assert.equal((await request("/api/presence", { guestId: owner, guestName: "Owner display" })).status, 200);
  assert.equal((await request("/api/presence", { guestId: visitor, guestName: "Visitor display" })).status, 200);
  const created = await (await request("/api/servers", { guestId: owner, name: "Private keys server" })).json();
  assert.equal(created.server.owned, true, "a guest owner is recognized by a flag");
  assert.equal(created.server.ownerId, undefined, "a guest owner key stays private");
  assert.equal(created.server.inviteCode, undefined); assert.equal(created.server.memberKeys, undefined);
  assert.equal((await request("/api/servers/join", { guestId: visitor, id: created.server.id, inviteCode: created.inviteCode })).status, 200);
  const createdRoom = await (await request("/api/rooms", { guestId: owner, name: "Open guest room" })).json();
  assert.equal(createdRoom.room.memberKeys, undefined); assert.equal(createdRoom.room.inviteCode, undefined);
  const channel = created.server.channels[0].id;
  const ownerView = await (await request(`/api/bootstrap?channel=${channel}&guestId=${owner}`)).json();
  const visitorView = await (await request(`/api/bootstrap?channel=${channel}&guestId=${visitor}`)).json();
  const ownerServer = ownerView.servers.find(server => server.id === created.server.id), visitorServer = visitorView.servers.find(server => server.id === created.server.id);
  assert.equal(ownerServer.owned, true); assert.equal(ownerServer.ownerId, undefined);
  assert.equal(visitorServer.owned, false, "another member does not own the server");
  assert.equal(visitorServer.ownerId, undefined);
  assert.equal(visitorView.rooms.find(room => room.id === createdRoom.room.id).memberKeys, undefined, "public rooms do not expose their creator's key");
  assert.equal(visitorView.members.find(member => member.name === "Owner display").you, false);
  assert.equal(visitorView.members.find(member => member.name === "Visitor display").you, true);
  assert.equal(ownerView.members.find(member => member.name === "Owner display").you, true);
  const opaqueOwner = ownerView.members.find(member => member.name === "Owner display").id, opaqueVisitor = ownerView.members.find(member => member.name === "Visitor display").id;
  assert.match(opaqueOwner, /^[a-f0-9]{24}$/); assert.match(opaqueVisitor, /^[a-f0-9]{24}$/);
  assert.notEqual(opaqueOwner, `guest-${owner}`); assert.notEqual(opaqueVisitor, `guest-${visitor}`); assert.notEqual(opaqueOwner, opaqueVisitor);

  const posted = await (await request("/api/messages", { guestId: owner, guestName: "Owner display", channel: "global", text: "Visible text" })).json();
  assert.equal(posted.message.owned, true); assert.equal(posted.message.authorKey, undefined);
  const ownerReaction = await (await request("/api/reactions", { guestId: owner, guestName: "Owner display", channel: "global", messageId: posted.message.id, emoji: "💜" })).json();
  assert.equal(ownerReaction.reactions["💜"][0].you, true);
  const visitorReaction = await (await request("/api/reactions", { guestId: visitor, guestName: "Visitor display", channel: "global", messageId: posted.message.id, emoji: "💜" })).json();
  assert.equal(visitorReaction.reactions["💜"].length, 2);
  assert.equal(visitorReaction.reactions["💜"].filter(person => person.you).length, 1);
  assert.equal(visitorReaction.reactions["💜"].find(person => person.you).name, "Visitor display");
  const ownerMessages = await (await request(`/api/messages?channel=global&guestId=${owner}`)).json();
  assert.equal(ownerMessages.messages[0].userId, undefined);
  const visitorMessages = await (await request(`/api/messages?channel=global&guestId=${visitor}`)).json();
  assert.equal(ownerMessages.messages[0].owned, true); assert.equal(visitorMessages.messages[0].owned, false);
  assert.equal(visitorMessages.messages[0].authorKey, undefined);
  assert.equal(ownerMessages.messages[0].reactions["💜"].find(person => person.you).name, "Owner display");
  assert.equal(visitorMessages.messages[0].reactions["💜"].find(person => person.name === "Owner display").you, false);

  assert.equal((await request("/api/typing", { guestId: owner, guestName: "Owner display", channel: "global", typing: true })).status, 202);
  const ownerUpdates = await (await request(`/api/updates?after=0&guestId=${owner}&peerId=owner-peer`)).json();
  const visitorUpdates = await (await request(`/api/updates?after=0&guestId=${visitor}&peerId=visitor-peer`)).json();
  const ownerTyping = ownerUpdates.events.find(event => event.type === "typing" && event.name === "Owner display");
  const visitorTyping = visitorUpdates.events.find(event => event.type === "typing" && event.name === "Owner display");
  assert.equal(ownerTyping.you, true); assert.equal(visitorTyping.you, false);
  assert.match(visitorTyping.id, /^[a-f0-9]{24}$/); assert.notEqual(visitorTyping.id, `guest-${owner}`);
  const visitorPresenceEvent = visitorUpdates.events.filter(event => event.type === "presence").at(-1);
  assert.equal(visitorPresenceEvent.members.find(member => member.name === "Owner display").you, false);
  assert.equal(visitorPresenceEvent.members.find(member => member.name === "Visitor display").you, true);
  for (const payload of [ownerView, visitorView, ownerUpdates, visitorUpdates, ownerMessages, visitorMessages, ownerReaction, visitorReaction, created]) {
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes(`guest-${owner}`), false, "the owner key never reaches a client payload");
    assert.equal(serialized.includes(`guest-${visitor}`), false, "the visitor key never reaches a client payload");
  }
  // Only public payloads are sanitized; stored content still carries ownership keys.
  const state = JSON.parse(records.get("state"));
  assert.equal(state.servers.find(server => server.id === created.server.id).ownerId, `guest-${owner}`);
  assert.equal(state.messages.global[0].authorKey, `guest-${owner}`);
});

test("hosted registered messages hide the raw account id from every public view", async () => {
  const { request, records } = hostedFixture();
  const account = await registerCleanupAccount(request, "message-privacy");
  const posted = await request("/api/messages", { channel: "global", text: "Account hello", clientMessageId: "account-privacy-message" }, account.cookie);
  assert.equal(posted.status, 201);
  const message = (await posted.json()).message;
  assert.equal(message.userId, undefined, "message responses hide the raw account id");
  assert.equal(message.owned, true);
  assert.equal((await request("/api/reactions", { channel: "global", messageId: message.id, emoji: "💜", guestId: "privacy-reader" })).status, 200);
  const guestView = await (await request("/api/messages?channel=global&guestId=privacy-reader")).json();
  const visible = guestView.messages.find(item => item.id === message.id);
  assert.equal(visible.userId, undefined, "history responses hide the raw account id");
  assert.equal(visible.owned, false);
  const createdServer = await (await request("/api/servers", { name: "Account private server" }, account.cookie)).json();
  assert.equal(createdServer.server.ownerId, undefined, "server responses hide the raw account id");
  assert.equal(createdServer.server.owned, true);
  assert.equal((await request("/api/servers/join", { id: createdServer.server.id, inviteCode: createdServer.inviteCode, guestId: "privacy-reader" })).status, 200);
  const createdParty = await (await request("/api/parties", { name: "Account private party" }, account.cookie)).json();
  assert.equal(createdParty.room.ownerId, undefined, "party responses hide the raw account id");
  assert.equal(createdParty.room.owned, true);
  assert.equal((await request("/api/parties/join", { id: createdParty.room.id, inviteCode: createdParty.inviteCode, guestId: "privacy-reader" })).status, 200);
  const ownBootstrap = await (await request("/api/bootstrap?channel=global", null, account.cookie)).json();
  const visitorBootstrap = await (await request("/api/bootstrap?channel=global&guestId=privacy-reader")).json();
  assert.equal(ownBootstrap.servers.find(item => item.id === createdServer.server.id).owned, true);
  assert.equal(ownBootstrap.parties.find(item => item.id === createdParty.room.id).owned, true);
  assert.equal(visitorBootstrap.servers.find(item => item.id === createdServer.server.id).owned, false, "another member does not own the account's server");
  assert.equal(visitorBootstrap.parties.find(item => item.id === createdParty.room.id).owned, false);
  assert.equal(JSON.stringify(ownBootstrap).includes(account.user.id), false, "bootstrap does not expose the raw account id");
  assert.equal(JSON.stringify(visitorBootstrap).includes(account.user.id), false, "other viewers do not see the raw account id");
  const updates = await (await request("/api/updates?after=0&guestId=privacy-reader")).json();
  const event = updates.events.find(item => item.type === "message" && item.message?.id === message.id);
  assert.equal(event.message.userId, undefined, "message events hide the raw account id");
  assert.equal(event.message.owned, false);
  assert.equal(JSON.stringify(updates).includes(account.user.id), false, "space and message events hide the raw account id");
  const state = JSON.parse(records.get("state"));
  assert.equal(state.messages.global.find(item => item.id === message.id).userId, account.user.id, "stored records keep the account id for ownership and cleanup");
  assert.equal(state.servers.find(item => item.id === createdServer.server.id).ownerId, account.user.id);
  assert.equal(state.parties.find(item => item.id === createdParty.room.id).ownerId, account.user.id);
});

test("local public payloads replace guest identity keys with opaque member IDs and you flags", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-privacy-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    const owner = "local-private-owner", visitor = "local-private-visitor";
    assert.equal((await request("/api/presence", { guestId: owner, guestName: "Local owner" })).status, 200);
    assert.equal((await request("/api/presence", { guestId: visitor, guestName: "Local visitor" })).status, 200);
    const { room: publicRoom } = await (await request("/api/rooms", { guestId: owner, name: "Open local room" })).json();
    const { server, inviteCode } = await (await request("/api/servers", { guestId: owner, name: "Local private server" })).json();
    assert.equal(server.owned, true); assert.equal(server.ownerId, undefined, "a guest owner key stays private");
    assert.equal((await request("/api/servers/join", { guestId: visitor, id: server.id, inviteCode })).status, 200);
    const ownerView = await (await request(`/api/bootstrap?channel=global&guestId=${owner}`)).json();
    const visitorView = await (await request(`/api/bootstrap?channel=global&guestId=${visitor}`)).json();
    assert.equal(ownerView.rooms.find(item => item.id === publicRoom.id).memberKeys, undefined, "public rooms do not expose their creator's key");
    assert.equal(ownerView.servers.find(item => item.id === server.id).owned, true);
    assert.equal(ownerView.servers.find(item => item.id === server.id).ownerId, undefined);
    assert.equal(visitorView.servers.find(item => item.id === server.id).owned, false, "another member does not own the server");
    assert.equal(visitorView.members.find(member => member.name === "Local owner").you, false);
    assert.equal(visitorView.members.find(member => member.name === "Local visitor").you, true);
    const ownMember = ownerView.members.find(member => member.name === "Local owner");
    assert.match(ownMember.id, /^[a-f0-9]{24}$/); assert.equal(ownMember.you, true); assert.notEqual(ownMember.id, `guest-${owner}`);

    const posted = await (await request("/api/messages", { guestId: owner, guestName: "Local owner", channel: "global", text: "Local visible text" })).json();
    assert.equal(posted.message.owned, true); assert.equal(posted.message.authorKey, undefined);
    const ownerReaction = await (await request("/api/reactions", { guestId: owner, guestName: "Local owner", channel: "global", messageId: posted.message.id, emoji: "💜" })).json();
    assert.equal(ownerReaction.reactions["💜"][0].you, true);
    const visitorReaction = await (await request("/api/reactions", { guestId: visitor, guestName: "Local visitor", channel: "global", messageId: posted.message.id, emoji: "💜" })).json();
    assert.equal(visitorReaction.reactions["💜"].find(person => person.you).name, "Local visitor");
    const visitorMessages = await (await request(`/api/messages?channel=global&guestId=${visitor}`)).json();
    assert.equal(visitorMessages.messages[0].owned, false); assert.equal(visitorMessages.messages[0].authorKey, undefined);
    assert.equal(visitorMessages.messages[0].reactions["💜"].filter(person => person.you).length, 1);
    assert.equal(visitorMessages.messages[0].reactions["💜"].find(person => person.name === "Local owner").you, false);

    assert.equal((await request("/api/typing", { guestId: owner, guestName: "Local owner", channel: "global", typing: true })).status, 202);
    const ownerUpdates = await (await request(`/api/updates?after=0&guestId=${owner}&peerId=owner-peer`)).json();
    const visitorUpdates = await (await request(`/api/updates?after=0&guestId=${visitor}&peerId=visitor-peer`)).json();
    const ownerTyping = ownerUpdates.events.find(event => event.type === "typing" && event.channel === "global");
    const visitorTyping = visitorUpdates.events.find(event => event.type === "typing" && event.channel === "global");
    assert.equal(ownerTyping.you, true); assert.equal(visitorTyping.you, false);
    assert.match(visitorTyping.id, /^[a-f0-9]{24}$/); assert.equal(ownerTyping.id, visitorTyping.id, "the public typing ID is stable for the same identity");
    const registered = await request("/api/register", { name: "Local privacy account", email: "local-privacy@example.invalid", password: "isolated-local-password" });
    assert.equal(registered.status, 201);
    const accountCookie = registered.headers.get("set-cookie")?.split(";")[0] || "";
    const accountUser = (await registered.json()).user;
    const accountMessage = (await (await request("/api/messages", { channel: "global", text: "Local account hello", clientMessageId: "local-account-message" }, accountCookie)).json()).message;
    assert.equal(accountMessage.userId, undefined, "message responses hide the raw account id");
    assert.equal(accountMessage.owned, true);
    const accountGuestView = await (await request(`/api/messages?channel=global&guestId=${visitor}`)).json();
    assert.equal(accountGuestView.messages.find(item => item.id === accountMessage.id).userId, undefined, "history responses hide the raw account id");
    assert.equal(accountGuestView.messages.find(item => item.id === accountMessage.id).owned, false);
    const accountServer = (await (await request("/api/servers", { name: "Local account server" }, accountCookie)).json()).server;
    assert.equal(accountServer.ownerId, undefined, "server responses hide the raw account id"); assert.equal(accountServer.owned, true);
    const accountParty = (await (await request("/api/parties", { name: "Local account party" }, accountCookie)).json()).room;
    assert.equal(accountParty.ownerId, undefined, "party responses hide the raw account id"); assert.equal(accountParty.owned, true);
    const accountBootstrap = await (await request("/api/bootstrap?channel=global", null, accountCookie)).json();
    assert.equal(accountBootstrap.servers.find(item => item.id === accountServer.id).owned, true);
    assert.equal(accountBootstrap.servers.find(item => item.id === accountServer.id).ownerId, undefined);
    assert.equal(accountBootstrap.parties.find(item => item.id === accountParty.id).owned, true);
    assert.equal(accountBootstrap.parties.find(item => item.id === accountParty.id).ownerId, undefined);
    assert.equal(JSON.stringify(accountBootstrap).includes(accountUser.id), false, "bootstrap does not expose the raw account id");
    const accountUpdates = await (await request(`/api/updates?after=0&guestId=${visitor}`)).json();
    assert.equal(accountUpdates.events.find(event => event.type === "message" && event.message?.id === accountMessage.id).message.userId, undefined, "message events hide the raw account id");
    assert.equal(JSON.stringify(accountUpdates).includes(accountUser.id), false, "polling events hide the raw account id");
    const storedAfterAccount = JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8"));
    assert.equal(storedAfterAccount.messages.global.find(item => item.id === accountMessage.id).userId, accountUser.id, "stored records keep the account id for cleanup");
    assert.equal(storedAfterAccount.servers.find(item => item.id === accountServer.id).ownerId, accountUser.id);
    assert.equal(storedAfterAccount.parties.find(item => item.id === accountParty.id).ownerId, accountUser.id);
    for (const payload of [ownerView, visitorView, ownerUpdates, visitorUpdates, visitorMessages, ownerReaction, visitorReaction, server, publicRoom]) {
      const serialized = JSON.stringify(payload);
      assert.equal(serialized.includes(`guest-${owner}`), false, "the owner key never reaches a client payload");
      assert.equal(serialized.includes(`guest-${visitor}`), false, "the visitor key never reaches a client payload");
    }
    const partyRemoved = await request("/api/parties/delete", { id: accountParty.id, confirmName: accountParty.name }, accountCookie);
    assert.equal(partyRemoved.status, 200);
    const ownerAfterDelete = await (await request("/api/updates?after=0&guestId=visitor", null, accountCookie)).json();
    const removal = ownerAfterDelete.events.find(event => event.type === "room-delete");
    assert.ok(removal, "the local owner receives a private room-delete event");
    assert.equal(removal.roomId, accountParty.id); assert.equal(removal.recipients, undefined);
    assert.equal(JSON.stringify(ownerAfterDelete).includes(accountUser.id), false, "the local removal event hides the raw account id");
    const guestAfterDelete = await (await request("/api/updates?after=0&guestId=visitor")).json();
    assert.equal(guestAfterDelete.events.some(event => event.type === "room-delete"), false, "local guests never receive the owner's removal event");
    const storedAfterDelete = JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8"));
    assert.deepEqual(storedAfterDelete.events, undefined, "local events stay in memory");

    const controller = new AbortController();
    const stream = await fetch(`http://127.0.0.1:${port}/api/events?guestId=${visitor}&name=Local+visitor`, { signal: controller.signal });
    const reader = stream.body.getReader(), decoder = new TextDecoder();
    let streamText = "";
    while (!streamText.includes("event: update")) { const { value, done } = await reader.read(); if (done) break; streamText += decoder.decode(value, { stream: true }); }
    controller.abort(); await reader.cancel().catch(() => {});
    const streamedPresence = JSON.parse(streamText.slice(streamText.indexOf("data: ") + 6).split("\n")[0]);
    assert.equal(streamedPresence.type, "presence");
    assert.equal(streamedPresence.members.find(member => member.name === "Local visitor").you, true);
    assert.equal(streamedPresence.members.find(member => member.name === "Local owner").you, false);
    assert.equal(streamText.includes(`guest-${owner}`), false); assert.equal(streamText.includes(`guest-${visitor}`), false, "live streams use the same opaque public member IDs");
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-privacy-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("local presence and voice limits bound repeated requests while leaving stays open", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-local-limits-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    await start();
    for (let index = 0; index < 240; index++) assert.equal((await request("/api/presence", { guestId: "local-limit-presence", guestName: "Steady" })).status, 200);
    const presenceBlocked = await request("/api/presence", { guestId: "local-limit-presence", guestName: "Steady" });
    assert.equal(presenceBlocked.status, 429, "presence heartbeats have a per-address budget"); assert.ok(Number(presenceBlocked.headers.get("retry-after")) > 0);
    for (let index = 0; index < 600; index++) assert.equal((await request("/api/voice/join", { guestId: "local-limit-voice", guestName: "Caller", room: "global", peerId: "local-limit-peer" })).status, 200);
    const voiceBlocked = await request("/api/voice/join", { guestId: "local-limit-voice", guestName: "Caller", room: "global", peerId: "local-limit-peer" });
    assert.equal(voiceBlocked.status, 429, "voice join and heartbeat requests have a per-address budget"); assert.ok(Number(voiceBlocked.headers.get("retry-after")) > 0);
    assert.equal((await request("/api/voice/leave", { guestId: "local-limit-voice", room: "global", peerId: "local-limit-peer" })).status, 200, "leaving voice is never limited");
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-local-limits-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("local voice audio socket rejects cross-site origins", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-voice-origin-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child, socket;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const upgrade = (origin, room = "global") => `GET /api/voice/audio?room=${room}&peerId=origin-peer&guestId=origin-guest HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
  const raw = async text => {
    const client = connect(port, "127.0.0.1"); await once(client, "connect");
    let received = ""; client.on("data", chunk => { received += chunk.toString(); });
    const closed = once(client, "close"); client.write(text); await closed; client.destroy();
    return received;
  };
  try {
    await start();
    assert.equal((await request("/api/voice/join", { guestId: "origin-guest", guestName: "Origin", peerId: "origin-peer", room: "global" })).status, 200);
    assert.match(await raw(upgrade("https://evil.example")), /^HTTP\/1\.1 403 /, "another site cannot open the audio relay");
    assert.match(await raw(upgrade("null")), /^HTTP\/1\.1 403 /, "an opaque origin is refused too");
    socket = connect(port, "127.0.0.1"); await once(socket, "connect");
    socket.write(upgrade(`http://127.0.0.1:${port}`));
    const [handshake] = await once(socket, "data");
    assert.match(handshake.toString(), /101 Switching Protocols/, "the page's own origin still connects");
  } finally {
    socket?.destroy();
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-voice-origin-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("local server rejects a malformed Host header without crashing", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-bad-host-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const rawRequest = async text => {
    const socket = connect(port, "127.0.0.1"); await once(socket, "connect");
    let raw = ""; socket.setEncoding("utf8"); socket.on("data", chunk => { raw += chunk; });
    const closed = once(socket, "close"); socket.write(text); await closed;
    return raw;
  };
  try {
    await start();
    assert.match(await rawRequest("GET /health HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n"), /^HTTP\/1\.1 400 /);
    assert.match(await rawRequest("GET /api/voice/audio?room=global&peerId=p&guestId=g HTTP/1.1\r\nHost: [\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"), /^HTTP\/1\.1 400 /);
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200, "the server keeps serving after a malformed Host");
    assert.equal((await health.json()).ok, true);
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-bad-host-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("local voice moving rooms closes the old audio socket", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-voice-socket-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child, socket;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    await start();
    const guest = { guestId: "socket-mover", guestName: "Mover", peerId: "socket-peer" };
    assert.equal((await request("/api/voice/join", { ...guest, room: "global" })).status, 200);
    socket = connect(port, "127.0.0.1"); await once(socket, "connect");
    socket.write(`GET /api/voice/audio?room=global&peerId=socket-peer&guestId=socket-mover HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    const [handshake] = await once(socket, "data");
    assert.match(handshake.toString(), /101 Switching Protocols/, "the relay accepts the room-scoped audio socket");
    const closed = once(socket, "close");
    assert.equal((await request("/api/voice/join", { ...guest, room: "music" })).status, 200);
    await closed;
    assert.equal(socket.destroyed, true, "moving rooms ends the old audio socket");
  } finally {
    socket?.destroy();
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-voice-socket-"))); await rm(dataDir, { recursive: true, force: true });
  }
});

test("hosted sign-in, registration, and account deletion throttle repeated attempts per client", async () => {
  const { handler } = hostedFixture();
  const post = (path, body, { ip = "203.0.113.7", cookie = "" } = {}) => handler(new Request(`https://orbit.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-nf-client-connection-ip": ip, cookie }, body: JSON.stringify(body) }));
  for (let attempt = 0; attempt < 10; attempt++) assert.equal((await post("/api/login", { email: "nobody@example.invalid", password: "wrong-password" })).status, 401);
  const loginBlocked = await post("/api/login", { email: "nobody@example.invalid", password: "wrong-password" });
  assert.equal(loginBlocked.status, 429); assert.ok(Number(loginBlocked.headers.get("retry-after")) > 0);
  const account = { name: "Throttle Owner", email: "throttle-owner@example.invalid", password: "isolated-throttle-password" };
  assert.equal((await post("/api/register", account)).status, 201);
  for (let attempt = 0; attempt < 19; attempt++) assert.equal((await post("/api/register", account)).status, 409, "duplicate emails are refused while attempts remain");
  assert.equal((await post("/api/register", account)).status, 429, "registration probes are throttled");
  assert.equal((await post("/api/register", { ...account, email: "throttle-other@example.invalid" }, { ip: "203.0.113.8" })).status, 201, "another client address has its own registration budget");
  const signedIn = await post("/api/login", account, { ip: "203.0.113.9" });
  assert.equal(signedIn.status, 200, "another client address is not blocked by failed sign-ins");
  const cookie = cookieOf(signedIn);
  for (let attempt = 0; attempt < 20; attempt++) assert.equal((await post("/api/account/delete", { password: "wrong-password", confirmation: "DELETE" }, { ip: "203.0.113.10", cookie })).status, 401);
  const deleteBlocked = await post("/api/account/delete", { password: "wrong-password", confirmation: "DELETE" }, { ip: "203.0.113.10", cookie });
  assert.equal(deleteBlocked.status, 429); assert.ok(Number(deleteBlocked.headers.get("retry-after")) > 0);
});

test("hosted voice signals stay with the owning peer and newer edits beat a stale snapshot", async () => {
  const { request, records, store } = hostedFixture();
  const owner = { guestId: "signal-owner", guestName: "Signal owner", room: "global", peerId: "signal-owner-peer" };
  const visitor = { guestId: "signal-visitor", guestName: "Signal visitor", room: "global", peerId: "signal-visitor-peer" };
  assert.equal((await request("/api/voice/join", owner)).status, 200);
  assert.equal((await request("/api/voice/join", visitor)).status, 200);
  assert.equal((await request("/api/voice/signal", { ...visitor, targetId: owner.peerId, signal: { candidate: "private-candidate" } })).status, 202);
  const signalEvents = async (guestId, peerId) => (await (await request(`/api/updates?after=0&guestId=${guestId}&peerId=${peerId}`)).json()).events.filter(event => event.type === "signal");
  assert.equal((await signalEvents("signal-owner", "signal-owner-peer")).length, 1, "the target peer receives its signal");
  assert.equal((await signalEvents("signal-outsider", "signal-owner-peer")).length, 0, "another guest cannot read a signal by naming the target peer");
  assert.equal((await signalEvents("signal-visitor", "signal-owner-peer")).length, 0, "another caller cannot claim the target peer slot");
  assert.equal((await request("/api/voice/leave", owner)).status, 200);
  assert.equal((await signalEvents("signal-owner", "signal-owner-peer")).length, 0, "signals stop after the peer leaves voice");

  const posted = await (await request("/api/messages", { guestId: "stale-edit-guest", channel: "global", text: "Original wording", clientMessageId: "stale-edit" })).json();
  assert.equal((await request("/api/messages/edit", { guestId: "stale-edit-guest", channel: "global", messageId: posted.message.id, text: "Newer wording" })).status, 200);
  const state = JSON.parse(records.get("state"));
  const cached = state.messages.global.find(message => message.id === posted.message.id);
  cached.text = "Original wording"; delete cached.editedAt;
  await store.setJSON("state", state);
  const loaded = (await (await request("/api/messages?channel=global&guestId=stale-edit-guest")).json()).messages.find(message => message.id === posted.message.id);
  assert.equal(loaded.text, "Newer wording", "the newer history record wins over a stale snapshot");
  assert.ok(loaded.editedAt); assert.equal(loaded.owned, true); assert.equal(loaded.authorKey, undefined);
});

test("reserved object keys never become stored ids or reaction names on the hosted API", async () => {
  const { request, records } = hostedFixture();
  for (const key of ["__proto__", "constructor", "toString"]) {
    assert.equal((await request("/api/voice/join", { guestId: "reserved-guest", room: "global", peerId: key, guestName: "Reserved" })).status, 400, `voice join rejects ${key}`);
    assert.equal((await request("/api/messages", { guestId: "reserved-guest", channel: "global", text: "Reserved delivery", clientMessageId: key })).status, 400, `delivery IDs reject ${key}`);
    assert.equal((await request("/api/messages", { guestId: "reserved-guest", channel: "global", text: "Reserved reply", replyTo: key })).status, 400, `reply targets reject ${key}`);
    assert.equal((await request(`/api/updates?after=0&guestId=reserved-guest&peerId=${encodeURIComponent(key)}`)).status, 200, `polling with ${key} stays a normal answer`);
  }
  const probe = await request("/api/messages", { guestId: "reserved-guest", channel: "__proto__", text: "Channel fallback probe" });
  assert.equal(probe.status, 201, "a reserved channel name is treated as invalid, not as a storage key");
  const probeId = (await probe.json()).message.id;
  const history = (await (await request("/api/messages?channel=__proto__&guestId=reserved-guest")).json()).messages;
  assert.ok(history.some(item => item.id === probeId), "invalid channel reads fall back to the public room");
  assert.equal((await request("/api/reactions", { guestId: "reserved-guest", channel: "global", messageId: probeId, emoji: "toString" })).status, 400, "reserved object keys are not reaction names");
  assert.equal((await request("/api/reactions", { guestId: "reserved-guest", channel: "global", messageId: probeId, emoji: "valueOf" })).status, 400);
  assert.equal((await request("/api/reactions", { guestId: "reserved-guest", channel: "global", messageId: probeId, emoji: "💜" })).status, 200);
  const state = JSON.parse(records.get("state"));
  assert.ok(state.messages.global.some(item => item.id === probeId), "the fallback message lives in the public room");
  assert.equal(state.messages.__proto__?.id, undefined, "no prototype slot was written");
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(Object.keys(state.voicePeers), [], "no reserved peer slot was stored");
});

test("hosted writes and space creation throttle repeated attempts per client address", async () => {
  const { handler } = hostedFixture();
  const post = (path, body, ip) => handler(new Request(`https://orbit.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-nf-client-connection-ip": ip }, body: JSON.stringify(body) }));
  for (let index = 0; index < 120; index++) assert.equal((await post("/api/messages", { guestId: "limit-guest", channel: "global", text: `Message ${index}` }, "198.51.100.1")).status, 201);
  const blocked = await post("/api/typing", { guestId: "limit-guest", channel: "global", typing: true }, "198.51.100.1");
  assert.equal(blocked.status, 429, "typing shares the write budget and is refused after 120 writes");
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  assert.equal((await post("/api/messages", { guestId: "limit-guest", channel: "global", text: "Another address" }, "198.51.100.2")).status, 201, "other addresses keep their own write budget");
  for (let index = 0; index < 30; index++) assert.equal((await post("/api/rooms", { guestId: "limit-guest", name: `Room ${index}` }, "198.51.100.3")).status, 201);
  assert.equal((await post("/api/parties", { guestId: "limit-guest", name: "Blocked party" }, "198.51.100.3")).status, 429, "space creation shares one budget");
  assert.equal((await post("/api/messages", { guestId: "limit-guest", channel: "global", text: "No address header" }, undefined)).status, 201, "requests without a client address are not put in one shared bucket");
  const presenceIp = "198.51.100.4";
  for (let index = 0; index < 240; index++) assert.equal((await post("/api/presence", { guestId: "presence-limit-guest", guestName: "Steady" }, presenceIp)).status, 200);
  const presenceBlocked = await post("/api/presence", { guestId: "presence-limit-guest", guestName: "Steady" }, presenceIp);
  assert.equal(presenceBlocked.status, 429, "presence heartbeats have a per-address budget"); assert.ok(Number(presenceBlocked.headers.get("retry-after")) > 0);
  assert.equal((await post("/api/presence", { guestId: "presence-limit-guest", guestName: "Steady" }, "198.51.100.5")).status, 200, "other addresses keep their own presence budget");
  const voiceIp = "198.51.100.6";
  for (let index = 0; index < 600; index++) assert.equal((await post("/api/voice/join", { guestId: "voice-limit-guest", guestName: "Caller", room: "global", peerId: "voice-limit-peer" }, voiceIp)).status, 200);
  const voiceBlocked = await post("/api/voice/join", { guestId: "voice-limit-guest", guestName: "Caller", room: "global", peerId: "voice-limit-peer" }, voiceIp);
  assert.equal(voiceBlocked.status, 429, "voice join and heartbeat requests have a per-address budget"); assert.ok(Number(voiceBlocked.headers.get("retry-after")) > 0);
  assert.equal((await post("/api/voice/leave", { guestId: "voice-limit-guest", room: "global", peerId: "voice-limit-peer" }, voiceIp)).status, 200, "leaving voice is never limited");
});

test("hosted voice peer slots cannot be taken over by another caller", async () => {
  const { request } = hostedFixture();
  const owner = { guestId: "slot-owner", guestName: "Slot owner", room: "global", peerId: "shared-voice-slot" };
  const intruder = { guestId: "slot-intruder", guestName: "Slot intruder", room: "global", peerId: "shared-voice-slot" };
  assert.equal((await request("/api/voice/join", owner)).status, 200);
  assert.equal((await request("/api/voice/join", intruder)).status, 409, "another identity cannot take a live slot");
  assert.equal((await request("/api/voice/state", { ...owner, muted: true, deafened: false })).status, 200, "the owner keeps the slot");
  assert.equal((await request("/api/voice/leave", owner)).status, 200);
  assert.equal((await request("/api/voice/join", intruder)).status, 200, "a released slot can be reused");
});

test("local voice peer slots cannot be taken over by another caller", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-auth-voice-slot-"));
  const listener = createServer(); listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    await start();
    const owner = { guestId: "local-slot-owner", guestName: "Slot owner", room: "global", peerId: "local-shared-slot" };
    const intruder = { guestId: "local-slot-intruder", guestName: "Slot intruder", room: "global", peerId: "local-shared-slot" };
    assert.equal((await request("/api/voice/join", owner)).status, 200);
    assert.equal((await request("/api/voice/join", intruder)).status, 409, "another identity cannot take a live slot");
    assert.equal((await request("/api/voice/state", { ...owner, muted: true, deafened: false })).status, 200, "the owner keeps the slot");
    assert.equal((await request("/api/voice/signal", { ...intruder, targetId: "another-peer", signal: {} })).status, 409, "a rejected caller has no voice session to signal from");
    assert.equal((await request("/api/voice/leave", owner)).status, 200);
    assert.equal((await request("/api/voice/join", intruder)).status, 200, "a released slot can be reused");
  } finally {
    if (child) await stop();
    assert.ok(dataDir.startsWith(path.join(tmpdir(), "turbochat-auth-voice-slot-"))); await rm(dataDir, { recursive: true, force: true });
  }
});
