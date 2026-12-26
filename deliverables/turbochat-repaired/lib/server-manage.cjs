"use strict";

// Shared server-management rules for both the local Node server and the hosted API.
// Keeping validation and permissions here keeps both backends in step.

const DISCOVERY_CATEGORIES = ["gaming", "studying", "music", "friendships", "communities", "other"];
const CHANNEL_TYPES = ["text", "voice", "announcement"];
const MAX_CHANNELS = 40;
const MAX_CATEGORIES = 12;
const MAX_TAGS = 5;

const SERVER_TEMPLATES = {
  gaming: {
    label: "Gaming",
    emoji: "🎮",
    description: "Find a squad, share clips, and plan game nights.",
    welcome: "Welcome to the lobby! Find your squad, share your best plays, and join a voice room for game night.",
    discoveryCategory: "gaming",
    tags: ["gaming", "squad", "clips"],
    categories: [
      { key: "lobby", name: "Lobby" },
      { key: "squads", name: "Squads" },
      { key: "voice", name: "Voice" }
    ],
    channels: [
      { name: "announcements", type: "announcement", category: "lobby", topic: "Server news and game-night plans." },
      { name: "general-chat", type: "text", category: "lobby", topic: "Say hello and talk games." },
      { name: "looking-for-group", type: "text", category: "squads", topic: "Find teammates for your next match." },
      { name: "clips-and-wins", type: "text", category: "squads", topic: "Share your best moments." },
      { name: "lobby-voice", type: "voice", category: "voice", topic: "Drop in and talk." },
      { name: "squad-room", type: "voice", category: "voice", topic: "For ranked nights and tournaments." }
    ]
  },
  studying: {
    label: "Studying",
    emoji: "📚",
    description: "Study together, trade notes, and keep each other on track.",
    welcome: "Welcome, scholars! Set a goal, share useful notes, and join a quiet room to focus together.",
    discoveryCategory: "studying",
    tags: ["study", "notes", "focus"],
    categories: [
      { key: "study-hall", name: "Study Hall" },
      { key: "focus", name: "Focus Rooms" }
    ],
    channels: [
      { name: "announcements", type: "announcement", category: "study-hall", topic: "Study sessions and group goals." },
      { name: "study-together", type: "text", category: "study-hall", topic: "Share what you are working on." },
      { name: "resources", type: "text", category: "study-hall", topic: "Useful notes, guides, and links." },
      { name: "questions", type: "text", category: "study-hall", topic: "Ask a question and help someone else." },
      { name: "quiet-study", type: "voice", category: "focus", topic: "Low-volume co-working room." },
      { name: "pomodoro-room", type: "voice", category: "focus", topic: "Timed focus sprints and short breaks." }
    ]
  },
  music: {
    label: "Music",
    emoji: "🎧",
    description: "Share songs, trade recommendations, and listen together.",
    welcome: "Welcome to the listening room! Drop a song you love, tell us why, and join a listening party.",
    discoveryCategory: "music",
    tags: ["music", "listening", "playlists"],
    categories: [
      { key: "listening", name: "Listening Room" },
      { key: "backstage", name: "Backstage" },
      { key: "stages", name: "Stages" }
    ],
    channels: [
      { name: "announcements", type: "announcement", category: "listening", topic: "Listening parties and releases." },
      { name: "now-playing", type: "text", category: "listening", topic: "What is on repeat today?" },
      { name: "recommendations", type: "text", category: "listening", topic: "Ask for a song for any mood." },
      { name: "music-makers", type: "text", category: "backstage", topic: "Share works in progress and ask for feedback." },
      { name: "gear-talk", type: "text", category: "backstage", topic: "Instruments, software, and setups." },
      { name: "listening-party", type: "voice", category: "stages", topic: "Press play together." },
      { name: "open-mic", type: "voice", category: "stages", topic: "Take a turn on the mic." }
    ]
  },
  friendships: {
    label: "Friendships",
    emoji: "🌱",
    description: "A warm place for hellos, plans, and everyday stories.",
    welcome: "Welcome, friend! Introduce yourself, share some good news, and pull up a chair in voice.",
    discoveryCategory: "friendships",
    tags: ["friends", "community", "hangouts"],
    categories: [
      { key: "welcome", name: "Welcome" },
      { key: "hangouts", name: "Hangouts" },
      { key: "voice", name: "Voice" }
    ],
    channels: [
      { name: "announcements", type: "announcement", category: "welcome", topic: "Plans for the next get-together." },
      { name: "introductions", type: "text", category: "welcome", topic: "Say hello and share one thing about you." },
      { name: "daily-chat", type: "text", category: "welcome", topic: "Small moments from your day." },
      { name: "plans", type: "text", category: "hangouts", topic: "Make plans for movies, walks, or dinner." },
      { name: "good-news", type: "text", category: "hangouts", topic: "Celebrate the little wins." },
      { name: "coffee-table", type: "voice", category: "voice", topic: "A casual room for a chat." },
      { name: "game-night", type: "voice", category: "voice", topic: "Casual games and good company." }
    ]
  },
  communities: {
    label: "Communities",
    emoji: "🪐",
    description: "A flexible home base for clubs, teams, and shared projects.",
    welcome: "Welcome to the community! Read the announcements, introduce yourself, and share what you want to build.",
    discoveryCategory: "communities",
    tags: ["community", "projects", "clubs"],
    categories: [
      { key: "front-porch", name: "Front Porch" },
      { key: "projects", name: "Projects" },
      { key: "square", name: "Town Square" }
    ],
    channels: [
      { name: "announcements", type: "announcement", category: "front-porch", topic: "News and updates from the organizers." },
      { name: "general", type: "text", category: "front-porch", topic: "The main conversation." },
      { name: "introductions", type: "text", category: "front-porch", topic: "Tell us who you are and what you care about." },
      { name: "ideas", type: "text", category: "projects", topic: "Share ideas and start a small project." },
      { name: "feedback", type: "text", category: "projects", topic: "Help each other make things better." },
      { name: "town-hall", type: "voice", category: "square", topic: "Open discussions for everyone." },
      { name: "lounge", type: "voice", category: "square", topic: "Drop in and chat." }
    ]
  }
};

