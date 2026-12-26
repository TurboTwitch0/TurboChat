"use strict";

// Shared friends, blocking, direct-message, and private-group rules for both backends.
// Accounts only: guests can browse public rooms, but persistent private conversations need an account.

const crypto = require("node:crypto");
const profile = require("./profile.cjs");
const MAX_GROUP_MEMBERS = 12;
const MAX_GROUP_NAME = 40;
const FRIEND_CODE_PREFIX = "TC-";

function ensureSocial(store) {
  store.friendships ||= [];
  store.friendRequests ||= [];
  store.blocks ||= [];
  store.conversations ||= [];
  return store;
}

function friendCodeFor(userId) {
  return FRIEND_CODE_PREFIX + crypto.createHash("sha256").update(`turbochat-friend-code:${userId}`).digest("hex").slice(0, 8).toUpperCase();
}

function normalizeFriendCode(value) {
  const raw = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  const code = raw.startsWith(FRIEND_CODE_PREFIX) ? raw : /^[A-F0-9]{8}$/.test(raw) ? FRIEND_CODE_PREFIX + raw : raw;
  return /^TC-[A-F0-9]{8}$/.test(code) ? code : "";
}

function pairKey(a, b) { return [a, b].sort().join("|"); }
function isAccountKey(key) { return typeof key === "string" && /^user-[\w-]{1,100}$/.test(key); }
function nowIso(now) { return typeof now === "function" ? now() : typeof now === "string" ? now : new Date().toISOString(); }

function areFriends(store, a, b) {
  if (!a || !b || a === b) return false;
  return (store.friendships || []).some(item => item.members?.includes(a) && item.members?.includes(b));
}

function blocks(store, blocker, blocked) {
  return (store.blocks || []).some(item => item.blocker === blocker && item.blocked === blocked);
}

function blockedBetween(store, a, b) {
  if (!a || !b) return false;
  return blocks(store, a, b) || blocks(store, b, a);
}

function removePair(store, a, b) {
  ensureSocial(store);
  const before = store.friendships.length + store.friendRequests.length;
  store.friendships = store.friendships.filter(item => !(item.members?.includes(a) && item.members?.includes(b)));
  store.friendRequests = store.friendRequests.filter(item => !((item.from === a && item.to === b) || (item.from === b && item.to === a)));
  return before !== store.friendships.length + store.friendRequests.length;
}

function sendFriendRequest(store, from, to, makeId, now, targetUser) {
  ensureSocial(store);
  if (!isAccountKey(from) || !isAccountKey(to)) return { error: "Friend requests need two TurboChat accounts.", status: 400 };
  if (from === to) return { error: "You cannot add yourself as a friend.", status: 400 };
  if (blockedBetween(store, from, to)) return { error: "You cannot send a friend request to this person.", status: 403 };
  if (areFriends(store, from, to)) return { error: "You are already friends.", status: 409 };
  const incoming = store.friendRequests.find(item => item.from === to && item.to === from);
  if (incoming) {
    removePair(store, from, to);
    const friendship = { id: `friend-${makeId()}`, members: [from, to].sort(), createdAt: nowIso(now) };
    store.friendships.push(friendship);
    return { accepted: true, friendship };
  }
  if (targetUser && !profile.privacySettings(targetUser).allowFriendRequests) return { error: "This account is not accepting friend requests.", status: 403 };
  if (store.friendRequests.some(item => item.from === from && item.to === to)) return { error: "You already sent this person a friend request.", status: 409 };
  const request = { id: `request-${makeId()}`, from, to, createdAt: nowIso(now) };
  store.friendRequests.push(request);
  return { accepted: false, request };
}

function findIncomingRequest(store, requestId) {
  return (store.friendRequests || []).find(item => item.id === requestId);
}

