"use strict";

// Shared profile validation, privacy projections, badge rules, and image parsing
// for both the local Node server and the hosted API.

const crypto = require("node:crypto");

const ALLOWED_AVATARS = new Set(["✦","🌙","🌻","🦊","🐸","🐈","🎧","🚀","🌊","⭐","🍄","🪐"]);
const ALLOWED_STATUSES = new Set(["online", "idle", "dnd"]);
const COSMETIC_BADGES = ["supporter", "night-owl", "builder"];
const TRUSTED_BADGES = ["verified", "founder", "administrator", "developer", "moderator"];
const ALL_BADGES = [...TRUSTED_BADGES, ...COSMETIC_BADGES];
const COSMETIC_BADGE_SET = new Set(COSMETIC_BADGES);
const TRUSTED_BADGE_SET = new Set(TRUSTED_BADGES);
const ALL_BADGES_SET = new Set(ALL_BADGES);
// Backwards-compatible export: this is the full display set, never the set a user may assign.
const ALLOWED_BADGES = ALL_BADGES_SET;
const BADGE_DESCRIPTIONS = {
  verified: "Confirmed by the TurboChat team.",
  founder: "Helped start TurboChat.",
  administrator: "Helps operate TurboChat.",
  developer: "Builds TurboChat features.",
  moderator: "Helps keep TurboChat safe.",
  supporter: "Supports TurboChat.",
  "night-owl": "Often online late at night.",
  builder: "Likes building rooms and communities."
};
const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;
const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;
const DEFAULT_ACCENT = "#8f80ff";
const VISIBILITY_VALUES = new Set(["public", "friends", "private"]);
const IMAGE_TYPES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const PROFILE_LIMITS = Object.freeze({
  avatarBytes: 384 * 1024,
  bannerBytes: 600 * 1024,
  avatarDimension: 512,
  bannerMaxWidth: 1280,
  bannerMaxHeight: 640,
  displayName: 32,
  username: 24,
  bio: 160,
  about: 100,
  pronouns: 32,
  customStatus: 80,
  externalUrl: 2048,
  ordinaryBodyBytes: 65536,
  profileBodyBytes: 1600000
});
const MANAGED_IMAGE_PATH = "/api/profile-image/";
const MANAGED_IMAGE_PATTERN = /^\/api\/profile-image\/([a-f0-9]{16,64})$/;

function text(value, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizePrivacy(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    showOnlineStatus: p.showOnlineStatus !== false,
    showMutualServers: p.showMutualServers !== false,
    showAccountAge: p.showAccountAge !== false,
    allowFriendRequests: p.allowFriendRequests !== false,
    profileVisibility: VISIBILITY_VALUES.has(p.profileVisibility) ? p.profileVisibility : "public"
  };
}

function privacySettings(user) {
  return normalizePrivacy(user?.privacy);
}

function usernameFromName(name) {
  const source = String(name ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const ascii = source.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, PROFILE_LIMITS.username);
  if (ascii.length >= 3) return ascii;
  const hash = crypto.createHash("sha256").update(String(name ?? "user")).digest("hex").slice(0, 8);
  if (ascii) return `${ascii.slice(0, PROFILE_LIMITS.username - hash.length - 1).replace(/_+$/g, "")}_${hash}`;
  return `user${hash}`;
}

// Existing helper contract: empty input uses the fallback name; invalid input returns null.
function normalizeUsername(value, fallbackName) {
  let raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw.startsWith("@")) raw = raw.slice(1);
  if (!raw) return usernameFromName(fallbackName);
  if (!USERNAME_PATTERN.test(raw)) return null;
  return raw;
}

