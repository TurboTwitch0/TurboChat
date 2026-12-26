import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import profile from "../lib/profile.cjs";
import { createApiHandler } from "../lib/hosted-api.mjs";
import { createRedisStore } from "../lib/redis-store.mjs";
import { createFakeUpstash } from "./fake-upstash.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0] || "";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
const GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const JPEG_B64 = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EB//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EB//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EB//2Q==";
const WEBP_B64 = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const dataUrl = (mime, b64) => `data:${mime};base64,${b64}`;
const pngOfSize = bytes => dataUrl("image/png", Buffer.concat([Buffer.from(PNG_B64, "base64"), Buffer.alloc(Math.max(0, bytes - 68))]).toString("base64"));
const pngImage = dataUrl("image/png", PNG_B64);

function memoryStore() {
  const records = new Map(), locks = new Map();
  const store = {
    records, locks,
    async get(key, options = {}) { const value = records.get(key); return value === undefined ? null : options.type === "json" ? JSON.parse(value) : String(value); },
    async set(key, value) { records.set(key, String(value)); return { modified: true }; },
    async setJSON(key, value) { records.set(key, JSON.stringify(value)); return { modified: true }; },
    async delete(key) { records.delete(key); },
    async list({ prefix = "" } = {}) { return { blobs: [...records.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; },
    async setIfAbsent(key, value) { if (records.has(key)) return false; records.set(key, String(value)); return true; },
    async deleteIfValue(key, value) { if (records.get(key) !== String(value)) return false; records.delete(key); return true; },
    async acquireLock(name, ttlMs = 10000) {
      const now = Date.now(), existing = locks.get(name);
      if (existing && existing.expiresAt > now) return null;
      const lock = { key: `locks/${name}`, token: randomUUID(), expiresAt: now + Math.max(1000, Number(ttlMs) || 10000) };
      locks.set(name, lock); return { key: lock.key, token: lock.token };
    },
    async releaseLock(lock) {
      for (const [name, existing] of locks) if (existing.token === lock?.token) { locks.delete(name); return true; }
      return false;
    }
  };
  return store;
}

function hostedBackend() {
  const store = memoryStore();
  let handler = createApiHandler(() => store);
  const request = async (url, body, cookie = "", headers = {}) => {
    const hasBody = body !== undefined && body !== null;
    return handler(new Request(`https://orbit.test${url}`, {
      method: hasBody ? "POST" : "GET",
      headers: { "content-type": "application/json", cookie, "x-real-ip": "203.0.113.80", ...headers },
      ...(hasBody ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
    }));
  };
  return { kind: "hosted", request, store, handler: () => handler, recreate: () => { handler = createApiHandler(() => store); } };
}

async function localBackend() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "turbochat-profile-"));
  const listener = createServer();
  listener.listen(0, "127.0.0.1"); await once(listener, "listening");
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  let child = null;
  const start = async () => {
    child = spawn(process.execPath, ["server.js"], { cwd: repo, env: { ...process.env, PORT: String(port), ORBIT_DATA_DIR: dataDir }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await Promise.race([once(child.stdout, "data"), once(child, "exit").then(([code]) => { throw new Error(`Server exited ${code}`); })]);
  };
  const stop = async () => { if (!child) return; const exited = once(child, "exit"); child.kill(); await exited; child = null; };
  const request = async (url, body, cookie = "", headers = {}) => {
    const hasBody = body !== undefined && body !== null;
    return fetch(`http://127.0.0.1:${port}${url}`, {
      method: hasBody ? "POST" : "GET",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
      ...(hasBody ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
    });
  };
  return {
    kind: "local", request, dataDir, start, stop,
    restart: async () => { await stop(); await start(); },
    readState: async () => JSON.parse(await readFile(path.join(dataDir, "orbit.json"), "utf8")),
    cleanup: async () => { await stop(); await rm(dataDir, { recursive: true, force: true }); }
  };
}

test("shared profile rules validate fields, badges, privacy, and usernames", () => {
  const user = { id: "u1", name: "!!! 日本語 !!!", email: "one@example.invalid" };
  profile.ensureProfile(user);
  assert.match(user.username, /^[a-z0-9_]{3,24}$/, "non-Latin and punctuation names get a valid username");
  assert.equal(user.createdAt || "", "", "legacy accounts never get an invented creation date");
  assert.match(profile.usernameFromName("Ægir Þór"), /^[a-z0-9_]{3,24}$/);
  assert.equal(profile.uniqueUsername([{ id: "a", username: "river" }, { id: "b", username: "river2" }], "river", "c"), "river3");

  const legacy = { id: "u2", name: "Legacy User", username: "legacy_user", badges: ["verified", "founder", "supporter"], createdAt: "2022-03-04T05:06:07.000Z" };
  profile.ensureProfile(legacy);
  assert.equal(legacy.createdAt, "2022-03-04T05:06:07.000Z", "legitimate account dates stay unchanged");
  assert.deepEqual(legacy.trustedBadges, [], "legacy self-assigned trusted badges are reviewed and removed");
  assert.deepEqual(legacy.reviewedTrustedBadges.sort(), ["founder", "verified"]);
  assert.deepEqual(legacy.cosmeticBadges, ["supporter"]);

  const earned = { id: "u3", name: "Earned Badge", username: "earned_badge", trustedBadges: ["moderator"], createdAt: "2021-01-01T00:00:00.000Z" };
  profile.ensureProfile(earned);
  assert.deepEqual(earned.trustedBadges, ["moderator"], "legitimate trusted badges stay");
  assert.equal(profile.setTrustedBadge(earned, "verified", true), true);
  assert.equal(profile.setTrustedBadge(earned, "moderator", false), true);
  assert.deepEqual(earned.trustedBadges, ["verified"]);

  const duplicate = [{ id: "a", name: "River", username: "River" }, { id: "b", name: "River", username: "river" }, { id: "c", name: "River", username: "" }];
  const changed = profile.reconcileUsernames(duplicate);
  assert.equal(changed, 3);
  const names = duplicate.map(item => profile.ensureProfile(item).username);
  assert.equal(new Set(names).size, 3, "case-insensitive duplicate usernames are repaired");
  for (const value of names) assert.match(value, /^[a-z0-9_]{3,24}$/);

  assert.equal(profile.applyProfileUpdate(user, { displayName: "A" }).status, 400);
  assert.equal(profile.applyProfileUpdate(user, { username: "bad name!" }).status, 400);
  assert.equal(profile.applyProfileUpdate(user, { accentColor: "red" }).status, 400);
  assert.equal(profile.applyProfileUpdate(user, { status: "sleepy" }).status, 400);
  assert.equal(profile.applyProfileUpdate(user, { badges: ["verified"] }).status, 403);
  assert.equal(profile.applyProfileUpdate(user, { trustedBadges: ["moderator"] }).status, 403);
  assert.equal(profile.applyProfileUpdate(user, { badges: "supporter" }).status, 400);
  assert.equal(profile.applyProfileUpdate(user, { badges: ["supporter", "night-owl"] }), null);
  assert.deepEqual(user.cosmeticBadges, ["supporter", "night-owl"]);
  assert.equal(profile.applyProfileUpdate(user, { privacy: { profileVisibility: "friends", showAccountAge: false, showOnlineStatus: false, showMutualServers: false } }), null);
  assert.equal(user.privacy.profileVisibility, "friends");
  assert.equal(user.privacy.showAccountAge, false);
  assert.equal(profile.applyProfileUpdate(user, { privacy: { profileVisibility: "everyone" } }), null);
  assert.equal(user.privacy.profileVisibility, "friends", "invalid visibility values are ignored");

  const project = (context) => profile.privacyProjection(user, context);
  assert.equal(project({ isSelf: true }).allowed, true);
  assert.equal(project({ isSelf: true }).accountAgeHidden, false);
  assert.equal(project({ isFriend: false }).allowed, false, "friends-only profiles reject strangers");
  assert.equal(project({ isFriend: true, blocked: true }).allowed, false, "blocked users cannot view the profile");
  const friendView = project({ isFriend: true, online: true });
  assert.equal(friendView.allowed, true);
  assert.equal(friendView.online, false, "hidden online status is forced offline");
  assert.equal(friendView.onlineHidden, true);
  assert.equal(friendView.mutualServersHidden, true);
  assert.equal(friendView.createdAt, "", "hidden creation dates are removed from projections");

  assert.equal(profile.parseImageInput(pngImage, { kind: "avatar" }).contentType, "image/png");
  assert.equal(profile.parseImageInput(dataUrl("image/gif", GIF_B64), { kind: "avatar" }).contentType, "image/gif");
  assert.equal(profile.parseImageInput(dataUrl("image/jpeg", JPEG_B64), { kind: "avatar" }).contentType, "image/jpeg");
  assert.equal(profile.parseImageInput(dataUrl("image/webp", WEBP_B64), { kind: "banner" }).contentType, "image/webp");
  assert.equal(profile.parseImageInput(dataUrl("image/png", Buffer.from("not an image").toString("base64")), { kind: "avatar" }).status, 400);
  assert.equal(profile.parseImageInput(pngOfSize(400 * 1024), { kind: "avatar" }).status, 413);
  assert.equal(profile.parseImageInput(pngOfSize(620 * 1024), { kind: "banner" }).status, 413);
  assert.equal(profile.parseImageInput(pngOfSize(500 * 1024), { kind: "banner" }).error, undefined, "banners allow more than 64 KB");
  assert.equal(profile.validExternalImageUrl("javascript:alert(1)"), false);
  assert.equal(profile.validExternalImageUrl("https://example.com/picture.png"), true);
});

async function runProfileSuite(backend, { hosted }) {
  const request = (url, body, account, guestId = "") => backend.request(`${url}${guestId ? `${url.includes("?") ? "&" : "?"}guestId=${encodeURIComponent(guestId)}` : ""}`, body, typeof account === "string" ? account : account?.cookie || "");
  const send = async (url, body, account, guestId = "") => {
    const response = await request(url, body, account, guestId);
    const text = await response.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON response */ }
    return { status: response.status, headers: response.headers, data, text };
  };
  const register = async (name) => {
    const email = `profile-${randomUUID()}@example.invalid`;
    const result = await send("/api/register", { name, email, password: "isolated-profile-password", guestId: `guest-${randomUUID()}` });
    assert.equal(result.status, 201, `register ${name}: ${result.text}`);
    return { cookie: cookieOf({ headers: result.headers }), user: result.data.user, name, email };
  };
  const selfProfile = async account => {
    const result = await send("/api/profile", null, account);
    assert.equal(result.status, 200, `self profile: ${result.text}`);
    return result.data;
  };

  const owner = await register("Alice Owner"), friend = await register("Briar Friend"), stranger = await register("Casey Stranger"), disposable = await register("Disposable Account");
  const duplicateName = await register("Alice Owner"), nonLatin = await register("日本語 !!!");
  assert.notEqual(owner.user.username, duplicateName.user.username, "duplicate display names get unique usernames");
  assert.match(duplicateName.user.username, /^[a-z0-9_]{3,24}$/);
  assert.match(nonLatin.user.username, /^[a-z0-9_]{3,24}$/, "non-Latin names get a valid generated username");
  assert.ok(owner.user.createdAt, "new accounts store a real creation date");

  const ownerSelf = await selfProfile(owner), ownerPublicId = ownerSelf.profile.id;
  const friendSelf = await selfProfile(friend), friendPublicId = friendSelf.profile.id;
  const strangerSelf = await selfProfile(stranger), strangerPublicId = strangerSelf.profile.id;
  assert.match(ownerPublicId, /^[a-f0-9]{24}$/, "public profile IDs are opaque");
  assert.notEqual(ownerPublicId, owner.user.id);
  assert.equal(ownerSelf.profile.createdAt, owner.user.createdAt);
  assert.equal((await selfProfile(owner)).profile.createdAt, owner.user.createdAt, "creation dates do not change between requests");

  // Validation errors keep the profile unchanged.
  assert.equal((await send("/api/profile", { displayName: "A" }, owner)).status, 400);
  assert.equal((await send("/api/profile", { username: "bad name!" }, owner)).status, 400);
  const conflict = await send("/api/profile", { username: friend.user.username.toUpperCase() }, owner);
  assert.equal(conflict.status, 409, "case-insensitive username conflicts are rejected");

  const fullUpdate = await send("/api/profile", {
    displayName: "Alice Owner", username: "alice_owner", emoji: "🌙", bio: "Hello from Alice.\nLine two.", pronouns: "she/her",
    customStatus: "Building things", status: "idle", accentColor: "#12ab34", badges: ["supporter", "night-owl"]
  }, owner);
  assert.equal(fullUpdate.status, 200, fullUpdate.text);
  assert.equal(fullUpdate.data.user.displayName, "Alice Owner");
  assert.equal(fullUpdate.data.user.username, "alice_owner");
  assert.equal(fullUpdate.data.user.bio, "Hello from Alice.\nLine two.");
  assert.equal(fullUpdate.data.user.pronouns, "she/her");
  assert.equal(fullUpdate.data.user.customStatus, "Building things");
  assert.equal(fullUpdate.data.user.status, "idle");
  assert.equal(fullUpdate.data.user.accentColor, "#12ab34");
  assert.deepEqual(fullUpdate.data.user.cosmeticBadges, ["supporter", "night-owl"]);
  assert.deepEqual(fullUpdate.data.user.trustedBadges, []);
  assert.equal(fullUpdate.data.user.createdAt, owner.user.createdAt);

  // Direct requests for trusted badges fail even when mixed with cosmetic badges.
  const forged = await send("/api/profile", { badges: ["supporter", "verified"] }, owner);
  assert.equal(forged.status, 403, "self-assigned trusted badges are rejected");
  const forgedTrusted = await send("/api/profile", { trustedBadges: ["administrator"] }, owner);
  assert.equal(forgedTrusted.status, 403);
  assert.deepEqual((await selfProfile(owner)).profile.badges, ["supporter", "night-owl"], "rejected badge requests change nothing");

  // Avatar and banner validation, dedicated limits, and formats.
  const avatarPng = await send("/api/profile", { avatarUrl: pngImage }, owner);
  assert.equal(avatarPng.status, 200, avatarPng.text);
  const avatarPngUrl = avatarPng.data.user.avatarUrl;
  assert.match(avatarPngUrl, /^\/api\/profile-image\/[a-f0-9]{32}$/);
  assert.equal((await send("/api/profile", { avatarUrl: dataUrl("image/png", Buffer.from("not an image").toString("base64")) }, owner)).status, 400, "invalid image bytes are rejected");
  assert.equal((await send("/api/profile", { avatarUrl: pngOfSize(400 * 1024) }, owner)).status, 413, "avatars over 384 KB are rejected");
  const avatarGif = await send("/api/profile", { avatarUrl: dataUrl("image/gif", GIF_B64) }, owner);
  assert.equal(avatarGif.status, 200, avatarGif.text);
  const avatarGifUrl = avatarGif.data.user.avatarUrl;
  assert.notEqual(avatarGifUrl, avatarPngUrl);
  assert.equal((await request(avatarPngUrl, null, owner)).status, 404, "old avatar files are deleted when replaced");
  const avatarJpeg = await send("/api/profile", { avatarUrl: dataUrl("image/jpeg", JPEG_B64) }, owner);
  assert.equal(avatarJpeg.status, 200, avatarJpeg.text);
  const avatarUrl = avatarJpeg.data.user.avatarUrl;
  assert.equal((await request(avatarGifUrl, null, owner)).status, 404, "old GIF avatar is cleaned up");
  const avatarResponse = await request(avatarUrl, null, stranger);
  assert.equal(avatarResponse.status, 200);
  assert.equal(avatarResponse.headers.get("content-type"), "image/jpeg");
  assert.equal(avatarResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(avatarResponse.headers.get("cache-control"), "no-store", "avatars are never cached");
  assert.ok((await avatarResponse.arrayBuffer()).byteLength > 10);

  const largeBanner = pngOfSize(480 * 1024);
  const bannerPng = await send("/api/profile", { bannerUrl: largeBanner }, owner);
  assert.equal(bannerPng.status, 200, `large profile body is accepted: ${bannerPng.text.slice(0, 120)}`);
  const bannerPngUrl = bannerPng.data.user.bannerUrl;
  assert.match(bannerPngUrl, /^\/api\/profile-image\/[a-f0-9]{32}$/);
  const bannerWebp = await send("/api/profile", { bannerUrl: dataUrl("image/webp", WEBP_B64) }, owner);
  assert.equal(bannerWebp.status, 200, bannerWebp.text);
  const bannerWebpUrl = bannerWebp.data.user.bannerUrl;
  assert.equal((await request(bannerPngUrl, null, owner)).status, 404, "old banner files are deleted when replaced");
  assert.equal((await send("/api/profile", { bannerUrl: dataUrl("image/png", Buffer.from("not an image").toString("base64")) }, owner)).status, 400);
  assert.equal((await send("/api/profile", { bannerUrl: pngOfSize(620 * 1024) }, owner)).status, 413, "banners over 600 KB are rejected");
  const bannerFinal = await send("/api/profile", { bannerUrl: largeBanner }, owner);
  assert.equal(bannerFinal.status, 200, bannerFinal.text);
  const bannerUrl = bannerFinal.data.user.bannerUrl;
  assert.equal((await request(bannerWebpUrl, null, owner)).status, 404, "old WebP banner is cleaned up");
  const bannerResponse = await request(bannerUrl, null, owner);
  assert.equal(bannerResponse.status, 200);
  assert.equal(bannerResponse.headers.get("content-type"), "image/png");
  assert.equal(bannerResponse.headers.get("cache-control"), "no-store", "banners are never cached");

  // Ordinary chat requests keep the 64 KB body limit.
  const bigChat = await send("/api/typing", { guestId: "profile-guest", channel: "global", typing: true, pad: "x".repeat(70000) }, owner);
  assert.equal(bigChat.status, 413, "ordinary endpoints still reject bodies over 64 KB");
  const multiByte = await send("/api/typing", { channel: "global", typing: true, pad: "🌕".repeat(17000) }, owner);
  assert.equal(multiByte.status, 413, "the 64 KB limit is in UTF-8 bytes, including multi-byte characters");
  const bigProfile = await send("/api/profile", { bio: "This should not be saved", pad: "界".repeat(534000) }, owner);
  assert.equal(bigProfile.status, 413, "profile saves also measure the encoded byte length");

  // Shared server used to check mutual-server privacy.
  const createdServer = await send("/api/servers", { name: "Profile Test Space", template: "friendships" }, owner);
  assert.equal(createdServer.status, 201, createdServer.text);
  const serverId = createdServer.data.server.id, inviteCode = createdServer.data.inviteCode;
  assert.equal((await send("/api/servers/join", { id: serverId, inviteCode, guestName: friend.name }, friend)).status, 200);
  assert.equal((await send("/api/servers/join", { id: serverId, inviteCode, guestName: stranger.name }, stranger)).status, 200);

  const socialOf = async account => { const result = await send("/api/social", null, account); assert.equal(result.status, 200, result.text); return result.data; };
  const memberIds = async account => { const result = await send("/api/updates?after=999999", null, account); assert.equal(result.status, 200, result.text); return (result.data.members || []).map(member => member.id); };

  // Friends-only profile with every extra privacy control turned off.
  const hiddenPrivacy = { profileVisibility: "friends", showOnlineStatus: false, showMutualServers: false, showAccountAge: false, allowFriendRequests: false };
  assert.equal((await send("/api/profile", { privacy: hiddenPrivacy }, owner)).status, 200);
  assert.equal((await request("/api/profile?userId=" + ownerPublicId, null, stranger)).status, 403, "friends-only profiles reject strangers");
  assert.equal((await request("/api/profile?userId=" + ownerPublicId, null, friend)).status, 403, "friends-only profiles reject people who are not friends yet");
  const hiddenSelf = await selfProfile(owner);
  assert.equal(hiddenSelf.profile.createdAt, owner.user.createdAt);
  assert.equal(hiddenSelf.profile.accountAgeHidden, false, "people always see their own account date");
  const presenceA = await send("/api/presence", {}, owner);
  assert.equal(presenceA.status, 200, presenceA.text);
  assert.equal((await memberIds(stranger)).includes(ownerPublicId), false, "hidden online status removes the member from presence lists");

  const deniedBySetting = await send("/api/friends/request", { userId: ownerPublicId }, friend);
  assert.equal(deniedBySetting.status, 403, "allowFriendRequests=false is enforced");
  assert.match(deniedBySetting.text, /not accepting friend requests/i);
  assert.equal((await send("/api/friends/request", { userId: ownerPublicId }, stranger)).status, 403);
  assert.equal((await send("/api/friends/request", { userId: ownerPublicId }, owner)).status, 400, "self-friending is rejected");

  // Enable requests, then use the opaque profile ID from another account.
  assert.equal((await send("/api/profile", { privacy: { allowFriendRequests: true } }, owner)).status, 200);
  const requestByB = await send("/api/friends/request", { userId: ownerPublicId }, friend);
  assert.equal(requestByB.status, 201, requestByB.text);
  assert.equal((await send("/api/friends/request", { userId: ownerPublicId }, friend)).status, 409, "duplicate friend requests are rejected");
  const ownerIncoming = (await socialOf(owner)).incomingRequests.find(item => item.from.id === friendPublicId);
  assert.ok(ownerIncoming?.id, "the receiver sees the incoming request");
  assert.equal((await send("/api/friends/accept", { requestId: ownerIncoming.id }, stranger)).status, 403, "only the receiver can accept");
  const accepted = await send("/api/friends/accept", { requestId: ownerIncoming.id }, owner);
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal((await socialOf(friend)).friends.some(item => item.id === ownerPublicId), true, "friendship appears immediately");
  assert.equal((await send("/api/friends/request", { userId: ownerPublicId }, friend)).status, 409, "friends cannot send another request");

  const friendView = await send("/api/profile?userId=" + ownerPublicId, null, friend);
  assert.equal(friendView.status, 200, friendView.text);
  assert.equal(friendView.data.friendship, "friends");
  assert.equal(friendView.data.profile.bio, "Hello from Alice.\nLine two.");
  assert.equal(friendView.data.profile.pronouns, "she/her");
  assert.equal(friendView.data.profile.customStatus, "Building things");
  assert.equal(friendView.data.profile.accentColor, "#12ab34");
  assert.equal(friendView.data.profile.onlineHidden, true, "hidden online status is reported as hidden");
  assert.equal(friendView.data.online, false, "hidden online status never leaks as online");
  assert.equal(friendView.data.mutualServersHidden, true);
  assert.deepEqual(friendView.data.mutualServers, [], "hidden mutual servers stay out of responses");
  assert.equal(friendView.data.profile.accountAgeHidden, true);
  assert.equal(friendView.data.profile.createdAt, "", "hidden creation dates stay out of responses");
  assert.equal(friendView.text.includes(owner.user.createdAt), false, "raw hidden dates never appear in the response");
  assert.equal((await memberIds(friend)).includes(ownerPublicId), false, "friends also cannot see hidden online status in member lists");
  assert.equal((await request("/api/profile?userId=" + ownerPublicId, null, stranger)).status, 403);
  assert.equal((await request(bannerUrl, null, stranger)).status, 403, "private banners reject strangers");
  assert.equal((await request(bannerUrl, null, friend)).status, 200, "friends can load the banner");
  assert.equal((await request(avatarUrl, null, friend)).status, 200);

  // Public profile with all extra details hidden.
  const publicHidden = { profileVisibility: "public", showOnlineStatus: false, showMutualServers: false, showAccountAge: false, allowFriendRequests: true };
  assert.equal((await send("/api/profile", { privacy: publicHidden }, owner)).status, 200);
  const publicStranger = await send("/api/profile?userId=" + ownerPublicId, null, stranger);
  assert.equal(publicStranger.status, 200, publicStranger.text);
  assert.equal(publicStranger.data.profile.accountAgeHidden, true);
  assert.equal(publicStranger.data.profile.createdAt, "");
  assert.equal(publicStranger.data.profile.mutualServersHidden, true);
  assert.deepEqual(publicStranger.data.mutualServers, []);
  assert.equal(publicStranger.data.profile.onlineHidden, true);
  assert.equal(publicStranger.data.online, false);
  assert.equal((await memberIds(stranger)).includes(ownerPublicId), false);
  assert.equal(publicStranger.text.includes(owner.user.createdAt), false);
  assert.equal(publicStranger.text.includes("Profile Test Space"), false, "hidden mutual server names stay out of responses");
  assert.equal((await send("/api/profile?userId=" + ownerPublicId, null, stranger)).data.profile.createdAt, "", "hidden account dates stay hidden across requests");

  // Public profile with every detail visible.
  const publicOpen = { profileVisibility: "public", showOnlineStatus: true, showMutualServers: true, showAccountAge: true, allowFriendRequests: true };
  assert.equal((await send("/api/profile", { privacy: publicOpen }, owner)).status, 200);
  const visible = await send("/api/profile?userId=" + ownerPublicId, null, stranger);
  assert.equal(visible.status, 200, visible.text);
  assert.equal(visible.data.profile.createdAt, owner.user.createdAt, "visible account dates stay stable");
  assert.equal(visible.data.profile.accountAgeHidden, false);
  assert.equal(visible.data.profile.onlineHidden, false);
  assert.equal(visible.data.online, true, "visible online status is reported");
  assert.equal(visible.data.profile.mutualServersHidden, false);
  assert.equal(visible.data.mutualServers.some(server => server.name === "Profile Test Space"), true, "visible mutual servers are listed");
  assert.equal(visible.data.mutualServersHidden, false);
  assert.equal((await memberIds(stranger)).includes(ownerPublicId), true, "visible online status appears in presence lists");
  const memberEntry = (await send("/api/updates?after=999999", null, stranger)).data.members.find(member => member.id === ownerPublicId);
  assert.equal(memberEntry.avatarUrl, avatarUrl, "member lists carry the avatar URL");

  // Blocking removes all profile, banner, and messaging access. Unblocking restores it.
  const blocked = await send("/api/friends/block", { userId: ownerPublicId }, stranger);
  assert.equal(blocked.status, 200, blocked.text);
  assert.equal((await request("/api/profile?userId=" + ownerPublicId, null, stranger)).status, 403, "blocked users cannot view profiles");
  assert.equal((await request(bannerUrl, null, stranger)).status, 403, "blocked users cannot load banners");
  assert.equal((await send("/api/friends/request", { userId: ownerPublicId }, stranger)).status, 403);
  assert.ok((await send("/api/conversations/dm", { userId: ownerPublicId }, stranger)).status >= 400, "blocked users cannot start a direct message");
  assert.equal((await send("/api/profile?userId=" + ownerPublicId, null, friend)).status, 200, "blocks do not affect other friends");
  const unblocked = await send("/api/friends/unblock", { userId: ownerPublicId }, stranger);
  assert.equal(unblocked.status, 200, unblocked.text);
  assert.equal((await request("/api/profile?userId=" + ownerPublicId, null, stranger)).status, 200, "unblocking restores profile access");
  assert.equal((await request(bannerUrl, null, stranger)).status, 200, "unblocking restores banner access");
  assert.equal((await send("/api/conversations/dm", { userId: ownerPublicId }, stranger)).status, 403, "people who are not friends cannot start a direct message");

  // Cancel, decline, email, and friend-code request paths stay compatible.
  const requestByC = await send("/api/friends/request", { userId: ownerPublicId }, stranger);
  assert.equal(requestByC.status, 201, requestByC.text);
  const cancelId = (await socialOf(stranger)).outgoingRequests.find(item => item.to.id === ownerPublicId)?.id;
  assert.equal((await send("/api/friends/cancel", { requestId: cancelId }, stranger)).status, 200);
  assert.equal((await socialOf(owner)).incomingRequests.some(item => item.from.id === strangerPublicId), false, "cancelled requests disappear");
  const requestAgain = await send("/api/friends/request", { userId: ownerPublicId }, stranger);
  assert.equal(requestAgain.status, 201, requestAgain.text);
  const declineId = (await socialOf(owner)).incomingRequests.find(item => item.from.id === strangerPublicId)?.id;
  assert.equal((await send("/api/friends/decline", { requestId: declineId }, owner)).status, 200);
  assert.equal((await socialOf(stranger)).outgoingRequests.length, 0, "declined requests disappear");

  const emailRequest = await send("/api/friends/request", { query: owner.email }, duplicateName);
  assert.equal(emailRequest.status, 201, `email friend requests still work: ${emailRequest.text}`);
  const emailCancel = (await socialOf(duplicateName)).outgoingRequests.find(item => item.to.id === ownerPublicId)?.id;
  assert.equal((await send("/api/friends/cancel", { requestId: emailCancel }, duplicateName)).status, 200);
  const ownerSocial = await socialOf(owner);
  const codeRequest = await send("/api/friends/request", { query: ownerSocial.friendCode }, nonLatin);
  assert.equal(codeRequest.status, 201, `friend-code requests still work: ${codeRequest.text}`);
  const codeCancel = (await socialOf(nonLatin)).outgoingRequests.find(item => item.to.id === ownerPublicId)?.id;
  assert.equal((await send("/api/friends/cancel", { requestId: codeCancel }, nonLatin)).status, 200);

  const dmFriend = await send("/api/conversations/dm", { userId: ownerPublicId }, friend);
  assert.equal(dmFriend.status, 201, `friends can open direct messages: ${dmFriend.text}`);
  assert.equal((await send("/api/conversations/dm", { userId: ownerPublicId }, friend)).status, 200, "an existing direct message is reused");
  const removed = await send("/api/friends/remove", { friendId: ownerPublicId }, friend);
  assert.equal(removed.status, 200, removed.text);
  assert.equal((await socialOf(friend)).friends.some(item => item.id === ownerPublicId), false, "removed friends disappear immediately");
  assert.equal((await send("/api/conversations/dm", { userId: ownerPublicId }, friend)).status, 200, "an existing direct message stays open after removing a friend");

  // Deleting an unused account removes its profile images and sign-in.
  const disposableUpdate = await send("/api/profile", { avatarUrl: pngImage, bannerUrl: pngImage, bio: "Temporary" }, disposable);
  assert.equal(disposableUpdate.status, 200, disposableUpdate.text);
  assert.equal((await request(disposableUpdate.data.user.avatarUrl, null, disposable)).status, 200);
  assert.equal((await request(disposableUpdate.data.user.bannerUrl, null, disposable)).status, 200);
  const deleted = await send("/api/account/delete", { password: "isolated-profile-password", confirmation: "DELETE" }, disposable);
  assert.equal(deleted.status, 200, deleted.text);
  assert.equal((await request(disposableUpdate.data.user.avatarUrl, null, disposable)).status, 404, "deleted account avatars are removed");
  assert.equal((await request(disposableUpdate.data.user.bannerUrl, null, disposable)).status, 404, "deleted account banners are removed");
  assert.equal((await send("/api/profile", null, disposable)).status, 401, "deleted sessions stop working");
  assert.equal((await send("/api/login", { email: disposable.email, password: "isolated-profile-password" }, "")).status, 401);

  // Concurrent updates serialize and leave one complete, valid profile.
  const [concurrentOne, concurrentTwo] = await Promise.all([
    send("/api/profile", { customStatus: "Concurrent One" }, owner),
    send("/api/profile", { customStatus: "Concurrent Two" }, owner)
  ]);
  assert.equal(concurrentOne.status, 200, concurrentOne.text);
  assert.equal(concurrentTwo.status, 200, concurrentTwo.text);
  const afterConcurrent = await selfProfile(owner);
  assert.ok(["Concurrent One", "Concurrent Two"].includes(afterConcurrent.profile.customStatus), "one concurrent update wins cleanly");
  assert.equal(afterConcurrent.profile.createdAt, owner.user.createdAt);

  // Two accounts cannot claim the same username at the same time.
  const [claimOne, claimTwo] = await Promise.all([
    send("/api/profile", { username: "shared_claim" }, duplicateName),
    send("/api/profile", { username: "shared_claim" }, nonLatin)
  ]);
  assert.deepEqual([claimOne.status, claimTwo.status].sort(), [200, 409], `concurrent username claims: ${claimOne.text} / ${claimTwo.text}`);
  const claimed = [await selfProfile(duplicateName), await selfProfile(nonLatin)].map(item => item.profile.username);
  assert.equal(claimed.filter(value => value === "shared_claim").length, 1, "only one account owns the claimed username");

  // Simultaneous registrations with the same display name get distinct usernames.
  const [sameOne, sameTwo] = await Promise.all([register("Same Name"), register("Same Name")]);
  assert.notEqual(sameOne.user.username, sameTwo.user.username, "simultaneous registrations reserve unique usernames");

  // Logging out and back in keeps the latest profile.
  assert.equal((await send("/api/logout", {}, owner)).status, 200);
  assert.equal((await send("/api/profile", null, owner)).status, 401, "old session ends on logout");
  const login = await send("/api/login", { email: owner.email, password: "isolated-profile-password", guestId: owner.user.id }, "");
  assert.equal(login.status, 200, login.text);
  owner.cookie = cookieOf({ headers: login.headers });
  const afterLogin = await selfProfile(owner);
  assert.equal(afterLogin.profile.displayName, "Alice Owner");
  assert.equal(afterLogin.profile.username, "alice_owner");
  assert.equal(afterLogin.profile.bio, "Hello from Alice.\nLine two.");
  assert.equal(afterLogin.profile.customStatus, afterConcurrent.profile.customStatus);
  assert.equal(afterLogin.profile.avatarUrl, avatarUrl);
  assert.equal(afterLogin.profile.bannerUrl, bannerUrl);
  assert.equal(afterLogin.profile.createdAt, owner.user.createdAt);
  assert.deepEqual(afterLogin.profile.cosmeticBadges, ["supporter", "night-owl"]);
  assert.equal(afterLogin.profile.privacy.profileVisibility, "public");
  assert.equal(afterLogin.profile.privacy.showAccountAge, true);

  // Persistence across a local restart or a freshly created hosted handler.
  if (hosted) backend.recreate(); else await backend.restart();
  const persisted = await selfProfile(owner);
  assert.equal(persisted.profile.bio, "Hello from Alice.\nLine two.");
  assert.equal(persisted.profile.customStatus, afterConcurrent.profile.customStatus);
  assert.equal(persisted.profile.avatarUrl, avatarUrl);
  assert.equal(persisted.profile.bannerUrl, bannerUrl);
  assert.equal(persisted.profile.createdAt, owner.user.createdAt);
  const persistedImage = await request(avatarUrl, null, null, "profile-guest-viewer");
  assert.equal(persistedImage.status, 200, "profile images survive the restart/recreation");
  assert.equal((await persistedImage.arrayBuffer()).byteLength > 10, true);
  const persistedPublic = await send("/api/profile?userId=" + ownerPublicId, null, stranger);
  assert.equal(persistedPublic.status, 200, persistedPublic.text);
  assert.equal(persistedPublic.data.profile.createdAt, owner.user.createdAt);
  assert.equal(persistedPublic.data.profile.mutualServersHidden, false);
  assert.equal(persistedPublic.data.mutualServers.some(server => server.name === "Profile Test Space"), true);
}

test("hosted profile API validates, enforces privacy, stores images, and persists", async () => {
  await runProfileSuite(hostedBackend(), { hosted: true });
});

test("local profile API validates, enforces privacy, stores images, and persists across restart", async () => {
  const backend = await localBackend();
  await backend.start();
  try { await runProfileSuite(backend, { hosted: false }); }
  finally { await backend.cleanup(); }
});

async function legacyHostedCheck(backend) {
  const request = (url, body, cookie = "") => backend.request(url, body, cookie);
  const register = async name => {
    const response = await request("/api/register", { name, email: `legacy-${randomUUID()}@example.invalid`, password: "isolated-profile-password" });
    assert.equal(response.status, 201);
    return { cookie: cookieOf(response), user: (await response.json()).user };
  };
  const first = await register("Legacy River"), second = await register("Legacy River");
  assert.notEqual(first.user.username, second.user.username);
  const state = JSON.parse(backend.store.records.get("state"));
  for (const user of state.users) {
    user.username = "Legacy_River"; delete user.createdAt; delete user.trustedBadges; delete user.cosmeticBadges; delete user.reviewedTrustedBadges;
    user.badges = ["verified", "founder", "supporter"];
    const authKey = `auth/users/${user.id}`;
    const authRecord = JSON.parse(backend.store.records.get(authKey));
    authRecord.username = "Legacy_River"; delete authRecord.createdAt; delete authRecord.trustedBadges; delete authRecord.cosmeticBadges; delete authRecord.reviewedTrustedBadges;
    authRecord.badges = ["verified", "founder", "supporter"];
    backend.store.records.set(authKey, JSON.stringify(authRecord));
  }
  backend.store.records.set("state", JSON.stringify(state));
  backend.recreate();
  const firstProfile = await request("/api/profile", null, first.cookie);
  assert.equal(firstProfile.status, 200, await firstProfile.clone().text());
  const secondProfile = await request("/api/profile", null, second.cookie);
  assert.equal(secondProfile.status, 200, await secondProfile.clone().text());
  const one = (await firstProfile.json()).profile, two = (await secondProfile.json()).profile;
  assert.notEqual(one.username, two.username, "legacy duplicate usernames are repaired on hosted storage");
  assert.match(one.username, /^[a-z0-9_]{3,24}$/);
  assert.match(two.username, /^[a-z0-9_]{3,24}$/);
  for (const view of [one, two]) {
    assert.equal(view.createdAt, "", "legacy accounts still have no invented creation date");
    assert.equal(view.accountAgeHidden, false);
    assert.deepEqual(view.trustedBadges, [], "self-assigned trusted badges are reviewed and removed");
    assert.deepEqual(view.cosmeticBadges, ["supporter"]);
    assert.deepEqual(view.badges, ["supporter"]);
  }
  // The migration is stored and survives fresh hosted instances and repeat requests.
  backend.recreate();
  const again = await request("/api/profile", null, first.cookie);
  assert.equal(again.status, 200);
  const againProfile = (await again.json()).profile;
  assert.equal(againProfile.username, one.username, "repaired username stays stable");
  assert.equal(againProfile.createdAt, "");
  const savedState = JSON.parse(backend.store.records.get("state"));
  const savedUsernames = savedState.users.map(user => user.username);
  assert.equal(new Set(savedUsernames).size, savedState.users.length, "stored usernames stay unique");
  for (const user of savedState.users) {
    assert.equal(Boolean(user.createdAt), false, "no creation date was invented");
    assert.deepEqual(user.trustedBadges, []);
    assert.ok(user.reviewedTrustedBadges.includes("verified"));
    assert.ok(user.reviewedTrustedBadges.includes("founder"));
    assert.deepEqual(user.cosmeticBadges, ["supporter"]);
  }
  const authRecord = JSON.parse(backend.store.records.get(`auth/users/${first.user.id}`));
  assert.equal(authRecord.username, one.username, "the auth record stays in step with the repaired state");
}

test("hosted legacy accounts recover conflicting usernames and badges without invented dates", async () => {
  const backend = hostedBackend();
  await legacyHostedCheck(backend);
});

test("local legacy accounts recover conflicting usernames and badges across restart without invented dates", async () => {
  const backend = await localBackend();
  await backend.start();
  try {
    const register = await backend.request("/api/register", { name: "Legacy River", email: `legacy-local-${randomUUID()}@example.invalid`, password: "isolated-profile-password" });
    assert.equal(register.status, 201);
    const cookie = cookieOf(register);
    await backend.stop();
    const stateFile = path.join(backend.dataDir, "orbit.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    const original = state.users[0];
    const makeLegacy = (user, id, email) => {
      user.id = id; user.email = email; user.name = "Legacy River"; user.username = "Legacy_River";
      delete user.createdAt; delete user.trustedBadges; delete user.cosmeticBadges; delete user.reviewedTrustedBadges;
      user.badges = ["verified", "founder", "supporter"];
      return user;
    };
    const secondId = randomUUID(), secondEmail = `legacy-local-two-${randomUUID()}@example.invalid`;
    makeLegacy(original, original.id, original.email);
    state.users.push(makeLegacy({ ...original }, secondId, secondEmail));
    await writeFile(stateFile, JSON.stringify(state));
    await backend.start();
    const firstProfile = await backend.request("/api/profile", null, cookie);
    assert.equal(firstProfile.status, 200, await firstProfile.clone().text());
    const one = (await firstProfile.json()).profile;
    const login = await backend.request("/api/login", { email: secondEmail, password: "isolated-profile-password" });
    assert.equal(login.status, 200, await login.clone().text());
    const secondProfile = await backend.request("/api/profile", null, cookieOf(login));
    assert.equal(secondProfile.status, 200, await secondProfile.clone().text());
    const two = (await secondProfile.json()).profile;
    assert.notEqual(one.username, two.username, "legacy duplicate usernames are repaired on local storage");
    for (const view of [one, two]) {
      assert.match(view.username, /^[a-z0-9_]{3,24}$/);
      assert.equal(view.createdAt, "", "legacy accounts still have no invented creation date");
      assert.equal(view.accountAgeHidden, false);
      assert.deepEqual(view.trustedBadges, []);
      assert.deepEqual(view.cosmeticBadges, ["supporter"]);
      assert.deepEqual(view.badges, ["supporter"]);
    }
    const saved = JSON.parse(await readFile(stateFile, "utf8"));
    for (const user of saved.users) {
      assert.equal(Boolean(user.createdAt), false);
      assert.deepEqual(user.trustedBadges, []);
      assert.ok(user.reviewedTrustedBadges.includes("verified"));
      assert.ok(user.reviewedTrustedBadges.includes("founder"));
      assert.deepEqual(user.cosmeticBadges, ["supporter"]);
    }
    assert.equal(new Set(saved.users.map(user => user.username)).size, saved.users.length, "stored local usernames stay unique");
    await backend.restart();
    const again = await backend.request("/api/profile", null, cookie);
    assert.equal(again.status, 200);
    const persisted = (await again.json()).profile;
    assert.equal(persisted.username, one.username, "repaired local username stays stable");
    assert.equal(persisted.createdAt, "", "legacy account date stays unavailable");
  } finally { await backend.cleanup(); }
});

test("Redis store provides atomic username claims and expiring compare-and-delete locks", async () => {
  const redis = await createFakeUpstash({ token: "profile-lock-token" });
  try {
    const store = createRedisStore({ url: redis.url, token: redis.token, prefix: "profile-lock:" });
    assert.equal(await store.setIfAbsent("usernames/alice", "owner-one"), true);
    assert.equal(await store.setIfAbsent("usernames/alice", "owner-two"), false, "a username claim is exclusive");
    assert.equal(await store.deleteIfValue("usernames/alice", "owner-two"), false, "only the owner releases a claim");
    assert.equal(await store.deleteIfValue("usernames/alice", "owner-one"), true);
    assert.equal(await store.setIfAbsent("usernames/alice", "owner-two"), true, "released usernames can be claimed again");
    const first = await store.acquireLock("state-write", 5000);
    assert.ok(first?.token);
    assert.equal(await store.acquireLock("state-write", 5000), null, "a live lock blocks another holder");
    assert.equal(await store.releaseLock({ key: first.key, token: "wrong-token" }), false, "a wrong token cannot release a lock");
    assert.equal(await store.releaseLock(first), true);
    const second = await store.acquireLock("state-write", 5000);
    assert.ok(second?.token, "a released lock can be acquired again");
    redis.advance(6000);
    const third = await store.acquireLock("state-write", 5000);
    assert.ok(third?.token, "an expired lock no longer blocks writers");
    assert.equal(await store.releaseLock(second), false, "the old holder cannot release the new lock");
    assert.equal(await store.releaseLock(third), true);
  } finally { await redis.close(); }
});

test("Vercel function runs on Upstash Redis without Netlify imports, keeps state small, and survives recreation", async () => {
  const apiSource = await readFile(path.join(repo, "api/index.mjs"), "utf8");
  const hostedSource = await readFile(path.join(repo, "lib/hosted-api.mjs"), "utf8");
  assert.equal(/from\s+["'][^"']*netlify/i.test(`${apiSource}\n${hostedSource}`), false, "Vercel and shared hosted code import no Netlify modules");
  assert.equal(/@netlify\/blobs/.test(`${apiSource}\n${hostedSource}`), false, "Netlify Blobs stay isolated to the optional adapter");
  const netlifyAdapter = await readFile(path.join(repo, "netlify/functions/api.mjs"), "utf8");
  assert.match(netlifyAdapter, /@netlify\/blobs/, "only the optional Netlify adapter imports Blobs");

  const redis = await createFakeUpstash({ token: "vercel-profile-token" });
  const previous = { url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN, prefix: process.env.TURBOCHAT_REDIS_PREFIX };
  const prefix = `profile-vercel-${randomUUID().slice(0, 8)}:`;
  process.env.UPSTASH_REDIS_REST_URL = redis.url;
  process.env.UPSTASH_REDIS_REST_TOKEN = redis.token;
  process.env.TURBOCHAT_REDIS_PREFIX = prefix;
  try {
    const vercel = await import("../api/index.mjs");
    assert.equal(typeof vercel.fetch, "function");
    assert.equal(typeof vercel.default?.fetch, "function");
    const post = (handler, url, body, { cookie = "", ip = "198.51.100.20" } = {}) => handler.fetch(new Request(`https://orbit.test${url}`, {
      method: "POST", headers: { "content-type": "application/json", cookie, "x-real-ip": ip }, body: JSON.stringify(body)
    }));
    const get = (handler, url, cookie = "") => handler.fetch(new Request(`https://orbit.test${url}`, { headers: { cookie, "x-real-ip": "198.51.100.20" } }));
    const register = async (handler, name, ip) => {
      const response = await post(handler, "/api/register", { name, email: `vercel-${randomUUID()}@example.invalid`, password: "isolated-profile-password" }, { ip });
      assert.equal(response.status, 201, await response.clone().text());
      return { cookie: cookieOf(response), user: (await response.json()).user };
    };
    const owner = await register(vercel, "Vercel Owner", "198.51.100.21");
    const other = await register(vercel, "Vercel Other", "198.51.100.22");
    const updated = await post(vercel, "/api/profile", { displayName: "Vercel Owner", username: "vercel_owner", badges: ["builder"], avatarUrl: pngImage, bio: "Stored on Redis." }, { cookie: owner.cookie, ip: "198.51.100.23" });
    assert.equal(updated.status, 200, await updated.clone().text());
    const updatedUser = (await updated.json()).user;
    assert.match(updatedUser.avatarUrl, /^\/api\/profile-image\/[a-f0-9]{32}$/);
    const stateKey = `${prefix}state`;
    assert.ok(redis.records.has(stateKey), "hosted state is stored in Redis under the configured prefix");
    const stateJson = redis.records.get(stateKey).value;
    assert.equal(stateJson.includes("data:image/"), false, "base64 images never enter the frequently read shared state");
    assert.ok(stateJson.length < 30000, "shared state stays small after an avatar upload");
    const imageKeys = [...redis.records.keys()].filter(key => key.startsWith(`${prefix}profile-images/`));
    assert.equal(imageKeys.length, 1, "the image lives in its own Redis record");
    assert.ok(redis.records.get(imageKeys[0]).value.length < 600000);

    // A fresh module instance acts like a newly created Vercel function and reads the same Redis storage.
    const recreated = await import(new URL("../api/index.mjs", import.meta.url).href + `?instance=${randomUUID()}`);
    const self = await get(recreated, "/api/profile", owner.cookie);
    assert.equal(self.status, 200, await self.clone().text());
    const selfProfile = (await self.json()).profile;
    assert.equal(selfProfile.bio, "Stored on Redis.");
    assert.equal(selfProfile.username, "vercel_owner");
    assert.deepEqual(selfProfile.cosmeticBadges, ["builder"]);
    assert.equal(selfProfile.avatarUrl, updatedUser.avatarUrl);
    assert.ok(selfProfile.createdAt);
    const image = await get(recreated, updatedUser.avatarUrl, other.cookie);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.ok((await image.arrayBuffer()).byteLength > 10);

    // Concurrent profile writes are serialized through the Redis lock.
    const [first, second] = await Promise.all([
      post(recreated, "/api/profile", { customStatus: "Redis One" }, { cookie: owner.cookie, ip: "198.51.100.24" }),
      post(recreated, "/api/profile", { customStatus: "Redis Two" }, { cookie: owner.cookie, ip: "198.51.100.25" })
    ]);
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal(second.status, 200, await second.clone().text());
    const afterConcurrent = await (await get(recreated, "/api/profile", owner.cookie)).json();
    assert.ok(["Redis One", "Redis Two"].includes(afterConcurrent.profile.customStatus), "one concurrent write wins cleanly");
    assert.equal(afterConcurrent.profile.createdAt, selfProfile.createdAt);
    assert.equal(afterConcurrent.profile.avatarUrl, updatedUser.avatarUrl);

    // Concurrent username claims use atomic SET NX keys in Redis.
    const [claimA, claimB] = await Promise.all([
      post(recreated, "/api/profile", { username: "redis_shared" }, { cookie: owner.cookie, ip: "198.51.100.26" }),
      post(recreated, "/api/profile", { username: "redis_shared" }, { cookie: other.cookie, ip: "198.51.100.27" })
    ]);
    assert.deepEqual([claimA.status, claimB.status].sort(), [200, 409], "one account wins a concurrent Redis username claim");
    const claimed = [...redis.records.entries()].filter(([key]) => key === `${prefix}usernames/redis_shared`);
    assert.equal(claimed.length, 1);
    assert.equal([...redis.records.keys()].some(key => key.includes("locks/")), false, "Redis locks are released after writes");
    const finalProfile = await (await get(recreated, "/api/profile", owner.cookie)).json();
    assert.equal(finalProfile.profile.createdAt, selfProfile.createdAt, "account dates stay stable through Redis updates");
  } finally {
    if (previous.url === undefined) delete process.env.UPSTASH_REDIS_REST_URL; else process.env.UPSTASH_REDIS_REST_URL = previous.url;
    if (previous.token === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN; else process.env.UPSTASH_REDIS_REST_TOKEN = previous.token;
    if (previous.prefix === undefined) delete process.env.TURBOCHAT_REDIS_PREFIX; else process.env.TURBOCHAT_REDIS_PREFIX = previous.prefix;
    await redis.close();
  }
});

test("hosted admin endpoints require auth and can grant or revoke trusted badges", async () => {
  const previousToken = process.env.TURBOCHAT_ADMIN_TOKEN;
  process.env.TURBOCHAT_ADMIN_TOKEN = "test-admin-token";
  const backend = hostedBackend();
  try {
    const handler = backend.handler();
    const register = async (name) => {
      const response = await handler(new Request("https://orbit.test/api/register", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "203.0.113.90" },
        body: JSON.stringify({ name, email: `admin-${randomUUID()}@example.invalid`, password: "isolated-profile-password" })
      }));
      assert.equal(response.status, 201);
      const data = await response.json();
      return { cookie: cookieOf(response), user: data.user, publicId: null };
    };
    const admin = await register("Admin Tester");
    const target = await register("Target Tester");
    const targetProfile = await handler(new Request("https://orbit.test/api/profile", { headers: { cookie: target.cookie, "x-real-ip": "203.0.113.91" } }));
    const targetProfileId = (await targetProfile.json()).profile.id;
    target.publicId = targetProfileId;

    const denied = await handler(new Request("https://orbit.test/api/admin/review", { headers: { cookie: admin.cookie, "x-real-ip": "203.0.113.92" } }));
    assert.equal(denied.status, 403, "admin review requires an admin token or badge");

    const review = await handler(new Request("https://orbit.test/api/admin/review?q=Target", { headers: { cookie: admin.cookie, "x-real-ip": "203.0.113.93", "x-admin-token": "test-admin-token" } }));
    assert.equal(review.status, 200, await review.clone().text());
    const reviewed = await review.json();
    assert.ok(reviewed.users.some(item => item.id === targetProfileId), "admin review lists the target account");

    const granted = await handler(new Request("https://orbit.test/api/admin/trusted-badge", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie, "x-real-ip": "203.0.113.94", "x-admin-token": "test-admin-token" },
      body: JSON.stringify({ userId: targetProfileId, badge: "verified", enabled: true })
    }));
    assert.equal(granted.status, 200, await granted.clone().text());
    assert.deepEqual((await granted.json()).user.trustedBadges, ["verified"]);

    const publicProfile = await handler(new Request(`https://orbit.test/api/profile?userId=${targetProfileId}`, { headers: { "x-real-ip": "203.0.113.95" } }));
    assert.equal(publicProfile.status, 200);
    assert.deepEqual((await publicProfile.json()).profile.trustedBadges, ["verified"], "granted trusted badges appear publicly");

    const revoked = await handler(new Request("https://orbit.test/api/admin/trusted-badge", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie, "x-real-ip": "203.0.113.96", "x-admin-token": "test-admin-token" },
      body: JSON.stringify({ userId: targetProfileId, badge: "verified", enabled: false })
    }));
    assert.equal(revoked.status, 200, await revoked.clone().text());
    assert.deepEqual((await revoked.json()).user.trustedBadges, []);

    const invalid = await handler(new Request("https://orbit.test/api/admin/trusted-badge", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: admin.cookie, "x-real-ip": "203.0.113.97", "x-admin-token": "test-admin-token" },
      body: JSON.stringify({ userId: targetProfileId, badge: "supporter", enabled: true })
    }));
    assert.equal(invalid.status, 400, "only trusted badges can be granted by admins");
  } finally {
    if (previousToken === undefined) delete process.env.TURBOCHAT_ADMIN_TOKEN; else process.env.TURBOCHAT_ADMIN_TOKEN = previousToken;
  }
});

