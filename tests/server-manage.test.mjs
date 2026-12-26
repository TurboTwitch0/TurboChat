import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApiHandler } from "../netlify/functions/api.mjs";
import manage from "../lib/server-manage.cjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0] || "";

function hostedBackend() {
  const records = new Map();
  let store = {
    async get(key, options = {}) { const value = records.get(key); return value === undefined ? null : options.type === "json" ? JSON.parse(value) : value; },
    async set(key, value) { records.set(key, String(value)); },
    async setJSON(key, value) { records.set(key, JSON.stringify(value)); },
    async delete(key) { records.delete(key); },
    async list({ prefix }) { return { blobs: [...records.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; }
  };
  const handler = createApiHandler(() => store);
  const request = (url, body, cookie = "") => handler(new Request(`https://orbit.test${url}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", cookie },
    ...(body ? { body: JSON.stringify(body) } : {})
  }));
  return { kind: "hosted", request, records, store, handler };
}

async function localBackend() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-server-manage-"));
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
  const request = (url, body, cookie = "") => fetch(`http://127.0.0.1:${port}${url}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", cookie },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return {
    kind: "local", request, dataDir, start, stop,
    restart: async () => { await stop(); await start(); },
    readState: async () => JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8")),
    cleanup: async () => { await stop(); await rm(dataDir, { recursive: true, force: true }); }
  };
}

function testTemplates() {
  assert.deepEqual(Object.keys(manage.SERVER_TEMPLATES).sort(), ["communities", "friendships", "gaming", "music", "studying"]);
  for (const [id, template] of Object.entries(manage.SERVER_TEMPLATES)) {
    const built = manage.createServerFromTemplate(id, randomUUID);
    assert.ok(built, `${id} builds a server`);
    assert.equal(built.categories.length, template.categories.length);
    assert.equal(built.channels.length, template.channels.length);
    assert.ok(built.channels.some(channel => channel.type === "announcement"), `${id} has an announcement channel`);
    assert.ok(built.channels.some(channel => channel.type === "voice"), `${id} has a voice channel`);
    assert.ok(built.channels.some(channel => channel.type === "text"), `${id} has a text channel`);
    for (const channel of built.channels) {
      assert.ok(channel.categoryId && built.categories.some(category => category.id === channel.categoryId), `${id}/${channel.name} sits in a category`);
    }
  }
  assert.equal(manage.createServerFromTemplate("unknown", randomUUID), null);
}

async function runServerManagementSuite(backend, { hosted }) {
  const request = (url, body, account) => backend.request(url, body, typeof account === "string" ? account : account?.cookie || "");
  const register = async (name) => {
    const response = await backend.request("/api/register", { name, email: `${name.toLowerCase()}-${randomUUID()}@example.invalid`, password: "isolated-server-manage-password" });
    assert.equal(response.status, 201, `register ${name}`);
    return { cookie: cookieOf(response), user: (await response.json()).user, name };
  };
  const owner = await register("Owner"), member = await register("Member"), friend = await register("Friend"), outsider = await register("Outsider");

  // Five useful templates plus a custom fallback.
  const templates = [["gaming", "Guild Hall", "🎮"], ["studying", "Study Circle", "📚"], ["music", "Listening Room", "🎧"], ["friendships", "Good Company", "🌱"], ["communities", "Neighborhood", "🪐"]];
  let primary = null;
  for (const [template, name, emoji] of templates) {
    const response = await request("/api/servers", { name: `${name} ${template}`, template }, owner);
    assert.equal(response.status, 201, `${template} template server creates`);
    const payload = await response.json();
    assert.equal(payload.server.emoji, emoji);
    assert.ok(payload.server.welcome.length > 20);
    assert.ok(payload.server.categories.length >= 2);
    assert.ok(payload.server.channels.length >= 6);
    assert.ok(payload.server.channels.some(channel => channel.type === "announcement" && channel.readOnly === false));
    assert.ok(payload.server.channels.some(channel => channel.type === "voice"));
    assert.ok(payload.server.channels.some(channel => channel.type === "text"));
    assert.equal(payload.server.owned, true);
    for (const hidden of ["ownerId", "memberKeys", "memberProfiles", "inviteCode"]) assert.equal(payload.server[hidden], undefined, `template server hides ${hidden}`);
    if (template === "gaming") primary = payload;
  }
  assert.equal((await request("/api/servers", { name: "Invalid template server", template: "not-a-template" }, owner)).status, 400);
  const serverId = primary.server.id;

  // Membership and opaque member IDs.
  assert.equal((await request("/api/servers/join", { id: serverId, inviteCode: primary.inviteCode, guestName: "Member" }, member)).status, 200);
  assert.equal((await request("/api/servers/join", { id: serverId, inviteCode: primary.inviteCode, guestName: "Friend" }, friend)).status, 200);
  assert.equal((await request("/api/servers/join", { id: serverId, inviteCode: "wrong-code" }, outsider)).status, 404);
  const ownerBootstrap = await (await request("/api/bootstrap?channel=global", null, owner)).json();
  const primaryOwnerView = ownerBootstrap.servers.find(server => server.id === serverId);
  const memberId = primaryOwnerView.members.find(person => person.name === "Member").id;
  const friendId = primaryOwnerView.members.find(person => person.name === "Friend").id;
  assert.match(memberId, /^[a-f0-9]{24}$/);
  assert.notEqual(memberId, friendId);
  assert.equal(primaryOwnerView.members.find(person => person.you).owner, true);

  // Owner-only server settings and validation.
  const settings = {
    serverId, name: "Guild Hall HQ", description: "A home for squads and game nights.",
    emoji: "🪐", banner: "https://example.com/banner.png", welcome: "Welcome to the hall. Grab a seat and say hello.",
    discoverable: true, discoveryCategory: "gaming", tags: ["Squad", "clips", "squad"], membersCanInvite: false
  };
  let response = await request("/api/servers/settings", { ...settings, guestId: "spoofed-guest" }, owner);
  assert.equal(response.status, 200);
  let updatedServer = (await response.json()).server;
  assert.equal(updatedServer.name, "Guild Hall HQ");
  assert.equal(updatedServer.description, settings.description);
  assert.equal(updatedServer.emoji, "🪐");
  assert.equal(updatedServer.banner, settings.banner);
  assert.equal(updatedServer.welcome, settings.welcome);
  assert.equal(updatedServer.discoverable, true);
  assert.equal(updatedServer.discoveryCategory, "gaming");
  assert.deepEqual(updatedServer.tags, ["squad", "clips"]);
  assert.equal(updatedServer.membersCanInvite, false);
  assert.equal(updatedServer.owned, true);
  for (const hidden of ["ownerId", "memberKeys", "memberProfiles", "inviteCode"]) assert.equal(updatedServer[hidden], undefined);
  for (const account of [member, outsider]) assert.equal((await request("/api/servers/settings", { ...settings, name: "Hijacked" }, account)).status, 403);
  assert.equal((await request("/api/servers/settings", { serverId, banner: "javascript:alert(1)" }, owner)).status, 400);
  assert.equal((await request("/api/servers/settings", { serverId, name: "x" }, owner)).status, 400);
  assert.equal((await request("/api/servers/settings", { serverId, description: "x".repeat(201) }, owner)).status, 400);
  assert.equal((await request("/api/servers/settings", { serverId, welcome: "x".repeat(301) }, owner)).status, 400);
  assert.equal((await request("/api/servers/settings", { serverId, discoveryCategory: "bogus" }, owner)).status, 400);
  assert.equal((await request("/api/servers/settings", { serverId, tags: ["a", "b", "c", "d", "e", "f"] }, owner)).status, 400);
  const unchanged = (await (await request("/api/bootstrap?channel=global", null, owner)).json()).servers.find(server => server.id === serverId);
  assert.equal(unchanged.name, "Guild Hall HQ");
  assert.equal(unchanged.banner, settings.banner);

  // Categories: rename, add, duplicate rejection, and uncategorizing removed categories.
  const lobby = updatedServer.categories.find(category => category.name === "Lobby");
  const squads = updatedServer.categories.find(category => category.name === "Squads");
  const voiceCategory = updatedServer.categories.find(category => category.name === "Voice");
  assert.ok(lobby && squads && voiceCategory);
  const generalBefore = updatedServer.channels.find(channel => channel.name === "general-chat");
  const lfgBefore = updatedServer.channels.find(channel => channel.name === "looking-for-group");
  assert.equal(generalBefore.categoryId, lobby.id);
  response = await request("/api/servers/categories", { serverId, categories: [{ id: lobby.id, name: "Main Hall" }, { id: squads.id, name: "Squads" }, { id: voiceCategory.id, name: "Rooms" }, { id: "", name: "Staff" }] }, owner);
  assert.equal(response.status, 200);
  updatedServer = (await response.json()).server;
  assert.equal(updatedServer.categories.length, 4);
  assert.equal(updatedServer.categories.find(category => category.name === "Main Hall").id, lobby.id);
  const staffCategory = updatedServer.categories.find(category => category.name === "Staff");
  assert.match(staffCategory.id, /^cat-/);
  assert.equal(updatedServer.channels.find(channel => channel.id === generalBefore.id).categoryId, lobby.id);
  assert.equal(updatedServer.channels.find(channel => channel.id === lfgBefore.id).categoryId, squads.id);
  assert.equal((await request("/api/servers/categories", { serverId, categories: [{ id: lobby.id, name: "Main Hall" }] }, member)).status, 403);
  assert.equal((await request("/api/servers/categories", { serverId, categories: [{ id: lobby.id, name: "Same" }, { id: "", name: "same" }] }, owner)).status, 400);
  response = await request("/api/servers/categories", { serverId, categories: [{ id: lobby.id, name: "Main Hall" }, { id: voiceCategory.id, name: "Rooms" }, { id: staffCategory.id, name: "Staff" }] }, owner);
  assert.equal(response.status, 200);
  updatedServer = (await response.json()).server;
  assert.equal(updatedServer.categories.length, 3);
  const lfgUncategorized = updatedServer.channels.find(channel => channel.id === lfgBefore.id);
  assert.equal(lfgUncategorized.categoryId, "");
  assert.equal(updatedServer.channels.find(channel => channel.id === generalBefore.id).categoryId, lobby.id);

  // Announcement channels: only the owner posts, but members can read and react.
  const announcements = updatedServer.channels.find(channel => channel.type === "announcement");
  assert.ok(announcements);
  assert.equal((await request("/api/messages", { channel: announcements.id, text: "Member announcement" }, member)).status, 403);
  assert.equal((await request("/api/typing", { channel: announcements.id, typing: true }, member)).status, 403);
  response = await request("/api/messages", { channel: announcements.id, text: "Owner announcement" }, owner);
  assert.equal(response.status, 201);
  const announcementMessage = (await response.json()).message;
  assert.equal((await request("/api/typing", { channel: announcements.id, typing: true }, owner)).status, 202);
  assert.equal((await request("/api/reactions", { channel: announcements.id, messageId: announcementMessage.id, emoji: "💜" }, member)).status, 200);
  response = await request("/api/servers/channels", { serverId, name: "updates", type: "announcement", topic: "Release news", categoryId: staffCategory.id }, owner);
  assert.equal(response.status, 201);
  const updatesChannel = (await response.json()).channel;
  assert.equal(updatesChannel.type, "announcement");
  assert.equal(updatesChannel.readOnly, false);
  assert.equal(updatesChannel.categoryId, staffCategory.id);
  assert.equal((await request("/api/servers/channels", { serverId, name: "member-news", type: "announcement" }, member)).status, 403);
  assert.equal((await request("/api/servers/channels", { serverId, name: "general-chat", type: "text" }, owner)).status, 409);

  // Private channels: visible and readable only to the owner and chosen members.
  response = await request("/api/servers/channels", { serverId, name: "secret-room", type: "text", topic: "Members only", categoryId: lobby.id, private: true, memberIds: [memberId] }, owner);
  assert.equal(response.status, 201);
  const privatePayload = await response.json();
  const privateChannel = privatePayload.channel;
  assert.equal(privateChannel.private, true);
  assert.deepEqual(privateChannel.memberIds, [memberId]);
  assert.equal(privateChannel.readOnly, undefined);
  assert.equal((await request("/api/servers/channels", { serverId, name: "bad-private", private: true, memberIds: ["not-a-member"] }, owner)).status, 400);

  const memberBootstrap = await (await request("/api/bootstrap?channel=global", null, member)).json();
  const memberView = memberBootstrap.servers.find(server => server.id === serverId);
  assert.equal(memberView.owned, false);
  assert.ok(memberView.channels.some(channel => channel.id === privateChannel.id));
  assert.equal(memberView.channels.find(channel => channel.type === "announcement").readOnly, true);
  assert.equal(memberView.channels.find(channel => channel.id === updatesChannel.id).readOnly, true);
  const friendBootstrap = await (await request("/api/bootstrap?channel=global", null, friend)).json();
  const friendView = friendBootstrap.servers.find(server => server.id === serverId);
  assert.equal(friendView.channels.some(channel => channel.id === privateChannel.id), false);
  assert.equal(JSON.stringify(friendView).includes(privateChannel.id), false);

  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, owner)).status, 200);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, member)).status, 200);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, friend)).status, 403);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, outsider)).status, 403);
  assert.equal((await request(`/api/bootstrap?channel=${privateChannel.id}`, null, friend)).status, 403);
  assert.equal((await request("/api/messages", { channel: privateChannel.id, text: "Secret hello" }, member)).status, 201);
  assert.equal((await request("/api/messages", { channel: privateChannel.id, text: "Not allowed" }, friend)).status, 403);
  assert.equal((await request("/api/typing", { channel: privateChannel.id, typing: true }, friend)).status, 403);
  assert.equal((await request("/api/voice/join", { room: privateChannel.id, channel: privateChannel.id, peerId: "friend-voice" }, friend)).status, 403);
  assert.equal((await request("/api/voice/join", { room: privateChannel.id, channel: privateChannel.id, peerId: "member-voice" }, member)).status, 200);
  assert.equal((await request("/api/voice/leave", { room: privateChannel.id, peerId: "member-voice" }, member)).status, 200);
  assert.equal((await request("/api/reactions", { channel: privateChannel.id, messageId: "missing", emoji: "💜" }, friend)).status, 403);

  // Change access: move the channel to Friend, then make it public, then owner-only.
  response = await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, memberIds: [friendId], private: true }, owner);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).channel.memberIds, [friendId]);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, member)).status, 403);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, friend)).status, 200);
  const friendHistory = await (await request(`/api/messages?channel=${privateChannel.id}`, null, friend)).json();
  assert.ok(friendHistory.messages.some(message => message.text === "Secret hello"));
  const memberAfterChange = await (await request("/api/bootstrap?channel=global", null, member)).json();
  assert.equal(memberAfterChange.servers.find(server => server.id === serverId).channels.some(channel => channel.id === privateChannel.id), false);
  assert.equal((await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, topic: "Hijack" }, member)).status, 403);
  assert.equal((await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, type: "video" }, owner)).status, 400);
  assert.equal((await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, memberIds: ["bad-id"] }, owner)).status, 400);
  assert.equal((await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, name: "updates" }, owner)).status, 409);
  assert.equal((await request("/api/servers/channels/update", { serverId, channelId: "channel-missing", name: "nope" }, owner)).status, 404);

  response = await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, private: false, memberIds: [memberId] }, owner);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).channel.private, false);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, friend)).status, 200);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, outsider)).status, 403);
  response = await request("/api/servers/channels/update", { serverId, channelId: privateChannel.id, private: true, memberIds: [] }, owner);
  assert.equal(response.status, 200);
  const lockedChannel = (await response.json()).channel;
  assert.deepEqual(lockedChannel.memberIds, []);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, friend)).status, 403);
  assert.equal((await request(`/api/messages?channel=${privateChannel.id}`, null, owner)).status, 200);

  // Reorder and regroup channels (owner only).
  let currentServer = (await (await request("/api/bootstrap?channel=global", null, owner)).json()).servers.find(server => server.id === serverId);
  const entries = [...currentServer.channels].reverse().map(channel => ({ id: channel.id, categoryId: channel.id === privateChannel.id ? staffCategory.id : channel.categoryId }));
  response = await request("/api/servers/channels/reorder", { serverId, channels: entries }, owner);
  assert.equal(response.status, 200);
  const orderedServer = (await response.json()).server;
  assert.deepEqual(orderedServer.channels.map(channel => channel.id), entries.map(entry => entry.id));
  assert.equal(orderedServer.channels.find(channel => channel.id === privateChannel.id).categoryId, staffCategory.id);
  assert.equal((await request("/api/servers/channels/reorder", { serverId, channels: entries }, member)).status, 403);
  assert.equal((await request("/api/servers/channels/reorder", { serverId, channels: entries.slice(1) }, owner)).status, 400);
  assert.equal((await request("/api/servers/channels/reorder", { serverId, channels: entries.map((entry, index) => index === 0 ? { ...entry, categoryId: "cat-missing" } : entry) }, owner)).status, 400);
  assert.equal((await request("/api/servers/channels/reorder", { serverId, channels: [...entries, entries[0]] }, owner)).status, 400);

  // Delete a channel and its messages/voice access.
  response = await request("/api/servers/channels", { serverId, name: "temp-room", type: "text" }, owner);
  assert.equal(response.status, 201);
  const tempChannel = (await response.json()).channel;
  assert.equal((await request("/api/messages", { channel: tempChannel.id, text: "Temporary text" }, owner)).status, 201);
  assert.equal((await request("/api/voice/join", { room: tempChannel.id, channel: tempChannel.id, peerId: "owner-temp-voice" }, owner)).status, 200);
  assert.equal((await request("/api/servers/channels/delete", { serverId, channelId: tempChannel.id }, member)).status, 403);
  response = await request("/api/servers/channels/delete", { serverId, channelId: tempChannel.id }, owner);
  assert.equal(response.status, 200);
  const deleted = await response.json();
  assert.equal(deleted.channelId, tempChannel.id);
  assert.equal(deleted.server.channels.some(channel => channel.id === tempChannel.id), false);
  assert.equal((await request(`/api/messages?channel=${tempChannel.id}`, null, owner)).status, 403);
  assert.equal((await request("/api/voice/join", { room: tempChannel.id, peerId: "owner-temp-voice-2" }, owner)).status, 403);
  assert.equal((await request("/api/servers/channels/delete", { serverId, channelId: tempChannel.id }, owner)).status, 404);
  assert.equal((await request("/api/servers/channels/delete", { serverId, channelId: "channel-missing" }, owner)).status, 404);
  if (hosted) {
    assert.equal([...backend.records.keys()].some(key => key.startsWith(`messages/${tempChannel.id}/`)), false, "hosted channel deletion removes retained message history");
  } else {
    const raw = await backend.readState();
    assert.equal(raw.messages[tempChannel.id], undefined, "local channel deletion removes stored messages");
  }

  // Invite policy and rotation.
  assert.equal((await request("/api/servers/invite", { id: serverId }, member)).status, 403);
  response = await request("/api/servers/invite", { id: serverId }, owner);
  assert.equal(response.status, 200);
  const ownerInvite = (await response.json()).inviteCode;
  assert.notEqual(ownerInvite, primary.inviteCode);
  assert.equal((await request("/api/servers/join", { id: serverId, inviteCode: primary.inviteCode, guestId: "old-invite-guest" })).status, 404);
  assert.equal((await request("/api/servers/settings", { serverId, membersCanInvite: true }, owner)).status, 200);
  response = await request("/api/servers/invite", { id: serverId }, member);
  assert.equal(response.status, 200);
  const memberInvite = (await response.json()).inviteCode;
  assert.notEqual(memberInvite, ownerInvite);
  response = await request("/api/servers/join", { id: serverId, inviteCode: memberInvite, guestId: "invite-guest", guestName: "Invited Guest" });
  assert.equal(response.status, 200);
  const invitedServer = (await response.json()).server;
  assert.equal(invitedServer.owned, false);
  assert.equal(invitedServer.members.find(person => person.you).name, "Invited Guest");
  assert.equal(invitedServer.channels.some(channel => channel.id === privateChannel.id), false);

  // Discovery: only discoverable servers, no private data, join gated, and disabling hides it.
  response = await request("/api/servers/discover?q=hall&category=gaming&guestId=guest-browser");
  assert.equal(response.status, 200);
  const directory = await response.json();
  assert.deepEqual([...directory.categories].sort(), [...manage.DISCOVERY_CATEGORIES].sort());
  assert.deepEqual(directory.templates.map(template => template.id).sort(), Object.keys(manage.SERVER_TEMPLATES).sort());
  const listing = directory.servers.find(server => server.id === serverId);
  assert.ok(listing);
  assert.equal(listing.joined, false);
  assert.equal(listing.owned, false);
  assert.ok(listing.memberCount >= 4);
  assert.equal(listing.discoveryCategory, "gaming");
  assert.ok(listing.tags.includes("squad"));
  for (const hidden of ["channels", "members", "ownerId", "memberKeys", "memberProfiles", "inviteCode"]) assert.equal(listing[hidden], undefined, `discovery hides ${hidden}`);
  assert.equal(directory.servers.some(server => server.id !== serverId), false, "only the discoverable server is listed");
  const memberListing = await (await request("/api/servers/discover?q=hall", null, member)).json();
  assert.equal(memberListing.servers.find(server => server.id === serverId).joined, true);
  const ownerListing = await (await request("/api/servers/discover?q=hall", null, owner)).json();
  assert.equal(ownerListing.servers.find(server => server.id === serverId).owned, true);
  assert.equal((await (await request("/api/servers/discover?q=zzz-no-match", null)).json()).servers.length, 0);
  assert.equal((await request("/api/servers/discover?category=invalid", null)).status, 400);

  response = await request("/api/servers", { name: "Hidden Club" }, member);
  assert.equal(response.status, 201);
  const hiddenServer = await response.json();
  assert.equal(hiddenServer.server.discoverable, false);
  assert.equal(hiddenServer.server.channels.length, 2);
  assert.equal(hiddenServer.server.channels[0].type, "text");
  assert.equal(hiddenServer.server.channels.some(channel => channel.type === "announcement"), false);
  const hiddenListing = await (await request("/api/servers/discover?q=Hidden", null)).json();
  assert.equal(hiddenListing.servers.some(server => server.id === hiddenServer.server.id), false);
  assert.equal((await request("/api/servers/discover/join", { id: hiddenServer.server.id, guestId: "hidden-guest" })).status, 403);

  response = await request("/api/servers/discover/join", { id: serverId, guestName: "Outsider" }, outsider);
  assert.equal(response.status, 200);
  const joinedByDiscovery = (await response.json()).server;
  assert.equal(joinedByDiscovery.owned, false);
  assert.equal(joinedByDiscovery.channels.some(channel => channel.id === privateChannel.id), false);
  assert.equal((await request("/api/servers/discover/join", { id: serverId }, outsider)).status, 200);
  const outsiderBootstrap = await (await request("/api/bootstrap?channel=global", null, outsider)).json();
  assert.ok(outsiderBootstrap.servers.some(server => server.id === serverId));
  assert.equal((await request("/api/servers/discover/join", { id: "server-missing", guestId: "discover-guest-2" })).status, 404);
  assert.equal((await request("/api/servers/settings", { serverId, discoverable: false }, owner)).status, 200);
  const hiddenAgain = await (await request("/api/servers/discover?q=hall", null)).json();
  assert.equal(hiddenAgain.servers.some(server => server.id === serverId), false);
  assert.equal((await request("/api/servers/discover/join", { id: serverId, guestId: "discover-guest-3" })).status, 403);
  const stillMember = await (await request("/api/bootstrap?channel=global", null, outsider)).json();
  assert.ok(stillMember.servers.some(server => server.id === serverId), "disabling discovery does not remove existing members");

  // Persisted settings survive a fresh handler (hosted) or server restart (local).
  response = await request("/api/servers/settings", { serverId, discoverable: true, welcome: "Persisted welcome for every member.", banner: "https://example.com/final-banner.png", membersCanInvite: false }, owner);
  assert.equal(response.status, 200);
  const finalServer = (await response.json()).server;
  assert.equal(finalServer.discoverable, true);
  assert.equal(finalServer.welcome, "Persisted welcome for every member.");
  assert.equal(finalServer.banner, "https://example.com/final-banner.png");
  assert.equal(finalServer.membersCanInvite, false);
  let persistedServer;
  if (hosted) {
    const freshHandler = createApiHandler(() => backend.store);
    const bootstrapResponse = await freshHandler(new Request("https://orbit.test/api/bootstrap?channel=global", { headers: { cookie: owner.cookie } }));
    assert.equal(bootstrapResponse.status, 200);
    persistedServer = (await bootstrapResponse.json()).servers.find(server => server.id === serverId);
    const discoveryResponse = await freshHandler(new Request("https://orbit.test/api/servers/discover?q=hall"));
    assert.ok((await discoveryResponse.json()).servers.some(server => server.id === serverId), "discovery settings persist");
  } else {
    await backend.restart();
    const bootstrapResponse = await backend.request("/api/bootstrap?channel=global", null, owner.cookie);
    assert.equal(bootstrapResponse.status, 200);
    persistedServer = (await bootstrapResponse.json()).servers.find(server => server.id === serverId);
    const raw = await backend.readState();
    const stored = raw.servers.find(server => server.id === serverId);
    assert.equal(stored.welcome, "Persisted welcome for every member.");
    assert.equal(stored.banner, "https://example.com/final-banner.png");
    assert.equal(stored.discoverable, true);
    assert.equal(stored.membersCanInvite, false);
    assert.equal(stored.categories.some(category => category.name === "Staff"), true);
    assert.equal(stored.channels.find(channel => channel.id === privateChannel.id).private, true);
    assert.deepEqual(stored.channels.find(channel => channel.id === privateChannel.id).memberKeys, []);
  }
  assert.ok(persistedServer, "server persists across a fresh instance");
  assert.equal(persistedServer.name, "Guild Hall HQ");
  assert.equal(persistedServer.welcome, "Persisted welcome for every member.");
  assert.equal(persistedServer.banner, "https://example.com/final-banner.png");
  assert.equal(persistedServer.discoverable, true);
  assert.equal(persistedServer.membersCanInvite, false);
  assert.equal(persistedServer.categories.some(category => category.name === "Staff"), true);
  assert.equal(persistedServer.channels.find(channel => channel.id === privateChannel.id).private, true);
  assert.deepEqual(persistedServer.channels.find(channel => channel.id === privateChannel.id).memberIds, []);
  assert.equal(persistedServer.channels.find(channel => channel.type === "announcement").readOnly, false);
  assert.equal([...persistedServer.channels].some(channel => channel.id === tempChannel.id), false);
}

test("shared server templates cover gaming, studying, music, friendships, and communities", () => {
  testTemplates();
});

test("hosted API enforces server management permissions across accounts and persists settings", async () => {
  const backend = hostedBackend();
  await runServerManagementSuite(backend, { hosted: true });
});

test("local server enforces server management permissions across accounts and persists across restart", async () => {
  const backend = await localBackend();
  await backend.start();
  try {
    await runServerManagementSuite(backend, { hosted: false });
  } finally {
    await backend.cleanup();
  }
});