function acceptFriendRequest(store, requestId, who, makeId, now) {
  ensureSocial(store);
  const request = findIncomingRequest(store, requestId);
  if (!request) return { error: "That friend request is no longer available.", status: 404 };
  if (request.to !== who) return { error: "Only the person who received this request can answer it.", status: 403 };
  if (blockedBetween(store, request.from, request.to)) return { error: "You cannot accept this friend request while a block is active.", status: 403 };
  removePair(store, request.from, request.to);
  const friendship = { id: `friend-${makeId()}`, members: [request.from, request.to].sort(), createdAt: nowIso(now) };
  store.friendships.push(friendship);
  return { friendship, from: request.from };
}

function declineFriendRequest(store, requestId, who) {
  ensureSocial(store);
  const request = findIncomingRequest(store, requestId);
  if (!request) return { error: "That friend request is no longer available.", status: 404 };
  if (request.to !== who) return { error: "Only the person who received this request can decline it.", status: 403 };
  removePair(store, request.from, request.to);
  return { from: request.from };
}

function cancelFriendRequest(store, requestId, who) {
  ensureSocial(store);
  const request = findIncomingRequest(store, requestId);
  if (!request) return { error: "That friend request is no longer available.", status: 404 };
  if (request.from !== who) return { error: "Only the sender can cancel this friend request.", status: 403 };
  removePair(store, request.from, request.to);
  return { to: request.to };
}

function removeFriendship(store, a, b) {
  ensureSocial(store);
  if (!areFriends(store, a, b)) return { error: "You are not friends with this person.", status: 404 };
  removePair(store, a, b);
  return { ok: true };
}

function blockUser(store, blocker, blocked, makeId, now) {
  ensureSocial(store);
  if (!isAccountKey(blocker) || !isAccountKey(blocked)) return { error: "Choose a TurboChat account to block.", status: 400 };
  if (blocker === blocked) return { error: "You cannot block yourself.", status: 400 };
  const existing = store.blocks.find(item => item.blocker === blocker && item.blocked === blocked);
  if (!existing) store.blocks.push({ id: `block-${makeId()}`, blocker, blocked, createdAt: nowIso(now) });
  removePair(store, blocker, blocked);
  return { block: existing || store.blocks[store.blocks.length - 1] };
}

function unblockUser(store, blocker, blocked) {
  ensureSocial(store);
  const index = (store.blocks || []).findIndex(item => item.blocker === blocker && item.blocked === blocked);
  if (index < 0) return { error: "This person is not on your blocked list.", status: 404 };
  store.blocks.splice(index, 1);
  return { ok: true };
}

function dmConversation(store, a, b) {
  if (!a || !b || a === b) return null;
  const members = [a, b].sort();
  return (store.conversations || []).find(item => item.type === "dm" && item.memberKeys?.length === 2 && item.memberKeys.includes(members[0]) && item.memberKeys.includes(members[1])) || null;
}

function ensureDirectConversation(store, a, b, makeId, now) {
  ensureSocial(store);
  if (!isAccountKey(a) || !isAccountKey(b)) return { error: "Direct messages need two TurboChat accounts.", status: 400 };
  if (a === b) return { error: "You cannot start a direct message with yourself.", status: 400 };
  if (blockedBetween(store, a, b)) return { error: "You cannot message this person while a block is active.", status: 403 };
  const existing = dmConversation(store, a, b);
  if (existing) return { conversation: existing, created: false };
  if (!areFriends(store, a, b)) return { error: "Add this person as a friend before starting a direct message.", status: 403 };
  const conversation = {
    id: `dm-${crypto.createHash("sha256").update(pairKey(a, b)).digest("hex").slice(0, 24)}`,
    type: "dm",
    name: "",
    owner: "",
    memberKeys: [a, b].sort(),
    readReceiptKeys: [],
    reads: {},
    createdAt: nowIso(now)
  };
  store.conversations.push(conversation);
  return { conversation, created: true };
}