function nextAvailableUsername(base, taken) {
  const cleanBase = USERNAME_PATTERN.test(base) ? base : usernameFromName(base);
  if (!taken.has(cleanBase)) return cleanBase;
  for (let suffix = 2; suffix < 100000; suffix++) {
    const tail = String(suffix);
    const candidate = `${cleanBase.slice(0, PROFILE_LIMITS.username - tail.length)}${tail}`;
    if (USERNAME_PATTERN.test(candidate) && !taken.has(candidate)) return candidate;
  }
  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = `user${crypto.randomBytes(4).toString("hex")}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("Could not create a unique username.");
}

function takenUsernames(users, selfId = "", extraTaken = []) {
  const taken = new Set();
  for (const item of Array.isArray(users) ? users : []) {
    if (!item || typeof item !== "object") continue;
    if (item.id && selfId && item.id === selfId) continue;
    const name = String(item.username || "").trim().toLowerCase();
    if (name) taken.add(name);
  }
  for (const item of extraTaken) taken.add(String(item || "").trim().toLowerCase());
  return taken;
}

function uniqueUsername(users, preferred, selfId = "", extraTaken = []) {
  const base = normalizeUsername(preferred, "user") || usernameFromName(preferred);
  return nextAvailableUsername(base, takenUsernames(users, selfId, extraTaken));
}

function isUsernameTaken(users, username, selfId = "") {
  const candidate = normalizeUsername(username, "");
  if (!candidate) return false;
  return takenUsernames(users, selfId).has(candidate);
}

// Repairs duplicate, empty, or invalid generated usernames in place.
function reconcileUsernames(users) {
  let changed = 0;
  const taken = new Set();
  for (const user of Array.isArray(users) ? users : []) {
    if (!user || typeof user !== "object") continue;
    const before = user.username;
    ensureProfile(user);
    let candidate = normalizeUsername(user.username, user.name);
    if (!candidate) candidate = usernameFromName(user.name);
    if (taken.has(candidate)) candidate = nextAvailableUsername(candidate, taken);
    taken.add(candidate);
    user.username = candidate;
    if (before !== candidate) changed++;
  }
  return changed;
}

function isImageDataUrl(value) {
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(String(value || "").trim());
}

function managedImageUrl(id) {
  return `${MANAGED_IMAGE_PATH}${id}`;
}

function isManagedImageUrl(value) {
  return MANAGED_IMAGE_PATTERN.test(String(value || "").trim());
}

function managedImageIdFromUrl(value) {
  const match = MANAGED_IMAGE_PATTERN.exec(String(value || "").trim());
  return match ? match[1] : "";
}

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return "";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) return "image/png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "";
}

function imageSizeLimit(kind) {
  return kind === "banner" ? PROFILE_LIMITS.bannerBytes : PROFILE_LIMITS.avatarBytes;
}

function imageKindLabel(kind) {
  return kind === "banner" ? "banner" : "profile picture";
}

function parseImageInput(value, options = {}) {
  const kind = options.kind === "banner" ? "banner" : "avatar";
  const limit = options.limitBytes || imageSizeLimit(kind);
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return { error: `Choose an image for your ${imageKindLabel(kind)}.`, status: 400 };
  if (!raw.startsWith("data:")) return { error: `Use a PNG, JPEG, WebP, or GIF image for your ${imageKindLabel(kind)}.`, status: 400 };
  // Reject oversized payloads before decoding them.
  if (raw.length > Math.ceil(limit * 1.5) + 256) return { error: `Choose a smaller ${imageKindLabel(kind)}. The limit is ${Math.round(limit / 1024)} KB after compression.`, status: 413 };
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([a-z0-9+/]+={0,2})$/i.exec(raw);
  if (!match) return { error: `Use a PNG, JPEG, WebP, or GIF image for your ${imageKindLabel(kind)}.`, status: 400 };
  let contentType = match[1].toLowerCase();
  if (contentType === "image/jpg") contentType = "image/jpeg";
  const base64 = match[2];
  if (base64.length % 4 === 1) return { error: `That file is not a valid ${imageKindLabel(kind)} image.`, status: 400 };
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) return { error: `That file is not a valid ${imageKindLabel(kind)} image.`, status: 400 };
  if (buffer.length > limit) return { error: `Choose a smaller ${imageKindLabel(kind)}. The limit is ${Math.round(limit / 1024)} KB after compression.`, status: 413 };
  const detected = detectImageType(buffer);
  if (!detected || detected !== contentType) return { error: `That file is not a valid ${imageKindLabel(kind)} image. Use PNG, JPEG, WebP, or GIF.`, status: 400 };
  return { contentType, buffer, size: buffer.length };
}

function validExternalImageUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return true;
  if (raw.length > PROFILE_LIMITS.externalUrl) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.username || url.password) return false;
    return true;
  } catch {
    return false;
  }
}

function validImageUrl(value, kind = "avatar") {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return true;
  if (isImageDataUrl(raw)) return !parseImageInput(raw, { kind }).error;
  if (isManagedImageUrl(raw)) return false;
  return validExternalImageUrl(raw);
}

function ensureProfile(user) {
  if (!user || typeof user !== "object") return user;
  user.name = String(user.name || user.displayName || "Member").trim().slice(0, PROFILE_LIMITS.displayName) || "Member";
  user.displayName = String(user.displayName || user.name).trim().slice(0, PROFILE_LIMITS.displayName) || user.name;
  user.avatarUrl = typeof user.avatarUrl === "string" ? user.avatarUrl : "";
  user.bannerUrl = typeof user.bannerUrl === "string" ? user.bannerUrl : "";
  user.about = typeof user.about === "string" ? user.about : "";
  user.bio = typeof user.bio === "string" && user.bio ? user.bio : (user.about || "");
  if (!user.about && user.bio) user.about = user.bio.slice(0, PROFILE_LIMITS.about);
  user.pronouns = typeof user.pronouns === "string" ? user.pronouns : "";
  user.customStatus = typeof user.customStatus === "string" ? user.customStatus : "";
  user.emoji = ALLOWED_AVATARS.has(user.emoji) ? user.emoji : (user.emoji || "✦");
  user.accentColor = ACCENT_PATTERN.test(String(user.accentColor || "")) ? user.accentColor : DEFAULT_ACCENT;
  user.status = ALLOWED_STATUSES.has(user.status) ? user.status : "online";
  const candidateUsername = normalizeUsername(user.username, user.name);
  user.username = candidateUsername || usernameFromName(user.name);
  // Never invent an account creation date. Preserve a valid stored date exactly.
  if (typeof user.createdAt !== "string" || !user.createdAt.trim()) user.createdAt = "";
  user.privacy = normalizePrivacy(user.privacy);

  const legacyBadges = Array.isArray(user.badges) ? [...new Set(user.badges.filter(item => typeof item === "string"))] : [];
  const existingCosmetic = Array.isArray(user.cosmeticBadges) ? user.cosmeticBadges : legacyBadges;
  const existingTrusted = Array.isArray(user.trustedBadges) ? user.trustedBadges : [];
  const removedTrusted = Array.isArray(user.trustedBadges)
    ? []
    : legacyBadges.filter(id => TRUSTED_BADGE_SET.has(id) && !existingTrusted.includes(id));
  user.cosmeticBadges = [...new Set(existingCosmetic.filter(id => COSMETIC_BADGE_SET.has(id)))];
  user.trustedBadges = [...new Set(existingTrusted.filter(id => TRUSTED_BADGE_SET.has(id)))];
  if (removedTrusted.length) {
    user.reviewedTrustedBadges = [...new Set([...(Array.isArray(user.reviewedTrustedBadges) ? user.reviewedTrustedBadges : []), ...removedTrusted])];
  }
  user.badges = ALL_BADGES.filter(id => user.cosmeticBadges.includes(id) || user.trustedBadges.includes(id));
  return user;
}

// Server-side only helper for granting or removing trusted badges.
function setTrustedBadge(user, badge, enabled = true) {
  if (!user || typeof user !== "object" || !TRUSTED_BADGE_SET.has(badge)) return false;
  ensureProfile(user);
  const next = new Set(user.trustedBadges || []);
  if (enabled) next.add(badge); else next.delete(badge);
  user.trustedBadges = TRUSTED_BADGES.filter(id => next.has(id));
  user.badges = ALL_BADGES.filter(id => (user.cosmeticBadges || []).includes(id) || user.trustedBadges.includes(id));
  return true;
}

function privacyProjection(user, context = {}) {
  ensureProfile(user);
  const privacy = privacySettings(user);
  const isSelf = context.isSelf === true;
  const isFriend = context.isFriend === true;
  const blocked = context.blocked === true;
  const canViewProfile = isSelf || (!blocked && (privacy.profileVisibility === "public" || (privacy.profileVisibility === "friends" && isFriend)));
  const canSeeOnline = isSelf || (!blocked && privacy.showOnlineStatus);
  const canSeeMutualServers = isSelf || (canViewProfile && privacy.showMutualServers);
  const canSeeAccountAge = isSelf || (canViewProfile && privacy.showAccountAge);
  const visible = canViewProfile;
  return {
    allowed: canViewProfile,
    canViewProfile,
    canSeeOnline,
    canSeeMutualServers,
    canSeeAccountAge,
    online: canSeeOnline && context.online === true,
    onlineHidden: !canSeeOnline,
    mutualServersHidden: !canSeeMutualServers,
    accountAgeHidden: !canSeeAccountAge,
    profileHidden: !canViewProfile,
    status: canSeeOnline ? (user.status || "online") : "offline",
    username: visible ? (user.username || "") : "",
    displayName: user.displayName || user.name || "Member",
    bio: visible ? (user.bio || user.about || "") : "",
    about: visible ? String(user.bio || user.about || "").slice(0, PROFILE_LIMITS.about) : "",
    pronouns: visible ? (user.pronouns || "") : "",
    customStatus: visible ? (user.customStatus || "") : "",
    accentColor: visible ? (user.accentColor || DEFAULT_ACCENT) : "",
    bannerUrl: visible ? (user.bannerUrl || "") : "",
    badges: visible ? [...(user.badges || [])] : [],
    cosmeticBadges: visible ? [...(user.cosmeticBadges || [])] : [],
    trustedBadges: visible ? [...(user.trustedBadges || [])] : [],
    createdAt: canSeeAccountAge ? (user.createdAt || "") : "",
    privacy: visible ? privacySettings(user) : null
  };
}

function publicProfile(user, context = {}) {
  ensureProfile(user);
  const projection = privacyProjection(user, context);
  return {
    name: user.name,
    displayName: projection.displayName,
    username: projection.username,
    emoji: user.emoji || "✦",
    avatarUrl: user.avatarUrl || "",
    bannerUrl: projection.bannerUrl,
    bio: projection.bio,
    about: projection.about,
    pronouns: projection.pronouns,
    customStatus: projection.customStatus,
    status: projection.status,
    accentColor: projection.accentColor || "",
    badges: projection.badges,
    cosmeticBadges: projection.cosmeticBadges,
    trustedBadges: projection.trustedBadges,
    createdAt: projection.createdAt,
    privacy: projection.privacy,
    online: projection.online,
    onlineHidden: projection.onlineHidden,
    mutualServersHidden: projection.mutualServersHidden,
    accountAgeHidden: projection.accountAgeHidden,
    profileHidden: projection.profileHidden,
    canViewProfile: projection.canViewProfile
  };
}

function applyProfileUpdate(user, data, options = {}) {
  if (!user || typeof user !== "object") return { error: "Account not found.", status: 404 };
  ensureProfile(user);
  const input = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const changes = {};

  if (input.name !== undefined || input.displayName !== undefined) {
    const nextName = text(input.displayName !== undefined ? input.displayName : input.name, PROFILE_LIMITS.displayName);
    if (nextName.length < 2) return { error: "Your display name needs at least two characters.", status: 400 };
    changes.name = nextName;
    changes.displayName = nextName;
  }

  if (input.username !== undefined) {
    const nextUsername = normalizeUsername(input.username, changes.name || user.name);
    if (nextUsername === null) return { error: "Use 3 to 24 lowercase letters, numbers, or underscores for your username.", status: 400 };
    const changing = nextUsername !== String(user.username || "").toLowerCase();
    if (changing) {
      if (Array.isArray(options.users) && isUsernameTaken(options.users, nextUsername, user.id)) return { error: "That username is already taken.", status: 409 };
      if (typeof options.claimUsername === "function" && options.claimUsername(nextUsername) === false) return { error: "That username is already taken.", status: 409 };
    }
    changes.username = nextUsername;
  }

  if (input.emoji !== undefined) {
    const emoji = text(input.emoji, 8);
    if (emoji && !ALLOWED_AVATARS.has(emoji)) return { error: "Choose an avatar from the list.", status: 400 };
    if (emoji) changes.emoji = emoji;
  }

  for (const [field, kind, label] of [["avatarUrl", "avatar", "profile picture"], ["bannerUrl", "banner", "banner image"]]) {
    if (input[field] === undefined) continue;
    const rawValue = typeof input[field] === "string" ? input[field].trim() : "";
    if (!rawValue) { changes[field] = ""; continue; }
    if (isImageDataUrl(rawValue)) {
      const parsed = parseImageInput(rawValue, { kind });
      if (parsed.error) return { error: parsed.error, status: parsed.status };
      if (options.allowInlineDataUrl === true) { changes[field] = rawValue; continue; }
      return { error: `Save this ${label} with the profile editor so the image can be stored safely.`, status: 400 };
    }
    if (isManagedImageUrl(rawValue)) {
      if (typeof options.ownedImageUrl === "function" && options.ownedImageUrl(rawValue)) { changes[field] = rawValue; continue; }
      return { error: `Use a valid image link or upload a new ${label}.`, status: 400 };
    }
    if (!validExternalImageUrl(rawValue)) return { error: `Use a valid image link or upload a new ${label}.`, status: 400 };
    changes[field] = rawValue;
  }

  if (input.bio !== undefined || input.about !== undefined) {
    const bio = text(input.bio !== undefined ? input.bio : input.about, PROFILE_LIMITS.bio);
    changes.bio = bio;
    changes.about = bio.slice(0, PROFILE_LIMITS.about);
  }

  if (input.pronouns !== undefined) changes.pronouns = text(input.pronouns, PROFILE_LIMITS.pronouns);
  if (input.customStatus !== undefined) changes.customStatus = text(input.customStatus, PROFILE_LIMITS.customStatus);

  if (input.status !== undefined) {
    const status = String(input.status || "").trim();
    if (status && !ALLOWED_STATUSES.has(status)) return { error: "Choose online, idle, or do not disturb.", status: 400 };
    if (status) changes.status = status;
  }

  if (input.accentColor !== undefined) {
    const color = text(input.accentColor, 16);
    if (color && !ACCENT_PATTERN.test(color)) return { error: "Choose a valid accent color.", status: 400 };
    if (color) changes.accentColor = color;
  }

  if (input.badges !== undefined || input.cosmeticBadges !== undefined || input.trustedBadges !== undefined) {
    if (input.badges !== undefined && !Array.isArray(input.badges)) return { error: "Choose valid profile badges.", status: 400 };
    if (input.cosmeticBadges !== undefined && !Array.isArray(input.cosmeticBadges)) return { error: "Choose valid profile badges.", status: 400 };
    if (input.trustedBadges !== undefined && !Array.isArray(input.trustedBadges)) return { error: "Trusted badges can only be granted by TurboChat.", status: 403 };
    const requested = [...(input.badges || []), ...(input.cosmeticBadges || []), ...(input.trustedBadges || [])].filter(item => typeof item === "string");
    const currentTrusted = new Set(user.trustedBadges || []);
    if (requested.some(id => TRUSTED_BADGE_SET.has(id) && !currentTrusted.has(id))) {
      return { error: "Trusted badges can only be granted by TurboChat.", status: 403 };
    }
    const cosmeticSource = input.cosmeticBadges !== undefined ? input.cosmeticBadges : input.badges;
    if (cosmeticSource !== undefined) {
      const seen = new Set();
      for (const item of cosmeticSource) if (typeof item === "string" && COSMETIC_BADGE_SET.has(item)) seen.add(item);
      changes.cosmeticBadges = COSMETIC_BADGES.filter(id => seen.has(id));
    }
  }

  if (input.privacy !== undefined && input.privacy && typeof input.privacy === "object" && !Array.isArray(input.privacy)) {
    const next = { ...user.privacy };
    for (const key of ["showOnlineStatus", "showMutualServers", "showAccountAge", "allowFriendRequests"]) {
      if (typeof input.privacy[key] === "boolean") next[key] = input.privacy[key];
    }
    if (VISIBILITY_VALUES.has(input.privacy.profileVisibility)) next.profileVisibility = input.privacy.profileVisibility;
    changes.privacy = normalizePrivacy(next);
  }

  Object.assign(user, changes);
  ensureProfile(user);
  return null;
}

module.exports = {
  ALLOWED_AVATARS,
  ALLOWED_STATUSES,
  ALLOWED_BADGES,
  COSMETIC_BADGES,
  TRUSTED_BADGES,
  BADGE_DESCRIPTIONS,
  ACCENT_PATTERN,
  DEFAULT_ACCENT,
  USERNAME_PATTERN,
  IMAGE_TYPES,
  PROFILE_LIMITS,
  MANAGED_IMAGE_PATH,
  ensureProfile,
  applyProfileUpdate,
  publicProfile,
  privacySettings,
  privacyProjection,
  normalizePrivacy,
  usernameFromName,
  normalizeUsername,
  uniqueUsername,
  nextAvailableUsername,
  isUsernameTaken,
  reconcileUsernames,
  setTrustedBadge,
  detectImageType,
  parseImageInput,
  isImageDataUrl,
  validExternalImageUrl,
  validImageUrl,
  managedImageUrl,
  isManagedImageUrl,
  managedImageIdFromUrl,
  imageSizeLimit
};
