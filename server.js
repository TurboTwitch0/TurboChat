"use strict";
const http = require("node:http");
const zlib = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const manage = require("./lib/server-manage.cjs");
const social = require("./lib/social.cjs");
const profile = require("./lib/profile.cjs");
const scrypt = promisify(crypto.scrypt);
const root = __dirname;
const dataDir = process.env.ORBIT_DATA_DIR || path.join(root, "data");
const dataFile = path.join(dataDir, "orbit.json");
const deletionFile = path.join(dataDir, "deletions.json");
const imageDir = path.join(dataDir, "profile-images");
const port = Number(process.env.PORT || 3001);
const memberBaseline = 1428;
const memberGoal = 1500;
const online = new Map();
const presenceEntries = new Map();
const voicePeers = new Map();
const eventLog = [];
const maxEvents = 500, presenceTtl = 30000, voiceTtl = 45000;
let nextEventSeq = 0;
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
// A throwaway salt lets unknown emails run the same password hash as real accounts.
const dummySalt = crypto.randomBytes(16).toString("hex");
// Bounded in-memory counters: failed sign-ins and account creation attempts per client address.
const rateLimits = new Map();
const publicFiles = new Set(["/index.html", "/app.js", "/styles.css", "/brand.css", "/showcase.css", "/manifest.webmanifest", "/admin.html", "/admin.js", "/admin.css"]);
function rateWindow(key, windowMs, limit) {
  const now = Date.now(), entry = rateLimits.get(key);
  if (entry && entry.resetAt > now) return entry;
  const fresh = { count: 0, limit, resetAt: now + windowMs };
  rateLimits.set(key, fresh);
  if (rateLimits.size > 5000) for (const [itemKey, item] of rateLimits) if (item.resetAt <= now) rateLimits.delete(itemKey);
  return fresh;
}
function rejectWhenLimited(res, entry) {
  if (entry.count < entry.limit) return false;
  res.setHeader("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000))));
  sendJson(res, 429, { error: "Too many attempts. Wait a few minutes and try again." });
  return true;
}
// A request that still carries a session cookie but no valid session must not act as a guest.
const staleSession = (req, user) => !user && /(?:^|;)\s*orbit_session=/.test(req.headers.cookie || "");
const signedOutError = "Your sign-in has ended. Sign in again, or sign out to continue as a guest.";
const emptyStore = () => ({ users: [], messages: {}, rooms: [], parties: [], servers: [], music: null, sessions: {}, friendships: [], friendRequests: [], blocks: [], conversations: [], adminAudit: [], reports: [] });
let store = emptyStore();
let deletions = { users: {}, parties: {} };
try { deletions = { ...deletions, ...JSON.parse(fs.readFileSync(deletionFile, "utf8")) }; }
catch (error) { if (error.code !== "ENOENT") throw error; }
try { store = { ...emptyStore(), ...JSON.parse(fs.readFileSync(dataFile, "utf8")) }; }
catch (error) { if (error.code !== "ENOENT") console.error("Store read failed:", error.message); }
store.users = store.users.filter(user => !deletions.users[user.id]);
store.parties = store.parties.filter(party => !deletions.parties[party.id]);
for (const id of Object.keys(deletions.parties)) delete store.messages[id];
for (const server of store.servers || []) manage.normalizeServer(server);
social.ensureSocial(store);
let startupChanged = profile.reconcileUsernames(store.users) > 0;
if (migrateLegacyProfileImages()) startupChanged = true;
if (startupChanged) persist();
const text = (value, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
const reservedKeys = new Set(Object.getOwnPropertyNames(Object.prototype));
// Keep user-supplied keys from resolving to inherited Object.prototype members such as __proto__ or toString.
const safeId = value => typeof value === "string" && /^[\w-]{1,100}$/.test(value) && !reservedKeys.has(value) ? value : "";
const registeredCount = () => memberBaseline + store.users.length;
function persist() {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${dataFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, dataFile);
}
function persistDeletions() {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${deletionFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(deletions), { mode: 0o600 }); fs.renameSync(tmp, deletionFile);
}
function profileImagePaths(id) {
  if (!/^[a-f0-9]{16,64}$/.test(String(id || ""))) return null;
  return { image: path.join(imageDir, id), meta: path.join(imageDir, `${id}.json`) };
}
function readProfileImageMeta(id) {
  const paths = profileImagePaths(id);
  if (!paths) return null;
  try { const meta = JSON.parse(fs.readFileSync(paths.meta, "utf8")); return meta && meta.ownerId ? meta : null; }
  catch { return null; }
}
function writeProfileImage({ id, ownerId, kind, contentType, buffer }) {
  const paths = profileImagePaths(id);
  if (!paths) throw new Error("Invalid profile image ID.");
  fs.mkdirSync(imageDir, { recursive: true });
  const meta = { ownerId, kind: kind === "banner" ? "banner" : "avatar", contentType, size: buffer.length, createdAt: new Date().toISOString() };
  const imageTmp = `${paths.image}.${process.pid}.tmp`, metaTmp = `${paths.meta}.${process.pid}.tmp`;
  fs.writeFileSync(imageTmp, buffer, { mode: 0o600 });
  fs.writeFileSync(metaTmp, JSON.stringify(meta), { mode: 0o600 });
  fs.renameSync(imageTmp, paths.image);
  fs.renameSync(metaTmp, paths.meta);
  return meta;
}
function readProfileImage(id) {
  const paths = profileImagePaths(id), meta = readProfileImageMeta(id);
  if (!paths || !meta) return null;
  try { return { meta, bytes: fs.readFileSync(paths.image) }; }
  catch { return null; }
}
function deleteProfileImage(id) {
  const paths = profileImagePaths(id);
  if (!paths) return;
  try { fs.unlinkSync(paths.image); } catch {}
  try { fs.unlinkSync(paths.meta); } catch {}
}
function deleteUserProfileImages(user) {
  for (const field of ["avatarUrl", "bannerUrl"]) {
    const id = profile.managedImageIdFromUrl(user?.[field]);
    if (!id) continue;
    const meta = readProfileImageMeta(id);
    if (meta && meta.ownerId === user.id) deleteProfileImage(id);
  }
}
function migrateLegacyProfileImages() {
  let changed = false;
  for (const user of store.users || []) {
    const snapshot = JSON.stringify(user);
    profile.ensureProfile(user);
    if (JSON.stringify(user) !== snapshot) changed = true;
    for (const field of ["avatarUrl", "bannerUrl"]) {
      const value = user[field];
      if (!profile.isImageDataUrl(value)) continue;
      const kind = field === "avatarUrl" ? "avatar" : "banner";
      const parsed = profile.parseImageInput(value, { kind });
      if (parsed.error) { user[field] = ""; changed = true; continue; }
      try {
        const id = crypto.randomBytes(16).toString("hex");
        writeProfileImage({ id, ownerId: user.id, kind, contentType: parsed.contentType, buffer: parsed.buffer });
        user[field] = profile.managedImageUrl(id);
      } catch (error) { console.error("Profile image migration failed:", error.message); user[field] = ""; }
      changed = true;
    }
  }
  return changed;
}
function cookie(req, key) {
  const part = (req.headers.cookie || "").split(";").map(item => item.trim()).find(item => item.startsWith(`${key}=`));
  try { return part ? decodeURIComponent(part.slice(key.length + 1)) : ""; } catch { return ""; }
}
const sessionKey = token => crypto.createHash("sha256").update(token).digest("hex");
function activeSuspension(user) {
  if (!user?.suspension?.until) return false;
  if (Date.parse(user.suspension.until) <= Date.now()) { delete user.suspension; return false; }
  return true;
}
function userFor(req) {
  const token = cookie(req, "orbit_session");
  const session = token && store.sessions?.[sessionKey(token)];
  if (!session || deletions.users[session.userId] || session.expiresAt <= Date.now()) return null;
  const user = store.users.find(item => item.id === session.userId) || null;
  if (!user || activeSuspension(user)) return null;
  profile.ensureProfile(user);
  return user;
}
function createSession(req, userId) {
  store.sessions ||= {};
  const previous = cookie(req, "orbit_session");
  if (previous) delete store.sessions[sessionKey(previous)];
  for (const [key, session] of Object.entries(store.sessions)) if (session.expiresAt <= Date.now()) delete store.sessions[key];
  const token = crypto.randomBytes(32).toString("base64url");
  store.sessions[sessionKey(token)] = { userId, expiresAt: Date.now() + sessionLifetime };
  persist();
  return token;
}
function identity(req, data = {}) { const user = userFor(req); return user ? `user-${user.id}` : safeId(data.guestId) ? `guest-${safeId(data.guestId)}` : ""; }
function friendshipStatus(store, a, b) {
  if (social.blockedBetween(store, a, b)) return social.blocks(store, a, b) ? "blocked-by-you" : "blocked";
  if (social.areFriends(store, a, b)) return "friends";
  if ((store.friendRequests || []).some(item => item.from === a && item.to === b)) return "outgoing";
  if ((store.friendRequests || []).some(item => item.from === b && item.to === a)) return "incoming";
  return "none";
}
function safeUser(user) {
  if (!user) return null;
  profile.ensureProfile(user);
  const view = profile.publicProfile(user, { isSelf: true, online: isOnlineKey(`user-${user.id}`) });
  return { id: user.id, email: user.email, ...view };
}
function isAdminUser(user, req) {
  const token = process.env.TURBOCHAT_ADMIN_TOKEN;
  if (token && req && req.headers && req.headers["x-admin-token"] === token) return true;
  if (!user) return false;
  profile.ensureProfile(user);
  return (user.trustedBadges || []).includes("administrator");
}
function auditAdmin(actor, action, targetType, targetId, details) {
  store.adminAudit ||= [];
  store.adminAudit.unshift({ id: crypto.randomUUID(), actorId: actor?.id || "", actorName: actor?.name || "Token admin", action, targetType: String(targetType || ""), targetId: String(targetId || ""), details: String(details || "").slice(0, 500), createdAt: new Date().toISOString() });
  store.adminAudit = store.adminAudit.slice(0, 500);
}
const publicMemberId = value => crypto.createHash("sha256").update(`member:${value}`).digest("hex").slice(0, 24);
// Public payloads carry opaque member IDs and a per-viewer "you" flag, never the identity key.
function publicMemberEntry(item, who) {
  if (!item || typeof item !== "object") return null;
  const key = item.memberKey || item.id || item.name || "";
  const account = typeof key === "string" && key.startsWith("user-") ? userByKey(key) : null;
  const isSelf = key === who;
  if (account) {
    profile.ensureProfile(account);
    const blocked = !isSelf && social.blockedBetween(store, who, key);
    const isFriend = !isSelf && !blocked && social.areFriends(store, who, key);
    const projection = profile.privacyProjection(account, { isSelf, isFriend, blocked, online: true });
    if (!isSelf && (!projection.canSeeOnline || blocked)) return null;
    return { id: publicMemberId(key), name: account.name, displayName: projection.displayName, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "", about: projection.about, status: projection.status, registered: true, you: isSelf };
  }
  return { id: publicMemberId(key), name: item.name || "Guest", emoji: item.emoji || "✦", avatarUrl: item.avatarUrl || "", about: item.about || "", status: item.status || "online", registered: !!item.registered, you: key === who };
}
function publicReactions(reactions, who) {
  const result = {};
  for (const [emoji, list] of Object.entries(reactions || {})) {
    if (!Array.isArray(list) || !list.length) continue;
    result[emoji] = list.filter(person => person && typeof person === "object").map(person => ({ id: publicMemberId(person.id ?? person.name ?? ""), name: person.name || "Someone", you: person.id === who }));
  }
  return result;
}
// Messages keep internal ownership keys and the account ID. Each caller gets an
// owned boolean instead, so nobody can copy another guest's private ID or follow an
// account's raw ID across rooms.
function publicMessage(message, who, channel = "") {
  if (!message) return message;
  const { authorKey, originalText, deleted, userId, reactions, ...value } = message;
  const result = { ...value, ...(reactions ? { reactions: publicReactions(reactions, who) } : {}), owned: !!authorKey && authorKey === who, profileId: message.userId ? publicMemberId(`user-${message.userId}`) : "" };
  const account = message.userId ? userByKey(`user-${message.userId}`) : null;
  result.avatarUrl = account ? (account.avatarUrl || "") : "";
  const conversation = channel && social.findConversation(store, channel);
  if (conversation) result.readBy = social.readByForMessage(conversation, message, store.messages?.[channel] || [message], who, publicMemberId);
  return result;
}
const ownsSpace = (space, who) => { const ownerId = space?.ownerId || ""; return !!who && !!ownerId && (ownerId === who || `user-${ownerId}` === who); };
const eventServer = server => manage.eventServer(server);
function serverMemberInfo(key, server) {
  const userId = key.startsWith("user-") ? key.slice(5) : "";
  const account = userId && store.users.find(item => item.id === userId);
  if (account) { profile.ensureProfile(account); return { name: account.name, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "" }; }
  const present = presenceEntries.get(key) || [...online.values()].find(item => item.memberKey === key);
  if (present?.name) return { name: present.name, emoji: present.emoji || "✦", avatarUrl: present.avatarUrl || "" };
  const saved = server?.memberProfiles?.[key];
  if (saved && saved.name) return { name: saved.name, emoji: saved.emoji || "✦", avatarUrl: "" };
  return { name: "Member", emoji: "✦", avatarUrl: "" };
}
function publicServer(server, who) {
  return manage.publicServer(server, who, { memberIdOf: publicMemberId, memberInfo: serverMemberInfo });
}
function memberProfile(who, user, data) { return { name: user?.name || text(data?.guestName, 32) || "Guest", emoji: user?.emoji || "✦" }; }
function userByKey(key) { const id = typeof key === "string" && key.startsWith("user-") ? key.slice(5) : ""; return id ? (store.users || []).find(item => item.id === id) || null : null; }
function accountKeyFromPublicId(publicId) { const id = safeId(publicId); if (!id) return ""; const account = (store.users || []).find(item => publicMemberId(`user-${item.id}`) === id); return account ? `user-${account.id}` : ""; }
function isOnlineKey(key) { for (const item of online.values()) if (item.memberKey === key) return true; const entry = presenceEntries.get(key); return Boolean(entry && entry.seenAt > Date.now() - presenceTtl); }
function socialMemberInfo(key, viewerKey = "") {
  const account = userByKey(key), presence = presenceEntries.get(key) || [...online.values()].find(item => item.memberKey === key);
  if (account) {
    profile.ensureProfile(account);
    const isSelf = key === viewerKey;
    const blocked = !isSelf && social.blockedBetween(store, viewerKey, key);
    const isFriend = !isSelf && !blocked && social.areFriends(store, viewerKey, key);
    const projection = profile.privacyProjection(account, { isSelf, isFriend, blocked, online: isOnlineKey(key) });
    return {
      name: account.name, emoji: account.emoji || "✦", about: projection.about, bio: projection.bio,
      online: projection.online, onlineHidden: projection.onlineHidden, profileHidden: projection.profileHidden,
      mutualServersHidden: projection.mutualServersHidden, canViewProfile: projection.canViewProfile,
      status: projection.status, displayName: projection.displayName, username: projection.username,
      avatarUrl: account.avatarUrl || "", pronouns: projection.pronouns, customStatus: projection.customStatus,
      accentColor: projection.accentColor, badges: projection.badges, cosmeticBadges: projection.cosmeticBadges,
      trustedBadges: projection.trustedBadges, createdAt: projection.createdAt
    };
  }
  if (presence) return { name: presence.name || "Member", emoji: presence.emoji || "✦", about: presence.about || "", bio: presence.about || "", online: true, onlineHidden: false, profileHidden: false, mutualServersHidden: false, canViewProfile: true, status: presence.status || "online", displayName: presence.name || "Member", username: "", avatarUrl: presence.avatarUrl || "", pronouns: "", customStatus: "", accentColor: profile.DEFAULT_ACCENT, badges: [], cosmeticBadges: [], trustedBadges: [], createdAt: "" };
  return { name: "Member", emoji: "✦", about: "", bio: "", online: false, onlineHidden: false, profileHidden: false, mutualServersHidden: false, canViewProfile: true, status: "online", displayName: "Member", username: "", avatarUrl: "", pronouns: "", customStatus: "", accentColor: profile.DEFAULT_ACCENT, badges: [], cosmeticBadges: [], trustedBadges: [], createdAt: "" };
}
function guestSocialView() { return { signedIn: false, friendCode: "", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [] }; }
function userSocialView(user) {
  social.ensureSocial(store);
  const key = `user-${user.id}`;
  const person = memberKey => {
    const account = userByKey(memberKey);
    if (!account) return null;
    const info = socialMemberInfo(memberKey, key);
    return {
      id: publicMemberId(memberKey), name: account.name, emoji: account.emoji || "✦", about: info.about,
      online: info.online, onlineHidden: info.onlineHidden, profileHidden: info.profileHidden,
      mutualServersHidden: info.mutualServersHidden, canViewProfile: info.canViewProfile, status: info.status,
      displayName: info.displayName, username: info.username, avatarUrl: info.avatarUrl, bio: info.bio,
      pronouns: info.pronouns, customStatus: info.customStatus, accentColor: info.accentColor,
      badges: info.badges, cosmeticBadges: info.cosmeticBadges, trustedBadges: info.trustedBadges, createdAt: info.createdAt
    };
  };
  const friends = [];
  for (const friendship of store.friendships) {
    if (!friendship.members?.includes(key)) continue;
    const other = friendship.members.find(memberKey => memberKey !== key), entry = other && person(other);
    if (!entry) continue;
    const dm = social.dmConversation(store, key, other);
    const mutualServers = entry.mutualServersHidden ? [] : (store.servers || []).filter(server => (server.memberKeys || []).includes(key) && (server.memberKeys || []).includes(other)).map(server => ({ id: server.id, name: server.name, emoji: server.emoji || "✳" }));
    friends.push({ ...entry, friendSince: friendship.createdAt || "", mutualServers, conversationId: dm?.id || "" });
  }
  friends.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  const incomingRequests = store.friendRequests.filter(item => item.to === key).map(item => { const from = person(item.from); return from ? { id: item.id, from, createdAt: item.createdAt || "" } : null; }).filter(Boolean);
  const outgoingRequests = store.friendRequests.filter(item => item.from === key).map(item => { const to = person(item.to); return to ? { id: item.id, to, createdAt: item.createdAt || "" } : null; }).filter(Boolean);
  const blocked = store.blocks.filter(item => item.blocker === key).map(item => { const account = userByKey(item.blocked); if (!account) return null; profile.ensureProfile(account); return { id: publicMemberId(item.blocked), name: account.name, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "", blockedAt: item.createdAt || "" }; }).filter(Boolean);
  const memberInfo = memberKey => socialMemberInfo(memberKey, key);
  const conversations = store.conversations.filter(conv => (conv.memberKeys || []).includes(key)).map(conv => social.conversationView(store, conv, key, { memberIdOf: publicMemberId, memberInfo, messages: store.messages[conv.id] || [] }));
  conversations.sort((a, b) => String(b.lastMessage?.createdAt || b.createdAt).localeCompare(String(a.lastMessage?.createdAt || a.createdAt)));
  return { signedIn: true, friendCode: social.friendCodeFor(user.id), friends, incomingRequests, outgoingRequests, blocked, conversations };
}
function conversationForChannel(channel) { return social.findConversation(store, channel); }
function publicConversation(conv, who) { return social.conversationView(store, conv, who, { memberIdOf: publicMemberId, memberInfo: memberKey => socialMemberInfo(memberKey, who), messages: store.messages[conv.id] || [] }); }
function notifySocial(keys) { const unique = [...new Set((keys || []).filter(Boolean))]; if (unique.length) broadcast({ type: "social", recipients: unique }); }
function notifyConversationRead(conv, readerKey, messageId) { if (!(conv.readReceiptKeys || []).includes(readerKey)) return; const recipients = (conv.memberKeys || []).filter(key => key !== readerKey); if (!recipients.length) return; broadcast({ type: "conversation-read", channel: conv.id, readerId: publicMemberId(readerKey), messageId, recipients }, item => recipients.includes(item.memberKey)); }
function friendKeyFromPublicId(selfKey, publicId) { const id = safeId(publicId); if (!id) return ""; return (store.friendships || []).flatMap(item => item.members || []).find(key => key !== selfKey && social.areFriends(store, selfKey, key) && publicMemberId(key) === id) || ""; }
function socialLimit(req, res, kind = "social", limit = 180) { const entry = rateWindow(`${kind}:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, limit); if (rejectWhenLimited(res, entry)) return false; entry.count++; return true; }
function resolveMemberIds(server, ids) {
  if (!Array.isArray(ids) || ids.length > 500) return null;
  const byPublicId = new Map((server.memberKeys || []).map(key => [publicMemberId(key), key]));
  const resolved = [];
  for (const id of ids) {
    if (typeof id !== "string" || !byPublicId.has(id)) return null;
    const key = byPublicId.get(id);
    if (!resolved.includes(key)) resolved.push(key);
  }
  return resolved;
}
function manageLimit(req, res) {
  const entry = rateWindow(`manage:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 180);
  if (rejectWhenLimited(res, entry)) return false;
  entry.count++; return true;
}
function removeVoicePeers(channelId, keep = who => canReadChannel(channelId, who)) {
  let changed = false;
  for (const [peerId, peer] of voicePeers) {
    if (peer.room !== channelId || keep(peer.who)) continue;
    peer.audioSocket?.end(); voicePeers.delete(peerId); changed = true;
  }
  if (changed) voiceUpdate(channelId);
}
function publicEvent(event, who) {
  if (!event || typeof event !== "object") return event;
  const value = { ...event };
  // Recipient keys route private removal events and never leave the server.
  delete value.recipients;
  if (Array.isArray(value.members)) value.members = value.members.map(member => member && typeof member === "object" ? publicMemberEntry(member, who) : member).filter(Boolean);
  if (value.reactions && typeof value.reactions === "object") value.reactions = publicReactions(value.reactions, who);
  if ((value.type === "typing" || value.type === "typing-stop") && typeof value.id === "string") { value.you = value.id === who; value.id = publicMemberId(value.id); }
  if (value.message && typeof value.message === "object") value.message = publicMessage(value.message, who, value.channel || "");
  if (value.server && typeof value.server === "object") value.server = publicServer(value.server, who);
  if (value.type === "room" && value.room && typeof value.room === "object") value.room = publicParty(value.room, who);
  return value;
}
function sendJson(res, status, value, extra = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra });
  res.end(body);
}
function eventFor(connection, value) {
  if (!connection.res.destroyed && !connection.res.writableEnded) connection.res.write(`event: update\ndata: ${JSON.stringify(publicEvent(value, connection.memberKey))}\n\n`);
}
function memberEntries() {
  const now = Date.now(), unique = new Map();
  for (const [key, entry] of presenceEntries) if (now - entry.seenAt > presenceTtl) presenceEntries.delete(key);
  for (const item of [...online.values(), ...presenceEntries.values()]) unique.set(item.id, { id: item.id, name: item.name, emoji: item.emoji, avatarUrl: item.avatarUrl || "", about: item.about || "", status: item.status || "online", registered: !!item.registered });
  return [...unique.values()];
}
function publicMembers(who) { return memberEntries().map(item => publicMemberEntry(item, who)).filter(Boolean); }
// Every live event gets a sequence number so polling clients can catch up.
function broadcast(value, predicate = item => eventVisible(item, value)) {
  const event = { ...value, seq: ++nextEventSeq, at: Date.now() };
  eventLog.push(event); if (eventLog.length > maxEvents) eventLog.splice(0, eventLog.length - maxEvents);
  for (const item of online.values()) if (predicate(item)) eventFor(item, event);
}
function presence() { broadcast({ type: "presence", members: memberEntries(), registeredCount: registeredCount() }); }
function voiceParticipants(room) {
  return [...voicePeers.values()].filter(peer => peer.room === room).map(peer => {
    const account = userByKey(peer.who);
    if (account) {
      profile.ensureProfile(account);
      return { peerId: peer.peerId, name: account.name, emoji: account.emoji || "✦", muted: peer.muted, deafened: peer.deafened, profileId: publicMemberId(peer.who), avatarUrl: account.avatarUrl || "" };
    }
    return { peerId: peer.peerId, name: peer.name, emoji: "", muted: peer.muted, deafened: peer.deafened, profileId: "", avatarUrl: "" };
  });
}
function voiceUpdate(room) {
  broadcast({ type: "voice", room, participants: voiceParticipants(room) }, item => canReadChannel(room, item.memberKey));
}
function expireVoicePeers() {
  const cutoff = Date.now() - voiceTtl, expiredRooms = new Set();
  for (const [peerId, peer] of voicePeers) if (peer.seenAt < cutoff && !peer.audioSocket) { voicePeers.delete(peerId); expiredRooms.add(peer.room); }
  for (const room of expiredRooms) voiceUpdate(room);
}
function roomMember(room, who) { return !!who && (room.memberKeys || []).includes(who); }
function canReadRoom(room, who) { return room.type !== "party" || roomMember(room, who); }
function serverForChannel(channel) { return (store.servers || []).find(server => (server.channels || []).some(item => item.id === channel)); }
function channelServerEntry(channel) {
  const server = serverForChannel(channel);
  return { server, channel: server ? (server.channels || []).find(item => item.id === channel) : null };
}
function canReadChannel(channel, who) {
  const conversation = conversationForChannel(channel), party = store.parties.find(item => item.id === channel), { server, channel: entry } = channelServerEntry(channel);
  if (deletions.parties[channel]) return false;
  if (conversation) return roomMember(conversation, who);
  if (party) return roomMember(party, who);
  if (server) return manage.channelVisible(server, entry, who);
  return !/^(?:party|channel|voice|dm|group)-/.test(channel);
}
function canPostChannel(channel, who) {
  const conversation = conversationForChannel(channel);
  if (conversation) return !social.conversationWriteError(store, conversation, who);
  const { server, channel: entry } = channelServerEntry(channel);
  if (!server) return canReadChannel(channel, who);
  return manage.canPostInChannel(server, entry, who);
}
// Party invite codes, member identity keys, and raw account owner IDs stay on the
// server. Each viewer gets an owned flag instead. Event copies keep the owner key
// internally so publicEvent can compute owned for each viewer.
function publicParty(party, who) {
  if (!party) return party;
  const { inviteCode, memberKeys, ownerId, ...value } = party;
  return { ...value, owned: ownsSpace(party, who) };
}
function eventRoom(room) { if (!room) return room; const { inviteCode, memberKeys, ...value } = room; return value; }
function migrateGuestMemberships(guestId, userId) {
  const guestKey = `guest-${safeId(guestId)}`;
  if (guestKey === "guest-") return;
  for (const party of store.parties) {
    if (!(party.memberKeys || []).includes(guestKey)) continue;
    party.memberKeys = party.memberKeys.filter(key => key !== guestKey);
    if (!party.memberKeys.includes(`user-${userId}`)) party.memberKeys.push(`user-${userId}`);
    if (party.ownerId === guestKey) party.ownerId = userId;
  }
  const userKey = `user-${userId}`;
  for (const server of store.servers || []) {
    if (!(server.memberKeys || []).includes(guestKey)) continue;
    server.memberKeys = server.memberKeys.filter(key => key !== guestKey);
    if (!server.memberKeys.includes(userKey)) server.memberKeys.push(userKey);
    if (server.ownerId === guestKey) server.ownerId = userId;
    server.memberProfiles ||= {};
    if (server.memberProfiles[guestKey] && !server.memberProfiles[userKey]) server.memberProfiles[userKey] = server.memberProfiles[guestKey];
    delete server.memberProfiles[guestKey];
    for (const channel of server.channels || []) {
      if (!(channel.memberKeys || []).includes(guestKey)) continue;
      channel.memberKeys = channel.memberKeys.filter(key => key !== guestKey);
      if (!channel.memberKeys.includes(userKey)) channel.memberKeys.push(userKey);
    }
  }
}
function eventVisible(item, value) {
  if (Array.isArray(value.recipients) && !value.recipients.includes(item.memberKey)) return false;
  const channel = value.channel || (typeof value.room === "string" ? value.room : value.room?.type === "party" ? value.room.id : "");
  if (channel && !canReadChannel(channel, item.memberKey)) return false;
  if (value.channel) {
    const room = store.parties.find(part => part.id === value.channel);
    if (room && !roomMember(room, item.memberKey)) return false;
    const server = serverForChannel(value.channel);
    if (server && !roomMember(server, item.memberKey)) return false;
  }
  if (value.room && value.type === "room") {
    const room = store.parties.find(part => part.id === (typeof value.room === "string" ? value.room : value.room.id)) || (value.room.type === "party" ? value.room : null);
    if (room && !roomMember(room, item.memberKey)) return false;
  }
  if (value.serverId) {
    const server = (store.servers || []).find(entry => entry.id === value.serverId);
    if (server && !roomMember(server, item.memberKey)) return false;
  }
  return true;
}
function live(req, res, url) {
  const user = userFor(req);
  const guestId = safeId(url.searchParams.get("guestId")) || crypto.randomUUID();
  const peerId = safeId(url.searchParams.get("peerId")) || crypto.randomUUID();
  const name = text(user?.name || url.searchParams.get("name"), 32) || "Guest";
  const item = { res, sessionKey: user ? sessionKey(cookie(req, "orbit_session")) : "", id: user ? `user-${user.id}` : `guest-${guestId}`, memberKey: user ? `user-${user.id}` : `guest-${guestId}`, peerId, name, emoji: user?.emoji || [...name][0].toUpperCase(), avatarUrl: user?.avatarUrl || "", about: user?.about || "", status: user?.status || "online", registered: !!user };
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");
  const old = online.get(peerId);
  if (old && old.res !== res) { old.res.end(); online.delete(peerId); }
  online.set(peerId, item);
  eventFor(item, { type: "presence", members: memberEntries(), registeredCount: registeredCount() });
  presence();
  req.on("close", () => {
    if (online.get(peerId) !== item) return;
    online.delete(peerId);
    const voicePeer = voicePeers.get(peerId);
    if (voicePeer && voicePeer.who === item.memberKey) { voicePeer.audioSocket?.end(); voicePeers.delete(peerId); voiceUpdate(voicePeer.room); }
    presence();
  });
}
async function readBody(req, maxBytes = profile.PROFILE_LIMITS.ordinaryBodyBytes) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > maxBytes) throw Object.assign(new Error("Request body is too large."), { status: 413 }); }
  try {
    const data = JSON.parse(raw || "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON object.");
    return data;
  } catch { throw Object.assign(new Error("Invalid request body. Expected a JSON object."), { status: 400 }); }
}
function cookieHeader(token, req) { return `orbit_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${req.socket.encrypted || process.env.COOKIE_SECURE === "true" ? "; Secure" : ""}`; }
const assetCache = new Map();
const compressible = new Set([".html", ".css", ".js", ".svg", ".webmanifest"]);
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".wav": "audio/wav", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json; charset=utf-8" };
const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");
  // Frame protection is left to the reverse proxy so preview panels can embed the page.
  res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:*; frame-src https://www.youtube-nocookie.com https://www.soundcloud.com https://w.soundcloud.com; media-src 'self' https: blob:; object-src 'none'");
  // A malformed Host header must get a 400, not an uncaught URL error that stops the server.
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || "localhost"}`); }
  catch { return sendJson(res, 400, { error: "Bad request." }); }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin), hosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
      if (parsed.protocol === "http:" && parsed.hostname === url.hostname && hosts.has(url.hostname)) {
        res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS"); res.setHeader("Access-Control-Allow-Headers", "Content-Type"); res.setHeader("Vary", "Origin");
      }
    } catch {}
  }
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  try {
    if (req.method === "GET" && ["/health", "/api/health"].includes(url.pathname)) return sendJson(res, 200, { ok: true, service: "orbit-chat", release: "turbochat-21", features: { messageReplies: true, messageDeliveryIds: true, messageEdit: true, safeSelfCleanup: true, serverManagement: true } });
    if (req.method === "GET" && url.pathname === "/api/events") return live(req, res, url);
    if (req.method === "GET" && url.pathname === "/api/me") { const user = userFor(req); const safe = safeUser(user); if (safe) safe.isAdmin = isAdminUser(user, req); return sendJson(res, 200, { user: safe, isAdmin: isAdminUser(user, req), sessionEnded: staleSession(req, user) }); }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith(profile.MANAGED_IMAGE_PATH)) {
      const id = profile.managedImageIdFromUrl(url.pathname);
      const image = id ? readProfileImage(id) : null;
      if (!image) return sendJson(res, 404, { error: "Image not found." });
      if (image.meta.kind === "banner") {
        const owner = store.users.find(item => item.id === image.meta.ownerId);
        if (!owner) return sendJson(res, 404, { error: "Image not found." });
        const viewer = userFor(req);
        const viewerKey = viewer ? `user-${viewer.id}` : identity(req, { guestId: url.searchParams.get("guestId") });
        const ownerKey = `user-${owner.id}`;
        const isSelf = viewerKey === ownerKey;
        const blocked = !isSelf && social.blockedBetween(store, viewerKey, ownerKey);
        const isFriend = !isSelf && !blocked && social.areFriends(store, viewerKey, ownerKey);
        const projection = profile.privacyProjection(owner, { isSelf, isFriend, blocked });
        if (!isSelf && (!projection.allowed || blocked)) return sendJson(res, 403, { error: "This image is private." });
      }
      const headers = { "Content-Type": image.meta.contentType, "Content-Length": image.bytes.length, "Cache-Control": "no-store", "Content-Disposition": "inline" };
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      return res.end(image.bytes);
    }
    if (req.method === "POST" && url.pathname === "/api/presence") {
      const data = await readBody(req), who = identity(req, data), user = userFor(req);
      const presenceEntry = rateWindow(`presence:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 240);
      if (rejectWhenLimited(res, presenceEntry)) return;
      presenceEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      const previous = presenceEntries.get(who);
      const entry = { id: who, name: user?.name || text(data.guestName, 32) || "Guest", emoji: user?.emoji || "✦", avatarUrl: user?.avatarUrl || "", about: user?.about || "", status: user?.status || "online", registered: !!user, seenAt: Date.now() };
      presenceEntries.set(who, entry);
      for (const peer of voicePeers.values()) if (peer.who === who) peer.seenAt = entry.seenAt;
      // A heartbeat that changes nothing needs no broadcast; the entry still refreshes its expiry.
      if (!previous || previous.name !== entry.name || previous.emoji !== entry.emoji || previous.avatarUrl !== entry.avatarUrl || previous.about !== entry.about || previous.status !== entry.status || previous.registered !== entry.registered) presence();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/updates") {
      expireVoicePeers();
      const after = Number(url.searchParams.get("after")) || 0, peerId = safeId(url.searchParams.get("peerId"));
      const who = identity(req, { guestId: url.searchParams.get("guestId") });
      // A signal reaches only the target peer, and only while that peer belongs to the caller.
      const events = eventLog.filter(event => event.seq > after && (event.type !== "signal" || (event.to === peerId && voicePeers.get(peerId)?.who === who && voicePeers.get(peerId)?.room === event.room)) && (event.type !== "server" || !Array.isArray(event.server?.memberKeys) || (!!who && event.server.memberKeys.includes(who))) && eventVisible({ memberKey: who }, event)).map(event => publicEvent(event, who));
      return sendJson(res, 200, { events, nextSeq: nextEventSeq, members: publicMembers(who), registeredCount: registeredCount() });
    }
    if (req.method === "GET" && url.pathname === "/api/bootstrap") {
      const who = identity(req, { guestId: url.searchParams.get("guestId") });
      const channel = safeId(url.searchParams.get("channel")) || "global";
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server from its invite link first." });
      return sendJson(res, 200, { messages: (store.messages[channel] || []).slice(-250).map(item => publicMessage(item, who, channel)), rooms: store.rooms.map(item => publicParty(item, who)), parties: store.parties.filter(item => roomMember(item, who)).map(item => publicParty(item, who)), servers: (store.servers || []).filter(item => roomMember(item, who)).map(item => publicServer(item, who)), serverTemplates: manage.templateSummaries(), discoveryCategories: [...manage.DISCOVERY_CATEGORIES], music: store.music, members: publicMembers(who), registeredCount: registeredCount(), memberGoal, features: { messageReplies: true, messageDeliveryIds: true, messageEdit: true, safeSelfCleanup: true, serverManagement: true }, eventSeq: nextEventSeq });
    }
    if (req.method === "GET" && url.pathname === "/api/messages") {
      const channel = safeId(url.searchParams.get("channel")) || "global", who = identity(req, { guestId: url.searchParams.get("guestId") });
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server from its invite link first." });
      return sendJson(res, 200, { messages: (store.messages[channel] || []).slice(-250).map(item => publicMessage(item, who, channel)) });
    }
    if (req.method === "POST" && url.pathname === "/api/messages") {
      const data = await readBody(req), channel = safeId(data.channel) || "global", content = text(data.text, 700), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const writeEntry = rateWindow(`write:${req.socket.remoteAddress || "unknown"}`, 60 * 1000, 120);
      if (rejectWhenLimited(res, writeEntry)) return;
      writeEntry.count++;
      if (typeof data.text === "string" && data.text.trim().length > 700) return sendJson(res, 400, { error: "Use 700 characters or fewer to send." });
      if (!content) return sendJson(res, 400, { error: "Write a message first." });
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server from its invite link first." });
      const conversation = conversationForChannel(channel);
      if (conversation) {
        const writeError = social.conversationWriteError(store, conversation, who);
        if (writeError) return sendJson(res, writeError.status, { error: writeError.error });
      } else if (!canPostChannel(channel, who)) return sendJson(res, 403, { error: "Only the server owner can post in announcement channels." });
      const clientMessageId = data.clientMessageId === undefined ? "" : safeId(data.clientMessageId);
      if (data.clientMessageId !== undefined && !clientMessageId) return sendJson(res, 400, { error: "Use a valid message delivery ID." });
      const targetId = data.replyTo === undefined || data.replyTo === "" ? "" : safeId(data.replyTo);
      if (data.replyTo !== undefined && data.replyTo !== "" && !targetId) return sendJson(res, 400, { error: "Choose a valid message to reply to." });
      const messageId = clientMessageId ? `delivery-${crypto.createHash("sha256").update(JSON.stringify([who, channel, clientMessageId])).digest("hex")}` : crypto.randomUUID();
      if (clientMessageId && store.deletedMessages?.[channel]?.[messageId]) return sendJson(res, 409, { error: "That message was deleted. Write it again to send a new one." });
      const previous = clientMessageId && (store.messages[channel] || []).find(item => item.id === messageId);
      if (previous) {
        if ((previous.originalText ?? previous.text) !== content || (previous.replyTo?.id || "") !== targetId) return sendJson(res, 409, { error: "This delivery ID was already used for another message. Send changed text as a new message." });
        return sendJson(res, 200, { message: publicMessage(previous, who, channel), replayed: true });
      }
      let replyTo;
      if (targetId) {
        const target = (store.messages[channel] || []).find(item => item.id === targetId);
        if (!target) return sendJson(res, 400, { error: "That message is no longer available in this conversation. Choose another message to reply to." });
        replyTo = { id: target.id, user: text(target.user, 32) || "Guest", text: text(target.text, 180) };
      }
      const message = { id: messageId, user: user?.name || text(data.guestName, 32) || "Guest", userId: user?.id || "", registered: !!user, authorKey: who, emoji: user?.emoji || "✦", text: content, reactions: {}, createdAt: new Date().toISOString(), ...(clientMessageId ? { clientMessageId } : {}) };
      if (replyTo) message.replyTo = replyTo;
      store.messages[channel] ||= []; store.messages[channel].push(message); store.messages[channel] = store.messages[channel].slice(-250);
      if (conversation) social.markRead(conversation, who, message.id);
      persist();
      broadcast({ type: "message", channel, message }, item => eventVisible(item, { type: "message", channel }));
      if (conversation) notifyConversationRead(conversation, who, message.id);
      return sendJson(res, 201, { message: publicMessage(message, who, channel) });
    }
    if (req.method === "POST" && ["/api/messages/edit", "/api/messages/delete"].includes(url.pathname)) {
      const data = await readBody(req), channel = safeId(data.channel) || "global", who = identity(req, data), user = userFor(req), removing = url.pathname.endsWith("/delete");
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const writeEntry = rateWindow(`write:${req.socket.remoteAddress || "unknown"}`, 60 * 1000, 120);
      if (rejectWhenLimited(res, writeEntry)) return;
      writeEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server from its invite link first." });
      const messageId = safeId(data.messageId);
      if (!messageId) return sendJson(res, 400, { error: removing ? "Choose a valid message to delete." : "Choose a valid message to edit." });
      const list = store.messages[channel] || [], index = list.findIndex(item => item.id === messageId);
      if (index < 0) return sendJson(res, 404, { error: "That message is no longer here." });
      const message = list[index];
      if (!message.authorKey || message.authorKey !== who) return sendJson(res, 403, { error: removing ? "You can delete only your own messages." : "You can edit only your own messages." });
      if (removing) {
        list.splice(index, 1);
        store.deletedMessages ||= {}; store.deletedMessages[channel] ||= {};
        store.deletedMessages[channel][messageId] = Date.now();
        const kept = Object.keys(store.deletedMessages[channel]);
        for (const key of kept.slice(0, Math.max(0, kept.length - 250))) delete store.deletedMessages[channel][key];
        persist();
        broadcast({ type: "message-delete", channel, messageId }, item => eventVisible(item, { type: "message", channel }));
        return sendJson(res, 200, { ok: true });
      }
      if (typeof data.text === "string" && data.text.trim().length > 700) return sendJson(res, 400, { error: "Use 700 characters or fewer to send." });
      const content = text(data.text, 700);
      if (!content) return sendJson(res, 400, { error: "Write a message first." });
      if (message.text !== content) {
        if (message.originalText === undefined) message.originalText = message.text;
        message.text = content; message.editedAt = new Date().toISOString(); persist();
        broadcast({ type: "message-edit", channel, messageId, text: content, editedAt: message.editedAt }, item => eventVisible(item, { type: "message", channel }));
      }
      return sendJson(res, 200, { message: publicMessage(message, who, channel) });
    }
    if (req.method === "POST" && url.pathname === "/api/typing") {
      const data = await readBody(req), channel = safeId(data.channel) || "global", who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const writeEntry = rateWindow(`write:${req.socket.remoteAddress || "unknown"}`, 60 * 1000, 120);
      if (rejectWhenLimited(res, writeEntry)) return;
      writeEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server before typing there." });
      const typingConversation = conversationForChannel(channel);
      if (typingConversation) {
        const writeError = social.conversationWriteError(store, typingConversation, who);
        if (writeError) return sendJson(res, writeError.status, { error: writeError.error });
      } else if (!canPostChannel(channel, who)) return sendJson(res, 403, { error: "Only the server owner can post in announcement channels." });
      const message = { type: data.typing ? "typing" : "typing-stop", channel, id: who, name: user?.name || text(data.guestName, 32) || "Guest", emoji: user?.emoji || "✦", avatarUrl: user?.avatarUrl || "" };
      broadcast(message, item => item.memberKey !== who && eventVisible(item, { type: "message", channel }));
      return sendJson(res, 202, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/reactions") {
      const data = await readBody(req), channel = safeId(data.channel) || "global", who = identity(req, data), messageId = safeId(data.messageId), emoji = text(data.emoji, 8), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const writeEntry = rateWindow(`write:${req.socket.remoteAddress || "unknown"}`, 60 * 1000, 120);
      if (rejectWhenLimited(res, writeEntry)) return;
      writeEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      if (!emoji || reservedKeys.has(emoji)) return sendJson(res, 400, { error: "Choose an emoji to react with." });
      if (!canReadChannel(channel, who)) return sendJson(res, 403, { error: "Join this server from its invite link first." });
      const reactionConversation = conversationForChannel(channel);
      if (reactionConversation) {
        const writeError = social.conversationWriteError(store, reactionConversation, who);
        if (writeError) return sendJson(res, writeError.status, { error: writeError.error });
      }
      const message = (store.messages[channel] || []).find(item => item.id === messageId);
      if (!message) return sendJson(res, 404, { error: "That message is no longer here." });
      message.reactions ||= {}; message.reactions[emoji] ||= [];
      const list = message.reactions[emoji], index = list.findIndex(item => item.id === who);
      if (index >= 0) list.splice(index, 1); else list.push({ id: who, name: user?.name || text(data.guestName, 32) || "Guest" });
      if (!list.length) delete message.reactions[emoji];
      persist(); broadcast({ type: "reaction", channel, messageId, reactions: message.reactions }, item => eventVisible(item, { type: "message", channel }));
      return sendJson(res, 200, { reactions: publicReactions(message.reactions, who) });
    }
    if (req.method === "GET" && url.pathname === "/api/social") {
      const user = userFor(req);
      return sendJson(res, 200, user ? userSocialView(user) : guestSocialView());
    }
    if (req.method === "POST" && url.pathname === "/api/friends/request") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to add friends." });
      if (!socialLimit(req, res)) return;
      const query = text(data.query, 120);
      let target = null;
      if (query) {
        const code = social.normalizeFriendCode(query);
        if (code) target = store.users.find(item => social.friendCodeFor(item.id) === code) || null;
        else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query.toLowerCase())) target = store.users.find(item => item.email === query.toLowerCase()) || null;
      } else if (data.userId !== undefined) {
        const targetKey = accountKeyFromPublicId(safeId(data.userId));
        target = targetKey ? userByKey(targetKey) : null;
      } else {
        return sendJson(res, 400, { error: "Enter an email, friend code, or choose a profile." });
      }
      if (!target) return sendJson(res, 404, { error: query ? "No account matches that email or friend code." : "That account was not found." });
      const result = social.sendFriendRequest(store, `user-${user.id}`, `user-${target.id}`, () => crypto.randomUUID(), undefined, target);
      if (result.error) return sendJson(res, result.status, { error: result.error });
      persist(); notifySocial([`user-${user.id}`, `user-${target.id}`]);
      return sendJson(res, result.accepted ? 200 : 201, { accepted: !!result.accepted, social: userSocialView(user) });
    }
    if (req.method === "POST" && ["/api/friends/accept", "/api/friends/decline", "/api/friends/cancel"].includes(url.pathname)) {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage friend requests." });
      if (!socialLimit(req, res)) return;
      const requestId = safeId(data.requestId);
      if (!requestId) return sendJson(res, 400, { error: "Choose a friend request." });
      const actor = `user-${user.id}`, makeId = () => crypto.randomUUID();
      const outcome = url.pathname.endsWith("/accept") ? social.acceptFriendRequest(store, requestId, actor, makeId) : url.pathname.endsWith("/decline") ? social.declineFriendRequest(store, requestId, actor) : social.cancelFriendRequest(store, requestId, actor);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      const other = outcome.from || outcome.to || "";
      persist(); notifySocial([actor, other]);
      return sendJson(res, 200, { social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/friends/remove") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage friends." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, friendKey = friendKeyFromPublicId(actor, data.friendId !== undefined ? data.friendId : data.userId);
      if (!friendKey) return sendJson(res, 404, { error: "You are not friends with this person." });
      const outcome = social.removeFriendship(store, actor, friendKey);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      persist(); notifySocial([actor, friendKey]);
      return sendJson(res, 200, { social: userSocialView(user) });
    }
    if (req.method === "POST" && ["/api/friends/block", "/api/friends/unblock"].includes(url.pathname)) {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage blocked accounts." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, publicId = safeId(data.userId !== undefined ? data.userId : data.friendId);
      const targetKey = url.pathname.endsWith("/block") ? accountKeyFromPublicId(publicId) : ((store.blocks || []).find(item => item.blocker === actor && publicMemberId(item.blocked) === publicId)?.blocked || accountKeyFromPublicId(publicId));
      if (!targetKey) return sendJson(res, 404, { error: "That account was not found." });
      const outcome = url.pathname.endsWith("/block") ? social.blockUser(store, actor, targetKey, () => crypto.randomUUID()) : social.unblockUser(store, actor, targetKey);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      persist(); notifySocial([actor, targetKey]);
      return sendJson(res, 200, { social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/dm") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to send direct messages." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, targetKey = accountKeyFromPublicId(data.userId);
      if (!targetKey) return sendJson(res, 404, { error: "That account was not found." });
      const outcome = social.ensureDirectConversation(store, actor, targetKey, () => crypto.randomUUID());
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      if (outcome.created) { persist(); notifySocial([actor, targetKey]); }
      return sendJson(res, outcome.created ? 201 : 200, { conversation: publicConversation(outcome.conversation, actor), social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/group") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to create group chats." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`;
      const memberIds = Array.isArray(data.memberIds) ? data.memberIds.slice(0, 60) : [];
      const memberKeys = memberIds.map(id => accountKeyFromPublicId(id));
      if (memberKeys.some(key => !key)) return sendJson(res, 400, { error: "Choose valid accounts for the group." });
      const outcome = social.createGroupConversation(store, actor, data.name, memberKeys, () => crypto.randomUUID());
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      persist(); notifySocial(outcome.conversation.memberKeys);
      return sendJson(res, 201, { conversation: publicConversation(outcome.conversation, actor), social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/update") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage conversations." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, conversation = social.findConversation(store, safeId(data.conversationId));
      if (!conversation) return sendJson(res, 404, { error: "That conversation is no longer available." });
      const resolveKeys = list => { if (list === undefined) return undefined; if (!Array.isArray(list)) return null; const keys = list.slice(0, 60).map(id => accountKeyFromPublicId(id)); return keys.some(key => !key) ? null : keys; };
      const addKeys = resolveKeys(data.addMemberIds), removeKeys = resolveKeys(data.removeMemberIds);
      if (addKeys === null || removeKeys === null) return sendJson(res, 400, { error: "Choose valid accounts for the group." });
      const changes = {};
      if (data.name !== undefined) changes.name = data.name;
      if (addKeys !== undefined) changes.addKeys = addKeys;
      if (removeKeys !== undefined) changes.removeKeys = removeKeys;
      if (typeof data.readReceipts === "boolean") changes.readReceipts = data.readReceipts;
      const outcome = social.updateConversation(store, conversation, actor, changes);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      const list = store.messages[conversation.id] || [], latestId = list[list.length - 1]?.id || "";
      let receiptsAdvanced = false;
      if (outcome.readReceiptsChanged && data.readReceipts === true && latestId) { social.markRead(conversation, actor, latestId); receiptsAdvanced = true; }
      persist(); notifySocial([...new Set([...conversation.memberKeys, ...outcome.removedKeys])]);
      if (receiptsAdvanced) notifyConversationRead(conversation, actor, latestId);
      return sendJson(res, 200, { conversation: publicConversation(conversation, actor), social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/leave") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage conversations." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, conversation = social.findConversation(store, safeId(data.conversationId));
      const outcome = social.leaveGroup(store, conversation, actor);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      persist(); notifySocial([...conversation.memberKeys, actor]);
      return sendJson(res, 200, { social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/delete") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to manage conversations." });
      if (!socialLimit(req, res)) return;
      const actor = `user-${user.id}`, conversation = social.findConversation(store, safeId(data.conversationId));
      const outcome = social.deleteGroup(store, conversation, actor);
      if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
      delete store.messages[conversation.id]; if (store.deletedMessages) delete store.deletedMessages[conversation.id];
      persist(); notifySocial(outcome.recipients);
      return sendJson(res, 200, { social: userSocialView(user) });
    }
    if (req.method === "POST" && url.pathname === "/api/conversations/read") {
      const data = await readBody(req), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!user) return sendJson(res, 401, { error: "Sign in to read direct messages." });
      if (!socialLimit(req, res, "conversation-read", 600)) return;
      const actor = `user-${user.id}`, conversation = social.findConversation(store, safeId(data.conversationId));
      if (!conversation) return sendJson(res, 404, { error: "That conversation is no longer available." });
      if (!(conversation.memberKeys || []).includes(actor)) return sendJson(res, 403, { error: "You are not a participant in this conversation." });
      const list = store.messages[conversation.id] || [], messageId = data.messageId === undefined || data.messageId === "" ? (list[list.length - 1]?.id || "") : safeId(data.messageId);
      if (messageId && !list.some(item => item.id === messageId)) return sendJson(res, 404, { error: "That message is no longer in this conversation." });
      const read = social.markRead(conversation, actor, messageId);
      persist(); notifySocial([actor]); if (messageId) notifyConversationRead(conversation, actor, messageId);
      return sendJson(res, 200, { read, social: userSocialView(user) });
    }
    if (req.method === "POST" && ["/api/rooms", "/api/parties"].includes(url.pathname)) {
      const data = await readBody(req), party = url.pathname.endsWith("parties"), name = text(data.name, 42), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const spaceEntry = rateWindow(`space:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, spaceEntry)) return;
      spaceEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Refresh the page and try again." });
      if (name.length < 2) return sendJson(res, 400, { error: "Give the room a name with at least two characters." });
      const inviteCode = party ? crypto.randomBytes(18).toString("base64url") : "";
      const room = { id: `${party ? "party" : "room"}-${crypto.randomUUID()}`, name, title: name, topic: text(data.topic, 100), emoji: party ? "✦" : "✳", color: party ? "#8069bd" : "#3c998b", type: party ? "party" : "channel", owner: userFor(req)?.name || text(data.owner, 32) || "Guest", memberKeys: [who], inviteCode, createdAt: new Date().toISOString() };
      if (party) room.ownerId = user?.id || who;
      (party ? store.parties : store.rooms).unshift(room); persist();
      const publicRoom = publicParty(room, who);
      broadcast({ type: "room", room: eventRoom(room) });
      return sendJson(res, 201, { room: publicRoom, inviteCode });
    }
    if (req.method === "POST" && url.pathname === "/api/servers") {
      const data = await readBody(req), who = identity(req, data), name = text(data.name, 42), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const spaceEntry = rateWindow(`space:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, spaceEntry)) return;
      spaceEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Reconnect to TurboChat and try again." });
      if (name.length < 2) return sendJson(res, 400, { error: "Server names need at least two characters." });
      const templateKey = text(data.template, 20);
      let template = null;
      if (templateKey) {
        template = manage.createServerFromTemplate(templateKey, () => crypto.randomUUID());
        if (!template) return sendJson(res, 400, { error: "Choose a valid server template." });
      }
      const server = {
        id: `server-${crypto.randomUUID()}`, name,
        description: text(data.description, 200) || template?.description || "",
        emoji: text(data.emoji, 8) || template?.emoji || "✳",
        banner: "",
        welcome: template?.welcome || `Welcome to ${name}! Say hello, share what you love, and make yourself at home.`,
        discoverable: false,
        discoveryCategory: template?.discoveryCategory || "communities",
        tags: template ? [...template.tags] : [],
        membersCanInvite: true,
        categories: template?.categories || [],
        ownerId: user?.id || who, memberKeys: [who],
        memberProfiles: { [who]: memberProfile(who, user, data) },
        inviteCode: crypto.randomBytes(18).toString("base64url"),
        channels: template?.channels || manage.defaultServerChannels(() => crypto.randomUUID()),
        createdAt: new Date().toISOString()
      };
      manage.normalizeServer(server);
      store.servers.unshift(server); persist(); broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 201, { server: publicServer(server, who), inviteCode: server.inviteCode });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/join") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.id)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const joinEntry = rateWindow(`join:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, joinEntry)) return;
      joinEntry.count++;
      if (!server || !who || !data.inviteCode || data.inviteCode !== server.inviteCode) return sendJson(res, 404, { error: "This server invite is invalid or expired." });
      if (!server.memberKeys.includes(who)) server.memberKeys.push(who);
      server.memberProfiles ||= {};
      if (!server.memberProfiles[who]) server.memberProfiles[who] = memberProfile(who, user, data);
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/invite") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.id)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const inviteEntry = rateWindow(`invite:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, inviteEntry)) return;
      inviteEntry.count++;
      if (!server || !roomMember(server, who)) return sendJson(res, 403, { error: "Join that server before inviting people." });
      if (!manage.ownsServer(server, who) && server.membersCanInvite === false) return sendJson(res, 403, { error: "Only the server owner can invite people to this server." });
      server.inviteCode = crypto.randomBytes(18).toString("base64url"); persist(); return sendJson(res, 200, { inviteCode: server.inviteCode });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/settings") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!manageLimit(req, res)) return;
      if (!server || !manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can change server settings." });
      const updated = manage.applyServerSettings(server, data);
      if (updated.error) return sendJson(res, 400, { error: updated.error });
      Object.assign(server, updated.server); persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/categories") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!manageLimit(req, res)) return;
      if (!server || !manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can change server categories." });
      const updated = manage.updateCategories(server, data.categories, () => crypto.randomUUID());
      if (updated.error) return sendJson(res, 400, { error: updated.error });
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/channels") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const spaceEntry = rateWindow(`space:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, spaceEntry)) return;
      spaceEntry.count++;
      if (!server || !roomMember(server, who)) return sendJson(res, 403, { error: "Join that server before adding a channel." });
      if (!manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can add channels." });
      const created = manage.createChannel(server, data, () => crypto.randomUUID(), ids => resolveMemberIds(server, ids));
      if (created.error) return sendJson(res, created.status || 400, { error: created.error });
      server.channels.push(created.channel); persist(); broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 201, { channel: manage.publicChannel(server, created.channel, who, publicMemberId), server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/channels/update") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!manageLimit(req, res)) return;
      if (!server || !manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can edit channels." });
      const updated = manage.updateChannel(server, { ...data, channelId: safeId(data.channelId) }, ids => resolveMemberIds(server, ids));
      if (updated.error) return sendJson(res, updated.status || 400, { error: updated.error });
      if (updated.channel.type !== "voice") removeVoicePeers(updated.channel.id, () => false);
      else removeVoicePeers(updated.channel.id);
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { channel: manage.publicChannel(server, updated.channel, who, publicMemberId), server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/channels/delete") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!manageLimit(req, res)) return;
      if (!server || !manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can delete channels." });
      const removed = manage.deleteChannel(server, safeId(data.channelId));
      if (removed.error) return sendJson(res, removed.status || 400, { error: removed.error });
      delete store.messages[removed.channel.id];
      if (store.deletedMessages) delete store.deletedMessages[removed.channel.id];
      removeVoicePeers(removed.channel.id, () => false);
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { ok: true, channelId: removed.channel.id, server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/channels/reorder") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.serverId)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      if (!manageLimit(req, res)) return;
      if (!server || !manage.ownsServer(server, who)) return sendJson(res, 403, { error: "Only the server owner can reorder channels." });
      const updated = manage.reorderChannels(server, data.channels);
      if (updated.error) return sendJson(res, 400, { error: updated.error });
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { server: publicServer(server, who) });
    }
    if (req.method === "GET" && url.pathname === "/api/servers/discover") {
      const who = identity(req, { guestId: url.searchParams.get("guestId") });
      const query = text(url.searchParams.get("q"), 60).toLowerCase(), category = text(url.searchParams.get("category"), 20);
      if (category && !manage.DISCOVERY_CATEGORIES.includes(category)) return sendJson(res, 400, { error: "Choose a valid discovery category." });
      const servers = (store.servers || []).filter(server => server.discoverable === true)
        .filter(server => !category || server.discoveryCategory === category)
        .filter(server => !query || `${server.name} ${server.description || ""} ${(server.tags || []).join(" ")}`.toLowerCase().includes(query))
        .sort((a, b) => (b.memberKeys?.length || 0) - (a.memberKeys?.length || 0) || String(a.name).localeCompare(String(b.name)))
        .slice(0, 60).map(server => manage.publicDiscoveryServer(server, who));
      return sendJson(res, 200, { servers, categories: [...manage.DISCOVERY_CATEGORIES], templates: manage.templateSummaries() });
    }
    if (req.method === "POST" && url.pathname === "/api/servers/discover/join") {
      const data = await readBody(req), server = (store.servers || []).find(item => item.id === safeId(data.id)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const joinEntry = rateWindow(`join:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, joinEntry)) return;
      joinEntry.count++;
      if (!who) return sendJson(res, 400, { error: "Reconnect to TurboChat and try again." });
      if (!server) return sendJson(res, 404, { error: "This server is no longer open in discovery." });
      if (server.discoverable !== true) return sendJson(res, 403, { error: "This server is not open to discovery." });
      if (!server.memberKeys.includes(who)) server.memberKeys.push(who);
      server.memberProfiles ||= {};
      if (!server.memberProfiles[who]) server.memberProfiles[who] = memberProfile(who, user, data);
      persist();
      broadcast({ type: "server", serverId: server.id, server: eventServer(server) }, item => roomMember(server, item.memberKey));
      return sendJson(res, 200, { server: publicServer(server, who) });
    }
    if (req.method === "POST" && url.pathname === "/api/parties/join") {
      const data = await readBody(req), room = store.parties.find(item => item.id === safeId(data.id)), who = identity(req, data), user = userFor(req);
      if (staleSession(req, user)) return sendJson(res, 401, { error: signedOutError });
      const joinEntry = rateWindow(`join:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, joinEntry)) return;
      joinEntry.count++;
      if (!room || !who || !data.inviteCode || data.inviteCode !== room.inviteCode) return sendJson(res, 404, { error: "This party invite is invalid or expired." });
      if (!room.memberKeys.includes(who)) room.memberKeys.push(who);
      persist(); const publicRoom = publicParty(room, who);
      broadcast({ type: "room", room: eventRoom(room) }, connection => roomMember(room, connection.memberKey));
      return sendJson(res, 200, { room: publicRoom });
    }
    if (req.method === "POST" && url.pathname === "/api/parties/delete") {
      const data = await readBody(req), user = userFor(req);
      if (!user) return sendJson(res, 401, { error: "Sign in to manage your own private party." });
      const room = store.parties.find(item => item.id === safeId(data.id));
      if (!room || deletions.parties[room.id]) return sendJson(res, 404, { error: "That party is no longer available." });
      if (!room.ownerId) return sendJson(res, 409, { error: "Legacy parties cannot be deleted automatically." });
      if (room.ownerId !== user.id) return sendJson(res, 403, { error: "Only the account that created this party can delete it." });
      if (data.confirmName !== room.name) return sendJson(res, 400, { error: "Type the party name exactly to confirm." });
      if ((room.memberKeys || []).some(key => key !== `user-${user.id}`) || (store.messages[room.id] || []).some(message => message.userId !== user.id)) return sendJson(res, 409, { error: "This party has other people or their messages. It cannot be deleted here." });
      deletions.parties[room.id] = true; persistDeletions();
      store.parties = store.parties.filter(item => item.id !== room.id); delete store.messages[room.id]; if (store.deletedMessages) delete store.deletedMessages[room.id];
      for (const [peerId, peer] of voicePeers) if (peer.room === room.id) { peer.audioSocket?.end(); voicePeers.delete(peerId); }
      persist(); broadcast({ type: "room-delete", roomId: room.id, recipients: [`user-${user.id}`] }); return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/music") {
      const data = await readBody(req), rawUrl = text(data.url, 1000), title = text(data.title, 100); let parsed;
      if (staleSession(req, userFor(req))) return sendJson(res, 401, { error: signedOutError });
      const musicEntry = rateWindow(`music:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, musicEntry)) return;
      musicEntry.count++;
      try { parsed = new URL(rawUrl); } catch { return sendJson(res, 400, { error: "Paste a valid audio, YouTube, or SoundCloud link." }); }
      if (!["http:", "https:"].includes(parsed.protocol)) return sendJson(res, 400, { error: "Use an HTTP or HTTPS link." });
      const audio = /\.(mp3|m4a|ogg|oga|wav|aac|flac|opus)(?:$|\?)/i.test(parsed.pathname + parsed.search);
      if (!audio && !/(^|\.)youtube\.com$|^youtu\.be$|(^|\.)soundcloud\.com$/.test(parsed.hostname)) return sendJson(res, 400, { error: "Use a YouTube, SoundCloud, or direct audio file link." });
      store.music = { url: parsed.toString(), title: title || parsed.hostname, submittedBy: userFor(req)?.name || text(data.guestName, 32) || "Guest", createdAt: new Date().toISOString() };
      persist(); broadcast({ type: "music", track: store.music }); return sendJson(res, 200, { track: store.music });
    }
    if (req.method === "POST" && url.pathname === "/api/register") {
      const data = await readBody(req), name = text(data.name, 32), email = text(data.email, 120).toLowerCase(), password = typeof data.password === "string" ? data.password : "";
      if (name.length < 2) return sendJson(res, 400, { error: "Choose a name with at least two characters." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: "Enter a valid email address." });
      if (password.length < 8 || password.length > 128) return sendJson(res, 400, { error: "Use a password between 8 and 128 characters." });
      const registerKey = `register:${req.socket.remoteAddress || "unknown"}`;
      const registerEntry = rateWindow(registerKey, 10 * 60 * 1000, 20);
      if (rejectWhenLimited(res, registerEntry)) return;
      registerEntry.count++;
      // Count duplicate-email attempts too, so registration cannot probe which emails exist.
      if (store.users.some(item => item.email === email)) return sendJson(res, 409, { error: "That email already has an account. Sign in instead." });
      const salt = crypto.randomBytes(16).toString("hex"), hash = (await scrypt(password, salt, 64)).toString("hex");
      // Hashing yields to other requests; recheck before claiming the email.
      if (store.users.some(item => item.email === email)) return sendJson(res, 409, { error: "That email already has an account. Sign in instead." });
      profile.reconcileUsernames(store.users);
      const user = { id: crypto.randomUUID(), name, email, salt, passwordHash: hash, emoji: [...name][0].toUpperCase(), about: "", status: "online", createdAt: new Date().toISOString() };
      profile.ensureProfile(user);
      user.username = profile.uniqueUsername(store.users, profile.usernameFromName(name));
      profile.ensureProfile(user);
      migrateGuestMemberships(data.guestId, user.id);
      store.users.push(user); const token = createSession(req, user.id); presence();
      return sendJson(res, 201, { user: safeUser(user) }, { "Set-Cookie": cookieHeader(token, req) });
    }
    if (req.method === "POST" && url.pathname === "/api/login") {
      const data = await readBody(req), email = text(data.email, 120).toLowerCase(), password = typeof data.password === "string" ? data.password : "", user = store.users.find(item => item.email === email);
      const loginKey = `login:${req.socket.remoteAddress || "unknown"}`;
      const loginEntry = rateWindow(loginKey, 10 * 60 * 1000, 10);
      if (rejectWhenLimited(res, loginEntry)) return;
      const candidate = user && !deletions.users[user.id] ? user : null;
      // Hash even for unknown emails so response time does not reveal which emails have accounts.
      const attemptHash = candidate && password.length <= 128 ? await scrypt(password, candidate.salt, 64) : await scrypt(password, dummySalt, 64);
      if (!candidate || password.length > 128 || !attemptHash.equals(Buffer.from(candidate.passwordHash, "hex")) || deletions.users[candidate.id]) { loginEntry.count++; return sendJson(res, 401, { error: "Email or password didn’t match." }); }
      profile.ensureProfile(candidate);
      if (activeSuspension(candidate)) { loginEntry.count++; return sendJson(res, 403, { error: `Account suspended until ${candidate.suspension.until}.` }); }
      loginEntry.count = 0;
      migrateGuestMemberships(data.guestId, user.id); if (data.guestId) persist();
      const token = createSession(req, user.id); return sendJson(res, 200, { user: safeUser(user) }, { "Set-Cookie": cookieHeader(token, req) });
    }
    if (req.method === "POST" && url.pathname === "/api/logout") {
      const token = cookie(req, "orbit_session"), key = token && sessionKey(token);
      const prior = userFor(req);
      if (key) {
        // Only a live session needs a store write. Unknown or expired cookies just clear the cookie.
        if (store.sessions && Object.hasOwn(store.sessions, key)) { delete store.sessions[key]; persist(); }
        for (const [peerId, peer] of [...online]) if (peer.sessionKey === key) { peer.res.end(); online.delete(peerId); }
      }
      if (prior) {
        const whoKey = `user-${prior.id}`;
        presenceEntries.delete(whoKey);
        for (const [peerId, peer] of voicePeers) if (peer.who === whoKey) { peer.audioSocket?.end(); voicePeers.delete(peerId); voiceUpdate(peer.room); }
        presence();
      }
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": cookieHeader("", req).replace("Max-Age=2592000", "Max-Age=0") });
    }
    if (req.method === "POST" && url.pathname === "/api/account/delete") {
      const data = await readBody(req), user = userFor(req);
      if (!user) return sendJson(res, 401, { error: "Sign in before deleting an unused account." });
      // Each check runs scrypt, so bound password guesses per client address.
      const deleteEntry = rateWindow(`delete-account:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 20);
      if (rejectWhenLimited(res, deleteEntry)) return;
      deleteEntry.count++;
      if (data.confirmation !== "DELETE") return sendJson(res, 400, { error: "Type DELETE exactly to confirm." });
      const password = typeof data.password === "string" ? data.password : "";
      if (!password || password.length > 128 || !(await scrypt(password, user.salt, 64)).equals(Buffer.from(user.passwordHash, "hex"))) return sendJson(res, 401, { error: "Your current password did not match." });
      const memberKey = `user-${user.id}`;
      if (social.socialTouchesUser(store, memberKey) || [...store.parties, ...store.servers].some(group => roomMember(group, memberKey) || [user.id, memberKey].includes(group.ownerId)) || Object.values(store.messages).some(messages => messages.some(message => message.userId === user.id))) return sendJson(res, 409, { error: "Only unused accounts can be deleted here. Your account still has messages, friends, conversations, a server, or a party." });
      deletions.users[user.id] = true; persistDeletions();
      deleteUserProfileImages(user);
      store.users = store.users.filter(item => item.id !== user.id);
      for (const [key, value] of Object.entries(store.sessions)) if (value.userId === user.id) delete store.sessions[key];
      for (const [peerId, peer] of [...online]) if (peer.memberKey === memberKey) { peer.res.end(); online.delete(peerId); }
      presenceEntries.delete(memberKey);
      for (const [peerId, peer] of voicePeers) if (peer.who === memberKey) { peer.audioSocket?.end(); voicePeers.delete(peerId); voiceUpdate(peer.room); }
      persist(); presence(); return sendJson(res, 200, { ok: true }, { "Set-Cookie": cookieHeader("", req).replace("Max-Age=2592000", "Max-Age=0") });
    }
    if (req.method === "GET" && url.pathname === "/api/profile") {
      const targetPublicId = safeId(url.searchParams.get("userId"));
      if (!targetPublicId) {
        const user = userFor(req); if (!user) return sendJson(res, 401, { error: "Sign in to view your profile." });
        profile.ensureProfile(user);
        const selfKey = `user-${user.id}`;
        const selfProfile = profile.publicProfile(user, { isSelf: true, online: isOnlineKey(selfKey) });
        selfProfile.id = publicMemberId(selfKey);
        return sendJson(res, 200, { profile: selfProfile, mutualServers: [], friendship: "self", requestId: "", online: selfProfile.online });
      }
      const targetKey = accountKeyFromPublicId(targetPublicId);
      const target = targetKey ? userByKey(targetKey) : null;
      if (!target) return sendJson(res, 404, { error: "That profile is no longer available." });
      profile.ensureProfile(target);
      const viewer = userFor(req);
      const viewerKey = viewer ? `user-${viewer.id}` : identity(req, { guestId: url.searchParams.get("guestId") });
      const isSelf = viewerKey === targetKey;
      const friendship = isSelf ? "self" : friendshipStatus(store, viewerKey, targetKey);
      const blocked = !isSelf && social.blockedBetween(store, viewerKey, targetKey);
      if (blocked) return sendJson(res, 403, { error: "This profile is not available." });
      const isFriend = friendship === "friends";
      const online = isOnlineKey(targetKey);
      const context = { isSelf, isFriend, blocked, online };
      const projection = profile.privacyProjection(target, context);
      if (!projection.allowed) return sendJson(res, 403, { error: "This profile is private." });
      const publicView = profile.publicProfile(target, context);
      publicView.id = targetPublicId;
      const mutualServers = (projection.canSeeMutualServers && viewerKey && !isSelf) ? (store.servers || []).filter(server => (server.memberKeys || []).includes(viewerKey) && (server.memberKeys || []).includes(targetKey)).map(server => ({ id: server.id, name: server.name, emoji: server.emoji || "✳" })) : [];
      let pendingRequest = null;
      if (friendship === "incoming") pendingRequest = (store.friendRequests || []).find(item => item.to === viewerKey && item.from === targetKey) || null;
      else if (friendship === "outgoing") pendingRequest = (store.friendRequests || []).find(item => item.from === viewerKey && item.to === targetKey) || null;
      return sendJson(res, 200, { profile: publicView, mutualServers, mutualServersHidden: projection.mutualServersHidden, friendship, requestId: pendingRequest?.id || "", online: projection.online });
    }
    if (req.method === "POST" && url.pathname === "/api/profile") {
      const user = userFor(req); if (!user) return sendJson(res, 401, { error: "Sign in to edit your profile." });
      const profileEntry = rateWindow(`profile:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 30);
      if (rejectWhenLimited(res, profileEntry)) return;
      profileEntry.count++;
      const data = await readBody(req, profile.PROFILE_LIMITS.profileBodyBytes);
      const payload = { ...data };
      const prepared = [];
      for (const [field, kind] of [["avatarUrl", "avatar"], ["bannerUrl", "banner"]]) {
        if (typeof payload[field] !== "string") continue;
        const rawValue = payload[field].trim();
        if (!profile.isImageDataUrl(rawValue)) continue;
        const parsed = profile.parseImageInput(rawValue, { kind });
        if (parsed.error) return sendJson(res, parsed.status, { error: parsed.error });
        const id = crypto.randomBytes(16).toString("hex");
        prepared.push({ id, kind, contentType: parsed.contentType, buffer: parsed.buffer, url: profile.managedImageUrl(id) });
        payload[field] = profile.managedImageUrl(id);
      }
      const ownedImageUrl = value => {
        if (prepared.some(item => item.url === value)) return true;
        const id = profile.managedImageIdFromUrl(value);
        if (!id) return false;
        const meta = readProfileImageMeta(id);
        return Boolean(meta && meta.ownerId === user.id);
      };
      profile.reconcileUsernames(store.users);
      const clone = { ...user, privacy: { ...(user.privacy || {}) }, badges: [...(user.badges || [])], cosmeticBadges: [...(user.cosmeticBadges || [])], trustedBadges: [...(user.trustedBadges || [])] };
      const validationError = profile.applyProfileUpdate(clone, payload, { users: store.users, ownedImageUrl });
      if (validationError) return sendJson(res, validationError.status, { error: validationError.error });
      const written = [];
      try {
        for (const item of prepared) { writeProfileImage({ id: item.id, ownerId: user.id, kind: item.kind, contentType: item.contentType, buffer: item.buffer }); written.push(item.id); }
      } catch (error) {
        for (const id of written) deleteProfileImage(id);
        console.error("Profile image save failed:", error.message);
        return sendJson(res, 500, { error: "Your image could not be saved. Try again." });
      }
      const oldAvatar = user.avatarUrl, oldBanner = user.bannerUrl;
      const error = profile.applyProfileUpdate(user, payload, { users: store.users, ownedImageUrl });
      if (error) { for (const item of prepared) deleteProfileImage(item.id); return sendJson(res, error.status, { error: error.error }); }
      for (const [oldUrl, newUrl] of [[oldAvatar, user.avatarUrl], [oldBanner, user.bannerUrl]]) {
        const oldId = profile.managedImageIdFromUrl(oldUrl);
        if (!oldId || oldUrl === newUrl) continue;
        const meta = readProfileImageMeta(oldId);
        if (meta && meta.ownerId === user.id) deleteProfileImage(oldId);
      }
      const profileKey = `user-${user.id}`;
      const sync = { name: user.name, emoji: user.emoji, avatarUrl: user.avatarUrl, about: user.about, status: user.status };
      for (const peer of online.values()) if (peer.memberKey === profileKey) Object.assign(peer, sync);
      const savedPresence = presenceEntries.get(profileKey);
      if (savedPresence) Object.assign(savedPresence, { ...sync, seenAt: Date.now() });
      for (const peer of voicePeers.values()) if (peer.who === profileKey) { peer.name = user.name; peer.seenAt = Date.now(); voiceUpdate(peer.room); }
      persist();
      presence();
      broadcast({ type: "profile", profileId: publicMemberId(profileKey), name: user.name, displayName: user.displayName || user.name, emoji: user.emoji || "✦", avatarUrl: user.avatarUrl || "" });
      const friendKeys = [...new Set((store.friendships || []).filter(item => item.members?.includes(profileKey)).flatMap(item => item.members || []))];
      notifySocial([...friendKeys, profileKey]);
      return sendJson(res, 200, { user: safeUser(user) });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/review") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const query = String(url.searchParams.get("q") || "").toLowerCase().trim();
      const users = (store.users || []).map(item => {
        profile.ensureProfile(item);
        return { id: publicMemberId(`user-${item.id}`), name: item.name, username: item.username, trustedBadges: [...(item.trustedBadges || [])], reviewedTrustedBadges: [...(item.reviewedTrustedBadges || [])] };
      }).filter(item => !query || item.name.toLowerCase().includes(query) || item.username.toLowerCase().includes(query) || item.id.includes(query));
      return sendJson(res, 200, { users });
    }
    if (req.method === "POST" && url.pathname === "/api/admin/trusted-badge") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const data = await readBody(req);
      const publicId = safeId(data.userId);
      const badge = String(data.badge || "").trim();
      const enabled = data.enabled !== false;
      const targetKey = accountKeyFromPublicId(publicId);
      const target = targetKey ? store.users.find(item => `user-${item.id}` === targetKey) : null;
      if (!target) return sendJson(res, 404, { error: "Account not found." });
      if (!profile.TRUSTED_BADGES.includes(badge)) return sendJson(res, 400, { error: "Choose a valid trusted badge." });
      if (admin && publicId === publicMemberId(`user-${admin.id}`)) return sendJson(res, 403, { error: "You cannot grant or revoke trusted badges for your own account." });
      profile.ensureProfile(target);
      profile.setTrustedBadge(target, badge, enabled);
      auditAdmin(admin, enabled ? "grant-trusted-badge" : "revoke-trusted-badge", "user", publicId, badge);
      persist();
      broadcast({ type: "profile", profileId: publicId, name: target.name, displayName: target.displayName || target.name, emoji: target.emoji || "✦", avatarUrl: target.avatarUrl || "" });
      return sendJson(res, 200, { ok: true, user: { id: publicId, trustedBadges: [...(target.trustedBadges || [])] } });
    }
        if (req.method === "POST" && url.pathname === "/api/reports") {
      const user = userFor(req);
      if (!user) return sendJson(res, 401, { error: "Sign in before reporting." });
      const data = await readBody(req);
      const targetType = String(data.targetType || "").trim();
      const targetId = safeId(data.targetId) || text(data.targetId, 120);
      const category = String(data.category || "").trim().toLowerCase();
      const allowedTypes = new Set(["message", "account", "server"]);
      const allowedCategories = new Set(["spam", "harassment", "impersonation", "inappropriate", "scam", "abuse", "other"]);
      if (!allowedTypes.has(targetType)) return sendJson(res, 400, { error: "Choose a valid report target." });
      if (!allowedCategories.has(category)) return sendJson(res, 400, { error: "Choose a valid report category." });
      const details = text(data.details, 500);
      store.reports ||= [];
      const report = { id: crypto.randomUUID(), targetType, targetId, category, details, status: "open", createdAt: new Date().toISOString(), reporterKey: `user-${user.id}`, reporterLabel: "Anonymous reporter", notes: [] };
      if (targetType === "message") {
        for (const channel of Object.keys(store.messages || {})) {
          const msg = (store.messages[channel] || []).find(item => item.id === targetId);
          if (msg) { report.evidence = text(msg.text, 500); report.channel = channel; break; }
        }
      } else if (targetType === "account") {
        const targetUser = (store.users || []).find(item => publicMemberId(`user-${item.id}`) === targetId || item.id === targetId);
        if (targetUser) { profile.ensureProfile(targetUser); report.evidence = `${targetUser.name} (${targetUser.username})`; }
      } else if (targetType === "server") {
        const server = (store.servers || []).find(item => item.id === targetId);
        if (server) report.evidence = `${server.name} (${server.id})`;
      }
      store.reports.unshift(report);
      store.reports = store.reports.slice(0, 1000);
      persist();
      return sendJson(res, 201, { ok: true, report: { id: report.id, status: report.status } });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/overview") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const messages = Object.values(store.messages || {}).reduce((total, list) => total + (Array.isArray(list) ? list.length : 0), 0);
      return sendJson(res, 200, {
        service: "orbit-chat", release: "turbochat-21", timestamp: new Date().toISOString(),
        counts: { registeredAccounts: (store.users || []).length, servers: (store.servers || []).length, conversations: (store.conversations || []).length, messages, onlineMembers: online.size, voicePeers: voicePeers.size, openReports: (store.reports || []).filter(item => item.status === "open").length, auditEntries: (store.adminAudit || []).length },
        storage: { type: "local", dataFile, deletionsFile: deletionFile, imageDirectory: imageDir }
      });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/users") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const query = String(url.searchParams.get("q") || "").toLowerCase().trim();
      const statusFilter = String(url.searchParams.get("status") || "").toLowerCase().trim();
      const users = (store.users || []).map(item => {
        profile.ensureProfile(item);
        const suspended = Boolean(item.suspension?.until && Date.parse(item.suspension.until) > Date.now());
        const accountStatus = suspended ? "suspended" : "active";
        if (statusFilter && statusFilter !== accountStatus) return null;
        const publicId = publicMemberId(`user-${item.id}`);
        if (query && ![item.name, item.username, item.email, publicId].some(value => String(value || "").toLowerCase().includes(query))) return null;
        return {
          id: publicId, rawId: item.id, name: item.name, username: item.username, email: item.email,
          accountStatus, suspension: suspended ? item.suspension : null,
          warningCount: Array.isArray(item.warnings) ? item.warnings.length : 0,
          warnings: Array.isArray(item.warnings) ? item.warnings.slice(-10) : [],
          trustedBadges: [...(item.trustedBadges || [])],
          cosmeticBadges: [...(item.cosmeticBadges || [])],
          createdAt: item.createdAt || "",
          reportsAgainst: (store.reports || []).filter(report => report.targetType === "account" && report.targetId === publicId).length
        };
      }).filter(Boolean);
      return sendJson(res, 200, { users });
    }
    if (req.method === "POST" && url.pathname === "/api/admin/user-action") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const data = await readBody(req);
      const publicId = safeId(data.userId);
      const targetKey = accountKeyFromPublicId(publicId);
      const target = targetKey ? store.users.find(item => `user-${item.id}` === targetKey) : null;
      if (!target) return sendJson(res, 404, { error: "Account not found." });
      if (admin && publicId === publicMemberId(`user-${admin.id}`) && (data.action === "suspend" || data.action === "warn")) return sendJson(res, 403, { error: "You cannot moderate your own account." });
      profile.ensureProfile(target);
      const action = String(data.action || "").trim();
      const reason = text(data.reason, 300);
      if (action === "warn") {
        target.warnings ||= [];
        target.warnings.push({ id: crypto.randomUUID(), reason: reason || "Warning issued by administrator.", by: admin?.id || "token", createdAt: new Date().toISOString() });
        target.warnings = target.warnings.slice(-50);
        auditAdmin(admin, "warn-user", "user", publicId, reason);
      } else if (action === "suspend") {
        const until = data.until ? new Date(data.until).toISOString() : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        target.suspension = { reason: reason || "Suspended by administrator.", until, by: admin?.id || "token", createdAt: new Date().toISOString() };
        auditAdmin(admin, "suspend-user", "user", publicId, `${reason} until ${until}`);
      } else if (action === "unsuspend" || action === "lift-suspension") {
        delete target.suspension;
        auditAdmin(admin, "unsuspend-user", "user", publicId, reason);
      } else {
        return sendJson(res, 400, { error: "Choose a valid moderation action." });
      }
      persist();
      return sendJson(res, 200, { ok: true, user: { id: publicId, accountStatus: target.suspension ? "suspended" : "active", suspension: target.suspension || null } });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/reports") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const status = String(url.searchParams.get("status") || "").toLowerCase().trim();
      const category = String(url.searchParams.get("category") || "").toLowerCase().trim();
      const reports = (store.reports || []).filter(item => (!status || item.status === status) && (!category || item.category === category)).map(item => ({ id: item.id, targetType: item.targetType, targetId: item.targetId, category: item.category, details: item.details, evidence: item.evidence || "", status: item.status, createdAt: item.createdAt, decision: item.decision || "", notes: item.notes || [], reviewer: item.reviewer || "", resolvedAt: item.resolvedAt || "" }));
      return sendJson(res, 200, { reports });
    }
    if (req.method === "POST" && url.pathname === "/api/admin/reports/decision") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const data = await readBody(req);
      const report = (store.reports || []).find(item => item.id === safeId(data.reportId));
      if (!report) return sendJson(res, 404, { error: "Report not found." });
      const action = String(data.action || data.decision || "").toLowerCase().trim();
      if (action === "resolve") report.status = "resolved";
      else if (action === "dismiss") report.status = "dismissed";
      else if (action === "note") report.status = report.status || "open";
      else return sendJson(res, 400, { error: "Choose a valid report action." });
      report.decision = text(data.decision || action, 120);
      report.notes ||= [];
      if (data.notes) report.notes.push({ text: text(data.notes, 500), by: admin?.id || "token", createdAt: new Date().toISOString() });
      report.reviewer = admin?.id || "token";
      report.resolvedAt = new Date().toISOString();
      auditAdmin(admin, `report-${report.status}`, "report", report.id, report.decision);
      persist();
      return sendJson(res, 200, { ok: true, report: { id: report.id, status: report.status } });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/servers") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const servers = (store.servers || []).map(server => {
        const ownerUser = typeof server.ownerId === "string" ? store.users.find(item => item.id === server.ownerId) : null;
        return { id: server.id, name: server.name, emoji: server.emoji || "✳", memberCount: (server.memberKeys || []).length, channelCount: (server.channels || []).length, owner: ownerUser ? publicMemberId(`user-${ownerUser.id}`) : (server.ownerId || ""), createdAt: server.createdAt || "" };
      });
      return sendJson(res, 200, { servers });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/health") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const started = Date.now();
      const messages = Object.values(store.messages || {}).reduce((total, list) => total + (Array.isArray(list) ? list.length : 0), 0);
      return sendJson(res, 200, {
        ok: true, service: "orbit-chat", release: "turbochat-21", timestamp: new Date().toISOString(),
        measured: { api: "available", storage: "connected", uptimeSeconds: Math.round(process.uptime()), responseTimeMs: Date.now() - started, onlineMembers: online.size, voicePeers: voicePeers.size },
        estimates: { redisCommandUsage: "Not applicable for local Node.js storage." },
        counts: { registeredAccounts: (store.users || []).length, servers: (store.servers || []).length, conversations: (store.conversations || []).length, messages, openReports: (store.reports || []).filter(item => item.status === "open").length },
        recentErrors: []
      });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/storage") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      let imageSize = 0, imageCount = 0;
      try { for (const name of fs.readdirSync(imageDir)) { const stat = fs.statSync(path.join(imageDir, name)); if (stat.isFile()) { imageCount++; imageSize += stat.size; } } } catch {}
      const statOf = file => { try { return fs.statSync(file).size; } catch { return 0; } };
      return sendJson(res, 200, { type: "local", files: { dataFile: { path: dataFile, bytes: statOf(dataFile) }, deletionsFile: { path: deletionFile, bytes: statOf(deletionFile) } }, images: { directory: imageDir, count: imageCount, bytes: imageSize } });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/audit") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      return sendJson(res, 200, { entries: (store.adminAudit || []).slice(0, limit) });
    }
    if (req.method === "GET" && url.pathname === "/api/admin/settings") {
      const admin = userFor(req);
      if (!isAdminUser(admin, req)) return sendJson(res, 403, { error: "Admin access required." });
      return sendJson(res, 200, { adminTokenConfigured: !!process.env.TURBOCHAT_ADMIN_TOKEN, storageMode: "local", limits: { ordinaryBodyBytes: profile.PROFILE_LIMITS.ordinaryBodyBytes, profileBodyBytes: profile.PROFILE_LIMITS.profileBodyBytes, avatarBytes: profile.PROFILE_LIMITS.avatarBytes, bannerBytes: profile.PROFILE_LIMITS.bannerBytes } });
    }

    if (req.method === "POST" && url.pathname.startsWith("/api/voice/")) {
      const data = await readBody(req), who = identity(req, data), room = safeId(data.room), peerId = safeId(data.peerId);
      // Leaving must always work, so a person with an ended session can still clean up their call entry.
      if (url.pathname !== "/api/voice/leave" && staleSession(req, userFor(req))) return sendJson(res, 401, { error: signedOutError });
      if (url.pathname !== "/api/voice/leave") {
        const voiceEntry = rateWindow(`voice:${req.socket.remoteAddress || "unknown"}`, 10 * 60 * 1000, 600);
        if (rejectWhenLimited(res, voiceEntry)) return;
        voiceEntry.count++;
      }
      if (room && !canReadChannel(room, who)) return sendJson(res, 403, { error: "Join this server before entering voice." });
      if (room && conversationForChannel(room) && url.pathname !== "/api/voice/leave") return sendJson(res, 403, { error: "Voice is not available in private messages." });
      if (url.pathname === "/api/voice/join") {
        if (!who || !room || !peerId) return sendJson(res, 400, { error: "Reconnect to chat before joining voice." });
        const previous = voicePeers.get(peerId), sameSession = previous?.who === who && previous?.room === room;
        // A live voice slot belongs to its caller. Another identity must not evict it or receive its signals.
        if (previous && previous.who !== who && previous.seenAt > Date.now() - voiceTtl) return sendJson(res, 409, { error: "That voice connection is already in use. Refresh the page and try again." });
        // A new room or identity needs a fresh audio socket; the old one must not stay open.
        if (previous?.audioSocket && !sameSession) previous.audioSocket.end();
        const peer = { peerId, room, who, name: userFor(req)?.name || text(data.guestName, 32) || "Guest", muted: sameSession && !!previous.muted, deafened: sameSession && !!previous.deafened, seenAt: Date.now(), audioSocket: sameSession ? previous.audioSocket || null : null };
        voicePeers.set(peerId, peer);
        const members = voiceParticipants(room);
        // Moving a peer to another room also refreshes the room it left.
        if (previous && previous.room !== room) voiceUpdate(previous.room);
        // A join doubles as a heartbeat; only announced roster changes enter the event log.
        if (!previous || previous.room !== room || previous.name !== peer.name || previous.muted !== peer.muted || previous.deafened !== peer.deafened) voiceUpdate(room);
        return sendJson(res, 200, { participants: members });
      }
      if (url.pathname === "/api/voice/leave") {
        const peer = voicePeers.get(peerId);
        if (peer && peer.who === who) { peer.audioSocket?.end(); voicePeers.delete(peerId); voiceUpdate(peer.room); }
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === "/api/voice/state") {
        const peer = voicePeers.get(peerId);
        if (!peer || peer.who !== who || peer.room !== room) return sendJson(res, 409, { error: "Rejoin voice to change microphone settings." });
        const muted = !!data.muted, deafened = !!data.deafened, changed = peer.muted !== muted || peer.deafened !== deafened;
        peer.muted = muted; peer.deafened = deafened; peer.seenAt = Date.now();
        if (changed) voiceUpdate(room);
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === "/api/voice/signal") {
        const from = voicePeers.get(peerId), target = voicePeers.get(safeId(data.targetId));
        if (!from || from.who !== who || from.room !== room || !target || target.room !== from.room || !data.signal || typeof data.signal !== "object") return sendJson(res, 409, { error: "The other caller left voice. Rejoin and try again." });
        broadcast({ type: "signal", room, from: peerId, to: target.peerId, signal: data.signal }, item => item.memberKey === target.who);
        return sendJson(res, 202, { ok: true });
      }
    }
    if (req.method === "GET" || req.method === "HEAD") {
      let requestPath;
      try { requestPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname); }
      catch { return sendJson(res, 400, { error: "Bad request path." }); }
      // Serve the page and its public assets only. Data, source, tests, and dotfiles stay private.
      if (!publicFiles.has(requestPath) && !/^\/(?:assets|media)\/[\w.-]+$/.test(requestPath)) return sendJson(res, 404, { error: "Not found." });
      const file = path.resolve(root, `.${requestPath}`);
      if (!file.startsWith(`${root}${path.sep}`)) return sendJson(res, 403, { error: "Forbidden." });
      let stat; try { stat = fs.statSync(file); } catch { return sendJson(res, 404, { error: "Not found." }); }
      if (!stat.isFile()) return sendJson(res, 404, { error: "Not found." });
      const assetName = path.basename(file), extension = path.extname(file);
      const cache = ["index.html", "app.js", "styles.css"].includes(assetName) ? "no-cache" : "public, max-age=300";
      // Small text assets stay in memory: reloads revalidate with an ETag (304) and the
      // body travels gzipped when the browser accepts it.
      if (compressible.has(extension) && stat.size <= 1e6) {
        let cached = assetCache.get(requestPath);
        if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
          const body = fs.readFileSync(file);
          cached = { mtimeMs: stat.mtimeMs, size: stat.size, body, etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"` };
          assetCache.set(requestPath, cached);
        }
        const headers = { "Content-Type": mime[extension] || "application/octet-stream", "Cache-Control": cache, ETag: cached.etag, Vary: "Accept-Encoding" };
        const ifNoneMatch = String(req.headers["if-none-match"] || "").split(",").map(item => item.trim().replace(/^W\//, ""));
        if (ifNoneMatch.includes(cached.etag) || ifNoneMatch.includes("*")) { res.writeHead(304, headers); return res.end(); }
        let body = cached.body;
        if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) { cached.gzip ||= zlib.gzipSync(cached.body, { level: 6 }); body = cached.gzip; headers["Content-Encoding"] = "gzip"; }
        headers["Content-Length"] = body.length;
        res.writeHead(200, headers);
        if (req.method === "HEAD") return res.end();
        res.end(body); return;
      }
      const headers = { "Content-Type": mime[extension] || "application/octet-stream", "Content-Length": stat.size, "Cache-Control": cache, "Accept-Ranges": "bytes" };
      // Range requests let audio players show a duration and seek inside large media.
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || "").trim());
      if (range && (range[1] || range[2])) {
        const size = stat.size;
        const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
        const end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
          res.writeHead(416, { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" });
          return res.end();
        }
        headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
        headers["Content-Length"] = end - start + 1;
        res.writeHead(206, headers);
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file, { start, end }).pipe(res); return;
      }
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(file).pipe(res); return;
    }
    return sendJson(res, 404, { error: "Unknown TurboChat route." });
  } catch (error) {
    if (!res.headersSent) return sendJson(res, error.status || 500, { error: error.status ? error.message : "The server could not complete that request." });
    res.destroy(); if (!error.status) console.error(error);
  }
});
const wsFrame = (opcode, payload) => {
  let header;
  if (payload.length < 126) header = Buffer.from([0x80 | opcode, payload.length]);
  else if (payload.length <= 65535) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  return Buffer.concat([header, payload]);
};
server.on("upgrade", (req, socket, head) => {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || "localhost"}`); }
  catch { socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); socket.destroy(); return; }
  // A page on another site must not open the audio relay, even with the caller's cookies.
  const origin = req.headers.origin;
  if (origin) {
    let originHost = "";
    try { originHost = new URL(origin).hostname; } catch {}
    const local = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (!originHost || (originHost !== url.hostname && !(local.has(originHost) && local.has(url.hostname)))) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); return;
    }
  }
  const peerId = safeId(url.searchParams.get("peerId")), room = safeId(url.searchParams.get("room"));
  const peer = voicePeers.get(peerId), who = identity(req, { guestId: url.searchParams.get("guestId") });
  const key = req.headers["sec-websocket-key"];
  if (url.pathname !== "/api/voice/audio" || !key || !peer || peer.who !== who || peer.room !== room || !canReadChannel(room, who)) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); socket.destroy(); return;
  }
  const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  peer.audioSocket?.end(); peer.audioSocket = socket;
  let pending = Buffer.alloc(0);
  const consume = chunk => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const a = pending[0], b = pending[1], opcode = a & 15, masked = !!(b & 128); let length = b & 127, offset = 2;
      if (length === 126) { if (pending.length < 4) return; length = pending.readUInt16BE(2); offset = 4; }
      else if (length === 127) { if (pending.length < 10) return; const large = pending.readBigUInt64BE(2); if (large > 8192n) { socket.destroy(); return; } length = Number(large); offset = 10; }
      if (!masked || length > 8192) { socket.destroy(); return; }
      if (pending.length < offset + 4 + length) return;
      const mask = pending.subarray(offset, offset + 4), payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      pending = pending.subarray(offset + 4 + length);
      if (opcode === 8) { socket.end(wsFrame(8, payload)); return; }
      if (opcode === 9) { socket.write(wsFrame(10, payload)); continue; }
      if (opcode !== 2 || peer.muted || peer.deafened || voicePeers.get(peerId) !== peer || peer.room !== room || payload.length < 6) continue;
      const sender = Buffer.from(peer.peerId), packet = Buffer.alloc(2 + sender.length + payload.length);
      packet.writeUInt16BE(sender.length, 0); sender.copy(packet, 2); payload.copy(packet, 2 + sender.length);
      const frame = wsFrame(2, packet);
      for (const recipient of voicePeers.values()) if (recipient !== peer && recipient.room === room && !recipient.deafened && recipient.audioSocket && !recipient.audioSocket.destroyed) recipient.audioSocket.write(frame);
    }
  };
  socket.on("data", consume); socket.on("close", () => { if (peer.audioSocket === socket) peer.audioSocket = null; });
  socket.on("error", () => { if (peer.audioSocket === socket) peer.audioSocket = null; });
  if (head.length) consume(head);
});
const keepalive = setInterval(() => {
  const now = Date.now(); let presenceExpired = false;
  for (const [key, entry] of presenceEntries) if (now - entry.seenAt > presenceTtl) { presenceEntries.delete(key); presenceExpired = true; }
  expireVoicePeers();
  // Polling guests that went offline expire here; stream clients must hear about it.
  if (presenceExpired) presence();
  for (const item of online.values()) {
    if (!item.res.destroyed && !item.res.writableEnded) item.res.write(": keepalive\n\n");
    const voicePeer = voicePeers.get(item.peerId);
    if (voicePeer && voicePeer.who === item.memberKey) voicePeer.seenAt = now;
  }
}, 20000);
keepalive.unref();
server.listen(port, "0.0.0.0", () => console.log(`TurboChat is ready on port ${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  clearInterval(keepalive);
  // Open live streams would otherwise keep the server alive forever.
  for (const item of online.values()) { if (!item.res.writableEnded) item.res.end(); }
  online.clear();
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(0), 1000).unref();
});
