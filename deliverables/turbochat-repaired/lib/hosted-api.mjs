import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import manage from "./server-manage.cjs";
import social from "./social.cjs";
import profile from "./profile.cjs";

const scrypt = promisify(scryptCallback);
const baseline = 1428;
const goal = 1500;
const maxEvents = 500;
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
// A throwaway salt lets unknown emails run the same password hash as real accounts.
const dummySalt = randomBytes(16).toString("hex");
const clientAddress = request => {
  const direct = (request.headers.get("x-nf-client-connection-ip") || request.headers.get("x-real-ip") || "").trim();
  if (direct) return direct;
  return (request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
};
const clean = (value, size = 200) => typeof value === "string" ? value.trim().slice(0, size) : "";
const reservedKeys = new Set(Object.getOwnPropertyNames(Object.prototype));
// Keep user-supplied keys from resolving to inherited Object.prototype members such as __proto__ or toString.
const validId = value => typeof value === "string" && /^[\w-]{1,100}$/.test(value) && !reservedKeys.has(value) ? value : "";
const publicUser = user => {
  if (!user) return null;
  profile.ensureProfile(user);
  const view = profile.publicProfile(user, { isSelf: true });
  return { id: user.id, email: user.email, ...view };
};
const ownsSpace = (space, who) => { const ownerId = space?.ownerId || ""; return !!who && !!ownerId && (ownerId === who || `user-${ownerId}` === who); };
// Party invite codes, member identity keys, and raw account owner IDs stay on the
// server. Each viewer gets an owned flag instead. Event copies keep the owner key
// internally so publicEvent can compute owned for each viewer.
const safeRoom = (room, who) => { if (!room) return room; const { inviteCode, memberKeys, ownerId, ...value } = room; return { ...value, owned: ownsSpace(room, who) }; };
const eventRoom = room => { if (!room) return room; const { inviteCode, memberKeys, ...value } = room; return value; };
const publicMemberId = value => createHash("sha256").update(`member:${value}`).digest("hex").slice(0, 24);
// Public payloads carry opaque member IDs and a per-viewer "you" flag, never the identity key.
const publicMember = (entry, who) => ({ id: publicMemberId(entry.id ?? entry.name ?? ""), name: entry.name, emoji: entry.emoji, about: entry.about || "", status: entry.status || "online", registered: !!entry.registered, you: entry.id === who });
const publicMembers = (list, who) => (list || []).map(entry => publicMember(entry, who));
const publicReactions = (reactions, who) => {
  const result = {};
  for (const [emoji, list] of Object.entries(reactions || {})) {
    if (!Array.isArray(list) || !list.length) continue;
    result[emoji] = list.filter(person => person && typeof person === "object").map(person => ({ id: publicMemberId(person.id ?? person.name ?? ""), name: person.name || "Someone", you: person.id === who }));
  }
  return result;
};
// Messages keep internal ownership keys and the account ID. Each caller gets an
// owned boolean instead, so nobody can copy another guest's private ID or follow an
// account's raw ID across rooms.
const publicMessage = (message, who) => {
  if (!message) return message;
  const { authorKey, originalText, deleted, userId, reactions, ...value } = message;
  return { ...value, ...(reactions ? { reactions: publicReactions(reactions, who) } : {}), owned: !!authorKey && authorKey === who, profileId: userId ? publicMemberId(`user-${userId}`) : "" };
};
const eventServer = server => manage.eventServer(server);
const publicServer = (server, who, memberInfo) => manage.publicServer(server, who, { memberIdOf: publicMemberId, memberInfo });
const publicEvent = (event, who, serverView, messageView, memberView) => {
  if (!event || typeof event !== "object") return event;
  const value = { ...event };
  // Recipient keys route private removal events and never leave the server.
  delete value.recipients;
  if (value.message && typeof value.message === "object") value.message = messageView ? messageView(value.message, value.channel || "") : publicMessage(value.message, who);
  if (Array.isArray(value.members)) value.members = (memberView ? value.members.map(member => member && typeof member === "object" ? memberView(member, who) : member) : publicMembers(value.members, who)).filter(Boolean);
  if (value.reactions && typeof value.reactions === "object") value.reactions = publicReactions(value.reactions, who);
  if ((value.type === "typing" || value.type === "typing-stop") && typeof value.id === "string") { value.you = value.id === who; value.id = publicMemberId(value.id); }
  if (value.server && typeof value.server === "object") value.server = serverView ? serverView(value.server) : publicServer(value.server, who);
  if (value.type === "room" && value.room && typeof value.room === "object") value.room = safeRoom(value.room, who);
  return value;
};
const profileImageKey = id => `profile-images/${id}`;
async function saveHostedProfileImage(store, { id, ownerId, kind, contentType, buffer }) {
  const record = { ownerId, kind: kind === "banner" ? "banner" : "avatar", contentType, base64: buffer.toString("base64"), size: buffer.length, createdAt: new Date().toISOString() };
  await store.setJSON(profileImageKey(id), record);
  return record;
}
async function readHostedProfileImage(store, id) {
  const meta = await store.get(profileImageKey(id), { type: "json", consistency: "strong" });
  if (!meta || typeof meta.base64 !== "string" || !meta.ownerId) return null;
  return { meta, bytes: Buffer.from(meta.base64, "base64") };
}
async function deleteHostedProfileImage(store, id) {
  if (!id) return;
  try { await store.delete(profileImageKey(id)); } catch { /* best effort cleanup */ }
}
async function deleteOwnedHostedProfileImage(store, id, ownerId) {
  if (!id) return;
  try {
    const meta = await store.get(profileImageKey(id), { type: "json", consistency: "strong" });
    if (meta?.ownerId === ownerId) await store.delete(profileImageKey(id));
  } catch { /* best effort cleanup */ }
}
// A request that still carries a session cookie but no valid session must not act as a guest.
const signedOutError = "Your sign-in has ended. Sign in again, or sign out to continue as a guest.";
const staleSession = (request, user) => !user && /(?:^|;)\s*orbit_session=/.test(request.headers.get("cookie") || "");
function reply(statusCode, body, extra = {}) {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra };
  return new Response(statusCode === 204 ? null : JSON.stringify(body), { status: statusCode, headers });
}
function parseCookie(header, key) {
  const item = (header || "").split(";").map(x => x.trim()).find(x => x.startsWith(`${key}=`));
  try { return item ? decodeURIComponent(item.slice(key.length + 1)) : ""; } catch { return ""; }
}
function identity(data, user) { return user ? `user-${user.id}` : validId(data?.guestId) ? `guest-${validId(data.guestId)}` : ""; }
function isMember(room, who) { return !!who && (room?.memberKeys || []).includes(who); }
function pushEvent(db, event) { db.nextEventSeq = (db.nextEventSeq || 0) + 1; db.events.push({ ...event, seq: db.nextEventSeq, at: Date.now() }); db.events = db.events.slice(-maxEvents); }
const emailKey = email => createHash("sha256").update(email).digest("hex");
const messageOrder = (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0) || a.id.localeCompare(b.id);
const historyKey = (channel, message) => `messages/${channel}/${message.createdAt.replace(/\D/g, "")}-${message.id}`;
const historyBlobs = blobs => blobs.filter(blob => /\/\d{17}-[^/]+$/.test(blob.key)).sort((a, b) => a.key.localeCompare(b.key));
async function pruneMessages(store, channel) {
  const { blobs } = await store.list({ prefix: `messages/${channel}/` });
  const ordered = historyBlobs(blobs);
  if (ordered.length <= 300) return;
  // Bound cleanup work after a burst; later writes continue draining excess.
  const expired = ordered.slice(0, Math.min(100, ordered.length - 250));
  const remaining = ordered.slice(expired.length);
  for (const old of expired) {
    await store.delete(old.key);
    const id = old.key.slice(`messages/${channel}/`.length + 18);
    if (/^delivery-[a-f0-9]{64}$/.test(id) && !remaining.some(blob => blob.key.endsWith(`-${id}`))) await store.delete(`messages/${channel}/delivery-${id}`);
  }
}
async function readMessages(store, db, channel) {
  const merged = new Map((db.messages[channel] || []).map(item => [item.id, item]));
  const { blobs } = await store.list({ prefix: `messages/${channel}/` });
  // Timestamp keys preserve bounded history reads; delivery records are looked
  // up directly for replay and never consume the history window.
  const recent = historyBlobs(blobs).slice(-300);
  const records = await Promise.all(recent.map(blob => store.get(blob.key, { type: "json", consistency: "strong" })));
  for (const item of records) if (item?.id) {
    // A deleted message leaves a small tombstone so older copies cannot restore it.
    if (item.deleted) { merged.delete(item.id); continue; }
    const previous = merged.get(item.id);
    if (!previous) { merged.set(item.id, item); continue; }
    // A late snapshot can hold older wording than the history record; keep the newer edit.
    const newerEdit = (Date.parse(item.editedAt) || 0) > (Date.parse(previous.editedAt) || 0);
    merged.set(item.id, {
      ...item, ...previous,
      reactions: previous.reactions ?? item.reactions,
      ...(newerEdit ? { text: item.text, editedAt: item.editedAt, ...(item.originalText !== undefined ? { originalText: item.originalText } : previous.originalText !== undefined ? { originalText: previous.originalText } : {}) } : {})
    });
  }
  return [...merged.values()].filter(item => !item.deleted).sort(messageOrder).slice(-250);
}
async function findReplyTarget(store, db, channel, id) {
  const cached = (db.messages[channel] || []).find(item => item.id === id);
  if (cached) return cached;
  // A concurrent state save can omit a message while its immutable blob remains.
  // Only look inside the already authorized channel, then verify the record id.
  const { blobs } = await store.list({ prefix: `messages/${channel}/` });
  const record = blobs.find(blob => blob.key.endsWith(`-${id}`));
  if (!record) return null;
  const message = await store.get(record.key, { type: "json", consistency: "strong" });
  return message?.id === id && !message.deleted ? message : null;
}