function createGroupConversation(store, owner, rawName, rawMemberKeys, makeId, now) {
  ensureSocial(store);
  if (!isAccountKey(owner)) return { error: "Sign in to create a group chat.", status: 401 };
  const name = String(rawName ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return { error: "Give the group a name with at least 2 characters.", status: 400 };
  if (name.length > MAX_GROUP_NAME) return { error: `Use ${MAX_GROUP_NAME} characters or fewer for the group name.`, status: 400 };
  if (!Array.isArray(rawMemberKeys)) return { error: "Choose at least one friend for the group.", status: 400 };
  const others = [];
  for (const key of rawMemberKeys) {
    if (typeof key !== "string" || !isAccountKey(key)) return { error: "Group chats can include registered accounts only.", status: 400 };
    if (key === owner || others.includes(key)) continue;
    others.push(key);
  }
  if (!others.length) return { error: "Choose at least one friend for the group.", status: 400 };
  if (others.length + 1 > MAX_GROUP_MEMBERS) return { error: `Group chats can have up to ${MAX_GROUP_MEMBERS} people.`, status: 400 };
  for (const key of others) {
    if (!areFriends(store, owner, key)) return { error: "You can add only friends to a group chat.", status: 403 };
    if (blockedBetween(store, owner, key)) return { error: "You can add only friends who are not blocked.", status: 403 };
  }
  const conversation = {
    id: `group-${makeId()}`,
    type: "group",
    name,
    owner,
    memberKeys: [owner, ...others],
    readReceiptKeys: [],
    reads: {},
    createdAt: nowIso(now)
  };
  store.conversations.push(conversation);
  return { conversation, created: true };
}

function findConversation(store, id) {
  return (store.conversations || []).find(item => item.id === id) || null;
}

function conversationWriteError(store, conv, who) {
  if (!conv) return { error: "That conversation is no longer available.", status: 404 };
  if (!who || !(conv.memberKeys || []).includes(who)) return { error: "You are not a participant in this conversation.", status: 403 };
  if (conv.type === "dm" && blockedBetween(store, conv.memberKeys[0], conv.memberKeys[1])) return { error: "You cannot message this person while a block is active.", status: 403 };
  return null;
}

function conversationBlockedFor(store, conv, who) {
  if (!conv || conv.type !== "dm") return false;
  const other = (conv.memberKeys || []).find(key => key !== who);
  return Boolean(other) && blockedBetween(store, who, other);
}

function updateConversation(store, conv, actor, changes = {}, now) {
  ensureSocial(store);
  if (!conv) return { error: "That conversation is no longer available.", status: 404 };
  if (!(conv.memberKeys || []).includes(actor)) return { error: "You are not a participant in this conversation.", status: 403 };
  const wantsMembers = changes.name !== undefined || changes.addKeys !== undefined || changes.removeKeys !== undefined;
  if (wantsMembers) {
    if (conv.type !== "group") return { error: "Direct messages cannot be changed this way.", status: 400 };
    if (conv.owner !== actor) return { error: "Only the group owner can change the name or members.", status: 403 };
  }
  let nextName = conv.name;
  if (wantsMembers && changes.name !== undefined) {
    nextName = String(changes.name ?? "").trim().replace(/\s+/g, " ");
    if (nextName.length < 2) return { error: "Give the group a name with at least 2 characters.", status: 400 };
    if (nextName.length > MAX_GROUP_NAME) return { error: `Use ${MAX_GROUP_NAME} characters or fewer for the group name.`, status: 400 };
  }
  const removeKeys = wantsMembers && Array.isArray(changes.removeKeys) ? changes.removeKeys : [];
  const addKeys = wantsMembers && Array.isArray(changes.addKeys) ? changes.addKeys : [];
  if (removeKeys.includes(conv.owner)) return { error: "The group owner cannot be removed.", status: 400 };
  let nextKeys = [...conv.memberKeys];
  const removedKeys = [], addedKeys = [];
  for (const key of removeKeys) {
    if (typeof key === "string" && nextKeys.includes(key) && key !== conv.owner) {
      nextKeys = nextKeys.filter(item => item !== key);
      removedKeys.push(key);
    }
  }
  for (const key of addKeys) {
    if (typeof key !== "string" || !isAccountKey(key)) return { error: "Group chats can include registered accounts only.", status: 400 };
    if (nextKeys.includes(key) || addedKeys.includes(key)) continue;
    if (!areFriends(store, conv.owner, key)) return { error: "You can add only friends to a group chat.", status: 403 };
    if (blockedBetween(store, conv.owner, key)) return { error: "You can add only friends who are not blocked.", status: 403 };
    nextKeys.push(key);
    addedKeys.push(key);
  }
  if (wantsMembers) {
    if (nextKeys.length > MAX_GROUP_MEMBERS) return { error: `Group chats can have up to ${MAX_GROUP_MEMBERS} people.`, status: 400 };
    if (nextKeys.length < 2) return { error: "A group needs at least two people. Delete the group instead.", status: 400 };
  }
  const wasSharing = (conv.readReceiptKeys || []).includes(actor);
  let readReceiptsChanged = false;
  const nextReceipts = new Set(conv.readReceiptKeys || []);
  if (typeof changes.readReceipts === "boolean") {
    if (changes.readReceipts) nextReceipts.add(actor); else nextReceipts.delete(actor);
    readReceiptsChanged = wasSharing !== changes.readReceipts;
  }
  if (wantsMembers) {
    conv.name = nextName;
    conv.memberKeys = nextKeys;
    conv.readReceiptKeys = [...nextReceipts].filter(key => nextKeys.includes(key));
    if (conv.reads) for (const key of Object.keys(conv.reads)) if (!nextKeys.includes(key)) delete conv.reads[key];
  } else {
    conv.readReceiptKeys = [...nextReceipts];
  }
  return { conversation: conv, addedKeys, removedKeys, readReceiptsChanged };
}

function leaveGroup(store, conv, actor) {
  if (!conv) return { error: "That conversation is no longer available.", status: 404 };
  if (conv.type !== "group") return { error: "Direct messages cannot be left. Remove the friend or block them instead.", status: 400 };
  if (!(conv.memberKeys || []).includes(actor)) return { error: "You are not a participant in this conversation.", status: 403 };
  if (conv.owner === actor) return { error: "The group owner must delete the group instead of leaving.", status: 403 };
  conv.memberKeys = conv.memberKeys.filter(key => key !== actor);
  conv.readReceiptKeys = (conv.readReceiptKeys || []).filter(key => key !== actor);
  if (conv.reads) delete conv.reads[actor];
  return { conversation: conv, left: actor };
}

function deleteGroup(store, conv, actor) {
  ensureSocial(store);
  if (!conv) return { error: "That conversation is no longer available.", status: 404 };
  if (conv.type !== "group") return { error: "Only group chats can be deleted. Block or remove a direct message contact instead.", status: 400 };
  if (conv.owner !== actor) return { error: "Only the group owner can delete this group.", status: 403 };
  const recipients = [...conv.memberKeys];
  store.conversations = store.conversations.filter(item => item.id !== conv.id);
  return { conversation: conv, recipients };
}

function markRead(conv, who, messageId, now) {
  conv.reads ||= {};
  const at = nowIso(now);
  conv.reads[who] = { messageId: messageId || "", at };
  return conv.reads[who];
}

function unreadCountFor(conv, who, messages = []) {
  const read = conv?.reads?.[who];
  if (!read) return messages.filter(message => message.authorKey !== who).length;
  if (read.messageId) {
    const index = messages.findIndex(message => message.id === read.messageId);
    if (index >= 0) return messages.slice(index + 1).filter(message => message.authorKey !== who).length;
  }
  if (read.at) return messages.filter(message => message.authorKey !== who && String(message.createdAt || "") > read.at).length;
  return 0;
}

function readByForMessage(conv, message, messages, viewer, memberIdOf) {
  if (!conv || !message || !Array.isArray(messages)) return [];
  const messageIndex = messages.findIndex(item => item.id === message.id);
  const readers = [];
  for (const key of conv.readReceiptKeys || []) {
    if (key === message.authorKey || key === viewer || !(conv.memberKeys || []).includes(key)) continue;
    const read = conv.reads?.[key];
    if (!read) continue;
    let hasRead = false;
    if (read.messageId) {
      const readIndex = messages.findIndex(item => item.id === read.messageId);
      if (readIndex >= 0 && messageIndex >= 0) hasRead = readIndex >= messageIndex;
      else if (read.at && message.createdAt) hasRead = String(read.at) >= String(message.createdAt);
    } else if (read.at && message.createdAt) {
      hasRead = String(read.at) >= String(message.createdAt);
    }
    if (hasRead) readers.push(memberIdOf(key));
  }
  return readers;
}

function conversationView(store, conv, viewer, options = {}) {
  const memberIdOf = options.memberIdOf || (key => String(key || ""));
  const memberInfo = options.memberInfo || (() => ({}));
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const memberKeys = Array.isArray(conv.memberKeys) ? conv.memberKeys : [];
  const members = memberKeys.map(key => {
    const info = memberInfo(key) || {};
    return {
      id: memberIdOf(key),
      name: info.name || "Member",
      emoji: info.emoji || "✦",
      avatarUrl: info.avatarUrl || "",
      about: info.about || "",
      online: info.online === true,
      onlineHidden: info.onlineHidden === true,
      profileHidden: info.profileHidden === true,
      status: info.status || "online",
      you: key === viewer
    };
  });
  const other = conv.type === "dm" ? memberKeys.find(key => key !== viewer) : "";
  const peer = other ? (memberInfo(other) || {}) : null;
  const last = messages[messages.length - 1] || null;
  const lastAuthor = last?.authorKey ? (memberInfo(last.authorKey) || {}) : null;
  return {
    id: conv.id,
    type: conv.type === "group" ? "group" : "dm",
    name: conv.type === "group" ? (conv.name || "Group chat") : (peer?.name || "Direct message"),
    emoji: conv.type === "group" ? "👥" : (peer?.emoji || "✦"),
    avatarUrl: conv.type === "group" ? "" : (peer?.avatarUrl || ""),
    onlineHidden: conv.type === "dm" && peer?.onlineHidden === true,
    profileHidden: conv.type === "dm" && peer?.profileHidden === true,
    owner: conv.type === "group" && conv.owner ? memberIdOf(conv.owner) : "",
    owned: conv.type === "group" && conv.owner === viewer,
    members,
    readReceipts: (conv.readReceiptKeys || []).includes(viewer),
    readReceiptMembers: (conv.readReceiptKeys || []).filter(key => memberKeys.includes(key)).map(memberIdOf),
    unread: unreadCountFor(conv, viewer, messages),
    lastMessage: last ? {
      id: last.id,
      text: String(last.text || "").slice(0, 140),
      user: lastAuthor?.name || "Someone",
      createdAt: last.createdAt || "",
      owned: last.authorKey === viewer
    } : null,
    blocked: conversationBlockedFor(store, conv, viewer),
    blockedByYou: conv.type === "dm" && other ? blocks(store, viewer, other) : false,
    createdAt: conv.createdAt || ""
  };
}

function socialTouchesUser(store, key) {
  return (store.friendships || []).some(item => item.members?.includes(key)) ||
    (store.friendRequests || []).some(item => item.from === key || item.to === key) ||
    (store.blocks || []).some(item => item.blocker === key || item.blocked === key) ||
    (store.conversations || []).some(item => (item.memberKeys || []).includes(key) || item.owner === key);
}

module.exports = {
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME,
  ensureSocial,
  friendCodeFor,
  normalizeFriendCode,
  areFriends,
  blocks,
  blockedBetween,
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  cancelFriendRequest,
  removeFriendship,
  blockUser,
  unblockUser,
  dmConversation,
  ensureDirectConversation,
  createGroupConversation,
  findConversation,
  conversationWriteError,
  conversationBlockedFor,
  updateConversation,
  leaveGroup,
  deleteGroup,
  markRead,
  unreadCountFor,
  readByForMessage,
  conversationView,
  socialTouchesUser
};