const cleanText = (value, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";

function normalizeChannelName(value) {
  return cleanText(value, 60)
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function normalizeTag(value) {
  return cleanText(value, 30)
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);
}

function normalizeTags(values) {
  if (!Array.isArray(values)) return [];
  const tags = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const tag = normalizeTag(value);
    if (tag.length < 2 || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

// A banner must be a plain HTTP(S) link. Nothing else can enter a style or image URL.
function normalizeBanner(value) {
  const raw = cleanText(value, 600);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const ownsServer = (server, who) => {
  const ownerId = server?.ownerId || "";
  return !!who && !!ownerId && (ownerId === who || `user-${ownerId}` === who);
};
const isServerMember = (server, who) => !!who && Array.isArray(server?.memberKeys) && server.memberKeys.includes(who);

function channelVisible(server, channel, who) {
  if (!isServerMember(server, who) || !channel) return false;
  if (!channel.private) return true;
  return ownsServer(server, who) || (Array.isArray(channel.memberKeys) && channel.memberKeys.includes(who));
}

function canPostInChannel(server, channel, who) {
  if (!channelVisible(server, channel, who)) return false;
  return channel.type !== "announcement" || ownsServer(server, who);
}

function normalizeServer(server) {
  if (!server || typeof server !== "object") return server;
  server.name = cleanText(server.name, 42) || "Server";
  server.description = cleanText(server.description, 200);
  server.emoji = cleanText(server.emoji, 8) || "✳";
  server.banner = typeof server.banner === "string" ? server.banner : "";
  server.welcome = cleanText(server.welcome, 300);
  server.discoverable = server.discoverable === true;
  server.discoveryCategory = DISCOVERY_CATEGORIES.includes(server.discoveryCategory) ? server.discoveryCategory : "communities";
  server.tags = normalizeTags(server.tags);
  server.membersCanInvite = server.membersCanInvite !== false;
  if (!Array.isArray(server.memberKeys)) server.memberKeys = [];
  if (!server.memberProfiles || typeof server.memberProfiles !== "object" || Array.isArray(server.memberProfiles)) server.memberProfiles = {};
  if (!Array.isArray(server.categories)) server.categories = [];
  if (!Array.isArray(server.channels)) server.channels = [];
  const categorySeen = new Set();
  server.categories = server.categories
    .filter(category => category && typeof category.id === "string" && typeof category.name === "string" && !categorySeen.has(category.id) && categorySeen.add(category.id))
    .slice(0, MAX_CATEGORIES)
    .map(category => ({ id: category.id, name: cleanText(category.name, 30) || "Category" }));
  const categoryIds = new Set(server.categories.map(category => category.id));
  const channelSeen = new Set();
  server.channels = server.channels
    .filter(channel => channel && typeof channel.id === "string" && !channelSeen.has(channel.id) && channelSeen.add(channel.id))
    .slice(0, MAX_CHANNELS)
    .map(channel => {
      if (!CHANNEL_TYPES.includes(channel.type)) channel.type = channel.type === "voice" ? "voice" : "text";
      channel.name = cleanText(channel.name, 40) || "channel";
      channel.topic = cleanText(channel.topic, 120);
      channel.categoryId = categoryIds.has(channel.categoryId) ? channel.categoryId : "";
      channel.private = channel.private === true;
      channel.memberKeys = channel.private && Array.isArray(channel.memberKeys)
        ? [...new Set(channel.memberKeys.filter(key => typeof key === "string" && key))]
        : [];
      return channel;
    });
  return server;
}

function defaultServerChannels(makeUuid) {
  return [
    { id: `channel-${makeUuid()}`, name: "general", type: "text", topic: "", categoryId: "", private: false, memberKeys: [] },
    { id: `voice-${makeUuid()}`, name: "voice-lounge", type: "voice", topic: "", categoryId: "", private: false, memberKeys: [] }
  ];
}

function templateSummaries() {
  return Object.entries(SERVER_TEMPLATES).map(([id, template]) => ({
    id,
    label: template.label,
    emoji: template.emoji,
    description: template.description,
    welcome: template.welcome,
    discoveryCategory: template.discoveryCategory,
    tags: [...template.tags],
    categoryCount: template.categories.length,
    channelCount: template.channels.length,
    sampleChannels: template.channels.map(channel => ({ name: channel.name, type: channel.type }))
  }));
}

function createServerFromTemplate(templateKey, makeUuid) {
  const template = SERVER_TEMPLATES[templateKey];
  if (!template) return null;
  const categoryIds = new Map();
  const categories = template.categories.map(category => {
    const id = `cat-${makeUuid()}`;
    categoryIds.set(category.key, id);
    return { id, name: category.name };
  });
  const channels = template.channels.map(channel => ({
    id: `${channel.type === "voice" ? "voice" : "channel"}-${makeUuid()}`,
    name: channel.name,
    type: channel.type,
    topic: channel.topic || "",
    categoryId: categoryIds.get(channel.category) || "",
    private: false,
    memberKeys: []
  }));
  return {
    emoji: template.emoji,
    description: template.description,
    welcome: template.welcome,
    discoveryCategory: template.discoveryCategory,
    tags: [...template.tags],
    categories,
    channels
  };
}

// Returns { server } with a validated copy, or { error } when one field is invalid.
// The caller's object is not changed unless every supplied field passes.
function applyServerSettings(server, data) {
  const next = { ...server, tags: [...(server.tags || [])], categories: server.categories || [], channels: server.channels || [] };
  if (data.name !== undefined) {
    const name = cleanText(data.name, 42);
    if (name.length < 2) return { error: "Server names need at least two characters." };
    next.name = name;
  }
  if (data.description !== undefined) {
    if (typeof data.description === "string" && data.description.trim().length > 200) return { error: "Keep the server description to 200 characters or fewer." };
    next.description = cleanText(data.description, 200);
  }
  if (data.emoji !== undefined) {
    if (typeof data.emoji !== "string" || !data.emoji.trim()) return { error: "Choose a server icon." };
    const emoji = cleanText(data.emoji, 8);
    if (!emoji) return { error: "Choose a server icon." };
    next.emoji = emoji;
  }
  if (data.banner !== undefined) {
    const banner = normalizeBanner(data.banner);
    if (banner === null) return { error: "Use a full http or https image link for the banner." };
    next.banner = banner;
  }
  if (data.welcome !== undefined) {
    if (typeof data.welcome === "string" && data.welcome.trim().length > 300) return { error: "Keep the welcome message to 300 characters or fewer." };
    next.welcome = cleanText(data.welcome, 300);
  }
  if (data.discoverable !== undefined) next.discoverable = data.discoverable === true;
  if (data.discoveryCategory !== undefined) {
    if (!DISCOVERY_CATEGORIES.includes(data.discoveryCategory)) return { error: "Choose a valid discovery category." };
    next.discoveryCategory = data.discoveryCategory;
  }
  if (data.tags !== undefined) {
    if (!Array.isArray(data.tags)) return { error: "Server tags must be a list." };
    if (data.tags.length > MAX_TAGS) return { error: `Use up to ${MAX_TAGS} tags.` };
    next.tags = normalizeTags(data.tags);
  }
  if (data.membersCanInvite !== undefined) next.membersCanInvite = data.membersCanInvite !== false;
  return { server: next };
}

function updateCategories(server, incoming, makeUuid) {
  if (!Array.isArray(incoming)) return { error: "Categories must be a list." };
  if (incoming.length > MAX_CATEGORIES) return { error: `Use ${MAX_CATEGORIES} categories or fewer.` };
  const existingIds = new Set((server.categories || []).map(category => category.id));
  const usedIds = new Set(), usedNames = new Set(), next = [];
  for (const item of incoming) {
    if (!item || typeof item !== "object") return { error: "Choose a valid category." };
    const name = cleanText(item.name, 30);
    if (!name) return { error: "Give every category a name." };
    const lookup = name.toLowerCase();
    if (usedNames.has(lookup)) return { error: "Category names must be unique." };
    usedNames.add(lookup);
    let id = typeof item.id === "string" && /^cat-[\w-]{1,60}$/.test(item.id) && existingIds.has(item.id) && !usedIds.has(item.id) ? item.id : "";
    if (!id) id = `cat-${makeUuid()}`;
    usedIds.add(id);
    next.push({ id, name });
  }
  const validIds = new Set(next.map(category => category.id));
  server.categories = next;
  for (const channel of server.channels || []) if (channel.categoryId && !validIds.has(channel.categoryId)) channel.categoryId = "";
  return { ok: true };
}

function createChannel(server, data, makeUuid, resolveMemberIds) {
  if ((server.channels || []).length >= MAX_CHANNELS) return { error: `A server can have up to ${MAX_CHANNELS} channels.` };
  const name = normalizeChannelName(data.name);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return { error: "Use letters, numbers, and hyphens for the channel name." };
  if ((server.channels || []).some(item => item.name.toLowerCase() === name)) return { error: "That channel name already exists.", status: 409 };
  const type = CHANNEL_TYPES.includes(data.type) ? data.type : "text";
  let categoryId = "";
  if (data.categoryId !== undefined && data.categoryId !== null && data.categoryId !== "") {
    if (typeof data.categoryId !== "string" || !(server.categories || []).some(category => category.id === data.categoryId)) return { error: "Choose a valid category." };
    categoryId = data.categoryId;
  }
  let memberKeys = [];
  const isPrivate = data.private === true;
  if (data.memberIds !== undefined) {
    const resolved = resolveMemberIds(data.memberIds);
    if (!resolved) return { error: "Choose only members of this server." };
    memberKeys = resolved;
  }
  const channel = {
    id: `${type === "voice" ? "voice" : "channel"}-${makeUuid()}`,
    name,
    type,
    topic: cleanText(data.topic, 120),
    categoryId,
    private: isPrivate,
    memberKeys: isPrivate ? memberKeys : []
  };
  return { channel };
}

function updateChannel(server, data, resolveMemberIds) {
  const index = (server.channels || []).findIndex(item => item.id === data.channelId);
  if (index < 0) return { error: "That channel is no longer here.", status: 404 };
  const current = server.channels[index], next = { ...current, memberKeys: [...(current.memberKeys || [])] };
  if (data.name !== undefined) {
    const name = normalizeChannelName(data.name);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return { error: "Use letters, numbers, and hyphens for the channel name." };
    if (server.channels.some((item, itemIndex) => itemIndex !== index && item.name.toLowerCase() === name)) return { error: "That channel name already exists.", status: 409 };
    next.name = name;
  }
  if (data.topic !== undefined) {
    if (typeof data.topic === "string" && data.topic.trim().length > 120) return { error: "Keep the channel topic to 120 characters or fewer." };
    next.topic = cleanText(data.topic, 120);
  }
  if (data.type !== undefined) {
    if (!CHANNEL_TYPES.includes(data.type)) return { error: "Choose text, voice, or announcement for the channel type." };
    next.type = data.type;
  }
  if (data.categoryId !== undefined) {
    if (data.categoryId && (typeof data.categoryId !== "string" || !(server.categories || []).some(category => category.id === data.categoryId))) return { error: "Choose a valid category." };
    next.categoryId = data.categoryId || "";
  }
  let hasMembers = false;
  if (data.memberIds !== undefined) {
    const resolved = resolveMemberIds(data.memberIds);
    if (!resolved) return { error: "Choose only members of this server." };
    next.memberKeys = resolved; hasMembers = true;
  }
  if (data.private !== undefined) next.private = data.private === true;
  if (!next.private) next.memberKeys = [];
  else if (!hasMembers) next.memberKeys = [...(current.memberKeys || [])];
  server.channels[index] = next;
  return { channel: next };
}

function deleteChannel(server, channelId) {
  const index = (server.channels || []).findIndex(item => item.id === channelId);
  if (index < 0) return { error: "That channel is no longer here.", status: 404 };
  const channel = server.channels[index];
  const remaining = server.channels.filter((_, itemIndex) => itemIndex !== index);
  if (!remaining.length) return { error: "Keep at least one channel in the server." };
  if (channel.type !== "voice" && !remaining.some(item => item.type !== "voice")) return { error: "Keep at least one text or announcement channel." };
  server.channels = remaining;
  return { channel };
}

function reorderChannels(server, order) {
  if (!Array.isArray(order) || order.length !== (server.channels || []).length) return { error: "Send every channel once to save the new order." };
  const byId = new Map((server.channels || []).map(channel => [channel.id, channel]));
  const categoryIds = new Set((server.categories || []).map(category => category.id));
  const seen = new Set(), next = [];
  for (const item of order) {
    const id = typeof item === "string" ? item : item?.id;
    if (typeof id !== "string" || !byId.has(id) || seen.has(id)) return { error: "Choose every channel once to save the new order." };
    seen.add(id);
    const channel = byId.get(id);
    if (item && typeof item === "object" && item.categoryId !== undefined) {
      const categoryId = item.categoryId || "";
      if (categoryId && (typeof categoryId !== "string" || !categoryIds.has(categoryId))) return { error: "Choose a valid category for every channel." };
      channel.categoryId = categoryId;
    }
    next.push(channel);
  }
  server.channels = next;
  return { ok: true };
}

function publicChannel(server, channel, who, memberIdOf) {
  const owner = ownsServer(server, who);
  const result = {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    topic: channel.topic || "",
    categoryId: channel.categoryId || "",
    private: channel.private === true
  };
  if (channel.type === "announcement") result.readOnly = !owner;
  if (channel.private) result.memberIds = (channel.memberKeys || []).map(key => memberIdOf(key));
  return result;
}

// Every public copy hides raw member keys, raw owner IDs, member profiles, and invite codes.
function publicServer(server, who, { memberIdOf, memberInfo }) {
  if (!server) return server;
  const owned = ownsServer(server, who);
  const channels = (server.channels || []).filter(channel => channelVisible(server, channel, who)).map(channel => publicChannel(server, channel, who, memberIdOf));
  const members = (server.memberKeys || []).map(key => {
    const info = memberInfo ? memberInfo(key, server) : { name: "Member", emoji: "✦" };
    return { id: memberIdOf(key), name: info.name || "Member", emoji: info.emoji || "✦", avatarUrl: info.avatarUrl || "", you: key === who, owner: ownsServer(server, key) };
  });
  return {
    id: server.id,
    name: server.name,
    emoji: server.emoji,
    description: server.description || "",
    banner: server.banner || "",
    welcome: server.welcome || "",
    discoverable: server.discoverable === true,
    discoveryCategory: server.discoveryCategory || "communities",
    tags: [...(server.tags || [])],
    membersCanInvite: server.membersCanInvite !== false,
    owned,
    categories: (server.categories || []).map(category => ({ id: category.id, name: category.name })),
    channels,
    members
  };
}

// Raw copy for an internal event. publicServer filters it for each viewer before it leaves the server.
function eventServer(server) {
  if (!server) return server;
  return {
    ...server,
    // Kept only inside the server-side event copy so viewer copies can show stable member names.
    memberProfiles: { ...(server.memberProfiles || {}) },
    memberKeys: [...(server.memberKeys || [])],
    categories: (server.categories || []).map(category => ({ ...category })),
    channels: (server.channels || []).map(channel => ({ ...channel, memberKeys: [...(channel.memberKeys || [])] }))
  };
}

function publicDiscoveryServer(server, who) {
  return {
    id: server.id,
    name: server.name,
    emoji: server.emoji,
    description: server.description || "",
    banner: server.banner || "",
    welcome: server.welcome || "",
    discoveryCategory: server.discoveryCategory || "communities",
    tags: [...(server.tags || [])],
    memberCount: (server.memberKeys || []).length,
    channelCount: (server.channels || []).length,
    owned: ownsServer(server, who),
    joined: isServerMember(server, who),
    createdAt: server.createdAt || ""
  };
}

module.exports = {
  DISCOVERY_CATEGORIES,
  CHANNEL_TYPES,
  MAX_CHANNELS,
  MAX_CATEGORIES,
  MAX_TAGS,
  SERVER_TEMPLATES,
  cleanText,
  normalizeChannelName,
  normalizeTag,
  normalizeTags,
  normalizeBanner,
  ownsServer,
  isServerMember,
  channelVisible,
  canPostInChannel,
  normalizeServer,
  defaultServerChannels,
  templateSummaries,
  createServerFromTemplate,
  applyServerSettings,
  updateCategories,
  createChannel,
  updateChannel,
  deleteChannel,
  reorderChannels,
  publicChannel,
  publicServer,
  eventServer,
  publicDiscoveryServer
};