export function createApiHandler(storeFactory) {
  if (typeof storeFactory !== "function") throw new Error("A storage factory is required.");
// Limits use the shared store when it supports atomic counters (Vercel with
// Redis). Other stores fall back to memory for one warm instance.
const rateLimits = new Map();
function rateWindow(key, windowMs, limit) {
  const now = Date.now(), entry = rateLimits.get(key);
  if (entry && entry.resetAt > now) return entry;
  const fresh = { count: 0, limit, resetAt: now + windowMs };
  rateLimits.set(key, fresh);
  if (rateLimits.size > 5000) for (const [itemKey, item] of rateLimits) if (item.resetAt <= now) rateLimits.delete(itemKey);
  return fresh;
}
function limitedReply(entry) {
  return reply(429, { error: "Too many attempts. Wait a few minutes and try again." }, { "retry-after": String(Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000))) });
}
// Requests without a client address skip the limit instead of sharing one global bucket.
async function takeAttempt(store, kind, request, windowMs, limit) {
  const address = clientAddress(request);
  if (!address) return null;
  if (typeof store?.increment === "function") {
    const entry = await store.increment(`rate/${kind}:${address}`, windowMs);
    return entry.count > limit ? { limit, resetAt: entry.resetAt } : null;
  }
  const entry = rateWindow(`${kind}:${address}`, windowMs, limit);
  if (entry.count >= limit) return entry;
  entry.count++;
  return null;
}
async function resetAttempt(store, kind, request) {
  const address = clientAddress(request);
  if (!address) return;
  if (typeof store?.increment === "function" && typeof store?.delete === "function") { await store.delete(`rate/${kind}:${address}`); return; }
  const entry = rateLimits.get(`${kind}:${address}`);
  if (entry) entry.count = 0;
}
const pendingDeliveries = new Map();
const localLocks = new Map();
async function withLocalLock(map, name, action) {
  const previous = map.get(name) || Promise.resolve();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => gate);
  map.set(name, tail);
  await previous.catch(() => {});
  try { return await action(); }
  finally { release(); if (map.get(name) === tail) map.delete(name); }
}
async function serializeDelivery(key, action) {
  const previous = pendingDeliveries.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(action);
  pendingDeliveries.set(key, task);
  try { return await task; }
  finally { if (pendingDeliveries.get(key) === task) pendingDeliveries.delete(key); }
}
return async function handler(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "") || "/";
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return reply(204, {});
  let data = {};
  if (method !== "GET" && method !== "HEAD") {
    const maxBytes = path === "/api/profile" ? profile.PROFILE_LIMITS.profileBodyBytes : profile.PROFILE_LIMITS.ordinaryBodyBytes;
    let raw = "";
    try { raw = request.body ? await request.text() : ""; }
    catch { return reply(400, { error: "Invalid request body." }); }
    if (raw.length > maxBytes) return reply(413, { error: "Request body is too large." });
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { return reply(400, { error: "Invalid request body." }); }
    if (!data || typeof data !== "object" || Array.isArray(data)) return reply(400, { error: "Invalid request body. Expected a JSON object." });
  }
  try {
    // Membership checks and the next message must see a newly created space
    // immediately; eventual snapshots can falsely reject its own creator.
    const store = storeFactory({ name: "orbit-chat", consistency: "strong" });
    let db = await store.get("state", { type: "json", consistency: "strong" }) || { users: [], messages: {}, rooms: [], parties: [], servers: [], music: null, events: [], presence: {} };
    db.users ||= []; db.messages ||= {}; db.rooms ||= []; db.parties ||= []; db.servers ||= []; db.events ||= []; db.presence ||= {}; db.voicePeers ||= {}; db.adminAudit ||= []; db.reports ||= [];
    social.ensureSocial(db);
    for (const server of db.servers) manage.normalizeServer(server);
    const deletedUsers = new Map();
    const isUserDeleted = id => {
      if (!deletedUsers.has(id)) deletedUsers.set(id, store.get(`auth/deleted-users/${id}`, { type: "text", consistency: "strong" }).then(Boolean));
      return deletedUsers.get(id);
    };
    const activeUsers = await Promise.all(db.users.map(async entry => !(await isUserDeleted(entry.id))));
    db.users = db.users.filter((_, index) => activeUsers[index]);
    let migratedProfiles = profile.reconcileUsernames(db.users) > 0;
    for (const entry of db.users) { const snapshot = JSON.stringify(entry); profile.ensureProfile(entry); if (JSON.stringify(entry) !== snapshot) migratedProfiles = true; }
    if (migratedProfiles) await store.setJSON("state", db);
    const partyReference = event => event.channel || (typeof event.room === "string" ? event.room : event.room?.type === "party" ? event.room.id : "");
    const knownPartyIds = new Set(db.parties.map(party => party.id));
    const partyIds = new Set([...knownPartyIds, ...Object.keys(db.messages), ...db.events.map(partyReference), ...Object.values(db.voicePeers).map(peer => peer.room), data.id, data.channel, data.room, url.searchParams.get("channel")].filter(id => typeof id === "string" && (id.startsWith("party-") || knownPartyIds.has(id))));
    const deletedPartyIds = new Set((await Promise.all([...partyIds].map(async id => await store.get(`deleted-parties/${id}`, { type: "text", consistency: "strong" }) ? id : null))).filter(Boolean));
    db.parties = db.parties.filter(party => !deletedPartyIds.has(party.id));
    for (const id of deletedPartyIds) delete db.messages[id];
    db.events = db.events.filter(event => !deletedPartyIds.has(partyReference(event)));
    if (!db.eventSequenceVersion) { db.nextEventSeq = 0; for (const event of db.events) event.seq = ++db.nextEventSeq; db.eventSequenceVersion = 1; await store.setJSON("state", db); }
    const session = parseCookie(request.headers.get("cookie"), "orbit_session");
    const validSession = /^[\w-]{43}$/.test(session);
    const [sessionValue, sessionRevoked] = validSession ? await Promise.all([
      store.get(`auth/sessions/${session}`, { type: "text", consistency: "strong" }),
      store.get(`auth/revoked-sessions/${session}`, { type: "text", consistency: "strong" })
    ]) : [null, null];
    let sessionRecord = null;
    if (sessionValue) {
      try { sessionRecord = JSON.parse(sessionValue); }
      catch { sessionRecord = { userId: sessionValue, expiresAt: Date.now() + sessionLifetime }; }
    } else if (sessionValue === null && /^[\w-]{43}$/.test(session) && db.sessions?.[session]) {
      sessionRecord = { userId: db.sessions[session], expiresAt: Date.now() + sessionLifetime };
    }
    const userId = !sessionRevoked && sessionRecord && !sessionRecord.revoked && sessionRecord.expiresAt > Date.now() ? sessionRecord.userId : null;
    let user = userId && !(await isUserDeleted(userId)) ? (await store.get(`auth/users/${userId}`, { type: "json", consistency: "strong" }) || db.users.find(item => item.id === userId)) : null;
    if (user?.suspension?.until && Date.parse(user.suspension.until) > Date.now()) { user = null; }
    else if (user?.suspension?.until) { delete user.suspension; }
    if (user) {
      const snapshot = JSON.stringify(user);
      profile.ensureProfile(user);
      let repaired = JSON.stringify(user) !== snapshot;
      const stateUser = db.users.find(item => item.id === user.id);
      const authName = String(user.username || "").toLowerCase();
      const authInvalid = !profile.USERNAME_PATTERN.test(authName) || profile.isUsernameTaken(db.users, authName, user.id);
      const stateName = String(stateUser?.username || "").toLowerCase();
      if (authInvalid) {
        if (profile.USERNAME_PATTERN.test(stateName) && !profile.isUsernameTaken(db.users, stateName, user.id)) {
          user.username = stateName; repaired = true;
        } else {
          user.username = profile.uniqueUsername(db.users, profile.usernameFromName(user.username || user.name), user.id);
          if (stateUser) stateUser.username = user.username;
          repaired = true;
        }
      }
      if (repaired) { try { await store.setJSON(`auth/users/${user.id}`, user); } catch { /* keep serving the repaired profile */ } }
    }
    // Older releases used a bare user id. Migrate without invalidating existing accounts.
    if (user && (!sessionValue || sessionValue[0] !== "{")) await store.setJSON(`auth/sessions/${session}`, sessionRecord);
    const who = identity(method === "GET" || method === "HEAD" ? { guestId: url.searchParams.get("guestId") } : data, user);
    const isAdminUser = candidate => {
      const token = process.env.TURBOCHAT_ADMIN_TOKEN;
      if (token && request.headers.get("x-admin-token") === token) return true;
      if (!candidate) return false;
      profile.ensureProfile(candidate);
      return (candidate.trustedBadges || []).includes("administrator");
    };
    const auditAdmin = (actor, action, targetType, targetId, details) => {
      db.adminAudit ||= [];
      db.adminAudit.unshift({ id: randomUUID(), actorId: actor?.id || "", actorName: actor?.name || "Token admin", action, targetType: String(targetType || ""), targetId: String(targetId || ""), details: String(details || "").slice(0, 500), createdAt: new Date().toISOString() });
      db.adminAudit = db.adminAudit.slice(0, 500);
    };
    const setCookie = token => ({ "set-cookie": `orbit_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000; Secure` });
    const save = () => store.setJSON("state", db);
    const reloadState = async () => {
      const latest = await store.get("state", { type: "json", consistency: "strong" }) || db;
      latest.users ||= []; latest.messages ||= {}; latest.rooms ||= []; latest.parties ||= []; latest.servers ||= []; latest.events ||= []; latest.presence ||= {}; latest.voicePeers ||= {};
      social.ensureSocial(latest);
      for (const server of latest.servers) manage.normalizeServer(server);
      return latest;
    };
    const refreshDerivedState = () => {
      db.presence = Object.fromEntries(Object.entries(db.presence).filter(([, member]) => Date.now() - member.seenAt < 30000));
      db.voicePeers = Object.fromEntries(Object.entries(db.voicePeers).filter(([, peer]) => Date.now() - peer.seenAt < 30000));
      profile.reconcileUsernames(db.users);
      online = Object.values(db.presence).filter(member => Date.now() - member.seenAt < 30000);
    };
    const withLock = (name, action) => withLocalLock(localLocks, name, async () => {
      let lock = null;
      if (typeof store.acquireLock === "function") {
        const deadline = Date.now() + 5000;
        while (!(lock = await store.acquireLock(name, 15000))) {
          if (Date.now() > deadline) throw Object.assign(new Error("The service is busy. Try again in a moment."), { status: 503 });
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
      try { return await action(); }
      finally { if (lock && typeof store.releaseLock === "function") { try { await store.releaseLock(lock); } catch { /* lock expires on its own */ } } }
    });
    const claimUsername = async (username, ownerId) => {
      if (typeof store.setIfAbsent !== "function") return true;
      return store.setIfAbsent(`usernames/${username}`, ownerId);
    };
    const releaseUsername = async (username, ownerId) => {
      if (!username || typeof store.deleteIfValue !== "function") return;
      try { await store.deleteIfValue(`usernames/${username}`, ownerId); } catch { /* best effort */ }
    };
    // Signing in over an older session revokes that token, matching the local server.
    // State saves stay separate: an unknown or auth-only request must not rewrite the shared state blob.
    const revokeCurrentSession = async () => {
      let revoked = false, legacyRemoved = false;
      if (validSession && sessionRecord && !sessionRecord.revoked && sessionRecord.expiresAt > Date.now() && !sessionRevoked) {
        await Promise.all([
          store.setJSON(`auth/sessions/${session}`, { revoked: true }),
          store.set(`auth/revoked-sessions/${session}`, "1")
        ]);
        revoked = true;
      }
      if (db.sessions && validSession && Object.hasOwn(db.sessions, session)) { delete db.sessions[session]; legacyRemoved = true; }
      return { revoked, legacyRemoved };
    };
    const serverMemberInfo = (key, server) => {
      const userId = key.startsWith("user-") ? key.slice(5) : "";
      const account = userId && db.users.find(entry => entry.id === userId);
      if (account) { profile.ensureProfile(account); return { name: account.name, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "" }; }
      const present = db.presence[key];
      if (present) return { name: present.name || "Member", emoji: present.emoji || "✦", avatarUrl: present.avatarUrl || "" };
      const saved = server?.memberProfiles?.[key];
      if (saved && saved.name) return { name: saved.name, emoji: saved.emoji || "✦", avatarUrl: "" };
      return { name: "Member", emoji: "✦", avatarUrl: "" };
    };
    const serverView = server => publicServer(server, who, serverMemberInfo);
    const hostedVoiceInfo = peer => {
      const account = typeof peer.who === "string" && peer.who.startsWith("user-") ? db.users.find(entry => `user-${entry.id}` === peer.who) : null;
      if (account) { profile.ensureProfile(account); return { peerId: peer.peerId, name: account.name, emoji: account.emoji || "✦", muted: peer.muted, deafened: peer.deafened, profileId: publicMemberId(peer.who), avatarUrl: account.avatarUrl || "" }; }
      return { peerId: peer.peerId, name: peer.name, emoji: "", muted: peer.muted, deafened: peer.deafened, profileId: "", avatarUrl: "" };
    };
    const hostedVoiceList = room => Object.values(db.voicePeers).filter(peer => peer.room === room).map(hostedVoiceInfo);
    const memberProfile = (memberKey, member, payload) => ({ name: member?.name || clean(payload?.guestName, 32) || "Guest", emoji: member?.emoji || "✦" });
    const resolveMemberIds = (server, ids) => {
      if (!Array.isArray(ids) || ids.length > 500) return null;
      const byPublicId = new Map((server.memberKeys || []).map(key => [publicMemberId(key), key]));
      const resolved = [];
      for (const id of ids) {
        if (typeof id !== "string" || !byPublicId.has(id)) return null;
        const key = byPublicId.get(id);
        if (!resolved.includes(key)) resolved.push(key);
      }
      return resolved;
    };
    const getParty = channel => db.parties.find(item => item.id === channel);
    const getServer = id => db.servers.find(item => item.id === id);
    const getChannelServer = channel => db.servers.find(server => (server.channels || []).some(item => item.id === channel));
    const getConversation = channel => db.conversations.find(item => item.id === channel);
    const canAccessChannel = (channel, memberKey) => {
      const conversation = getConversation(channel), party = getParty(channel), server = getChannelServer(channel);
      if (deletedPartyIds.has(channel)) return false;
      if (conversation) return isMember(conversation, memberKey);
      if (party) return isMember(party, memberKey);
      if (server) return manage.channelVisible(server, (server.channels || []).find(item => item.id === channel), memberKey);
      return !/^(?:party|channel|voice|dm|group)-/.test(channel);
    };
    const canSee = channel => canAccessChannel(channel, who);
    const canPost = channel => {
      const conversation = getConversation(channel);
      if (conversation) return !social.conversationWriteError(db, conversation, who);
      const server = getChannelServer(channel);
      if (!server) return canSee(channel);
      return manage.canPostInChannel(server, (server.channels || []).find(item => item.id === channel), who);
    };
    const conversationWriteProblem = channel => {
      const conversation = getConversation(channel);
      return conversation ? social.conversationWriteError(db, conversation, who) : null;
    };
    const removeVoicePeers = (channelId, keep = memberKey => canAccessChannel(channelId, memberKey)) => {
      let removed = false;
      for (const [peerId, peer] of Object.entries(db.voicePeers)) {
        if (peer.room !== channelId || keep(peer.who)) continue;
        delete db.voicePeers[peerId]; removed = true;
      }
      if (removed) pushEvent(db, { type: "voice", room: channelId, participants: hostedVoiceList(channelId) });
      return removed;
    };
    const findUserByEmail = async email => {
      const key = emailKey(email);
      const [owner, index, tombstone] = await Promise.all([
        store.get(`auth/email-owners/${key}`, { type: "text", consistency: "strong" }),
        store.get(`auth/emails/${key}`, { type: "json", consistency: "strong" }),
        store.get(`auth/deleted-emails/${key}`, { type: "json", consistency: "strong" })
      ]);
      const candidate = owner ? await store.get(`auth/users/${owner}`, { type: "json", consistency: "strong" }) || db.users.find(entry => entry.id === owner) : index || db.users.find(entry => entry.email === email);
      return candidate && candidate.email === email && tombstone?.userId !== candidate.id && !(await isUserDeleted(candidate.id)) ? candidate : null;
    };
    const migrateGuestMemberships = (guestId, userId) => {
      const guestKey = `guest-${validId(guestId)}`, userKey = `user-${userId}`;
      if (guestKey === "guest-") return;
      for (const party of db.parties) if ((party.memberKeys || []).includes(guestKey)) {
        party.memberKeys = party.memberKeys.filter(key => key !== guestKey);
        if (!party.memberKeys.includes(userKey)) party.memberKeys.push(userKey);
        if (party.ownerId === guestKey) party.ownerId = userId;
      }
      for (const server of db.servers) if ((server.memberKeys || []).includes(guestKey)) {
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
    };
    for (const [key, member] of Object.entries(db.presence)) if (key.startsWith("user-") && await isUserDeleted(key.slice(5))) delete db.presence[key];
    db.events = (await Promise.all(db.events.map(async event => {
      if (event.id?.startsWith("user-") && await isUserDeleted(event.id.slice(5))) return null;
      if (Array.isArray(event.members)) {
        const remaining = await Promise.all(event.members.map(async member => !(member.id?.startsWith("user-") && await isUserDeleted(member.id.slice(5)))));
        event.members = event.members.filter((_, index) => remaining[index]);
      }
      return event;
    }))).filter(Boolean);
    for (const [key, peer] of Object.entries(db.voicePeers)) if (deletedPartyIds.has(peer.room) || peer.room?.startsWith("party-") && !getParty(peer.room) || peer.who?.startsWith("user-") && await isUserDeleted(peer.who.slice(5))) delete db.voicePeers[key];
    let online = Object.values(db.presence).filter(member => Date.now() - member.seenAt < 30000);
    db.presence = Object.fromEntries(Object.entries(db.presence).filter(([, member]) => Date.now() - member.seenAt < 30000));
    db.voicePeers = Object.fromEntries(Object.entries(db.voicePeers).filter(([, peer]) => Date.now() - peer.seenAt < 30000));
    const accountKeyFromPublicId = publicId => {
      const id = validId(publicId);
      if (!id) return "";
      const account = db.users.find(entry => publicMemberId(`user-${entry.id}`) === id);
      return account ? `user-${account.id}` : "";
    };
    const friendKeyFromPublicId = (selfKey, publicId) => {
      const id = validId(publicId);
      if (!id) return "";
      return db.friendships.flatMap(item => item.members || []).find(key => key !== selfKey && social.areFriends(db, selfKey, key) && publicMemberId(key) === id) || "";
    };
    const publicMemberEntry = (item, viewer) => {
      if (!item || typeof item !== "object") return null;
      const key = item.memberKey || item.id || item.name || "";
      const account = typeof key === "string" && key.startsWith("user-") ? db.users.find(entry => `user-${entry.id}` === key) : null;
      const isSelf = key === viewer;
      if (account) {
        profile.ensureProfile(account);
        const blocked = !isSelf && social.blockedBetween(db, viewer, key);
        const isFriend = !isSelf && !blocked && social.areFriends(db, viewer, key);
        const projection = profile.privacyProjection(account, { isSelf, isFriend, blocked, online: true });
        if (!isSelf && (!projection.canSeeOnline || blocked)) return null;
        return { id: publicMemberId(key), name: account.name, displayName: projection.displayName, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "", about: projection.about, status: projection.status, registered: true, you: isSelf };
      }
      return { id: publicMemberId(key), name: item.name || "Guest", emoji: item.emoji || "✦", avatarUrl: item.avatarUrl || "", about: item.about || "", status: item.status || "online", registered: !!item.registered, you: key === viewer };
    };
    const publicMembersFor = (viewer, list = online) => (list || []).map(item => publicMemberEntry(item, viewer)).filter(Boolean);
    const guestSocialView = () => ({ signedIn: false, friendCode: "", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [] });
    const socialMemberInfo = (memberKey, viewerKey = "") => {
      const account = db.users.find(entry => `user-${entry.id}` === memberKey), presence = db.presence[memberKey];
      if (account) {
        profile.ensureProfile(account);
        const isSelf = memberKey === viewerKey;
        const blocked = !isSelf && social.blockedBetween(db, viewerKey, memberKey);
        const isFriend = !isSelf && !blocked && social.areFriends(db, viewerKey, memberKey);
        const projection = profile.privacyProjection(account, { isSelf, isFriend, blocked, online: Boolean(presence) });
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
    };
    const socialPerson = (memberKey, viewerKey) => {
      const account = db.users.find(entry => `user-${entry.id}` === memberKey);
      if (!account) return null;
      const info = socialMemberInfo(memberKey, viewerKey);
      return {
        id: publicMemberId(memberKey), name: account.name, emoji: account.emoji || "✦", about: info.about,
        online: info.online, onlineHidden: info.onlineHidden, profileHidden: info.profileHidden,
        mutualServersHidden: info.mutualServersHidden, canViewProfile: info.canViewProfile, status: info.status,
        displayName: info.displayName, username: info.username, avatarUrl: info.avatarUrl, bio: info.bio,
        pronouns: info.pronouns, customStatus: info.customStatus, accentColor: info.accentColor,
        badges: info.badges, cosmeticBadges: info.cosmeticBadges, trustedBadges: info.trustedBadges, createdAt: info.createdAt
      };
    };
    const publicConversationView = (conversation, viewer = who) => social.conversationView(db, conversation, viewer, { memberIdOf: publicMemberId, memberInfo: memberKey => socialMemberInfo(memberKey, viewer), messages: db.messages[conversation.id] || [] });
    const userSocialView = viewerUser => {
      const key = `user-${viewerUser.id}`;
      const friends = [];
      for (const friendship of db.friendships) {
        if (!friendship.members?.includes(key)) continue;
        const other = friendship.members.find(memberKey => memberKey !== key), entry = other && socialPerson(other, key);
        if (!entry) continue;
        const dm = social.dmConversation(db, key, other);
        const mutualServers = entry.mutualServersHidden ? [] : db.servers.filter(server => (server.memberKeys || []).includes(key) && (server.memberKeys || []).includes(other)).map(server => ({ id: server.id, name: server.name, emoji: server.emoji || "✳" }));
        friends.push({ ...entry, friendSince: friendship.createdAt || "", mutualServers, conversationId: dm?.id || "" });
      }
      friends.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
      const incomingRequests = db.friendRequests.filter(item => item.to === key).map(item => { const from = socialPerson(item.from, key); return from ? { id: item.id, from, createdAt: item.createdAt || "" } : null; }).filter(Boolean);
      const outgoingRequests = db.friendRequests.filter(item => item.from === key).map(item => { const to = socialPerson(item.to, key); return to ? { id: item.id, to, createdAt: item.createdAt || "" } : null; }).filter(Boolean);
      const blocked = db.blocks.filter(item => item.blocker === key).map(item => { const account = db.users.find(entry => `user-${entry.id}` === item.blocked); if (!account) return null; profile.ensureProfile(account); return { id: publicMemberId(item.blocked), name: account.name, emoji: account.emoji || "✦", avatarUrl: account.avatarUrl || "", blockedAt: item.createdAt || "" }; }).filter(Boolean);
      const conversations = db.conversations.filter(conversation => (conversation.memberKeys || []).includes(key)).map(conversation => publicConversationView(conversation, key));
      conversations.sort((a, b) => String(b.lastMessage?.createdAt || b.createdAt).localeCompare(String(a.lastMessage?.createdAt || a.createdAt)));
      return { signedIn: true, friendCode: social.friendCodeFor(viewerUser.id), friends, incomingRequests, outgoingRequests, blocked, conversations };
    };
    const socialSnapshot = () => user ? userSocialView(user) : guestSocialView();
    const notifySocial = keys => { const unique = [...new Set((keys || []).filter(Boolean))]; if (unique.length) pushEvent(db, { type: "social", recipients: unique }); };
    const notifyConversationRead = (conversation, readerKey, messageId) => {
      if (!(conversation.readReceiptKeys || []).includes(readerKey)) return;
      const recipients = (conversation.memberKeys || []).filter(key => key !== readerKey);
      if (recipients.length) pushEvent(db, { type: "conversation-read", channel: conversation.id, readerId: publicMemberId(readerKey), messageId, recipients });
    };
    const channelMessage = (message, channel, viewer = who, list = null) => {
      const base = publicMessage(message, viewer), conversation = getConversation(channel);
      const account = message.userId ? db.users.find(entry => entry.id === message.userId) : null;
      base.avatarUrl = account ? (account.avatarUrl || "") : "";
      if (conversation) {
        const messages = Array.isArray(list) ? list : (db.messages[channel]?.length ? db.messages[channel] : [message]);
        base.readBy = social.readByForMessage(conversation, message, messages, viewer, publicMemberId);
      }
      return base;
    };

    if (method === "GET" && ["/health", "/api/health"].includes(path)) return reply(200, { ok: true, service: "orbit-hosted", release: "turbochat-21", features: { messageReplies: true, messageDeliveryIds: true, messageEdit: true, safeSelfCleanup: true, serverManagement: true } });
    if (method === "GET" && path === "/api/me") { const safe = publicUser(user); if (safe) safe.isAdmin = isAdminUser(user, request); return reply(200, { user: safe, isAdmin: isAdminUser(user, request), sessionEnded: staleSession(request, user) }); }
    if ((method === "GET" || method === "HEAD") && path.startsWith(profile.MANAGED_IMAGE_PATH)) {
      const id = profile.managedImageIdFromUrl(path);
      const image = id ? await readHostedProfileImage(store, id) : null;
      if (!image) return reply(404, { error: "Image not found." });
      if (image.meta.kind === "banner") {
        const owner = db.users.find(entry => entry.id === image.meta.ownerId);
        if (!owner) return reply(404, { error: "Image not found." });
        const viewerKey = user ? `user-${user.id}` : (validId(url.searchParams.get("guestId")) ? `guest-${validId(url.searchParams.get("guestId"))}` : "");
        const ownerKey = `user-${owner.id}`;
        const isSelf = viewerKey === ownerKey;
        const blocked = !isSelf && social.blockedBetween(db, viewerKey, ownerKey);
        const isFriend = !isSelf && !blocked && social.areFriends(db, viewerKey, ownerKey);
        const projection = profile.privacyProjection(owner, { isSelf, isFriend, blocked });
        if (!isSelf && (!projection.allowed || blocked)) return reply(403, { error: "This image is private." });
      }
      const headers = { "content-type": image.meta.contentType, "content-length": String(image.bytes.length), "cache-control": "no-store", "x-content-type-options": "nosniff", "content-disposition": "inline" };
      return new Response(method === "HEAD" ? null : image.bytes, { status: 200, headers });
    }
    if (method === "POST" && path === "/api/presence") {
      const presenceEntry = await takeAttempt(store, "presence", request, 10 * 60 * 1000, 240);
      if (presenceEntry) return limitedReply(presenceEntry);
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      const previous = db.presence[who];
      const entry = { id: who, name: user?.name || clean(data.guestName, 32) || "Guest", emoji: user?.emoji || "✦", avatarUrl: user?.avatarUrl || "", about: user?.about || "", status: user?.status || "online", registered: !!user, seenAt: Date.now() };
      const changed = !previous || previous.name !== entry.name || previous.emoji !== entry.emoji || previous.avatarUrl !== entry.avatarUrl || previous.about !== entry.about || previous.status !== entry.status || previous.registered !== entry.registered;
      // A fresh heartbeat that changes nothing needs no event and no state write.
      if (!changed && previous.seenAt > entry.seenAt - 15000) return reply(200, { ok: true });
      db.presence[who] = entry;
      for (const peer of Object.values(db.voicePeers)) if (peer.who === who) peer.seenAt = entry.seenAt;
      if (changed) pushEvent(db, { type: "presence", members: Object.values(db.presence), registeredCount: baseline + db.users.length });
      await save();
      return reply(200, { ok: true });
    }
    if (method === "GET" && path === "/api/bootstrap") {
      const channel = validId(url.searchParams.get("channel")) || "global";
      if (!canSee(channel)) return reply(403, { error: "Join this party from its invite link first." });
      const channelMessages = await readMessages(store, db, channel);
      return reply(200, { messages: channelMessages.map(item => channelMessage(item, channel, who, channelMessages)), rooms: db.rooms.map(room => safeRoom(room, who)), parties: db.parties.filter(room => isMember(room, who)).map(room => safeRoom(room, who)), servers: db.servers.filter(server => isMember(server, who)).map(server => serverView(server)), serverTemplates: manage.templateSummaries(), discoveryCategories: [...manage.DISCOVERY_CATEGORIES], music: db.music, members: publicMembersFor(who, online), registeredCount: baseline + db.users.length, memberGoal: goal, features: { messageReplies: true, messageDeliveryIds: true, messageEdit: true, safeSelfCleanup: true, serverManagement: true }, eventSeq: db.nextEventSeq || 0 });
    }
    if (method === "GET" && path === "/api/messages") {
      const channel = validId(url.searchParams.get("channel")) || "global";
      if (!canSee(channel)) return reply(403, { error: "Join this party from its invite link first." });
      const channelMessages = await readMessages(store, db, channel);
      return reply(200, { messages: channelMessages.map(item => channelMessage(item, channel, who, channelMessages)) });
    }
    if (method === "GET" && path === "/api/updates") {
      const after = Number(url.searchParams.get("after")) || 0;
      const peerId = validId(url.searchParams.get("peerId"));
      // A signal reaches only the target peer, and only while that peer belongs to the caller in that room.
      const signalAllowed = event => event.to === peerId && db.voicePeers[peerId]?.who === who && db.voicePeers[peerId]?.room === event.room;
      return reply(200, { events: db.events.filter(event => event.seq > after && (!Array.isArray(event.recipients) || event.recipients.includes(who)) && (!partyReference(event) || canSee(partyReference(event))) && (!event.serverId || isMember(getServer(event.serverId), who)) && (event.type !== "server" || !Array.isArray(event.server?.memberKeys) || (!!who && event.server.memberKeys.includes(who))) && (event.type !== "signal" || signalAllowed(event))).map(event => publicEvent(event, who, serverView, (message, channel) => channelMessage(message, channel, who), publicMemberEntry)), nextSeq: db.nextEventSeq || 0, members: publicMembersFor(who, online), registeredCount: baseline + db.users.length });
    }
    if (method === "POST" && path === "/api/messages") {
      const channel = validId(data.channel) || "global", content = clean(data.text, 700);
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const writeEntry = await takeAttempt(store, "write", request, 60 * 1000, 120);
      if (writeEntry) return limitedReply(writeEntry);
      if (typeof data.text === "string" && data.text.trim().length > 700) return reply(400, { error: "Use 700 characters or fewer to send." });
      if (!content) return reply(400, { error: "Write a message first." });
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      if (!canSee(channel)) return reply(403, { error: "Join this party from its invite link first." });
      const conversation = getConversation(channel), writeProblem = conversationWriteProblem(channel);
      if (writeProblem) return reply(writeProblem.status || 403, { error: writeProblem.error });
      if (!conversation && !canPost(channel)) return reply(403, { error: "Only the server owner can post in announcement channels." });
      const clientMessageId = data.clientMessageId === undefined ? "" : validId(data.clientMessageId);
      if (data.clientMessageId !== undefined && !clientMessageId) return reply(400, { error: "Use a valid message delivery ID." });
      const targetId = data.replyTo === undefined || data.replyTo === "" ? "" : validId(data.replyTo);
      if (data.replyTo !== undefined && data.replyTo !== "" && !targetId) return reply(400, { error: "Choose a valid message to reply to." });
      const messageId = clientMessageId ? `delivery-${createHash("sha256").update(JSON.stringify([who, channel, clientMessageId])).digest("hex")}` : randomUUID();
      const deliveryKey = clientMessageId ? `messages/${channel}/delivery-${messageId}` : "";
      const saveMessage = async message => {
        await store.setJSON(historyKey(channel, message), message);
        await pruneMessages(store, channel);
        db.messages[channel] = [...(db.messages[channel] || []).filter(item => item.id !== message.id), message].sort(messageOrder).slice(-250);
        pushEvent(db, { type: "message", channel, message }); await save().catch(() => {});
      };
      const deliver = async () => {
        if (deliveryKey) {
          const cached = (db.messages[channel] || []).find(item => item.id === messageId);
          const previous = await store.get(deliveryKey, { type: "json", consistency: "strong" }) || cached;
          if (previous) {
            if ((previous.originalText ?? previous.text) !== content || (previous.replyTo?.id || "") !== targetId) return reply(409, { error: "This delivery ID was already used for another message. Send changed text as a new message." });
            const history = await store.get(historyKey(channel, previous), { type: "json", consistency: "strong" });
            if (previous.deleted || history?.deleted) return reply(409, { error: "That message was deleted. Write it again to send a new one." });
            // Recover if storage accepted the delivery record but the original
            // request stopped before writing its ordered history record.
            if (!history) await saveMessage(previous);
            const current = { ...previous, ...(cached || {}), ...(history || {}) };
            current.reactions = cached?.reactions ?? history?.reactions ?? previous.reactions;
            return reply(200, { message: channelMessage(current, channel, who), replayed: true });
          }
        }
        let replyTo;
        if (targetId) {
          const target = await findReplyTarget(store, db, channel, targetId);
          if (!target) return reply(400, { error: "That message is no longer available in this conversation. Choose another message to reply to." });
          replyTo = { id: target.id, user: clean(target.user, 32) || "Guest", text: clean(target.text, 180) };
        }
        // Keep timestamps strictly increasing per channel so same-millisecond sends stay in send order.
        const recentTimes = (db.messages[channel] || []).map(item => Date.parse(item.createdAt) || 0);
        const createdAt = new Date(Math.max(Date.now(), ...recentTimes.map(time => time + 1))).toISOString();
        const message = { id: messageId, user: user?.name || clean(data.guestName, 32) || "Guest", userId: user?.id || "", registered: !!user, authorKey: who, emoji: user?.emoji || "✦", text: content, reactions: {}, createdAt, ...(clientMessageId ? { clientMessageId } : {}) };
        if (replyTo) message.replyTo = replyTo;
        if (deliveryKey) await store.setJSON(deliveryKey, message);
        if (conversation) social.markRead(conversation, who, message.id);
        // Ordered history is independent of message IDs and the shared snapshot.
        await saveMessage(message);
        if (conversation) { notifyConversationRead(conversation, who, message.id); await save().catch(() => {}); }
        return reply(201, { message: channelMessage(message, channel, who, db.messages[channel] || [message]) });
      };
      // This queue serializes one warm function instance. The deterministic key
      // also collapses retries across instances; it is not a global CAS lock.
      return deliveryKey ? await serializeDelivery(deliveryKey, deliver) : await deliver();
    }
    if (method === "POST" && ["/api/messages/edit", "/api/messages/delete"].includes(path)) {
      const channel = validId(data.channel) || "global", messageId = validId(data.messageId), removing = path.endsWith("/delete");
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const writeEntry = await takeAttempt(store, "write", request, 60 * 1000, 120);
      if (writeEntry) return limitedReply(writeEntry);
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      if (!messageId) return reply(400, { error: removing ? "Choose a valid message to delete." : "Choose a valid message to edit." });
      if (!canSee(channel)) return reply(403, { error: "Join this party from its invite link first." });
      let message = (db.messages[channel] || []).find(item => item.id === messageId && !item.deleted);
      if (!message) {
        // A concurrent snapshot can omit a durable message. Only recover from
        // retained history after access checks, not orphaned delivery records.
        const retained = await readMessages(store, db, channel);
        message = retained.find(item => item.id === messageId);
        if (message) db.messages[channel] = retained;
      }
      if (!message) return reply(404, { error: "That message is no longer here." });
      if (!message.authorKey || message.authorKey !== who) return reply(403, { error: removing ? "You can delete only your own messages." : "You can edit only your own messages." });
      if (removing) {
        // Keep a tombstone in the retained history and delivery record so a stale
        // copy or a retried send cannot restore a deleted message.
        await store.setJSON(historyKey(channel, message), { id: message.id, createdAt: message.createdAt, deleted: true });
        if (/^delivery-/.test(message.id)) await store.setJSON(`messages/${channel}/delivery-${message.id}`, { ...message, deleted: true, reactions: {} });
        db.messages[channel] = (db.messages[channel] || []).filter(item => item.id !== message.id);
        pushEvent(db, { type: "message-delete", channel, messageId: message.id }); await save();
        return reply(200, { ok: true });
      }
      if (typeof data.text === "string" && data.text.trim().length > 700) return reply(400, { error: "Use 700 characters or fewer to send." });
      const content = clean(data.text, 700);
      if (!content) return reply(400, { error: "Write a message first." });
      if (message.text !== content) {
        if (message.originalText === undefined) message.originalText = message.text;
        message.text = content; message.editedAt = new Date().toISOString();
        await store.setJSON(historyKey(channel, message), message);
        pushEvent(db, { type: "message-edit", channel, messageId: message.id, text: content, editedAt: message.editedAt }); await save();
      }
      return reply(200, { message: channelMessage(message, channel, who) });
    }
    if (method === "POST" && path === "/api/typing") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const writeEntry = await takeAttempt(store, "write", request, 60 * 1000, 120);
      if (writeEntry) return limitedReply(writeEntry);
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      const channel = validId(data.channel) || "global";
      if (!canSee(channel)) return reply(403, { error: "Join this party before typing there." });
      const typingProblem = conversationWriteProblem(channel);
      if (typingProblem) return reply(typingProblem.status || 403, { error: typingProblem.error });
      if (!getConversation(channel) && !canPost(channel)) return reply(403, { error: "Only the server owner can post in announcement channels." });
      pushEvent(db, { type: data.typing ? "typing" : "typing-stop", channel, id: who, name: user?.name || clean(data.guestName, 32) || "Guest", emoji: user?.emoji || "✦", avatarUrl: user?.avatarUrl || "" }); await save(); return reply(202, { ok: true });
    }
    if (method === "POST" && path === "/api/reactions") {
      const channel = validId(data.channel) || "global", messageId = validId(data.messageId);
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const writeEntry = await takeAttempt(store, "write", request, 60 * 1000, 120);
      if (writeEntry) return limitedReply(writeEntry);
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      if (!canSee(channel)) return reply(403, { error: "Join this party first." });
      const reactionProblem = conversationWriteProblem(channel);
      if (reactionProblem) return reply(reactionProblem.status || 403, { error: reactionProblem.error });
      const emoji = clean(data.emoji, 8);
      if (!emoji || reservedKeys.has(emoji)) return reply(400, { error: "Choose an emoji to react with." });
      let message = (db.messages[channel] || []).find(item => item.id === messageId);
      if (!message) {
        // A concurrent snapshot can omit a durable message. Only recover from
        // retained history after access checks, not orphaned delivery records.
        const retained = await readMessages(store, db, channel);
        message = retained.find(item => item.id === messageId);
        if (message) db.messages[channel] = retained;
      }
      if (!message) return reply(404, { error: "That message is no longer here." });
      message.reactions ||= {}; message.reactions[emoji] ||= [];
      const list = message.reactions[emoji], idx = list.findIndex(item => item.id === who);
      if (idx >= 0) list.splice(idx, 1); else list.push({ id: who, name: user?.name || clean(data.guestName, 32) || "Guest" });
      if (!list.length) delete message.reactions[emoji]; pushEvent(db, { type: "reaction", channel, messageId: message.id, reactions: message.reactions }); await save();
      return reply(200, { reactions: publicReactions(message.reactions, who) });
    }
    if (method === "GET" && path === "/api/social") return reply(200, socialSnapshot());
    if (method === "POST" && path === "/api/friends/request") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to add friends." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const query = clean(data.query, 120);
      let targetAccount = null;
      if (query) {
        const code = social.normalizeFriendCode(query);
        if (code) targetAccount = db.users.find(entry => social.friendCodeFor(entry.id) === code) || null;
        else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query.toLowerCase())) targetAccount = db.users.find(entry => entry.email === query.toLowerCase()) || null;
      } else if (data.userId !== undefined) {
        const targetKey = accountKeyFromPublicId(validId(data.userId));
        targetAccount = targetKey ? db.users.find(entry => `user-${entry.id}` === targetKey) || null : null;
      } else {
        return reply(400, { error: "Enter an email, friend code, or choose a profile." });
      }
      if (!targetAccount) return reply(404, { error: query ? "No account matches that email or friend code." : "That account was not found." });
      const outcome = social.sendFriendRequest(db, `user-${user.id}`, `user-${targetAccount.id}`, randomUUID, undefined, targetAccount);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial([`user-${user.id}`, `user-${targetAccount.id}`]); await save();
      return reply(outcome.accepted ? 200 : 201, { accepted: !!outcome.accepted, social: socialSnapshot() });
    }
    if (method === "POST" && ["/api/friends/accept", "/api/friends/decline", "/api/friends/cancel"].includes(path)) {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage friend requests." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const requestId = validId(data.requestId);
      if (!requestId) return reply(400, { error: "Choose a friend request." });
      const actor = `user-${user.id}`;
      const outcome = path.endsWith("/accept") ? social.acceptFriendRequest(db, requestId, actor, randomUUID) : path.endsWith("/decline") ? social.declineFriendRequest(db, requestId, actor) : social.cancelFriendRequest(db, requestId, actor);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial([actor, outcome.from || outcome.to || ""]); await save();
      return reply(200, { social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/friends/remove") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage friends." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, friendKey = friendKeyFromPublicId(actor, data.friendId !== undefined ? data.friendId : data.userId);
      if (!friendKey) return reply(404, { error: "You are not friends with this person." });
      const outcome = social.removeFriendship(db, actor, friendKey);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial([actor, friendKey]); await save();
      return reply(200, { social: socialSnapshot() });
    }
    if (method === "POST" && ["/api/friends/block", "/api/friends/unblock"].includes(path)) {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage blocked accounts." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, publicId = validId(data.userId !== undefined ? data.userId : data.friendId);
      const targetKey = path.endsWith("/block") ? accountKeyFromPublicId(publicId) : (db.blocks.find(item => item.blocker === actor && publicMemberId(item.blocked) === publicId)?.blocked || accountKeyFromPublicId(publicId));
      if (!targetKey) return reply(404, { error: "That account was not found." });
      const outcome = path.endsWith("/block") ? social.blockUser(db, actor, targetKey, randomUUID) : social.unblockUser(db, actor, targetKey);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial([actor, targetKey]); await save();
      return reply(200, { social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/dm") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to send direct messages." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, targetKey = accountKeyFromPublicId(data.userId);
      if (!targetKey) return reply(404, { error: "That account was not found." });
      const outcome = social.ensureDirectConversation(db, actor, targetKey, randomUUID);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      if (outcome.created) { notifySocial([actor, targetKey]); await save(); }
      return reply(outcome.created ? 201 : 200, { conversation: publicConversationView(outcome.conversation, actor), social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/group") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to create group chats." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`;
      const memberIds = Array.isArray(data.memberIds) ? data.memberIds.slice(0, 60) : [];
      const memberKeys = memberIds.map(id => accountKeyFromPublicId(id));
      if (memberKeys.some(key => !key)) return reply(400, { error: "Choose valid accounts for the group." });
      const outcome = social.createGroupConversation(db, actor, data.name, memberKeys, randomUUID);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial(outcome.conversation.memberKeys); await save();
      return reply(201, { conversation: publicConversationView(outcome.conversation, actor), social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/update") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage conversations." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, conversation = getConversation(validId(data.conversationId));
      if (!conversation) return reply(404, { error: "That conversation is no longer available." });
      const resolveKeys = list => { if (list === undefined) return undefined; if (!Array.isArray(list)) return null; const keys = list.slice(0, 60).map(id => accountKeyFromPublicId(id)); return keys.some(key => !key) ? null : keys; };
      const addKeys = resolveKeys(data.addMemberIds), removeKeys = resolveKeys(data.removeMemberIds);
      if (addKeys === null || removeKeys === null) return reply(400, { error: "Choose valid accounts for the group." });
      const changes = {};
      if (data.name !== undefined) changes.name = data.name;
      if (addKeys !== undefined) changes.addKeys = addKeys;
      if (removeKeys !== undefined) changes.removeKeys = removeKeys;
      if (typeof data.readReceipts === "boolean") changes.readReceipts = data.readReceipts;
      const outcome = social.updateConversation(db, conversation, actor, changes);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      const list = db.messages[conversation.id] || [], latestId = list[list.length - 1]?.id || "";
      let receiptsAdvanced = false;
      if (outcome.readReceiptsChanged && data.readReceipts === true && latestId) { social.markRead(conversation, actor, latestId); receiptsAdvanced = true; }
      notifySocial([...new Set([...conversation.memberKeys, ...outcome.removedKeys])]);
      if (receiptsAdvanced) notifyConversationRead(conversation, actor, latestId);
      await save();
      return reply(200, { conversation: publicConversationView(conversation, actor), social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/leave") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage conversations." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, conversation = getConversation(validId(data.conversationId));
      const outcome = social.leaveGroup(db, conversation, actor);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      notifySocial([...conversation.memberKeys, actor]); await save();
      return reply(200, { social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/delete") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to manage conversations." });
      const socialEntry = await takeAttempt(store, "social", request, 10 * 60 * 1000, 180);
      if (socialEntry) return limitedReply(socialEntry);
      const actor = `user-${user.id}`, conversation = getConversation(validId(data.conversationId));
      const outcome = social.deleteGroup(db, conversation, actor);
      if (outcome.error) return reply(outcome.status, { error: outcome.error });
      delete db.messages[conversation.id];
      notifySocial(outcome.recipients); await save();
      return reply(200, { social: socialSnapshot() });
    }
    if (method === "POST" && path === "/api/conversations/read") {
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      if (!user) return reply(401, { error: "Sign in to read direct messages." });
      const readEntry = await takeAttempt(store, "conversation-read", request, 10 * 60 * 1000, 600);
      if (readEntry) return limitedReply(readEntry);
      const actor = `user-${user.id}`, conversation = getConversation(validId(data.conversationId));
      if (!conversation) return reply(404, { error: "That conversation is no longer available." });
      if (!(conversation.memberKeys || []).includes(actor)) return reply(403, { error: "You are not a participant in this conversation." });
      const list = db.messages[conversation.id] || [], messageId = data.messageId === undefined || data.messageId === "" ? (list[list.length - 1]?.id || "") : validId(data.messageId);
      if (messageId && !list.some(item => item.id === messageId)) return reply(404, { error: "That message is no longer in this conversation." });
      const read = social.markRead(conversation, actor, messageId);
      notifySocial([actor]); if (messageId) notifyConversationRead(conversation, actor, messageId); await save();
      return reply(200, { read, social: socialSnapshot() });
    }
    if (method === "POST" && ["/api/rooms", "/api/parties"].includes(path)) {
      const party = path.endsWith("parties"), name = clean(data.name, 42);
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const spaceEntry = await takeAttempt(store, "space", request, 10 * 60 * 1000, 30);
      if (spaceEntry) return limitedReply(spaceEntry);
      if (!who) return reply(400, { error: "Refresh the page and try again." });
      if (name.length < 2) return reply(400, { error: "Give the room a name with at least two characters." });
      const inviteCode = party ? randomBytes(18).toString("base64url") : "";
      const room = { id: `${party ? "party" : "room"}-${randomUUID()}`, name, title: name, topic: clean(data.topic, 100), emoji: party ? "✦" : "✳", color: party ? "#8069bd" : "#3c998b", type: party ? "party" : "channel", owner: user?.name || clean(data.owner, 32) || "Guest", memberKeys: [who], inviteCode, createdAt: new Date().toISOString() };
      if (party) room.ownerId = user?.id || who;
      (party ? db.parties : db.rooms).unshift(room); pushEvent(db, { type: "room", room: eventRoom(room) }); await save(); return reply(201, { room: safeRoom(room, who), inviteCode });
    }
    if (method === "POST" && path === "/api/servers") {
      const serverName = clean(data.name, 42), description = clean(data.description, 200);
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const spaceEntry = await takeAttempt(store, "space", request, 10 * 60 * 1000, 30);
      if (spaceEntry) return limitedReply(spaceEntry);
      if (!who) return reply(400, { error: "Reconnect to TurboChat and try again." });
      if (serverName.length < 2) return reply(400, { error: "Server names need at least two characters." });
      const templateKey = clean(data.template, 20);
      let template = null;
      if (templateKey) {
        template = manage.createServerFromTemplate(templateKey, randomUUID);
        if (!template) return reply(400, { error: "Choose a valid server template." });
      }
      const id = `server-${randomUUID()}`, inviteCode = randomBytes(18).toString("base64url");
      const server = {
        id, name: serverName,
        description: description || template?.description || "",
        emoji: clean(data.emoji, 8) || template?.emoji || "✳",
        banner: "",
        welcome: template?.welcome || `Welcome to ${serverName}! Say hello, share what you love, and make yourself at home.`,
        discoverable: false,
        discoveryCategory: template?.discoveryCategory || "communities",
        tags: template ? [...template.tags] : [],
        membersCanInvite: true,
        categories: template?.categories || [],
        ownerId: user?.id || who, memberKeys: [who],
        memberProfiles: { [who]: memberProfile(who, user, data) },
        inviteCode,
        channels: template?.channels || manage.defaultServerChannels(randomUUID),
        createdAt: new Date().toISOString()
      };
      manage.normalizeServer(server);
      db.servers.unshift(server); pushEvent(db, { type: "server", serverId: id, server: eventServer(server) }); await save(); return reply(201, { server: serverView(server), inviteCode });
    }
    if (method === "POST" && path === "/api/servers/join") {
      const server = getServer(validId(data.id));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const joinEntry = await takeAttempt(store, "join", request, 10 * 60 * 1000, 30);
      if (joinEntry) return limitedReply(joinEntry);
      if (!server || !who || !data.inviteCode || data.inviteCode !== server.inviteCode) return reply(404, { error: "This server invite is invalid or expired." });
      if (!server.memberKeys.includes(who)) server.memberKeys.push(who);
      server.memberProfiles ||= {};
      if (!server.memberProfiles[who]) server.memberProfiles[who] = memberProfile(who, user, data);
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/invite") {
      const server = getServer(validId(data.id));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const inviteEntry = await takeAttempt(store, "invite", request, 10 * 60 * 1000, 30);
      if (inviteEntry) return limitedReply(inviteEntry);
      if (!server || !isMember(server, who)) return reply(403, { error: "Join that server before inviting people." });
      if (!manage.ownsServer(server, who) && server.membersCanInvite === false) return reply(403, { error: "Only the server owner can invite people to this server." });
      server.inviteCode = randomBytes(18).toString("base64url"); await save(); return reply(200, { inviteCode: server.inviteCode });
    }
    if (method === "POST" && path === "/api/servers/settings") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const manageEntry = await takeAttempt(store, "manage", request, 10 * 60 * 1000, 180);
      if (manageEntry) return limitedReply(manageEntry);
      if (!server || !manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can change server settings." });
      const updated = manage.applyServerSettings(server, data);
      if (updated.error) return reply(400, { error: updated.error });
      Object.assign(server, updated.server);
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/categories") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const manageEntry = await takeAttempt(store, "manage", request, 10 * 60 * 1000, 180);
      if (manageEntry) return limitedReply(manageEntry);
      if (!server || !manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can change server categories." });
      const updated = manage.updateCategories(server, data.categories, randomUUID);
      if (updated.error) return reply(400, { error: updated.error });
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/channels") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const spaceEntry = await takeAttempt(store, "space", request, 10 * 60 * 1000, 30);
      if (spaceEntry) return limitedReply(spaceEntry);
      if (!server || !isMember(server, who)) return reply(403, { error: "Join that server before adding a channel." });
      if (!manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can add channels." });
      const created = manage.createChannel(server, data, randomUUID, ids => resolveMemberIds(server, ids));
      if (created.error) return reply(created.status || 400, { error: created.error });
      server.channels.push(created.channel); pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(201, { channel: manage.publicChannel(server, created.channel, who, publicMemberId), server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/channels/update") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const manageEntry = await takeAttempt(store, "manage", request, 10 * 60 * 1000, 180);
      if (manageEntry) return limitedReply(manageEntry);
      if (!server || !manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can edit channels." });
      const updated = manage.updateChannel(server, { ...data, channelId: validId(data.channelId) }, ids => resolveMemberIds(server, ids));
      if (updated.error) return reply(updated.status || 400, { error: updated.error });
      if (updated.channel.type !== "voice") removeVoicePeers(updated.channel.id, () => false);
      else removeVoicePeers(updated.channel.id);
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { channel: manage.publicChannel(server, updated.channel, who, publicMemberId), server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/channels/delete") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const manageEntry = await takeAttempt(store, "manage", request, 10 * 60 * 1000, 180);
      if (manageEntry) return limitedReply(manageEntry);
      if (!server || !manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can delete channels." });
      const removed = manage.deleteChannel(server, validId(data.channelId));
      if (removed.error) return reply(removed.status || 400, { error: removed.error });
      const { blobs } = await store.list({ prefix: `messages/${removed.channel.id}/` });
      await Promise.all(blobs.map(blob => store.delete(blob.key)));
      delete db.messages[removed.channel.id];
      removeVoicePeers(removed.channel.id, () => false);
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { ok: true, channelId: removed.channel.id, server: serverView(server) });
    }
    if (method === "POST" && path === "/api/servers/channels/reorder") {
      const server = getServer(validId(data.serverId));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const manageEntry = await takeAttempt(store, "manage", request, 10 * 60 * 1000, 180);
      if (manageEntry) return limitedReply(manageEntry);
      if (!server || !manage.ownsServer(server, who)) return reply(403, { error: "Only the server owner can reorder channels." });
      const updated = manage.reorderChannels(server, data.channels);
      if (updated.error) return reply(400, { error: updated.error });
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { server: serverView(server) });
    }
    if (method === "GET" && path === "/api/servers/discover") {
      const query = clean(url.searchParams.get("q"), 60).toLowerCase(), category = clean(url.searchParams.get("category"), 20);
      if (category && !manage.DISCOVERY_CATEGORIES.includes(category)) return reply(400, { error: "Choose a valid discovery category." });
      const servers = db.servers.filter(server => server.discoverable === true)
        .filter(server => !category || server.discoveryCategory === category)
        .filter(server => !query || `${server.name} ${server.description || ""} ${(server.tags || []).join(" ")}`.toLowerCase().includes(query))
        .sort((a, b) => (b.memberKeys?.length || 0) - (a.memberKeys?.length || 0) || String(a.name).localeCompare(String(b.name)))
        .slice(0, 60).map(server => manage.publicDiscoveryServer(server, who));
      return reply(200, { servers, categories: [...manage.DISCOVERY_CATEGORIES], templates: manage.templateSummaries() });
    }
    if (method === "POST" && path === "/api/servers/discover/join") {
      const server = getServer(validId(data.id));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const joinEntry = await takeAttempt(store, "join", request, 10 * 60 * 1000, 30);
      if (joinEntry) return limitedReply(joinEntry);
      if (!who) return reply(400, { error: "Reconnect to TurboChat and try again." });
      if (!server) return reply(404, { error: "This server is no longer open in discovery." });
      if (server.discoverable !== true) return reply(403, { error: "This server is not open to discovery." });
      if (!server.memberKeys.includes(who)) server.memberKeys.push(who);
      server.memberProfiles ||= {};
      if (!server.memberProfiles[who]) server.memberProfiles[who] = memberProfile(who, user, data);
      pushEvent(db, { type: "server", serverId: server.id, server: eventServer(server) }); await save(); return reply(200, { server: serverView(server) });
    }
    if (method === "POST" && path === "/api/parties/join") {
      const room = db.parties.find(item => item.id === validId(data.id));
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const joinEntry = await takeAttempt(store, "join", request, 10 * 60 * 1000, 30);
      if (joinEntry) return limitedReply(joinEntry);
      if (!room || !who || !data.inviteCode || data.inviteCode !== room.inviteCode) return reply(404, { error: "This party invite is invalid or expired." });
      if (!room.memberKeys.includes(who)) room.memberKeys.push(who);
      pushEvent(db, { type: "room", room: eventRoom(room) }); await save(); return reply(200, { room: safeRoom(room, who) });
    }
    if (method === "POST" && path === "/api/parties/delete") {
      if (!user) return reply(401, { error: "Sign in to manage your own private party." });
      const room = getParty(validId(data.id));
      if (!room) return reply(404, { error: "That party is no longer available." });
      if (!room.ownerId) return reply(409, { error: "Legacy parties cannot be deleted automatically." });
      if (room.ownerId !== user.id) return reply(403, { error: "Only the account that created this party can delete it." });
      if (data.confirmName !== room.name) return reply(400, { error: "Type the party name exactly to confirm." });
      const { blobs } = await store.list({ prefix: `messages/${room.id}/` });
      const messages = [...(db.messages[room.id] || []), ...await Promise.all(blobs.map(blob => store.get(blob.key, { type: "json", consistency: "strong" })))];
      // Deleted-message tombstones carry no user ID and must not block cleanup.
      if ((room.memberKeys || []).some(key => key !== who) || messages.some(message => !message || (!message.deleted && message.userId !== user.id))) return reply(409, { error: "This party has other people or their messages. It cannot be deleted here." });
      await store.set(`deleted-parties/${room.id}`, "1");
      db.parties = db.parties.filter(item => item.id !== room.id); delete db.messages[room.id];
      db.events = db.events.filter(event => partyReference(event) !== room.id);
      db.voicePeers = Object.fromEntries(Object.entries(db.voicePeers).filter(([, peer]) => peer.room !== room.id));
      for (const blob of blobs) await store.delete(blob.key);
      // Tell the owner's other open tabs to drop the party without exposing the raw account ID.
      pushEvent(db, { type: "room-delete", roomId: room.id, recipients: [who] });
      await save(); return reply(200, { ok: true });
    }
    if (method === "POST" && path === "/api/music") {
      const rawUrl = clean(data.url, 1000), title = clean(data.title, 100); let parsed;
      if (staleSession(request, user)) return reply(401, { error: signedOutError });
      const musicEntry = await takeAttempt(store, "music", request, 10 * 60 * 1000, 30);
      if (musicEntry) return limitedReply(musicEntry);
      try { parsed = new URL(rawUrl); } catch { return reply(400, { error: "Paste a valid audio, YouTube, or SoundCloud link." }); }
      if (!["http:", "https:"].includes(parsed.protocol)) return reply(400, { error: "Use an HTTP or HTTPS link." });
      const audio = /\.(mp3|m4a|ogg|oga|wav|aac|flac|opus)(?:$|\?)/i.test(parsed.pathname + parsed.search);
      if (!audio && !/(^|\.)youtube\.com$|^youtu\.be$|(^|\.)soundcloud\.com$/.test(parsed.hostname)) return reply(400, { error: "Use a YouTube, SoundCloud, or direct audio file link." });
      db.music = { url: parsed.toString(), title: title || parsed.hostname, submittedBy: user?.name || clean(data.guestName, 32) || "Guest", createdAt: new Date().toISOString() };
      pushEvent(db, { type: "music", track: db.music }); await save(); return reply(200, { track: db.music });
    }
    if (method === "POST" && path === "/api/register") {
      const name = clean(data.name, 32), email = clean(data.email, 120).toLowerCase(), password = typeof data.password === "string" ? data.password : "";
      if (name.length < 2) return reply(400, { error: "Choose a name with at least two characters." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: "Enter a valid email address." });
      if (password.length < 8 || password.length > 128) return reply(400, { error: "Use a password between 8 and 128 characters." });
      const registerEntry = await takeAttempt(store, "register", request, 10 * 60 * 1000, 20);
      if (registerEntry) return limitedReply(registerEntry);
      // Count duplicate-email attempts too, so registration cannot probe which emails exist.
      if (await findUserByEmail(email)) return reply(409, { error: "That email already has an account. Sign in instead." });
      const salt = randomBytes(16).toString("hex"), hash = (await scrypt(password, salt, 64)).toString("hex");
      return await withLock("state-write", async () => {
        db = await reloadState();
        refreshDerivedState();
        if (await findUserByEmail(email)) return reply(409, { error: "That email already has an account. Sign in instead." });
        const created = { id: randomUUID(), name, email, salt, passwordHash: hash, emoji: [...name][0].toUpperCase(), about: "", status: "online", createdAt: new Date().toISOString() };
        profile.ensureProfile(created);
        const base = profile.usernameFromName(name);
        const reserved = [];
        let chosenUsername = "";
        for (let attempt = 0; attempt < 100; attempt++) {
          const candidate = profile.uniqueUsername(db.users, base, "", reserved);
          if (await claimUsername(candidate, created.id)) { chosenUsername = candidate; break; }
          reserved.push(candidate);
        }
        if (!chosenUsername) return reply(409, { error: "Could not reserve a username. Try a different display name." });
        created.username = chosenUsername;
        profile.ensureProfile(created);
        await revokeCurrentSession();
        migrateGuestMemberships(data.guestId, created.id);
        db.users.push(created);
        const token = randomBytes(32).toString("base64url");
        try {
          await Promise.all([
            store.setJSON(`auth/users/${created.id}`, created),
            store.setJSON(`auth/emails/${emailKey(email)}`, created),
            store.set(`auth/email-owners/${emailKey(email)}`, created.id),
            store.setJSON(`auth/sessions/${token}`, { userId: created.id, expiresAt: Date.now() + sessionLifetime })
          ]);
        } catch (error) {
          await releaseUsername(chosenUsername, created.id);
          throw error;
        }
        pushEvent(db, { type: "presence", members: Object.values(db.presence), registeredCount: baseline + db.users.length });
        await save().catch(() => {});
        return reply(201, { user: publicUser(created) }, setCookie(token));
      });
    }
    if (method === "POST" && path === "/api/login") {
      const email = clean(data.email, 120).toLowerCase(), password = typeof data.password === "string" ? data.password : "";
      const loginBlocked = await takeAttempt(store, "login", request, 10 * 60 * 1000, 10);
      if (loginBlocked) return limitedReply(loginBlocked);
      const found = await findUserByEmail(email);
      // Hash even for unknown emails so response time does not reveal which emails have accounts.
      // Failed attempts keep the counted slot; a successful sign-in resets it below.
      const attemptHash = found && password.length <= 128 ? await scrypt(password, found.salt, 64) : await scrypt(password, dummySalt, 64);
      if (!found || password.length > 128 || !attemptHash.equals(Buffer.from(found.passwordHash, "hex"))) return reply(401, { error: "Email or password didn’t match." });
      profile.ensureProfile(found);
      if (found.suspension?.until && Date.parse(found.suspension.until) > Date.now()) return reply(403, { error: `Account suspended until ${found.suspension.until}.` });
      await resetAttempt(store, "login", request);
      await revokeCurrentSession();
      migrateGuestMemberships(data.guestId, found.id);
      const token = randomBytes(32).toString("base64url"); await store.setJSON(`auth/sessions/${token}`, { userId: found.id, expiresAt: Date.now() + sessionLifetime }); await save().catch(() => {}); return reply(200, { user: publicUser(found) }, setCookie(token));
    }
    if (method === "POST" && path === "/api/logout") {
      // Keep an authoritative tombstone for a live session: another in-flight state
      // save may still contain the old legacy session, but it must never restore access.
      // Unknown, expired, or already revoked tokens create no new records and no state write.
      const { legacyRemoved } = await revokeCurrentSession();
      let stateChanged = legacyRemoved;
      // Cleanup belongs only to the signed-in session, never to a guest ID in the body.
      const logoutKey = user ? `user-${user.id}` : "";
      if (logoutKey) {
        const hadPresence = Object.hasOwn(db.presence, logoutKey);
        if (hadPresence) { delete db.presence[logoutKey]; stateChanged = true; }
        const heldPeers = Object.entries(db.voicePeers).filter(([, peer]) => peer.who === logoutKey);
        for (const [peerId] of heldPeers) delete db.voicePeers[peerId];
        if (heldPeers.length) {
          stateChanged = true;
          for (const room of new Set(heldPeers.map(([, peer]) => peer.room))) pushEvent(db, { type: "voice", room, participants: hostedVoiceList(room) });
        }
        if (hadPresence) {
          stateChanged = true;
          pushEvent(db, { type: "presence", members: online.filter(member => member.id !== logoutKey), registeredCount: baseline + db.users.length });
        }
      }
      if (stateChanged) await save().catch(() => {}); return reply(200, { ok: true }, { "set-cookie": "orbit_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure" });
    }
    if (method === "POST" && path === "/api/account/delete") {
      if (!user) return reply(401, { error: "Sign in before deleting an unused account." });
      // Each check runs scrypt, so bound password guesses per client address.
      const deleteEntry = await takeAttempt(store, "delete-account", request, 10 * 60 * 1000, 20);
      if (deleteEntry) return limitedReply(deleteEntry);
      if (data.confirmation !== "DELETE") return reply(400, { error: "Type DELETE exactly to confirm." });
      const password = typeof data.password === "string" ? data.password : "";
      if (!password || password.length > 128 || !(await scrypt(password, user.salt, 64)).equals(Buffer.from(user.passwordHash, "hex"))) return reply(401, { error: "Your current password did not match." });
      if (social.socialTouchesUser(db, who) || [...db.parties, ...db.servers].some(group => isMember(group, who) || [user.id, who].includes(group.ownerId)) || Object.values(db.messages).some(messages => messages.some(message => message.userId === user.id))) return reply(409, { error: "Only unused accounts can be deleted here. Your account still has messages, friends, conversations, a server, or a party." });
      const { blobs } = await store.list({ prefix: "messages/" });
      // Bound concurrency so checking old message history does not become a
      // long serial chain, while still refusing deletion if a record is unreadable.
      for (let offset = 0; offset < blobs.length; offset += 16) {
        const messages = await Promise.all(blobs.slice(offset, offset + 16).map(blob => store.get(blob.key, { type: "json", consistency: "strong" })));
        // Deleted-message tombstones carry no user ID and must not block cleanup.
        if (messages.some(message => !message || (!message.deleted && message.userId === user.id))) return reply(409, { error: "Only accounts without remaining authored messages can be deleted here." });
      }
      await Promise.all([store.set(`auth/deleted-users/${user.id}`, "1"), store.setJSON(`auth/deleted-emails/${emailKey(user.email)}`, { userId: user.id, deletedAt: new Date().toISOString() })]);
      await store.delete(`auth/users/${user.id}`);
      await Promise.all([
        deleteOwnedHostedProfileImage(store, profile.managedImageIdFromUrl(user.avatarUrl), user.id),
        deleteOwnedHostedProfileImage(store, profile.managedImageIdFromUrl(user.bannerUrl), user.id),
        releaseUsername(user.username, user.id)
      ]);
      const indexed = await store.get(`auth/emails/${emailKey(user.email)}`, { type: "json", consistency: "strong" });
      if (indexed?.id === user.id) await store.delete(`auth/emails/${emailKey(user.email)}`);
      db.users = db.users.filter(entry => entry.id !== user.id);
      if (db.sessions) for (const [key, value] of Object.entries(db.sessions)) if (value === user.id || value?.userId === user.id) delete db.sessions[key];
      delete db.presence[who];
      const heldPeers = Object.entries(db.voicePeers).filter(([, peer]) => peer.who === who);
      const peerIds = new Set(heldPeers.map(([, peer]) => peer.peerId));
      db.events = db.events.filter(event => event.id !== who).map(event => ({ ...event, ...(Array.isArray(event.members) ? { members: event.members.filter(member => member.id !== who) } : {}), ...(Array.isArray(event.participants) ? { participants: event.participants.filter(peer => !peerIds.has(peer.peerId)) } : {}) }));
      db.voicePeers = Object.fromEntries(Object.entries(db.voicePeers).filter(([, peer]) => peer.who !== who));
      for (const room of new Set(heldPeers.map(([, peer]) => peer.room))) pushEvent(db, { type: "voice", room, participants: hostedVoiceList(room) });
      pushEvent(db, { type: "presence", members: online.filter(member => member.id !== who), registeredCount: baseline + db.users.length });
      await save(); return reply(200, { ok: true }, { "set-cookie": "orbit_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure" });
    }
    if (method === "GET" && path === "/api/profile") {
      const targetPublicId = validId(url.searchParams.get("userId"));
      if (!targetPublicId) {
        if (!user) return reply(401, { error: "Sign in to view your profile." });
        profile.ensureProfile(user);
        const selfKey = `user-${user.id}`;
        const selfProfile = profile.publicProfile(user, { isSelf: true, online: Boolean(db.presence[selfKey]) });
        selfProfile.id = publicMemberId(selfKey);
        return reply(200, { profile: selfProfile, mutualServers: [], friendship: "self", requestId: "", online: selfProfile.online });
      }
      const targetKey = accountKeyFromPublicId(targetPublicId);
      const target = targetKey ? db.users.find(item => `user-${item.id}` === targetKey) : null;
      if (!target) return reply(404, { error: "That profile is no longer available." });
      profile.ensureProfile(target);
      const viewerKey = user ? `user-${user.id}` : (validId(url.searchParams.get("guestId")) ? `guest-${validId(url.searchParams.get("guestId"))}` : "");
      const isSelf = viewerKey === targetKey;
      const friendship = isSelf ? "self" : social.blockedBetween(db, viewerKey, targetKey) ? (social.blocks(db, viewerKey, targetKey) ? "blocked-by-you" : "blocked") : (social.areFriends(db, viewerKey, targetKey) ? "friends" : (db.friendRequests.some(item => item.from === viewerKey && item.to === targetKey) ? "outgoing" : (db.friendRequests.some(item => item.from === targetKey && item.to === viewerKey) ? "incoming" : "none")));
      const blocked = !isSelf && social.blockedBetween(db, viewerKey, targetKey);
      if (blocked) return reply(403, { error: "This profile is not available." });
      const isFriend = friendship === "friends";
      const onlineTarget = Boolean(db.presence[targetKey]);
      const context = { isSelf, isFriend, blocked, online: onlineTarget };
      const projection = profile.privacyProjection(target, context);
      if (!projection.allowed) return reply(403, { error: "This profile is private." });
      const publicView = profile.publicProfile(target, context);
      publicView.id = targetPublicId;
      const mutualServers = (projection.canSeeMutualServers && viewerKey && !isSelf) ? db.servers.filter(server => (server.memberKeys || []).includes(viewerKey) && (server.memberKeys || []).includes(targetKey)).map(server => ({ id: server.id, name: server.name, emoji: server.emoji || "✳" })) : [];
      let pendingRequest = null;
      if (friendship === "incoming") pendingRequest = db.friendRequests.find(item => item.to === viewerKey && item.from === targetKey) || null;
      else if (friendship === "outgoing") pendingRequest = db.friendRequests.find(item => item.from === viewerKey && item.to === targetKey) || null;
      return reply(200, { profile: publicView, mutualServers, mutualServersHidden: projection.mutualServersHidden, friendship, requestId: pendingRequest?.id || "", online: projection.online });
    }
    if (method === "POST" && path === "/api/profile") {
      if (!user) return reply(401, { error: "Sign in to edit your profile." });
      const profileEntry = await takeAttempt(store, "profile", request, 10 * 60 * 1000, 30);
      if (profileEntry) return limitedReply(profileEntry);
      return await withLock("state-write", async () => {
        db = await reloadState();
        refreshDerivedState();
        const storedUser = await store.get(`auth/users/${user.id}`, { type: "json", consistency: "strong" });
        const stateUser = db.users.find(item => item.id === user.id);
        if (!storedUser && !stateUser) return reply(404, { error: "Account not found." });
        const latestUser = { ...(stateUser || {}), ...(storedUser || {}) };
        if (!storedUser?.username && stateUser?.username) latestUser.username = stateUser.username;
        profile.ensureProfile(latestUser);
        const payload = { ...data };
        const prepared = [];
        for (const [field, kind] of [["avatarUrl", "avatar"], ["bannerUrl", "banner"]]) {
          if (typeof payload[field] !== "string") continue;
          const rawValue = payload[field].trim();
          if (!profile.isImageDataUrl(rawValue)) continue;
          const parsed = profile.parseImageInput(rawValue, { kind });
          if (parsed.error) return reply(parsed.status, { error: parsed.error });
          const id = randomBytes(16).toString("hex");
          prepared.push({ id, kind, contentType: parsed.contentType, buffer: parsed.buffer, url: profile.managedImageUrl(id) });
          payload[field] = profile.managedImageUrl(id);
        }
        const allowedManagedUrls = new Set(prepared.map(item => item.url));
        for (const field of ["avatarUrl", "bannerUrl"]) {
          const value = typeof payload[field] === "string" ? payload[field].trim() : "";
          if (!profile.isManagedImageUrl(value) || allowedManagedUrls.has(value)) continue;
          const image = await readHostedProfileImage(store, profile.managedImageIdFromUrl(value));
          if (image?.meta?.ownerId === latestUser.id) allowedManagedUrls.add(value);
          else return reply(400, { error: "Use a valid image link or upload a new image." });
        }
        const ownedImageUrl = value => allowedManagedUrls.has(value);
        const clone = { ...latestUser, privacy: { ...(latestUser.privacy || {}) }, badges: [...(latestUser.badges || [])], cosmeticBadges: [...(latestUser.cosmeticBadges || [])], trustedBadges: [...(latestUser.trustedBadges || [])] };
        const validationError = profile.applyProfileUpdate(clone, payload, { users: db.users, ownedImageUrl });
        if (validationError) return reply(validationError.status, { error: validationError.error });
        const usernameChanged = clone.username !== latestUser.username;
        let claimedNewUsername = false;
        if (usernameChanged) {
          claimedNewUsername = await claimUsername(clone.username, latestUser.id);
          if (!claimedNewUsername) return reply(409, { error: "That username is already taken." });
        }
        const written = [];
        try {
          for (const item of prepared) {
            await saveHostedProfileImage(store, { id: item.id, ownerId: latestUser.id, kind: item.kind, contentType: item.contentType, buffer: item.buffer });
            written.push(item.id);
          }
        } catch (error) {
          for (const id of written) await deleteHostedProfileImage(store, id);
          if (claimedNewUsername) await releaseUsername(clone.username, latestUser.id);
          console.error("Hosted profile image save failed:", error.message);
          return reply(500, { error: "Your image could not be saved. Try again." });
        }
        const oldAvatar = latestUser.avatarUrl, oldBanner = latestUser.bannerUrl, oldUsername = latestUser.username;
        const error = profile.applyProfileUpdate(latestUser, payload, { users: db.users, ownedImageUrl });
        if (error) {
          for (const item of prepared) await deleteHostedProfileImage(store, item.id);
          if (claimedNewUsername) await releaseUsername(clone.username, latestUser.id);
          return reply(error.status, { error: error.error });
        }
        const profileKey = `user-${latestUser.id}`;
        try {
          const emailIndex = `auth/emails/${emailKey(latestUser.email)}`;
          await Promise.all([store.setJSON(`auth/users/${latestUser.id}`, latestUser), store.setJSON(emailIndex, latestUser)]);
          db.users = db.users.map(item => item.id === latestUser.id ? latestUser : item);
          if (!db.users.some(item => item.id === latestUser.id)) db.users.push(latestUser);
          const presenceEntry = db.presence[profileKey];
          if (presenceEntry) Object.assign(presenceEntry, { name: latestUser.name, emoji: latestUser.emoji, avatarUrl: latestUser.avatarUrl || "", about: latestUser.about, status: latestUser.status, seenAt: Date.now() });
          const voiceRooms = new Set();
          for (const peer of Object.values(db.voicePeers)) {
            if (peer.who !== profileKey) continue;
            peer.name = latestUser.name;
            const roomRef = peer.room;
            delete db.voicePeers[peer.peerId];
            db.voicePeers[peer.peerId] = peer;
            if (roomRef) voiceRooms.add(roomRef);
          }
          for (const room of voiceRooms) pushEvent(db, { type: "voice", room, participants: hostedVoiceList(room) });
          pushEvent(db, { type: "presence", members: Object.values(db.presence), registeredCount: baseline + db.users.length });
          pushEvent(db, { type: "profile", profileId: publicMemberId(profileKey), name: latestUser.name, displayName: latestUser.displayName || latestUser.name, emoji: latestUser.emoji || "✦", avatarUrl: latestUser.avatarUrl || "" });
          const friendKeys = [...new Set((db.friendships || []).filter(item => item.members?.includes(profileKey)).flatMap(item => item.members || []))];
          notifySocial([...friendKeys, profileKey]);
          await save();
        } catch (error) {
          for (const item of prepared) await deleteHostedProfileImage(store, item.id);
          if (claimedNewUsername) await releaseUsername(latestUser.username, latestUser.id);
          throw error;
        }
        if (usernameChanged) await releaseUsername(oldUsername, latestUser.id);
        for (const [oldUrl, newUrl] of [[oldAvatar, latestUser.avatarUrl], [oldBanner, latestUser.bannerUrl]]) {
          const oldId = profile.managedImageIdFromUrl(oldUrl);
          if (oldId && oldUrl !== newUrl) await deleteOwnedHostedProfileImage(store, oldId, latestUser.id);
        }
        return reply(200, { user: publicUser(latestUser) });
      });
    }
    if (method === "GET" && path === "/api/admin/review") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const query = String(url.searchParams.get("q") || "").toLowerCase().trim();
      const users = (db.users || []).map(item => {
        profile.ensureProfile(item);
        return { id: publicMemberId(`user-${item.id}`), name: item.name, username: item.username, trustedBadges: [...(item.trustedBadges || [])], reviewedTrustedBadges: [...(item.reviewedTrustedBadges || [])] };
      }).filter(item => !query || item.name.toLowerCase().includes(query) || item.username.toLowerCase().includes(query) || item.id.includes(query));
      return reply(200, { users });
    }
    if (method === "POST" && path === "/api/admin/trusted-badge") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const publicId = validId(data.userId);
      const badge = String(data.badge || "").trim();
      const enabled = data.enabled !== false;
      const targetKey = accountKeyFromPublicId(publicId);
      const target = targetKey ? db.users.find(item => `user-${item.id}` === targetKey) : null;
      if (!target) return reply(404, { error: "Account not found." });
      if (!profile.TRUSTED_BADGES.includes(badge)) return reply(400, { error: "Choose a valid trusted badge." });
      if (user && publicId === publicMemberId(`user-${user.id}`)) return reply(403, { error: "You cannot grant or revoke trusted badges for your own account." });
      return await withLock("state-write", async () => {
        profile.ensureProfile(target);
        profile.setTrustedBadge(target, badge, enabled);
        const authRecord = await store.get(`auth/users/${target.id}`, { type: "json", consistency: "strong" });
        if (authRecord) { profile.ensureProfile(authRecord); profile.setTrustedBadge(authRecord, badge, enabled); await store.setJSON(`auth/users/${target.id}`, authRecord); }
        const emailIndex = `auth/emails/${emailKey(target.email)}`;
        await store.setJSON(emailIndex, target).catch(() => {});
        db.users = db.users.map(item => item.id === target.id ? target : item);
        if (!db.users.some(item => item.id === target.id)) db.users.push(target);
        await save();
        auditAdmin(user, enabled ? "grant-trusted-badge" : "revoke-trusted-badge", "user", publicId, badge);
        pushEvent(db, { type: "profile", profileId: publicId, name: target.name, displayName: target.displayName || target.name, emoji: target.emoji || "✦", avatarUrl: target.avatarUrl || "" });
        return reply(200, { ok: true, user: { id: publicId, trustedBadges: [...(target.trustedBadges || [])] } });
      });
    }
    if (method === "POST" && path === "/api/reports") {
      if (!user) return reply(401, { error: "Sign in before reporting." });
      const targetType = String(data.targetType || "").trim();
      const targetId = validId(data.targetId) || clean(data.targetId, 120);
      const category = String(data.category || "").trim().toLowerCase();
      const allowedTypes = new Set(["message", "account", "server"]);
      const allowedCategories = new Set(["spam", "harassment", "impersonation", "inappropriate", "scam", "abuse", "other"]);
      if (!allowedTypes.has(targetType)) return reply(400, { error: "Choose a valid report target." });
      if (!allowedCategories.has(category)) return reply(400, { error: "Choose a valid report category." });
      const details = clean(data.details, 500);
      db.reports ||= [];
      const report = { id: randomUUID(), targetType, targetId, category, details, status: "open", createdAt: new Date().toISOString(), reporterKey: `user-${user.id}`, reporterLabel: "Anonymous reporter", notes: [] };
      if (targetType === "message") {
        for (const channel of Object.keys(db.messages || {})) {
          const msg = (db.messages[channel] || []).find(item => item.id === targetId);
          if (msg) { report.evidence = clean(msg.text, 500); report.channel = channel; break; }
        }
      } else if (targetType === "account") {
        const targetUser = (db.users || []).find(item => publicMemberId(`user-${item.id}`) === targetId || item.id === targetId);
        if (targetUser) { profile.ensureProfile(targetUser); report.evidence = `${targetUser.name} (${targetUser.username})`; }
      } else if (targetType === "server") {
        const server = (db.servers || []).find(item => item.id === targetId);
        if (server) report.evidence = `${server.name} (${server.id})`;
      }
      db.reports.unshift(report);
      db.reports = db.reports.slice(0, 1000);
      await save();
      return reply(201, { ok: true, report: { id: report.id, status: report.status } });
    }
    if (method === "GET" && path === "/api/admin/overview") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const messages = Object.values(db.messages || {}).reduce((total, list) => total + (Array.isArray(list) ? list.length : 0), 0);
      return reply(200, {
        service: "orbit-chat", release: "turbochat-21", timestamp: new Date().toISOString(),
        counts: { registeredAccounts: (db.users || []).length, servers: (db.servers || []).length, conversations: (db.conversations || []).length, messages, onlineMembers: Object.keys(db.presence || {}).length, voicePeers: Object.keys(db.voicePeers || {}).length, openReports: (db.reports || []).filter(item => item.status === "open").length, auditEntries: (db.adminAudit || []).length },
        storage: { type: "hosted", backend: "upstash-redis" }
      });
    }
    if (method === "GET" && path === "/api/admin/users") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const query = String(url.searchParams.get("q") || "").toLowerCase().trim();
      const statusFilter = String(url.searchParams.get("status") || "").toLowerCase().trim();
      const users = (db.users || []).map(item => {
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
          reportsAgainst: (db.reports || []).filter(report => report.targetType === "account" && report.targetId === publicId).length
        };
      }).filter(Boolean);
      return reply(200, { users });
    }
    if (method === "POST" && path === "/api/admin/user-action") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const publicId = validId(data.userId);
      const targetKey = accountKeyFromPublicId(publicId);
      const target = targetKey ? db.users.find(item => `user-${item.id}` === targetKey) : null;
      if (!target) return reply(404, { error: "Account not found." });
      if (user && publicId === publicMemberId(`user-${user.id}`) && (data.action === "suspend" || data.action === "warn")) return reply(403, { error: "You cannot moderate your own account." });
      profile.ensureProfile(target);
      const action = String(data.action || "").trim();
      const reason = clean(data.reason, 300);
      return await withLock("state-write", async () => {
        db = await reloadState();
        refreshDerivedState();
        const lockedTarget = db.users.find(item => item.id === target.id) || target;
        profile.ensureProfile(lockedTarget);
        if (action === "warn") {
          lockedTarget.warnings ||= [];
          lockedTarget.warnings.push({ id: randomUUID(), reason: reason || "Warning issued by administrator.", by: user?.id || "token", createdAt: new Date().toISOString() });
          lockedTarget.warnings = lockedTarget.warnings.slice(-50);
          auditAdmin(user, "warn-user", "user", publicId, reason);
        } else if (action === "suspend") {
          const until = data.until ? new Date(data.until).toISOString() : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          lockedTarget.suspension = { reason: reason || "Suspended by administrator.", until, by: user?.id || "token", createdAt: new Date().toISOString() };
          auditAdmin(user, "suspend-user", "user", publicId, `${reason} until ${until}`);
        } else if (action === "unsuspend" || action === "lift-suspension") {
          delete lockedTarget.suspension;
          auditAdmin(user, "unsuspend-user", "user", publicId, reason);
        } else {
          return reply(400, { error: "Choose a valid moderation action." });
        }
        db.users = db.users.map(item => item.id === lockedTarget.id ? lockedTarget : item);
        if (!db.users.some(item => item.id === lockedTarget.id)) db.users.push(lockedTarget);
        const authRecord = await store.get(`auth/users/${lockedTarget.id}`, { type: "json", consistency: "strong" });
        if (authRecord) { profile.ensureProfile(authRecord); if (action === "warn") { authRecord.warnings = lockedTarget.warnings; } else if (action === "suspend") { authRecord.suspension = lockedTarget.suspension; } else { delete authRecord.suspension; } await store.setJSON(`auth/users/${lockedTarget.id}`, authRecord); }
        await save();
        return reply(200, { ok: true, user: { id: publicId, accountStatus: lockedTarget.suspension ? "suspended" : "active", suspension: lockedTarget.suspension || null } });
      });
    }
    if (method === "GET" && path === "/api/admin/reports") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const status = String(url.searchParams.get("status") || "").toLowerCase().trim();
      const category = String(url.searchParams.get("category") || "").toLowerCase().trim();
      const reports = (db.reports || []).filter(item => (!status || item.status === status) && (!category || item.category === category)).map(item => ({ id: item.id, targetType: item.targetType, targetId: item.targetId, category: item.category, details: item.details, evidence: item.evidence || "", status: item.status, createdAt: item.createdAt, decision: item.decision || "", notes: item.notes || [], reviewer: item.reviewer || "", resolvedAt: item.resolvedAt || "" }));
      return reply(200, { reports });
    }
    if (method === "POST" && path === "/api/admin/reports/decision") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const reportId = validId(data.reportId);
      const report = (db.reports || []).find(item => item.id === reportId);
      if (!report) return reply(404, { error: "Report not found." });
      const action = String(data.action || data.decision || "").toLowerCase().trim();
      return await withLock("state-write", async () => {
        db = await reloadState();
        refreshDerivedState();
        const lockedReport = (db.reports || []).find(item => item.id === reportId);
        if (!lockedReport) return reply(404, { error: "Report not found." });
        if (action === "resolve") lockedReport.status = "resolved";
        else if (action === "dismiss") lockedReport.status = "dismissed";
        else if (action === "note") lockedReport.status = lockedReport.status || "open";
        else return reply(400, { error: "Choose a valid report action." });
        lockedReport.decision = clean(data.decision || action, 120);
        lockedReport.notes ||= [];
        if (data.notes) lockedReport.notes.push({ text: clean(data.notes, 500), by: user?.id || "token", createdAt: new Date().toISOString() });
        lockedReport.reviewer = user?.id || "token";
        lockedReport.resolvedAt = new Date().toISOString();
        db.reports = db.reports.map(item => item.id === lockedReport.id ? lockedReport : item);
        auditAdmin(user, `report-${lockedReport.status}`, "report", lockedReport.id, lockedReport.decision);
        await save();
        return reply(200, { ok: true, report: { id: lockedReport.id, status: lockedReport.status } });
      });
    }
    if (method === "GET" && path === "/api/admin/servers") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const servers = (db.servers || []).map(server => {
        const ownerUser = typeof server.ownerId === "string" ? (db.users || []).find(item => item.id === server.ownerId) : null;
        return { id: server.id, name: server.name, emoji: server.emoji || "✳", memberCount: (server.memberKeys || []).length, channelCount: (server.channels || []).length, owner: ownerUser ? publicMemberId(`user-${ownerUser.id}`) : (server.ownerId || ""), createdAt: server.createdAt || "" };
      });
      return reply(200, { servers });
    }
    if (method === "GET" && path === "/api/admin/health") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const started = Date.now();
      const messages = Object.values(db.messages || {}).reduce((total, list) => total + (Array.isArray(list) ? list.length : 0), 0);
      let storageConnected = true;
      try { await store.get("state", { type: "json", consistency: "strong" }); } catch { storageConnected = false; }
      return reply(200, {
        ok: true, service: "orbit-chat", release: "turbochat-21", timestamp: new Date().toISOString(),
        measured: { api: "available", storage: storageConnected ? "connected" : "unavailable", responseTimeMs: Date.now() - started, onlineMembers: Object.keys(db.presence || {}).length, voicePeers: Object.keys(db.voicePeers || {}).length },
        estimates: { redisCommandUsage: "Estimated from request patterns; not directly measured.", uptimeSeconds: "Not meaningful for serverless instances." },
        counts: { registeredAccounts: (db.users || []).length, servers: (db.servers || []).length, conversations: (db.conversations || []).length, messages, openReports: (db.reports || []).filter(item => item.status === "open").length },
        recentErrors: []
      });
    }
    if (method === "GET" && path === "/api/admin/storage") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      let imageCount = 0, imageSize = 0;
      try {
        const listed = await store.list({ prefix: "profile-images/" });
        const blobs = Array.isArray(listed?.blobs) ? listed.blobs : [];
        imageCount = blobs.length;
        // Size is not included in list; estimate from state if present.
      } catch {}
      const stateBytes = JSON.stringify(db).length;
      return reply(200, { type: "hosted", redisConfigured: typeof store.increment === "function", stateBytes, images: { count: imageCount, bytes: imageSize, note: "Image bytes are not returned by list; count is measured." } });
    }
    if (method === "GET" && path === "/api/admin/audit") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      return reply(200, { entries: (db.adminAudit || []).slice(0, limit) });
    }
    if (method === "GET" && path === "/api/admin/settings") {
      if (!isAdminUser(user)) return reply(403, { error: "Admin access required." });
      return reply(200, { adminTokenConfigured: !!process.env.TURBOCHAT_ADMIN_TOKEN, storageMode: "hosted", limits: { ordinaryBodyBytes: profile.PROFILE_LIMITS.ordinaryBodyBytes, profileBodyBytes: profile.PROFILE_LIMITS.profileBodyBytes, avatarBytes: profile.PROFILE_LIMITS.avatarBytes, bannerBytes: profile.PROFILE_LIMITS.bannerBytes } });
    }

    // Leaving must always work, so a person with an ended session can still clean up their call entry.
    if (path.startsWith("/api/voice/") && method === "POST" && path !== "/api/voice/leave" && staleSession(request, user)) return reply(401, { error: signedOutError });
    if (path.startsWith("/api/voice/") && method === "POST" && path !== "/api/voice/leave") {
      const voiceEntry = await takeAttempt(store, "voice", request, 10 * 60 * 1000, 600);
      if (voiceEntry) return limitedReply(voiceEntry);
    }
    if (path.startsWith("/api/voice/") && method === "POST" && validId(data.room) && !canSee(validId(data.room))) return reply(403, { error: "Join this space before entering voice." });
    if (path.startsWith("/api/voice/") && method === "POST" && validId(data.room) && getConversation(validId(data.room)) && path !== "/api/voice/leave") return reply(403, { error: "Voice is not available in private messages." });
    if (path === "/api/voice/join" && method === "POST") {
      const room = validId(data.room), peerId = validId(data.peerId);
      if (!who || !room || !peerId) return reply(400, { error: "Reconnect to chat before joining voice." });
      if (!canSee(room)) return reply(403, { error: "Join this party before entering voice." });
      const previous = db.voicePeers[peerId];
      // A live voice slot belongs to its caller. Another identity must not evict it or receive its signals.
      if (previous && previous.who !== who) return reply(409, { error: "That voice connection is already in use. Refresh the page and try again." });
      const sameSession = previous?.who === who && previous?.room === room;
      const peer = { peerId, room, who, name: user?.name || clean(data.guestName, 32) || "Guest", muted: sameSession && previous.muted, deafened: sameSession && previous.deafened, seenAt: Date.now() };
      const roomList = target => hostedVoiceList(target);
      // A join doubles as a voice heartbeat. A fresh join that changes nothing needs no state write.
      if (sameSession && previous.name === peer.name && previous.seenAt > Date.now() - 15000) return reply(200, { participants: roomList(room) });
      db.voicePeers[peerId] = peer;
      const participants = roomList(room);
      // Moving a peer to another room also refreshes the room it left.
      if (previous && previous.room !== room) pushEvent(db, { type: "voice", room: previous.room, participants: roomList(previous.room) });
      // A join also acts as a heartbeat. Only announce a roster change so this
      // repair path does not flood the shared event log while people are talking.
      if (!previous || previous.room !== room || previous.name !== peer.name || previous.muted !== peer.muted || previous.deafened !== peer.deafened) pushEvent(db, { type: "voice", room, participants });
      await save(); return reply(200, { participants });
    }
    if (path === "/api/voice/leave" && method === "POST") {
      const peerId = validId(data.peerId), peer = db.voicePeers[peerId];
      if (!peer || peer.who !== who) return reply(200, { ok: true });
      const room = peer.room; delete db.voicePeers[peerId];
      pushEvent(db, { type: "voice", room, participants: hostedVoiceList(room) });
      await save(); return reply(200, { ok: true });
    }
    if (path === "/api/voice/state" && method === "POST") {
      const peer = db.voicePeers[validId(data.peerId)];
      if (!peer || peer.who !== who || peer.room !== validId(data.room)) return reply(409, { error: "Rejoin voice to change microphone settings." });
      const muted = !!data.muted, deafened = !!data.deafened, changed = peer.muted !== muted || peer.deafened !== deafened;
      if (!changed && peer.seenAt > Date.now() - 15000) return reply(200, { ok: true });
      peer.muted = muted; peer.deafened = deafened; peer.seenAt = Date.now();
      if (changed) pushEvent(db, { type: "voice", room: peer.room, participants: hostedVoiceList(peer.room) });
      await save(); return reply(200, { ok: true });
    }
    if (path === "/api/voice/signal" && method === "POST") {
      const from = db.voicePeers[validId(data.peerId)], targetId = validId(data.targetId), target = db.voicePeers[targetId];
      if (!from || from.who !== who || from.room !== validId(data.room) || !target || target.room !== from.room || !data.signal || typeof data.signal !== "object") return reply(409, { error: "The other caller left voice. Rejoin and try again." });
      pushEvent(db, { type: "signal", room: from.room, from: from.peerId, to: targetId, signal: data.signal }); await save(); return reply(202, { ok: true });
    }
    if (path.startsWith("/api/voice/")) return reply(404, { error: "Unknown voice route." });
    return reply(404, { error: "Unknown TurboChat route." });
  } catch (error) {
    if (error && Number.isInteger(error.status) && error.status >= 400 && error.status < 600) return reply(error.status, { error: error.message || "The request could not be completed." });
    console.error("Hosted API error:", error);
    return reply(500, { error: "The chat service could not complete this request. Check the server logs." });
  }
};
}
