import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createApiHandler } from "../netlify/functions/api.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const socialRules = require("../lib/social.cjs");
const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0] || "";

function hostedBackend() {
  const records = new Map();
  const store = {
    async get(key, options = {}) { const value = records.get(key); return value === undefined ? null : options.type === "json" ? JSON.parse(value) : value; },
    async set(key, value) { records.set(key, String(value)); },
    async setJSON(key, value) { records.set(key, JSON.stringify(value)); },
    async delete(key) { records.delete(key); },
    async list({ prefix }) { return { blobs: [...records.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; }
  };
  let handler = createApiHandler(() => store);
  const request = (url, body, cookie = "") => handler(new Request(`https://orbit.test${url}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", cookie },
    ...(body ? { body: JSON.stringify(body) } : {})
  }));
  return { kind: "hosted", request, records, store, restart: async () => { handler = createApiHandler(() => store); }, cleanup: async () => {} };
}

async function localBackend() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-social-"));
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  let child = null;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => {
    if (!child) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
    child = null;
  };
  await start();
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", cookie },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { kind: "local", request, restart: async () => { await stop(); await start(); }, cleanup: async () => { await stop(); await rm(dataDir, { recursive: true, force: true }); } };
}

function testSharedRules() {
  const store = {};
  socialRules.ensureSocial(store);
  assert.equal(socialRules.normalizeFriendCode("tc-abcd1234"), "TC-ABCD1234");
  assert.equal(socialRules.normalizeFriendCode("ABCD1234"), "TC-ABCD1234");
  assert.equal(socialRules.normalizeFriendCode("not-a-code"), "");
  assert.match(socialRules.friendCodeFor("account-1"), /^TC-[A-F0-9]{8}$/);
  assert.notEqual(socialRules.friendCodeFor("account-1"), socialRules.friendCodeFor("account-2"));

  const owner = "user-owner", peer = "user-peer";
  store.friendships.push({ id: "friend-1", members: [owner, peer], createdAt: "2026-01-01T00:00:00.000Z" });
  const created = socialRules.createGroupConversation(store, owner, "Too Big", ["user-extra-0"], randomUUID);
  assert.equal(created.status, 403, "non-friends cannot join a group");
  const friendKeys = Array.from({ length: socialRules.MAX_GROUP_MEMBERS + 2 }, (_, index) => `user-mate-${index}`);
  for (const key of friendKeys) store.friendships.push({ id: `friend-${key}`, members: [owner, key], createdAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(socialRules.createGroupConversation(store, owner, "Too Big", friendKeys, randomUUID).status, 400);
  assert.equal(socialRules.createGroupConversation(store, owner, "x", [friendKeys[0]], randomUUID).status, 400);
  assert.equal(socialRules.createGroupConversation(store, owner, "Good Group", friendKeys.slice(0, socialRules.MAX_GROUP_MEMBERS - 1), randomUUID).conversation.memberKeys.length, socialRules.MAX_GROUP_MEMBERS);
  const group = socialRules.createGroupConversation(store, owner, "Small Group", [friendKeys[0]], randomUUID).conversation;
  assert.equal(socialRules.updateConversation(store, group, friendKeys[0], { name: "Renamed" }).status, 403);
  assert.equal(socialRules.updateConversation(store, group, owner, { readReceipts: true }).conversation.readReceiptKeys.includes(owner), true);
  assert.equal(socialRules.leaveGroup(store, group, owner).status, 403);
  assert.equal(socialRules.deleteGroup(store, group, friendKeys[0]).status, 403);
  assert.equal(socialRules.deleteGroup(store, group, owner).recipients.length, 2);
}

async function runSocialSuite(backend) {
  const request = (url, body, account) => backend.request(url, body, typeof account === "string" ? account : account?.cookie || "");
  const register = async name => {
    const email = `${name.toLowerCase()}-${randomUUID()}@example.invalid`;
    const response = await backend.request("/api/register", { name, email, password: "isolated-social-password" });
    assert.equal(response.status, 201, `register ${name}`);
    const payload = await response.json();
    return { cookie: cookieOf(response), user: payload.user, email, name };
  };
  const socialOf = async account => {
    const response = await request("/api/social", null, account);
    assert.equal(response.status, 200);
    return response.json();
  };
  const updatesAfter = async (account, after = 0) => {
    const response = await request(`/api/updates?after=${after}`, null, account);
    assert.equal(response.status, 200);
    return response.json();
  };
  const messagesOf = async (account, channel) => {
    const response = await request(`/api/messages?channel=${channel}`, null, account);
    assert.equal(response.status, 200);
    return response.json();
  };
  const conversationOf = (view, id) => view.conversations.find(item => item.id === id);

  try {
    // Guest view stays signed out and all social writes need an account.
    const guestView = await socialOf(null);
    assert.deepEqual(guestView, { signedIn: false, friendCode: "", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [] });
    assert.equal((await request("/api/friends/request", { query: "someone@example.invalid" }, null)).status, 401);
    assert.equal((await request("/api/conversations/dm", { userId: "nobody" }, null)).status, 401);
    assert.equal((await request("/api/conversations/group", { name: "Guests", memberIds: [] }, null)).status, 401);

    const A = await register("Alice"), B = await register("Briar"), C = await register("Casey"), D = await register("Drew"), E = await register("Emery");
    const staleCookie = "orbit_session=expired-token";
    assert.equal((await request("/api/friends/request", { query: B.email }, staleCookie)).status, 401);

    // Friend requests by email: validation, duplicates, self, unknown, accept, and non-recipient guard.
    let response = await request("/api/friends/request", { query: B.email.toUpperCase() }, A);
    assert.equal(response.status, 201);
    let payload = await response.json();
    assert.equal(payload.accepted, false);
    assert.equal(payload.social.outgoingRequests.length, 1);
    const bPublicId = payload.social.outgoingRequests[0].to.id;
    assert.match(bPublicId, /^[a-f0-9]{24}$/);
    const requestId = payload.social.outgoingRequests[0].id;
    assert.equal((await request("/api/friends/request", { query: B.email }, A)).status, 409, "duplicate request is rejected");
    assert.equal((await request("/api/friends/request", { query: A.email }, A)).status, 400, "self request is rejected");
    assert.equal((await request("/api/friends/request", { query: "missing-person@example.invalid" }, A)).status, 404);
    assert.equal((await request("/api/friends/request", { query: "   " }, A)).status, 400);
    let bView = await socialOf(B);
    assert.equal(bView.incomingRequests.length, 1);
    assert.equal(bView.incomingRequests[0].from.name, A.name);
    assert.equal(JSON.stringify(bView).includes("@example.invalid"), false, "social payloads hide emails");
    assert.equal((await request("/api/friends/accept", { requestId }, A)).status, 403, "sender cannot accept their own request");
    assert.equal((await request("/api/friends/accept", { requestId }, C)).status, 403, "other accounts cannot accept a request");
    assert.equal((await request("/api/friends/accept", { requestId }, null)).status, 401);
    response = await request("/api/friends/accept", { requestId }, B);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.social.friends.length, 1);
    assert.equal(payload.social.friends[0].name, A.name);
    assert.equal(payload.social.friends[0].online, false);
    assert.deepEqual(payload.social.friends[0].mutualServers, []);
    assert.equal(payload.social.friends[0].conversationId, "");
    const aPublicId = payload.social.friends[0].id;
    assert.equal((await request("/api/friends/accept", { requestId }, B)).status, 404, "an answered request disappears");
    let aView = await socialOf(A);
    assert.equal(aView.friends[0].name, B.name);
    assert.equal(aView.friends[0].id, bPublicId);
    assert.equal((await request("/api/friends/request", { query: B.email }, A)).status, 409, "friends cannot send another request");

    // Friend code format and lookup, plus auto-accept when both people ask each other.
    bView = await socialOf(B);
    assert.match(bView.friendCode, /^TC-[A-F0-9]{8}$/);
    const spacedCode = ` ${bView.friendCode.slice(0, 3).toLowerCase()} ${bView.friendCode.slice(3)} `;
    response = await request("/api/friends/request", { query: spacedCode }, C);
    assert.equal(response.status, 201);
    payload = await response.json();
    const cRequestId = payload.social.outgoingRequests[0].id;
    assert.equal((await request("/api/friends/accept", { requestId: cRequestId }, B)).status, 200);
    const cViewAfterAccept = await socialOf(C);
    const cPublicId = cViewAfterAccept.friends.find(friend => friend.name === B.name).id === bPublicId ? (await socialOf(B)).friends.find(friend => friend.name === C.name).id : "";
    assert.match(cPublicId, /^[a-f0-9]{24}$/);
    response = await request("/api/friends/request", { query: E.email }, D);
    assert.equal(response.status, 201);
    const eViewForRequest = await socialOf(E);
    const dPublicId = eViewForRequest.incomingRequests[0].from.id;
    const dRequestId = eViewForRequest.incomingRequests[0].id;
    response = await request("/api/friends/request", { query: E.email }, D);
    assert.equal(response.status, 409);
    response = await request("/api/friends/request", { query: (await socialOf(D)).friendCode }, E);
    assert.equal(response.status, 200, "a reverse request while one is pending accepts the friendship");
    payload = await response.json();
    assert.equal(payload.accepted, true);
    assert.ok(payload.social.friends.some(friend => friend.name === D.name));
    const eViewAfterAccept = await socialOf(E);
    assert.ok(eViewAfterAccept.friends.some(friend => friend.name === D.name && friend.id === dPublicId));
    const ePublicId = (await socialOf(D)).friends.find(friend => friend.name === E.name)?.id || "";
    assert.match(ePublicId, /^[a-f0-9]{24}$/);
    assert.equal((await request("/api/friends/accept", { requestId: dRequestId }, E)).status, 404, "auto-accepted request is gone");

    // Blocking removes a pending request, hides the pending request, and unblocking restores contact.
    response = await request("/api/friends/request", { query: C.email }, D);
    assert.equal(response.status, 201);
    const cIncoming = (await socialOf(C)).incomingRequests.find(item => item.from.name === D.name);
    assert.ok(cIncoming && cIncoming.from.id === dPublicId);
    assert.equal((await request("/api/friends/block", { userId: cPublicId }, C)).status, 400, "self-block is rejected");
    response = await request("/api/friends/block", { userId: dPublicId }, C);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.social.blocked.length, 1);
    assert.equal(payload.social.blocked[0].id, dPublicId);
    assert.equal(payload.social.incomingRequests.length, 0);
    assert.equal((await socialOf(D)).outgoingRequests.length, 0);
    assert.equal((await request("/api/friends/request", { query: C.email }, D)).status, 403, "blocked accounts cannot send requests");
    assert.equal((await request("/api/friends/block", { userId: dPublicId }, C)).status, 200, "blocking twice stays idempotent");
    assert.equal((await socialOf(C)).blocked.length, 1);
    assert.equal((await request("/api/friends/unblock", { userId: dPublicId }, C)).status, 200);
    assert.equal((await request("/api/friends/unblock", { userId: dPublicId }, C)).status, 404);
    response = await request("/api/friends/request", { query: C.email }, D);
    assert.equal(response.status, 201);
    const declinedId = (await socialOf(C)).incomingRequests[0].id;
    assert.equal((await request("/api/friends/decline", { requestId: declinedId }, C)).status, 200);
    assert.equal((await socialOf(D)).outgoingRequests.length, 0);
    response = await request("/api/friends/request", { query: C.email }, D);
    assert.equal(response.status, 201);
    const cancelledId = (await socialOf(D)).outgoingRequests[0].id;
    assert.equal((await request("/api/friends/cancel", { requestId: cancelledId }, D)).status, 200);
    assert.equal((await socialOf(C)).incomingRequests.length, 0);
    response = await request("/api/friends/request", { query: C.email }, D);
    assert.equal(response.status, 201);
    assert.equal((await request("/api/friends/accept", { requestId: (await socialOf(C)).incomingRequests[0].id }, C)).status, 200);
    response = await request("/api/friends/request", { query: C.email }, A);
    assert.equal(response.status, 201);
    assert.equal((await request("/api/friends/accept", { requestId: (await socialOf(C)).incomingRequests[0].id }, C)).status, 200);

    // Server membership gives mutual servers and public member IDs for the remaining checks.
    response = await request("/api/servers", { name: "Social Hub" }, A);
    assert.equal(response.status, 201);
    const hub = await response.json();
    response = await request("/api/servers/join", { id: hub.server.id, inviteCode: hub.inviteCode }, B);
    assert.equal(response.status, 200);
    const joinB = await response.json();
    response = await request("/api/servers/join", { id: hub.server.id, inviteCode: hub.inviteCode }, C);
    assert.equal(response.status, 200);
    const joinC = await response.json();
    assert.equal(joinB.server.members.find(member => member.name === A.name).id, aPublicId);
    assert.equal(joinB.server.members.find(member => member.name === B.name).id, bPublicId);
    assert.equal(joinC.server.members.find(member => member.name === C.name).id, cPublicId);
    assert.equal((await request("/api/presence", { guestName: B.name }, B)).status, 200);
    aView = await socialOf(A);
    const friendB = aView.friends.find(friend => friend.name === B.name);
    assert.equal(friendB.online, true, "online presence shows on friends");
    assert.ok(friendB.mutualServers.some(server => server.id === hub.server.id && server.name === "Social Hub"));
    assert.equal((await request("/api/presence", { guestName: A.name }, A)).status, 200);
    bView = await socialOf(B);
    const friendA = bView.friends.find(friend => friend.name === A.name);
    assert.equal(friendA.online, true);
    assert.ok(friendA.mutualServers.some(server => server.id === hub.server.id));

    // Direct messages: friendship required, deterministic single conversation, and outsider isolation.
    response = await request("/api/conversations/dm", { userId: dPublicId }, B);
    assert.equal(response.status, 403, "direct messages need friendship");
    response = await request("/api/conversations/dm", { userId: bPublicId }, A);
    assert.equal(response.status, 201);
    payload = await response.json();
    const dm = payload.conversation;
    assert.match(dm.id, /^dm-[a-f0-9]{24}$/);
    assert.equal(dm.type, "dm");
    assert.equal(dm.name, B.name);
    assert.equal(dm.emoji, B.user.emoji);
    assert.equal(dm.owned, false);
    assert.equal(dm.members.length, 2);
    assert.equal(dm.members.find(member => member.you).name, A.name);
    assert.equal(dm.members.find(member => !member.you).name, B.name);
    assert.equal(dm.readReceipts, false);
    assert.deepEqual(dm.readReceiptMembers, []);
    assert.equal(dm.unread, 0);
    assert.equal(dm.lastMessage, null);
    assert.equal(dm.blocked, false);
    assert.equal(dm.blockedByYou, false);
    for (const hidden of ["memberKeys", "readReceiptKeys", "reads", "ownerKey"]) assert.equal(dm[hidden], undefined);
    assert.equal(conversationOf(payload.social, dm.id).id, dm.id);
    response = await request("/api/conversations/dm", { userId: bPublicId }, A);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).conversation.id, dm.id, "opening a direct message again reuses it");
    const dmView = await socialOf(B);
    assert.ok(conversationOf(dmView, dm.id), "the other participant sees the new direct message");

    for (const url of [`/api/messages?channel=${dm.id}`, `/api/bootstrap?channel=${dm.id}`]) assert.equal((await request(url, null, C)).status, 403);
    for (const [url, body] of [
      ["/api/messages", { channel: dm.id, text: "Intruder" }],
      ["/api/typing", { channel: dm.id, typing: true }],
      ["/api/reactions", { channel: dm.id, messageId: "missing", emoji: "💜" }],
      ["/api/conversations/read", { conversationId: dm.id }],
      ["/api/conversations/update", { conversationId: dm.id, name: "Hijacked" }],
      ["/api/voice/join", { room: dm.id, peerId: "outsider-voice" }]
    ]) assert.equal((await request(url, body, C)).status, 403, `${url} denies non-participants`);
    assert.equal((await request("/api/conversations/delete", { conversationId: dm.id }, C)).status, 400, "direct messages cannot be deleted");
    assert.equal((await request("/api/conversations/leave", { conversationId: dm.id }, C)).status, 400);
    assert.equal((await request("/api/conversations/delete", { conversationId: dm.id }, A)).status, 400);

    // Messages, replies, reactions, typing, unread badge, and optional read receipts.
    response = await request("/api/messages", { channel: dm.id, text: "Hello Briar" }, A);
    assert.equal(response.status, 201);
    const first = (await response.json()).message;
    assert.equal(first.owned, true);
    assert.deepEqual(first.readBy, []);
    for (const hidden of ["authorKey", "userId", "originalText", "deleted"]) assert.equal(first[hidden], undefined);
    assert.equal(conversationOf(await socialOf(B), dm.id).unread, 1, "a new direct message is unread for the recipient");
    assert.equal(conversationOf(await socialOf(B), dm.id).lastMessage.text, "Hello Briar");
    assert.equal(conversationOf(await socialOf(A), dm.id).unread, 0);
    const cUpdates = await updatesAfter(C);
    assert.ok(!cUpdates.events.some(event => event.channel === dm.id), "non-participants get no conversation events");
    assert.ok(!JSON.stringify(cUpdates.events).includes("Hello Briar"), "conversation text never reaches outsiders");

    let bMessages = await messagesOf(B, dm.id);
    assert.equal(bMessages.messages.length, 1);
    assert.equal(bMessages.messages[0].id, first.id);
    response = await request("/api/messages", { channel: dm.id, text: "Hi Alice", replyTo: first.id }, B);
    assert.equal(response.status, 201);
    const second = (await response.json()).message;
    assert.equal(second.replyTo.id, first.id);
    assert.equal(second.replyTo.user, A.name);
    assert.equal(second.replyTo.text, "Hello Briar");
    assert.equal(conversationOf(await socialOf(B), dm.id).unread, 0);
    assert.equal(conversationOf(await socialOf(A), dm.id).unread, 1, "a reply is unread for Alice");
    assert.equal((await request("/api/messages", { channel: dm.id, text: "Answer", replyTo: "missing-message" }, A)).status, 400, "replies need an existing message in the same conversation");

    response = await request("/api/reactions", { channel: dm.id, messageId: first.id, emoji: "💜" }, B);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.reactions["💜"][0].name, B.name);
    assert.equal(payload.reactions["💜"][0].you, true);
    response = await request("/api/reactions", { channel: dm.id, messageId: first.id, emoji: "💜" }, A);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.reactions["💜"].length, 2);
    assert.equal(payload.reactions["💜"].find(entry => entry.you).name, A.name);
    bMessages = await messagesOf(B, dm.id);
    const reacted = bMessages.messages.find(message => message.id === first.id);
    assert.equal(reacted.reactions["💜"].length, 2);
    assert.equal(reacted.reactions["💜"].find(entry => entry.you).name, B.name);
    assert.equal((await request("/api/reactions", { channel: dm.id, messageId: first.id, emoji: "💜" }, C)).status, 403);

    assert.equal((await request("/api/typing", { channel: dm.id, typing: true }, B)).status, 202);
    assert.equal((await request("/api/typing", { channel: dm.id, typing: true }, C)).status, 403);
    let aUpdates = await updatesAfter(A);
    const typingEvent = aUpdates.events.find(event => event.type === "typing" && event.channel === dm.id);
    assert.ok(typingEvent, "typing indicator reaches the other participant");
    assert.equal(typingEvent.id, bPublicId);
    assert.equal(typingEvent.you, false);
    assert.ok(!(await updatesAfter(C)).events.some(event => event.channel === dm.id));

    response = await request("/api/conversations/read", { conversationId: dm.id }, A);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.read.messageId, second.id);
    assert.equal(conversationOf(payload.social, dm.id).unread, 0);
    bMessages = await messagesOf(B, dm.id);
    assert.deepEqual(bMessages.messages.find(message => message.id === first.id).readBy, [], "no read receipt without opt-in");
    bView = await socialOf(B);
    assert.equal(conversationOf(bView, dm.id).readReceipts, false);
    assert.deepEqual(conversationOf(bView, dm.id).readReceiptMembers, []);
    assert.equal((await request("/api/conversations/read", { conversationId: dm.id, messageId: "missing-message" }, A)).status, 404);
    assert.equal((await request("/api/conversations/read", { conversationId: "dm-missing" }, A)).status, 404);
    assert.equal((await request("/api/conversations/read", { conversationId: dm.id }, C)).status, 403);

    response = await request("/api/conversations/update", { conversationId: dm.id, readReceipts: true }, B);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.conversation.readReceipts, true);
    assert.deepEqual(payload.conversation.readReceiptMembers, [bPublicId]);
    assert.equal(conversationOf(await socialOf(A), dm.id).readReceipts, false, "read receipts stay per user");
    assert.equal((await request("/api/conversations/read", { conversationId: dm.id, messageId: first.id }, B)).status, 200);
    let aMessages = await messagesOf(A, dm.id);
    assert.deepEqual(aMessages.messages.find(message => message.id === first.id).readBy, [bPublicId], "opt-in readers appear on read messages");
    assert.deepEqual(aMessages.messages.find(message => message.id === second.id).readBy, [], "own messages never list the author");
    response = await request("/api/conversations/update", { conversationId: dm.id, readReceipts: true }, A);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.conversation.readReceipts, true);
    assert.ok(payload.conversation.readReceiptMembers.includes(aPublicId) && payload.conversation.readReceiptMembers.includes(bPublicId));
    assert.equal((await request("/api/conversations/read", { conversationId: dm.id }, A)).status, 200);
    bMessages = await messagesOf(B, dm.id);
    assert.deepEqual(bMessages.messages.find(message => message.id === second.id).readBy, [aPublicId], "read receipts reach the author");
    assert.deepEqual(bMessages.messages.find(message => message.id === first.id).readBy, [], "the author's own read receipt is not shown on their message");
    response = await request("/api/messages", { channel: dm.id, text: "Third message" }, B);
    assert.equal(response.status, 201);
    const third = (await response.json()).message;
    assert.equal(conversationOf(await socialOf(A), dm.id).unread, 1);
    aUpdates = await updatesAfter(A);
    const receiptEvent = aUpdates.events.find(event => event.type === "conversation-read" && event.channel === dm.id && event.messageId === third.id);
    assert.ok(receiptEvent, "read receipt events reach other participants");
    assert.equal(receiptEvent.readerId, bPublicId);
    assert.equal(receiptEvent.recipients, undefined, "recipient keys never leave the server");
    const readerUpdates = await updatesAfter(B);
    assert.equal(readerUpdates.events.some(event => event.type === "conversation-read" && event.channel === dm.id && event.readerId === bPublicId), false, "readers do not receive their own read receipt event");
    response = await request("/api/conversations/update", { conversationId: dm.id, readReceipts: false }, B);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).conversation.readReceipts, false);
    aMessages = await messagesOf(A, dm.id);
    for (const message of aMessages.messages) assert.equal((message.readBy || []).includes(bPublicId), false, "turning receipts off removes earlier read markers from the snapshot");

    // Blocking stops direct message writes while keeping history readable; unblocking restores writes.
    response = await request("/api/friends/block", { userId: aPublicId }, B);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.ok(payload.social.blocked.some(person => person.id === aPublicId && person.name === A.name));
    assert.ok(!payload.social.friends.some(friend => friend.name === A.name));
    assert.equal(conversationOf(payload.social, dm.id).blocked, true);
    assert.equal(conversationOf(payload.social, dm.id).blockedByYou, true);
    aView = await socialOf(A);
    assert.ok(!aView.friends.some(friend => friend.name === B.name));
    assert.equal(conversationOf(aView, dm.id).blocked, true);
    assert.equal(conversationOf(aView, dm.id).blockedByYou, false);
    assert.equal((await request("/api/messages", { channel: dm.id, text: "Blocked text" }, A)).status, 403);
    assert.equal((await request("/api/typing", { channel: dm.id, typing: true }, A)).status, 403);
    assert.equal((await request("/api/reactions", { channel: dm.id, messageId: first.id, emoji: "🔥" }, A)).status, 403);
    assert.equal((await request("/api/conversations/dm", { userId: bPublicId }, A)).status, 403);
    assert.equal((await request("/api/friends/request", { query: B.email }, A)).status, 403);
    response = await request(`/api/messages?channel=${dm.id}`, null, A);
    assert.equal(response.status, 200, "direct message history stays readable during a block");
    assert.equal((await response.json()).messages.length, 3);
    assert.equal((await request("/api/conversations/read", { conversationId: dm.id }, A)).status, 200);
    assert.equal((await request("/api/friends/unblock", { userId: aPublicId }, B)).status, 200);
    assert.equal(conversationOf(await socialOf(A), dm.id).blocked, false);
    response = await request("/api/messages", { channel: dm.id, text: "After unblock" }, A);
    assert.equal(response.status, 201);

    // Removing a friend works after the block removed the friendship, then friends are restored for groups.
    assert.equal((await request("/api/friends/remove", { friendId: aPublicId }, B)).status, 404, "removing a non-friend reports not found");
    response = await request("/api/friends/request", { query: B.email }, A);
    assert.equal(response.status, 201);
    assert.equal((await request("/api/friends/accept", { requestId: (await socialOf(B)).incomingRequests[0].id }, B)).status, 200);
    response = await request("/api/friends/remove", { friendId: bPublicId }, A);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.ok(!payload.social.friends.some(friend => friend.name === B.name));
    assert.ok(!(await socialOf(B)).friends.some(friend => friend.name === A.name));
    response = await request("/api/friends/request", { query: B.email }, A);
    assert.equal(response.status, 201);
    assert.equal((await request("/api/friends/accept", { requestId: (await socialOf(B)).incomingRequests[0].id }, B)).status, 200);
    response = await request("/api/friends/request", { query: B.email }, A);
    assert.equal(response.status, 409);

    // Private group chats: owner controls, friend-only membership, size and name validation.
    assert.equal((await request("/api/conversations/group", { name: "x", memberIds: [bPublicId] }, A)).status, 400);
    assert.equal((await request("/api/conversations/group", { name: "Alone Club", memberIds: [] }, A)).status, 400);
    assert.equal((await request("/api/conversations/group", { name: "Alone Club", memberIds: [aPublicId] }, A)).status, 400);
    assert.equal((await request("/api/conversations/group", { name: "Invalid Club", memberIds: ["not-an-account"] }, A)).status, 400);
    assert.equal((await request("/api/conversations/group", { name: "Drew Club", memberIds: [dPublicId] }, A)).status, 403, "group members must be friends of the owner");
    response = await request("/api/conversations/group", { name: "Study Squad", memberIds: [bPublicId, cPublicId] }, A);
    assert.equal(response.status, 201);
    payload = await response.json();
    const group = payload.conversation;
    assert.match(group.id, /^group-/);
    assert.equal(group.type, "group");
    assert.equal(group.name, "Study Squad");
    assert.equal(group.emoji, "👥");
    assert.equal(group.owned, true);
    assert.equal(group.owner, aPublicId);
    assert.equal(group.members.length, 3);
    assert.equal(group.members.filter(member => member.you).length, 1);
    assert.equal(group.readReceipts, false);
    assert.equal(conversationOf(await socialOf(B), group.id).name, "Study Squad");
    assert.equal(conversationOf(await socialOf(C), group.id).name, "Study Squad");
    for (const hidden of ["memberKeys", "readReceiptKeys", "reads"]) assert.equal(group[hidden], undefined);

    for (const account of [B, C, D]) assert.equal((await request(`/api/messages?channel=${group.id}`, null, account)).status, account === D ? 403 : 200);
    assert.equal((await request(`/api/bootstrap?channel=${group.id}`, null, D)).status, 403);
    assert.equal((await request("/api/messages", { channel: group.id, text: "Outsider" }, D)).status, 403);
    assert.equal((await request("/api/typing", { channel: group.id, typing: true }, D)).status, 403);
    assert.equal((await request("/api/reactions", { channel: group.id, messageId: "missing", emoji: "👀" }, D)).status, 403);
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, D)).status, 403);
    assert.equal((await request("/api/voice/join", { room: group.id, peerId: "outsider-group-voice" }, D)).status, 403);
    assert.equal((await request("/api/voice/join", { room: group.id, peerId: "owner-group-voice" }, A)).status, 403);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, name: "Nope" }, D)).status, 403);
    assert.equal((await request("/api/conversations/delete", { conversationId: group.id }, D)).status, 403);
    assert.equal((await request("/api/conversations/leave", { conversationId: group.id }, D)).status, 403);

    assert.equal((await request("/api/conversations/update", { conversationId: group.id, name: "Renamed by member" }, B)).status, 403);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, addMemberIds: [dPublicId] }, B)).status, 403);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, removeMemberIds: [cPublicId] }, B)).status, 403);
    assert.equal((await request("/api/conversations/delete", { conversationId: group.id }, B)).status, 403);
    assert.equal((await request("/api/conversations/leave", { conversationId: group.id }, A)).status, 403, "the owner cannot leave");
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, name: "X" }, A)).status, 400);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, addMemberIds: [dPublicId] }, A)).status, 403);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, removeMemberIds: [aPublicId] }, A)).status, 400);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, addMemberIds: ["bad-account"] }, A)).status, 400);
    response = await request("/api/conversations/update", { conversationId: group.id, name: "Study Circle" }, A);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).conversation.name, "Study Circle");
    assert.equal(conversationOf(await socialOf(C), group.id).name, "Study Circle");

    response = await request("/api/messages", { channel: group.id, text: "Hi team" }, C);
    assert.equal(response.status, 201);
    const groupFirst = (await response.json()).message;
    response = await request("/api/messages", { channel: group.id, text: "Welcome Casey", replyTo: groupFirst.id }, A);
    assert.equal(response.status, 201);
    const groupSecond = (await response.json()).message;
    assert.equal(groupSecond.replyTo.id, groupFirst.id);
    assert.equal(conversationOf(await socialOf(B), group.id).unread, 2);
    assert.equal(conversationOf(await socialOf(A), group.id).unread, 0, "posting a message advances your own read marker");
    assert.equal((await request("/api/reactions", { channel: group.id, messageId: groupFirst.id, emoji: "🎉" }, B)).status, 200);
    assert.equal((await request("/api/typing", { channel: group.id, typing: true }, B)).status, 202);
    aUpdates = await updatesAfter(A);
    const groupTyping = aUpdates.events.find(event => event.type === "typing" && event.channel === group.id);
    assert.ok(groupTyping && groupTyping.id === bPublicId);
    assert.ok(!(await updatesAfter(D)).events.some(event => event.channel === group.id));
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, B)).status, 200);
    assert.equal(conversationOf(await socialOf(B), group.id).unread, 0);
    response = await request("/api/conversations/update", { conversationId: group.id, readReceipts: true }, B);
    assert.equal(response.status, 200);
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, B)).status, 200);
    response = await request("/api/conversations/update", { conversationId: group.id, readReceipts: true }, A);
    assert.equal(response.status, 200);
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, A)).status, 200);
    let cGroupMessages = await messagesOf(C, group.id);
    assert.ok(cGroupMessages.messages.find(message => message.id === groupFirst.id).readBy.includes(bPublicId));
    assert.ok(cGroupMessages.messages.find(message => message.id === groupFirst.id).readBy.includes(aPublicId));
    assert.ok(cGroupMessages.messages.find(message => message.id === groupSecond.id).readBy.includes(bPublicId));
    assert.ok(!cGroupMessages.messages.find(message => message.id === groupSecond.id).readBy.includes(aPublicId), "authors and viewers are excluded");
    assert.equal(cGroupMessages.messages.find(message => message.id === groupFirst.id).reactions["🎉"][0].name, B.name);

    response = await request("/api/conversations/update", { conversationId: group.id, removeMemberIds: [bPublicId] }, A);
    assert.equal(response.status, 200);
    payload = await response.json();
    assert.equal(payload.conversation.members.length, 2);
    assert.ok(!payload.conversation.readReceiptMembers.includes(bPublicId), "removed members lose read receipt sharing");
    assert.equal(conversationOf(await socialOf(B), group.id), undefined);
    assert.equal((await request(`/api/messages?channel=${group.id}`, null, B)).status, 403);
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, B)).status, 403);
    response = await request("/api/conversations/update", { conversationId: group.id, addMemberIds: [bPublicId] }, A);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).conversation.members.length, 3);
    assert.equal(conversationOf(await socialOf(B), group.id).readReceipts, false, "a re-added member starts with receipts off");
    response = await request("/api/messages", { channel: group.id, text: "Back again" }, B);
    assert.equal(response.status, 201);
    cGroupMessages = await messagesOf(C, group.id);
    assert.deepEqual(cGroupMessages.messages.map(message => message.text), ["Hi team", "Welcome Casey", "Back again"]);
    response = await request("/api/conversations/leave", { conversationId: group.id }, B);
    assert.equal(response.status, 200);
    assert.equal(conversationOf((await response.json()).social, group.id), undefined);
    assert.equal((await request(`/api/messages?channel=${group.id}`, null, B)).status, 403);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, readReceipts: true }, B)).status, 403);
    response = await request("/api/conversations/delete", { conversationId: group.id }, A);
    assert.equal(response.status, 200);
    assert.equal(conversationOf((await response.json()).social, group.id), undefined);
    assert.equal(conversationOf(await socialOf(C), group.id), undefined);
    assert.equal((await request(`/api/messages?channel=${group.id}`, null, C)).status, 403, "deleted group history is inaccessible");
    assert.equal((await request("/api/conversations/read", { conversationId: group.id }, C)).status, 404);
    assert.equal((await request("/api/conversations/update", { conversationId: group.id, name: "Ghost" }, A)).status, 404);
    assert.equal((await request("/api/conversations/delete", { conversationId: group.id }, A)).status, 404);

    // Persistence: friendships, blocks, conversations, messages, unread counts, and read receipts survive a fresh process.
    response = await request("/api/conversations/group", { name: "Persist Club", memberIds: [bPublicId, cPublicId] }, A);
    assert.equal(response.status, 201);
    const persistGroup = (await response.json()).conversation;
    response = await request("/api/messages", { channel: persistGroup.id, text: "Persist me" }, B);
    assert.equal(response.status, 201);
    const persistMessage = (await response.json()).message;
    assert.equal((await request("/api/conversations/update", { conversationId: persistGroup.id, readReceipts: true }, A)).status, 200);
    assert.equal((await request("/api/conversations/read", { conversationId: persistGroup.id }, A)).status, 200);
    response = await request("/api/messages", { channel: dm.id, text: "Unread across restart" }, A);
    assert.equal(response.status, 201);
    assert.equal((await request("/api/friends/block", { userId: dPublicId }, E)).status, 200);
    assert.equal((await request("/api/account/delete", { password: A.user.password || "isolated-social-password", confirmation: "DELETE" }, A)).status, 409, "accounts with social data cannot be deleted as unused");

    await backend.restart();

    assert.equal((await request("/api/conversations/read", { conversationId: dm.id }, B)).status, 200, "sessions survive a restart");
    aView = await socialOf(A);
    bView = await socialOf(B);
    assert.ok(aView.friends.some(friend => friend.name === B.name));
    assert.ok(conversationOf(aView, persistGroup.id) && conversationOf(bView, persistGroup.id));
    assert.ok(conversationOf(await socialOf(C), persistGroup.id));
    const eView = await socialOf(E);
    assert.ok(eView.blocked.some(person => person.id === dPublicId && person.name === D.name), "blocks persist");
    const persistedMessages = await messagesOf(C, persistGroup.id);
    assert.equal(persistedMessages.messages[0].id, persistMessage.id);
    assert.equal(persistedMessages.messages[0].text, "Persist me");
    assert.deepEqual(persistedMessages.messages[0].readBy, [aPublicId], "read receipts persist");
    const bDmMessages = await messagesOf(B, dm.id);
    assert.ok(bDmMessages.messages.some(message => message.text === "Unread across restart"));
    assert.equal(conversationOf(await socialOf(B), dm.id).unread, 0, "reading the conversation clears the unread badge");
    response = await request("/api/messages", { channel: persistGroup.id, text: "Still here after restart" }, A);
    assert.equal(response.status, 201);
    const afterRestart = await updatesAfter(B, 0);
    assert.ok(afterRestart.events.some(event => event.type === "message" && event.channel === persistGroup.id && event.message.text === "Still here after restart"), "messages still flow after restart");

    // A server snapshot from before a member joined never reaches the new member, and bootstrap carries a cursor.
    response = await request("/api/servers", { name: "Replay Secret" }, A);
    assert.equal(response.status, 201);
    const secret = await response.json();
    response = await request("/api/servers/join", { id: secret.server.id, inviteCode: secret.inviteCode }, D);
    assert.equal(response.status, 200);
    const secretSeq = (await updatesAfter(A)).nextSeq;
    const aReplay = await updatesAfter(A);
    const serverEvent = aReplay.events.find(event => event.type === "server" && event.server?.id === secret.server.id);
    assert.ok(serverEvent, "the owner still receives their server snapshot");
    const dReplay = await updatesAfter(D);
    assert.ok(!dReplay.events.some(event => event.seq === serverEvent.seq), "the pre-join server snapshot stays hidden after joining");
    assert.ok(dReplay.events.some(event => event.type === "server" && event.server?.id === secret.server.id && event.seq > serverEvent.seq), "the join snapshot still reaches the new member");
    const f = await register("Finley");
    const fBootstrap = await (await request("/api/bootstrap?channel=global", null, f)).json();
    assert.ok(Number.isInteger(fBootstrap.eventSeq) && fBootstrap.eventSeq >= secretSeq, "bootstrap gives a cursor past hidden events");
    const dJoinAgain = await request("/api/servers/join", { id: secret.server.id, inviteCode: secret.inviteCode }, D);
    assert.equal(dJoinAgain.status, 200);
    assert.ok(!(await updatesAfter(D)).events.some(event => event.seq === serverEvent.seq), "the old snapshot is never replayed to a member who joined later");
    assert.equal((await request("/api/voice/leave", { room: dm.id, peerId: "none" }, A)).status, 200, "leaving a conversation voice room stays harmless");

    // Payload hygiene: no emails, internal keys, recipient lists, or raw identity keys in social data and events.
    const cleanStrings = [
      JSON.stringify(await socialOf(A)),
      JSON.stringify(await messagesOf(B, dm.id)),
      JSON.stringify(await messagesOf(C, persistGroup.id)),
      JSON.stringify(await updatesAfter(A)),
      JSON.stringify(await updatesAfter(B))
    ];
    for (const text of cleanStrings) {
      for (const forbidden of ["@example.invalid", "\"user-", "authorKey", "memberKeys", "readReceiptKeys", "\"reads\"", "recipients", "blockedUsers"]) assert.equal(text.includes(forbidden), false, `payload hides ${forbidden}`);
    }
  } finally {
    await backend.cleanup();
  }
}

test("shared social rules enforce friend codes, group limits, and owner-only controls", testSharedRules);
test("hosted API supports friends, direct messages, private groups, read receipts, and persistence", async () => {
  await runSocialSuite(hostedBackend());
});
test("local server supports friends, direct messages, private groups, read receipts, and persistence", async () => {
  await runSocialSuite(await localBackend());
});