for (const mode of ["hosted", "local"]) test(`${mode} moderation keeps evidence, notes, permissions and badge audit changes across restart`, async t => {
  const previous = process.env.TURBOCHAT_ADMIN_TOKEN;
  const token = randomUUID();
  process.env.TURBOCHAT_ADMIN_TOKEN = token;
  t.after(() => {
    if (previous === undefined) delete process.env.TURBOCHAT_ADMIN_TOKEN;
    else process.env.TURBOCHAT_ADMIN_TOKEN = previous;
  });
  const api = mode === "local" ? await localBackend() : hostedBackend();
  if (api.start) { t.after(api.cleanup); await api.start(); }
  const { request } = api;
  const json = async (url, body, cookie, expected = 200, headers) => {
    const res = await request("/api/" + url, body, cookie, headers);
    const data = await res.json();
    assert.equal(res.status, expected, url + " " + (data.error || ""));
    return data;
  };
  const member = async name => {
    const account = { name, email: name + "@example.invalid", password: "test-strong-password" };
    const r = await request("/api/register", account);
    assert.equal(r.status, 201);
    const cookie = cookieOf(r);
    const id = (await json("profile", null, cookie)).profile.id;
    return { account, id, cookie };
  };
  const first = await json("bootstrap?channel=global");
  assert.equal(first.registeredCount, 0);
  assert.equal(first.features.transport, mode === "local" ? "sse" : "poll");
  const admin = await member("Sasha"), person = await member("Robin");
  assert.equal((await json("bootstrap?channel=global")).registeredCount, 2);
  await json("admin/trusted-badge", { userId: admin.id, badge: "administrator" }, "", 200, { "x-admin-token": token });
  const moderator = (path, body, status) => json("admin/" + path, body, admin.cookie, status);
  await moderator("trusted-badge", { userId: person.id, badge: "verified" });
  assert.deepEqual((await moderator("review?q=rob")).users.map(u => u.id), [person.id]);
  await moderator("user-action", { userId: admin.id, action: " suspend " }, 403);
  for (const until of ["invalid", "2020-01-01T00:00:00Z"]) {
    await moderator("user-action", { userId: person.id, action: "suspend", until }, 400);
  }
  const { message } = await json("messages", { channel: "global", text: "The actual post" }, admin.cookie, 201);
  const payload = { targetType: "message", targetId: message.id, category: "spam", details: "Please review this", evidence: "Spoofed" };
  await json("reports", payload, "", 401);
  await json("reports", { ...payload, channel: "party-other" }, person.cookie, 404);
  await json("reports", { ...payload, targetId: "__proto__" }, person.cookie, 400);
  const { report } = await json("reports", { ...payload, channel: "global" }, person.cookie, 201);
  const decision = (action, notes, status) => moderator("reports/decision", { reportId: report.id, action, notes }, status);
  const review = async () => (await moderator("reports")).reports[0];
  assert.equal((await review()).evidence, "The actual post");
  await decision("note", "    ", 400);
  await decision("note", "Reviewing");
  assert.equal((await review()).resolvedAt, "");
  await decision("resolve", "Resolved");
  const original = await review();
  await decision("note", "Follow-up");
  if (api.restart) await api.restart(); else api.recreate();
  assert.equal((await json("me", null, admin.cookie)).user.isAdmin, true);
  const saved = await review();
  assert.equal(saved.status, "resolved");
  assert.equal(saved.resolvedAt, original.resolvedAt);
  assert.equal(saved.decision, "resolve");
  assert.deepEqual(saved.notes.map(n => n.text), ["Reviewing", "Resolved", "Follow-up"]);
  assert.equal(saved.reporterKey, undefined);
  const audit = await moderator("audit");
  assert.ok(audit.entries.some(e => e.action === "grant-trusted-badge" && e.targetId === person.id));
  if (mode === "hosted") {
    const { events } = await json("updates?after=0", null, admin.cookie);
    assert.ok(events.some(e => e.type === "profile" && e.profileId === person.id));
  }
  const login = await json("login", admin.account);
  assert.equal(login.user.isAdmin, true);
});
