(() => {
  "use strict";
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  // Use the origin that served the app, including custom Node and Vercel dev ports.
  const appOrigin = location.origin;
  let usePolling = !["localhost", "127.0.0.1", "::1", "[::1]"].includes(location.hostname);
  const storageKey = "orbit.chat.v3";
  const VOICE_SAMPLE_RATE = 24000;
  let damagedSaved = null;
  const reservedKeys = new Set(Object.getOwnPropertyNames(Object.prototype));
  // Keep saved room and guest IDs from matching inherited object keys such as __proto__ or toString.
  const storedId = value => typeof value === "string" && /^[\w-]{1,100}$/.test(value) && !reservedKeys.has(value) ? value : "";
  const savedFollowing = value => Array.isArray(value) ? [...new Set(value.map(storedId).filter(Boolean))] : [];
  const saved = (() => {
    let raw = null;
    try {
      raw = localStorage.getItem(storageKey);
      if (raw === null) return {};
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* A damaged record must not prevent opening the app. */ }
    damagedSaved = raw; return {};
  })();
  const validGuest = saved.guest && typeof saved.guest.id === "string" && storedId(saved.guest.id.trim()) && typeof saved.guest.name === "string" && saved.guest.name.trim();
  const guest = validGuest ? { id: storedId(saved.guest.id.trim()), name: saved.guest.name.trim().slice(0, 32) } : { id: crypto.randomUUID(), name: `Guest ${100 + Math.floor(Math.random() * 900)}` };
  const defaultRooms = [
    { id: "global", name: "The World", emoji: "◎", color: "#7763d8", type: "channel" },
    { id: "music", name: "Now Playing", emoji: "♫", color: "#a07ae1", type: "channel" },
    { id: "travel", name: "Somewhere New", emoji: "⌖", color: "#48a898", type: "channel" },
    { id: "makers", name: "The Makers Table", emoji: "✳", color: "#c18858", type: "channel" },
    { id: "lounge", name: "The Slow Lounge", emoji: "☾", color: "#7180c4", type: "channel" }
  ];
  const info = {
    global: ["The World", "The whole world, one conversation.", "◎", "A little hello can go a long way. Where are you joining us from?"],
    music: ["Now Playing", "Share a song and listen from wherever you are.", "♫", "Put on a song. Tell us what it means to you."],
    travel: ["Somewhere New", "Postcards, plans, and places you dream about.", "⌖", "If you could wake up anywhere tomorrow, where would it be?"],
    makers: ["The Makers Table", "A friendly corner for things in progress.", "✳", "Show us what you’re making, learning, or figuring out."],
    lounge: ["The Slow Lounge", "A softer room for slower conversations.", "☾", "Take a breath. What’s one good thing from today?"]
  };
  const defaultServerTemplates = [
    { id: "gaming", label: "Gaming", emoji: "🎮", description: "Find a squad, share clips, and plan game nights.", categoryCount: 3, channelCount: 6 },
    { id: "studying", label: "Studying", emoji: "📚", description: "Study together, trade notes, and keep each other on track.", categoryCount: 2, channelCount: 6 },
    { id: "music", label: "Music", emoji: "🎧", description: "Share songs, trade recommendations, and listen together.", categoryCount: 3, channelCount: 7 },
    { id: "friendships", label: "Friendships", emoji: "🌱", description: "A warm place for hellos, plans, and everyday stories.", categoryCount: 3, channelCount: 7 },
    { id: "communities", label: "Communities", emoji: "🪐", description: "A flexible home base for clubs, teams, and shared projects.", categoryCount: 3, channelCount: 7 }
  ];
  const defaultDiscoveryCategories = ["gaming", "studying", "music", "friendships", "communities", "other"];
  const discoveryCategoryLabels = { gaming: "Gaming", studying: "Studying", music: "Music", friendships: "Friendships", communities: "Communities", other: "Other" };
  const savedRoom = storedId(saved.active);
  const savedVoiceRoom = savedRoom.startsWith("voice-") ? savedRoom : "";
  const legacyFollowing = savedFollowing(saved.followingRooms);
  const followingBooks = saved.followingBooks && typeof saved.followingBooks === "object" && !Array.isArray(saved.followingBooks) ? saved.followingBooks : {};
  const emptySocial = () => ({ signedIn: false, friendCode: "", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [] });
  const state = { guest, profile: null, active: savedVoiceRoom ? "global" : savedRoom || "global", view: ["discover", "chat", "people", "voice", "dms"].includes(saved.view) ? saved.view : "discover", loading: true, channelErrors: {}, rooms: [], parties: [], servers: [], serverTemplates: defaultServerTemplates, discoveryCategories: defaultDiscoveryCategories, messages: {}, music: null, members: [], registered: 0, followingRooms: [], connected: false, stream: null, peerId: crypto.randomUUID(), voiceRoom: "", joiningVoice: false, voiceMembers: [], muted: false, deafened: false, voiceError: "", voiceMobileOpen: false, social: emptySocial(), socialLoaded: false, socialError: "", dmListOpen: false };
  const loadingChannels = new Set();
  let showcaseIndex = 0;
  // Keep room symbols consistent in navigation, the header, and Explore.
  const symbols = {
    global: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4.4" ry="9"/><path d="M3 12h18M5.5 6.1c4.3 2 8.7 2 13 0m-13 11.8c4.3-2 8.7-2 13 0"/>',
    music: '<path d="M9 17V6l11-2v11M9 10l11-2"/><ellipse cx="6" cy="17.8" rx="3" ry="2.4"/><ellipse cx="17" cy="15.8" rx="3" ry="2.4"/>',
    travel: '<path d="m21 3-5 18-5.6-7.4L3 10l18-7ZM10.4 13.6 21 3"/>',
    makers: '<path d="m13.4 6.6 4 4M4 20l4.6-1.2L21 6.4a1.9 1.9 0 0 0 0-2.6l-.8-.8a1.9 1.9 0 0 0-2.6 0L5.2 15.4 4 20ZM5 3v5M2.5 5.5h5M18 15v6M15 18h6"/>',
    lounge: '<path d="M20.8 14.2A9.1 9.1 0 0 1 9.8 3.3 9 9 0 1 0 20.8 14.2ZM17 3v6M14 6h6"/>',
    discover: '<circle cx="12" cy="12" r="9"/><path d="m16.1 7.9-2.4 5.8-5.8 2.4 2.4-5.8z"/>',
    dms: '<path d="M21 11.5a9 8.5 0 0 1-9 8.5 10 10 0 0 1-4-.9L3 21l1.4-4.9A8.2 8.2 0 0 1 3 11.5a9 8.5 0 0 1 18 0ZM8 10h8m-8 4h5"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.8 19a6.2 6.2 0 0 1 12.4 0M16 5a3.5 3.5 0 0 1 0 6.4M17 13.5c2.5.7 4 2.7 4 5.5"/>',
    voice: '<path d="M3 10v4m4.5-8v12M12 3v18m4.5-15v12M21 10v4"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14a4.5 4.5 0 0 0 8 0M9 9.3v.3m6-.3v.3"/>',
    reply: '<path d="M10 5 3 11l7 6v-4c5-.2 8.6 1.7 11 6 0-8.2-4.4-10.8-11-11z"/>',
    copy: '<rect x="8" y="8" width="12.5" height="13" rx="2.5"/><path d="M15 5V4a1.5 1.5 0 0 0-1.5-1.5h-9a2 2 0 0 0-2 2v9A1.5 1.5 0 0 0 4 15h1"/>',
    edit: '<path d="m4 15-1 6 6-1L20 9a3.5 3.5 0 1 0-5-5L4 15Zm9-9 5 5"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6m4-6v6"/>',
    report: '<path d="M5 21V4c6-4 9 3 15 0v10c-6 3-9-4-15 0"/>',
    arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    star: '<path d="M11 3c.6 6 2.4 8.4 9 9-6.6.6-8.4 3-9 9-.6-6-2.4-8.4-9-9 6.6-.6 8.4-3 9-9ZM19 2v5m-2.5-2.5h5"/>'
  };
  const symbol = (type, fallback = "") => Object.hasOwn(symbols, type)
    ? `<svg class="tc-icon" viewBox="0 0 24 24" aria-hidden="true">${symbols[type]}</svg>` : esc(fallback);
  const roomNotes = {
    global: ["Your people.", "Your orbit.", "Meet new people, share music, and hang out in real time.", "Say hi to everyone"],
    music: ["Now", "Playing", "Share your favorite tracks and listen together.", "Share your soundtrack"],
    travel: ["Somewhere", "New", "Swap travel stories and plan your next escape.", "Travel and adventure"],
    makers: ["The Makers", "Table", "Share a work in progress or get a second opinion.", "Projects and ideas"],
    lounge: ["The Slow", "Lounge", "Take a breather and catch up at your own pace.", "Slow down and unwind"]
  };
  const artFor = id => Object.hasOwn(roomNotes, id) ? id : "";
  function renderHomeRooms() {
    $("#homeRooms").innerHTML = defaultRooms.map(({ id, name }) => `
      <button type="button" class="home-room" data-channel="${id}" data-scene="${id}">
        <span class="art-frame" aria-hidden="true"><span class="scene-art"></span></span>
        <span class="home-symbol">${symbol(id)}</span>
        <span class="room-name">${esc(name)}</span><span class="room-blurb" id="homeNote-${id}">${esc(roomNotes[id][3])}</span>
        <span class="home-badges" id="homeBadges-${id}"></span>
        <span class="room-arrow">${symbol("arrow")}</span>
      </button>`).join("");
  }
  function renderShowcase() {
    const current = defaultRooms[showcaseIndex];
    const [first, second, description] = roomNotes[current.id];
    $("#roomShowcase").dataset.scene = current.id;
    $("#showcaseCards").innerHTML = `
      <article aria-label="Selected public room: ${esc(current.name)}">
        <div class="stage-art" aria-hidden="true">${current.id === "global"
          ? '<img src="assets/orbit-home.webp" alt="" fetchpriority="high" width="2061" height="763">'
          : '<span class="scene-art"></span>'}</div>
        <div class="orbit-copy">
          <h1>${esc(first)}<br><em>${esc(second)}</em></h1>
          <p>${esc(description)}</p>
        </div>
      </article>`;
    $("#showcaseOpen").dataset.channel = current.id;
    $("#showcaseVoice").dataset.voiceRoom = current.id;
    $("#showcaseVoice").setAttribute("aria-label", `Voice chat in ${current.name}`);
    $("#showcaseOpen").textContent = `Open ${current.name}`;
    $("#showcaseSelection").textContent = `${String(showcaseIndex + 1).padStart(2, "0")} / ${String(defaultRooms.length).padStart(2, "0")} — ${current.name}`;
    $$("#showcaseChoices [data-showcase-select]").forEach(button => {
      const selected = Number(button.dataset.showcaseSelect) === showcaseIndex;
      button.setAttribute("aria-pressed", String(selected));
    });
  }
  function selectShowcase(index, focus = false) {
    if (!Number.isInteger(index)) return;
    showcaseIndex = (index % defaultRooms.length + defaultRooms.length) % defaultRooms.length;
    renderShowcase();
    if (focus) $(`#showcaseChoices [data-showcase-select="${showcaseIndex}"]`)?.focus();
  }
  function showcaseKeydown(event) {
    if (!event.target.closest("#showcaseChoices [data-showcase-select]") || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const keyIndex = { ArrowRight: showcaseIndex + 1, ArrowLeft: showcaseIndex - 1, Home: 0, End: defaultRooms.length - 1 };
    if (!Object.hasOwn(keyIndex, event.key)) return;
    event.preventDefault(); selectShowcase(keyIndex[event.key], true);
  }
  let mic = null, audioContext = null, micSource = null, micProcessor = null, relaySocket = null, outputGain = null, outputSchedule = new Map(), toastTimer, reconnectTimer, typingTimer, typingStopTimer, pollTimer, lastEventSeq = 0, lastHeartbeat = 0, lastMessageSync = 0, lastVoiceHeartbeat = 0, localTyping = false, polling = false, pollRun = 0, hiddenPollAt = 0, socialRefreshTimer = 0, socialActionBusy = false, socialRequestId = 0, addFriendDraft = "";
  const conversationReadAt = new Map();
  const typingPeers = new Map();
  const voicePeers = new Map();
  const pendingIce = new Map();
  const voiceSignalQueues = new Map();
  const blockedVoicePeers = new Map();
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // Deterministic hue per name or server keeps avatars and server icons recognizable.
  const hueFor = value => { let hash = 0; for (const char of String(value || "Guest")) hash = (hash * 31 + char.codePointAt(0)) % 360; return hash; };
  const SAFE_AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i;
  function safeAvatarUrl(value) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return "";
    if (/^\/api\/profile-image\/[a-f0-9]{16,64}$/.test(raw)) return raw;
    if (SAFE_AVATAR_DATA_URL.test(raw)) return raw;
    try {
      const url = new URL(raw);
      return url.protocol === "http:" || url.protocol === "https:" ? raw : "";
    } catch { return ""; }
  }
  // One reusable avatar component for messages, members, People, friends, DMs,
  // requests, voice, profile popups, and account controls.
  function avatarHtml(profile, options = {}) {
    const p = profile || {};
    const displayName = p.name || p.displayName || p.user || "Member";
    const emoji = esc(p.emoji || "✦");
    const src = safeAvatarUrl(p.avatarUrl);
    const className = ["avatar-wrap", options.className || "avatar", src ? "has-avatar" : ""].filter(Boolean).join(" ");
    const sizeClass = options.size ? ` avatar-${options.size}` : "";
    const idAttr = options.profileId ? ` data-profile-id="${esc(options.profileId)}"` : "";
    const title = options.title ? ` title="${esc(options.title)}"` : "";
    const interactive = options.profileId ? ' role="button" tabindex="0"' : "";
    const label = options.profileId && !options.title ? ` aria-label="Open ${esc(displayName)}'s profile"` : "";
    return `<span class="${className}${sizeClass}" style="--avatar-hue:${hueFor(displayName)}"${idAttr}${title}${interactive}${label}>${src ? `<img class="avatar-img" src="${esc(src)}" alt="" loading="lazy" decoding="async" data-avatar-image>` : ""}<span class="avatar-fallback" aria-hidden="true">${emoji}</span>${options.presence || ""}</span>`;
  }
  function profileAvatarHtml(profile, size = "large") {
    return avatarHtml(profile || state.profile || {}, { className: `profile-picture ${size}` });
  }
  function applyOwnProfileCaches(next) {
    const p = next || state.profile;
    if (!p) return;
    for (const list of Object.values(state.messages)) {
      for (const item of list || []) {
        if (item.owned !== true) continue;
        item.user = p.name || item.user;
        item.emoji = p.emoji || item.emoji;
        item.avatarUrl = p.avatarUrl || "";
      }
    }
    for (const member of state.members || []) {
      if (member.you !== true) continue;
      member.name = p.name || member.name;
      member.emoji = p.emoji || member.emoji;
      member.avatarUrl = p.avatarUrl || "";
    }
    for (const conv of state.social?.conversations || []) {
      for (const member of conv.members || []) {
        if (member.you !== true) continue;
        member.name = p.name || member.name;
        member.emoji = p.emoji || member.emoji;
        member.avatarUrl = p.avatarUrl || "";
      }
    }
    for (const peer of state.voiceMembers || []) {
      if (state.peerId && peer.peerId === state.peerId) {
        peer.name = p.name || peer.name;
        peer.emoji = p.emoji || peer.emoji;
        peer.avatarUrl = p.avatarUrl || "";
      }
    }
  }
  function updateCachedProfilePerson(person, data) {
    if (!person || person.id !== data.profileId) return false;
    let changed = false;
    if (data.name && person.name !== data.name) { person.name = data.name; changed = true; }
    if (data.emoji && person.emoji !== data.emoji) { person.emoji = data.emoji; changed = true; }
    if ((person.avatarUrl || "") !== (data.avatarUrl || "")) { person.avatarUrl = data.avatarUrl || ""; changed = true; }
    return changed;
  }
  function applyProfileLiveEvent(data) {
    if (!data || !data.profileId) return;
    let messagesChanged = false;
    for (const list of Object.values(state.messages)) {
      for (const item of list || []) {
        if (!item || item.profileId !== data.profileId) continue;
        if (updateCachedProfilePerson({ ...item, id: item.profileId }, data)) {
          if (data.name) item.user = data.name;
          if (data.emoji) item.emoji = data.emoji;
          item.avatarUrl = data.avatarUrl || "";
          messagesChanged = true;
        }
      }
    }
    if (messagesChanged && ["chat", "dms"].includes(state.view)) renderMessages();
    let socialChanged = false;
    const applyPerson = person => { if (updateCachedProfilePerson(person, data)) socialChanged = true; };
    for (const list of [state.social?.friends, state.social?.blocked]) for (const person of list || []) applyPerson(person);
    for (const request of [...(state.social?.incomingRequests || []), ...(state.social?.outgoingRequests || [])]) { applyPerson(request.from); applyPerson(request.to); }
    for (const conv of state.social?.conversations || []) {
      for (const member of conv.members || []) {
        if (updateCachedProfilePerson(member, data) && !member.you && conv.type === "dm") {
          if (data.name) conv.name = data.name;
          if (data.emoji) conv.emoji = data.emoji;
          conv.avatarUrl = data.avatarUrl || "";
        }
      }
    }
    for (const member of state.members || []) applyPerson(member);
    for (const server of state.servers || []) for (const member of server.members || []) applyPerson(member);
    if (socialChanged) { renderMembers(); renderConversations(); renderDMNav(); }
    if (state.view === "dms" && state.profile) scheduleSocialRefresh();
  }
  const name = () => state.profile?.name || state.guest.name;
  const emojiChoices = [
    ["👋", "Wave hello"], ["💜", "Purple heart love"], ["❤️", "Red heart love"], ["👍", "Thumbs up yes"],
    ["🙌", "Raised hands celebrate"], ["👏", "Clap applause"], ["🎉", "Party celebration"], ["🔥", "Fire amazing"],
    ["😂", "Laugh tears of joy"], ["😊", "Smile happy"], ["🥰", "Smiling with hearts"], ["😎", "Cool sunglasses"],
    ["🤔", "Thinking curious"], ["👀", "Eyes looking"], ["😮", "Surprised wow"], ["😢", "Sad crying"],
    ["🫶", "Heart hands care"], ["🙏", "Thank you please"], ["💯", "Hundred perfect"], ["✅", "Check done"],
    ["✨", "Sparkles magic"], ["⭐", "Star favorite"], ["🌈", "Rainbow"], ["🌻", "Sunflower"],
    ["☕", "Coffee break"], ["🍕", "Pizza food"], ["🎧", "Headphones music"], ["🎵", "Music note song"],
    ["🎮", "Game controller"], ["🚀", "Rocket launch"], ["🌍", "Earth world"], ["🌙", "Moon night"]
  ];
  const mentionPicker = { open: false, choices: [], index: 0, term: "" };
  const reactionRequests = new Set();
  const reactionRequestKey = (channel, id) => `${identityVersion}:${channel}:${id}`;
  const messageTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const messageDay = new Intl.DateTimeFormat([], { month: "long", day: "numeric", year: "numeric" });
  const messageRows = new Map();
  let messageListRoom, messageListIdentity;
  // A mention is "@" plus the viewer's own display name, on word boundaries.
  let mentionTargetCache = "", mentionTargetPattern = null;
  function mentionPattern(target) {
    const value = String(target ?? "").trim();
    if (!value) return null;
    if (value === mentionTargetCache) return mentionTargetPattern;
    mentionTargetCache = value;
    mentionTargetPattern = new RegExp(`(^|[^\\w@])@${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "gi");
    return mentionTargetPattern;
  }
  function mentionsName(value, target = name()) {
    const pattern = mentionPattern(target);
    if (!pattern) return false;
    pattern.lastIndex = 0;
    return pattern.test(String(value ?? ""));
  }
  // Reaction snapshots compare field by field; stringifying both sides on every row was costly.
  function sameIdList(first, second) {
    const a = Array.isArray(first) ? [...first].sort() : [], b = Array.isArray(second) ? [...second].sort() : [];
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }
  function sameReactions(first, second) {
    const a = first || {}, b = second || {}, keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      const left = a[key], right = b[key];
      if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
      for (let index = 0; index < left.length; index++) if (left[index]?.id !== right[index]?.id || left[index]?.name !== right[index]?.name || (left[index]?.you === true) !== (right[index]?.you === true)) return false;
    }
    return true;
  }
  function escapeWithMentions(value, target) {
    const text = String(value ?? ""), pattern = mentionPattern(target);
    if (!pattern) return esc(text);
    pattern.lastIndex = 0;
    let result = "", end = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index + match[1].length;
      result += `${esc(text.slice(end, start))}<mark class="mention">${esc(text.slice(start, match.index + match[0].length))}</mark>`;
      end = match.index + match[0].length;
    }
    return result + esc(text.slice(end));
  }
  // Only explicit web URLs become links. All user text and attributes stay escaped.
  function formatMessageText(value, mentionTarget = "") {
    const text = String(value ?? ""), plain = part => escapeWithMentions(part, mentionTarget); let result = "", end = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
      let link = match[0].replace(/[.,!?;:]+$/, "");
      for (const [open, close] of [["(", ")"], ["[", "]"]]) {
        while (link.endsWith(close) && link.split(close).length > link.split(open).length) link = link.slice(0, -1);
      }
      result += plain(text.slice(end, match.index));
      try {
        const url = new URL(link);
        if (!url.hostname || url.username || url.password) throw new Error("Not a public web link");
        result += `<a class="message-link" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer nofollow ugc" title="Open link in a new tab">${esc(link)}</a>`;
      } catch { result += plain(link); }
      end = match.index + link.length;
    }
    return result + plain(text.slice(end));
  }
  function highlightText(value, words) {
    const text = String(value ?? ""), terms = words.filter(Boolean);
    if (!terms.length) return esc(text);
    const pattern = new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    let result = "", end = 0;
    for (const match of text.matchAll(pattern)) {
      if (!match[0]) continue;
      result += `${esc(text.slice(end, match.index))}<mark>${esc(match[0])}</mark>`;
      end = match.index + match[0].length;
    }
    return result + esc(text.slice(end));
  }
  const drafts = saved.drafts && typeof saved.drafts === "object" && !Array.isArray(saved.drafts) ? saved.drafts : {};
  const draftBooks = saved.draftsByIdentity && typeof saved.draftsByIdentity === "object" && !Array.isArray(saved.draftsByIdentity) ? saved.draftsByIdentity : {};
  const replyDrafts = saved.replyDrafts && typeof saved.replyDrafts === "object" && !Array.isArray(saved.replyDrafts) ? saved.replyDrafts : {};
  const replyBooks = saved.replyDraftsByIdentity && typeof saved.replyDraftsByIdentity === "object" && !Array.isArray(saved.replyDraftsByIdentity) ? saved.replyDraftsByIdentity : {};
  const unreadBooks = saved.unreadByIdentity && typeof saved.unreadByIdentity === "object" && !Array.isArray(saved.unreadByIdentity) ? saved.unreadByIdentity : {};
  let draftIdentity = typeof saved.draftIdentity === "string" ? saved.draftIdentity : "", accountBusy = false, draftsResolved = false;
  const waitingDrafts = Object.create(null);
  // Badge counts are saved per guest or account identity, so a reload does not clear them.
  function savedCounts(value) {
    const result = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return result;
    for (const [channel, count] of Object.entries(value)) {
      const number = Number(count);
      if (/^[\w-]{1,100}$/.test(channel) && Number.isInteger(number) && number > 0) result[channel] = Math.min(999, number);
    }
    return result;
  }
  function unreadBook(identity = draftIdentity) {
    const book = unreadBooks[identity] && typeof unreadBooks[identity] === "object" ? unreadBooks[identity] : {};
    return { unread: savedCounts(book.unread), mentions: savedCounts(book.mentions) };
  }
  state.unread = unreadBook().unread;
  state.mentions = unreadBook().mentions;
  state.memberPanelOpen = saved.memberPanelOpen !== false;
  state.voiceSelection = savedVoiceRoom;
  let lastTextRoom = "global", lastDirectRoom = "";
  let historyScope = crypto.randomUUID(), restoringNavigation = false;
  state.replySupport = false;
  state.deliverySupport = false;
  state.editSupport = false;
  state.cleanupSupport = false;
  let worldHistoryReset = saved.worldHistoryReset && Number.isFinite(saved.worldHistoryReset.through) && Array.isArray(saved.worldHistoryReset.ids) ? saved.worldHistoryReset : null;
  let worldHistoryInitialized = saved.worldHistoryInitialized === true || !!worldHistoryReset;
  const messageFollow = { room: null, pinned: true, generation: 0, adjusting: false, frame: null, anchor: null, unseen: 0 };
  let identityVersion = 0, modalGeneration = 0, navigationGeneration = 0, modalOpener = null, pollingHasSnapshot = false, refreshDirectory = null, profileEditorDirty = false, activeProfilePopup = null, profilePopupToken = 0;
  // Keep newly created party invites recoverable only for this account or guest session.
  const createdPartyInvites = new Map();
  const save = () => {
    if (draftIdentity) {
      draftBooks[draftIdentity] = { ...drafts }; replyBooks[draftIdentity] = { ...replyDrafts };
      // Only a resolved identity owns a Following list; startup saves before /api/me must not clear a saved book.
      if (draftsResolved) {
        unreadBooks[draftIdentity] = { unread: { ...state.unread }, mentions: { ...state.mentions } };
        followingBooks[draftIdentity] = [...state.followingRooms];
      }
    }
    try {
      if (damagedSaved !== null) {
        localStorage.setItem(`${storageKey}.recovery.${Date.now()}`, damagedSaved);
        damagedSaved = null;
      }
      localStorage.setItem(storageKey, JSON.stringify({ guest: state.guest, active: state.active, view: state.view, memberPanelOpen: state.memberPanelOpen, followingBooks, drafts, draftIdentity, draftsByIdentity: draftBooks, replyDrafts, replyDraftsByIdentity: replyBooks, unreadByIdentity: unreadBooks, worldHistoryReset, worldHistoryInitialized }));
      state.storageAvailable = true; return true;
    } catch { state.storageAvailable = false; return false; }
  };
  function chooseDrafts(profile) {
    if (!draftsResolved) saveDraft();
    const next = profile ? `user-${profile.id}` : `guest-${state.guest.id}`;
    const initial = !draftsResolved;
    // A legacy top-level Following list belongs to the last saved identity, never to every account.
    if (initial && legacyFollowing.length) {
      const legacyOwner = draftIdentity || next;
      if (!Object.hasOwn(followingBooks, legacyOwner)) followingBooks[legacyOwner] = [...legacyFollowing];
    }
    if (draftIdentity !== next) {
      createdPartyInvites.clear();
      lastTextRoom = "global"; lastDirectRoom = "";
      historyScope = crypto.randomUUID();
    }
    if (draftIdentity && draftIdentity !== next) {
      draftBooks[draftIdentity] = { ...drafts };
      replyBooks[draftIdentity] = { ...replyDrafts };
      unreadBooks[draftIdentity] = { unread: { ...state.unread }, mentions: { ...state.mentions } };
      if (!initial) followingBooks[draftIdentity] = [...state.followingRooms];
      for (const key of Object.keys(drafts)) delete drafts[key];
      for (const key of Object.keys(replyDrafts)) delete replyDrafts[key];
      Object.assign(drafts, draftBooks[next] || {});
      Object.assign(replyDrafts, replyBooks[next] || {});
      const book = unreadBook(next);
      state.unread = book.unread; state.mentions = book.mentions;
    } else if (initial) {
      const book = unreadBook(next);
      state.unread = book.unread; state.mentions = book.mentions;
    }
    if (initial || draftIdentity !== next) state.followingRooms = Object.hasOwn(followingBooks, next) ? savedFollowing(followingBooks[next]) : [];
    for (const [channel, value] of Object.entries(waitingDrafts)) {
      const existing = typeof drafts[channel] === "string" ? drafts[channel] : "";
      if (value) drafts[channel] = existing && existing !== value ? `${existing}\n\n${value}` : value;
      if (!existing) delete replyDrafts[channel];
      delete waitingDrafts[channel];
    }
    draftIdentity = next; draftsResolved = true; save(); restoreDraft();
  }
  function unreadBadge(channel) {
    const count = state.unread[channel] || 0;
    return count ? `<em class="unread-badge" aria-label="${count} unread messages">${count > 99 ? "99+" : count}</em>` : "";
  }
  function mentionBadge(channel) {
    const count = state.mentions[channel] || 0;
    return count ? `<em class="mention-badge" title="Mentions you" aria-label="${count} unread ${count === 1 ? "mention" : "mentions"}">@${count > 9 ? "9+" : count}</em>` : "";
  }
  function draftBadge(channel) {
    const hasDraft = draftsResolved && typeof drafts[channel] === "string" && !!drafts[channel].trim();
    return hasDraft ? `<em class="draft-mark" title="Draft saved" aria-label="Draft saved">${symbol("edit")}</em>` : "";
  }
  const scrollBehavior = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  function visibleMessages(channel, items = state.messages[channel] || []) {
    if (channel !== "global" || !worldHistoryReset) return items;
    const ids = new Set(worldHistoryReset.ids);
    return items.filter(item => item.pending || item.failed || (!ids.has(item.id) && !(Date.parse(item.createdAt) < worldHistoryReset.through)));
  }
  function renderWorldHistory() {
    const hasHistory = (state.messages.global || []).some(item => !item.pending && !item.failed);
    $("#worldHistoryBar").classList.toggle("hidden", state.active !== "global" || state.view === "dms" || (!worldHistoryReset && !hasHistory));
    $("#worldHistoryBar").classList.toggle("history-hidden", !!worldHistoryReset);
    $("#worldHistoryStatus").textContent = worldHistoryReset ? `Earlier texts hidden in this ${state.storageAvailable === false ? "tab" : "browser"}. New messages appear here.` : "History view · Only in this browser";
    $("#worldHistoryToggle").textContent = worldHistoryReset ? "Restore history" : "Hide earlier texts";
    $("#worldHistoryToggle").disabled = !worldHistoryReset && (state.loading || loadingChannels.has("global") || !hasHistory);
    $("#worldHistoryToggle").title = worldHistoryReset ? "Show earlier messages on this device" : "Hide earlier messages only on this device";
  }
  function initializeWorldHistory(channel) {
    if (channel !== "global" || worldHistoryInitialized) return;
    // Show actual room history on first visit. Only an explicit action sets
    // a cutoff. Keep older saved cutoffs until their owner chooses Restore.
    worldHistoryInitialized = true;
    save();
  }
  function hideWorldHistory() {
    if (state.active !== "global" || state.loading || loadingChannels.has("global")) return;
    const items = (state.messages.global || []).filter(item => !item.pending && !item.failed);
    if (!items.length) return;
    worldHistoryInitialized = true;
    worldHistoryReset = { through: Math.max(0, ...items.map(item => Date.parse(item.createdAt) || 0)), ids: items.map(item => item.id), hiddenAt: new Date().toISOString() };
    save(); renderMessages({ scrollToBottom: true });
    toast(`Earlier World texts hidden in this ${state.storageAvailable === false ? "tab" : "browser"}. Restore them anytime.`);
  }
  function restoreWorldHistory() { worldHistoryInitialized = true; worldHistoryReset = null; save(); renderMessages({ scrollToBottom: true }); toast("The World's history is visible again in this browser."); }
  function captureReadingAnchor() {
    const feed = $("#messages"), edge = feed.getBoundingClientRect?.().top;
    const article = [...(feed.querySelectorAll?.("[data-message-id]") || [])].find(item => item.getBoundingClientRect().bottom > edge);
    return { id: article?.dataset.messageId, offset: article ? article.getBoundingClientRect().top - edge : 0, top: feed.scrollTop };
  }
  function restoreReadingAnchor(anchor) {
    if (!anchor) return;
    const feed = $("#messages"), article = anchor.id && [...(feed.querySelectorAll?.("[data-message-id]") || [])].find(item => item.dataset.messageId === anchor.id);
    feed.scrollTop = article ? feed.scrollTop + article.getBoundingClientRect().top - feed.getBoundingClientRect().top - anchor.offset : anchor.top;
  }
  function updateJumpLatest() {
    const button = $("#jumpLatest"), unseen = messageFollow.unseen;
    button.classList.toggle("hidden", messageFollow.pinned || state.view !== "chat");
    button.textContent = unseen ? `${unseen > 99 ? "99+" : unseen} new ${unseen === 1 ? "message" : "messages"} ↓` : "Jump to latest ↓";
  }
  function cancelBottomScroll() {
    messageFollow.generation++;
    if (messageFollow.frame !== null) cancelAnimationFrame(messageFollow.frame);
    messageFollow.frame = null; messageFollow.adjusting = false;
  }
  function pauseMessageFollow() {
    cancelBottomScroll(); messageFollow.pinned = false; messageFollow.anchor = captureReadingAnchor(); updateJumpLatest();
  }
  function scheduleBottomScroll() {
    if (!messageFollow.pinned || state.view !== "chat" || messageFollow.room !== state.active) return;
    cancelBottomScroll(); messageFollow.adjusting = true;
    const generation = messageFollow.generation, channel = state.active;
    const settle = remaining => {
      if (generation !== messageFollow.generation || !messageFollow.pinned || channel !== state.active || state.view !== "chat") return;
      const feed = $("#messages");
      feed.scrollTo({ top: Math.max(0, feed.scrollHeight - feed.clientHeight), behavior: "auto" });
      if (remaining) messageFollow.frame = requestAnimationFrame(() => settle(remaining - 1));
      else { messageFollow.frame = null; messageFollow.adjusting = false; }
    };
    settle(2);
  }
  function scrollToLatest(force = true) {
    if (force) { messageFollow.pinned = true; messageFollow.anchor = null; }
    if (messageFollow.pinned) messageFollow.unseen = 0;
    updateJumpLatest(); scheduleBottomScroll();
  }
  function enterMessageRoom(id) { cancelBottomScroll(); messageFollow.room = id; messageFollow.pinned = true; messageFollow.anchor = null; messageFollow.unseen = 0; updateJumpLatest(); }
  function handleFeedScroll() {
    if (messageFollow.adjusting || state.view !== "chat") return;
    const feed = $("#messages"), atBottom = feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 4;
    if (atBottom) scrollToLatest();
    else { messageFollow.pinned = false; messageFollow.anchor = captureReadingAnchor(); updateJumpLatest(); }
  }
  function initMessageScrolling() {
    const feed = $("#messages");
    feed.addEventListener("scroll", handleFeedScroll, { passive: true });
    feed.addEventListener("wheel", event => { if (event.deltaY < 0) pauseMessageFollow(); }, { passive: true });
    let touchY = 0;
    feed.addEventListener("touchstart", event => { touchY = event.touches[0]?.clientY || 0; }, { passive: true });
    feed.addEventListener("touchmove", event => { if ((event.touches[0]?.clientY || 0) > touchY) pauseMessageFollow(); }, { passive: true });
    feed.addEventListener("pointerdown", event => { if (event.target === feed) pauseMessageFollow(); }, { passive: true });
    feed.addEventListener("keydown", event => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) pauseMessageFollow();
      if (event.key === "End" && !event.shiftKey) { event.preventDefault(); scrollToLatest(); }
    });
    const layoutChanged = () => { if (messageFollow.pinned) scheduleBottomScroll(); else restoreReadingAnchor(messageFollow.anchor); };
    if (typeof ResizeObserver !== "undefined") { const observer = new ResizeObserver(layoutChanged); observer.observe(feed); observer.observe($("#messageList")); }
    feed.addEventListener("load", layoutChanged, true);
    document.fonts?.ready.then(layoutChanged);
    document.fonts?.addEventListener("loadingdone", layoutChanged);
    window.addEventListener("resize", layoutChanged);
    $("#jumpLatest").onclick = () => scrollToLatest();
    $("#worldHistoryToggle").onclick = () => worldHistoryReset ? restoreWorldHistory() : hideWorldHistory();
  }
  function updateComposer() {
    const input = $("#messageInput"), readOnly = composerReadOnly(), notice = readOnlyNoticeText(), conv = activeConversation();
    input.readOnly = readOnly;
    input.placeholder = readOnly ? (conv || state.view === "dms" ? "Private messages are read-only." : "Announcements are read-only.") : conv ? `Message ${conv.name}…` : "Write a message…";
    $("#charCount").textContent = input.value.length;
    input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 130)}px`;
    const tooLong = input.value.trim().length > 700;
    const replyWaiting = draftsResolved && !!replySnapshot(replyDrafts[state.active]) && !state.replySupport;
    $("#draftHint").textContent = readOnly ? "" : tooLong ? "Use 700 characters or fewer to send." : replyWaiting ? "Replies are updating. Cancel the reply to send a regular message." : input.value ? !draftsResolved ? "Draft kept in this tab while your account connects" : state.storageAvailable === false ? "Draft kept in this tab" : "Draft saved on this device" : "";
    $("#sendButton").disabled = readOnly || !state.connected || !input.value.trim() || tooLong || replyWaiting;
    $("#emojiButton").disabled = readOnly;
    $("#readOnlyNotice").textContent = notice;
    $("#readOnlyNotice").classList.toggle("hidden", !notice);
    $("#messageForm").classList.toggle("read-only", readOnly);
    renderReplyPreview();
  }
  function replySnapshot(value) {
    if (!value || typeof value.id !== "string" || !/^[\w-]{1,100}$/.test(value.id) || typeof value.text !== "string") return null;
    return { id: value.id, user: String(value.user || "Guest").slice(0, 32), text: value.text.slice(0, 180) };
  }
  function renderReplyPreview() {
    const reply = draftsResolved ? replySnapshot(replyDrafts[state.active]) : null;
    $("#replyPreview").classList.toggle("hidden", !reply);
    $("#replyUser").textContent = reply?.user || ""; $("#replyText").textContent = reply?.text || "";
    $("#messageInput").setAttribute("aria-describedby", reply ? "replyUser replyText" : "draftHint");
  }
  function startReply(id) {
    if (!draftsResolved) return;
    if (!state.replySupport) return toast("Quoted replies are not available on this server yet. You can still send regular messages.");
    const item = visibleMessages(state.active).find(message => message.id === id && !message.pending && !message.failed);
    const reply = replySnapshot(item); if (!reply) return;
    replyDrafts[state.active] = reply; save(); renderReplyPreview(); $("#messageInput").focus();
  }
  function cancelReply() { if (!draftsResolved) return; delete replyDrafts[state.active]; save(); updateComposer(); $("#messageInput").focus(); }
  // A reply to a deleted message can never send, so keep the text and drop the quote.
  function dropReplyTarget(channel, messageId, announce = false) {
    if (!draftsResolved || replySnapshot(replyDrafts[channel])?.id !== messageId) return false;
    delete replyDrafts[channel]; save();
    if (channel === state.active) updateComposer();
    if (announce && channel === state.active) toast("The message you were replying to was deleted. Your text will post as a new message.");
    return true;
  }
  // The reply preview keeps the current wording when its quoted message is edited.
  function updateReplyTarget(channel, messageId, text) {
    const reply = draftsResolved ? replySnapshot(replyDrafts[channel]) : null;
    if (!reply || reply.id !== messageId || typeof text !== "string") return false;
    const next = text.slice(0, 180);
    if (!next.trim() || next === reply.text) return false;
    replyDrafts[channel] = { ...reply, text: next }; save();
    if (channel === state.active) renderReplyPreview();
    return true;
  }
  function jumpToMessage(id) {
    const target = [...$("#messages").querySelectorAll("[data-message-id]")].find(item => item.dataset.messageId === id);
    if (!target) {
      if (state.active === "global" && (state.messages.global || []).some(item => item.id === id)) {
        toast("That message is in hidden history. Restore history to see it."); $("#worldHistoryToggle").focus();
      } else toast("The original is outside the loaded history. Its quote is saved here.");
      return;
    }
    pauseMessageFollow(); target.scrollIntoView({ block: "center", behavior: scrollBehavior() });
    target.classList.add("search-highlight"); setTimeout(() => target.classList.remove("search-highlight"), 1800);
  }
  function saveDraft() {
    const value = $("#messageInput").value;
    if (!draftsResolved) {
      if (value || Object.hasOwn(waitingDrafts, state.active)) waitingDrafts[state.active] = value;
      updateComposer(); return;
    }
    const hadDraft = !!drafts[state.active]?.trim();
    if (value) drafts[state.active] = value; else delete drafts[state.active];
    save(); updateComposer();
    if (hadDraft !== !!value.trim()) renderRoomList();
  }
  function restoreDraft() {
    const book = draftsResolved ? drafts : waitingDrafts;
    $("#messageInput").value = typeof book[state.active] === "string" ? book[state.active] : "";
    closeMentionMenu(); updateComposer();
  }
  function clearTyping() { clearTimeout(typingTimer); clearTimeout(typingStopTimer); sendTyping(false); for (const [key, value] of typingPeers) if (key.endsWith(":timer")) clearTimeout(value); typingPeers.clear(); renderTyping(); }
  let deliveryToast = null;
  function toast(message, delivery = null) { const el = $("#toast"); deliveryToast = delivery ? { identity: identityVersion, message: delivery } : null; el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.classList.remove("show"); deliveryToast = null; }, 3000); }
  async function api(path, options = {}) {
    const controller = typeof AbortController === "function" ? new AbortController() : null, method = (options.method || "GET").toUpperCase();
    const deadline = controller && setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, { ...options, credentials: "include", headers: { "Content-Type": "application/json", ...(options.headers || {}) }, signal: controller?.signal });
      let data;
      try { data = await response.json(); }
      catch (error) { if (controller?.signal.aborted) throw error; throw new Error(response.ok ? "Chat returned an unreadable response. Please try again." : `Chat is unavailable (${response.status}). Please try again.`); }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Chat returned an unreadable response. Please try again.");
      if (!response.ok) { const error = new Error(typeof data.error === "string" ? data.error : `Request failed (${response.status}).`); error.status = response.status; if (response.status === 401 && /sign-in has ended/i.test(error.message)) state.sessionExpired = true; throw error; }
      return data;
    } catch (error) {
      if (controller?.signal.aborted) {
        const timeout = new Error(method === "GET" ? "The connection took too long. Please try again." : "The request took too long to confirm. Check for changes before trying again.");
        timeout.code = "REQUEST_TIMEOUT"; timeout.uncertain = method !== "GET"; throw timeout;
      }
      if (error instanceof TypeError) { const network = new Error("Couldn’t reach chat. Check your connection and try again."); network.uncertain = method !== "GET"; throw network; }
      if (method !== "GET" && !error.status) error.uncertain = true;
      throw error;
    } finally { if (deadline) clearTimeout(deadline); }
  }
  function allRooms() { return [...defaultRooms, ...state.rooms, ...state.parties, ...state.servers.flatMap(server => (server.channels || []).map(channel => ({ ...channel, serverId: server.id, serverName: server.name, emoji: channelGlyph(channel), topic: channel.topic || server.description || `A channel in ${server.name}.` }))), ...(state.social.conversations || []).map(conv => ({ id: conv.id, name: conv.name, emoji: conv.emoji || "✉", type: "conversation", conversationType: conv.type, topic: conv.type === "group" ? `A private group chat with ${conv.members?.length || 0} people.` : `A private conversation with ${conv.name}.` }))]; }
  function room(id) { return allRooms().find(x => x.id === id) || (isConversationChannel(id) ? { id, name: "Private chat", emoji: "✉", type: "conversation", topic: "A private conversation." } : { id, name: "Party", emoji: "✦", topic: "A private room for good people." }); }
  function isConversationChannel(id) { return typeof id === "string" && (/^(?:dm|group)-/.test(id) || (state.social.conversations || []).some(conv => conv.id === id)); }
  function conversation(id) { return (state.social.conversations || []).find(conv => conv.id === id) || null; }
  function activeConversation() { return conversation(state.active); }
  function dmListCoversChat() {
    return state.view === "dms" && state.social.signedIn && state.dmListOpen && window.matchMedia?.("(max-width: 1100px)").matches;
  }
  function viewingConversation(id) { return state.active === id && state.view === "dms" && !dmListCoversChat(); }
  function viewingChannel(id) { return state.active === id && (isConversationChannel(id) ? viewingConversation(id) : state.view === "chat"); }
  function conversationUnreadFor(conv) { return Math.max(Number(conv?.unread) || 0, Number(state.unread[conv?.id]) || 0); }
  function conversationUnreadTotal() { return (state.social.conversations || []).reduce((total, conv) => total + conversationUnreadFor(conv), 0); }
  function syncDMLayout() {
    const shell = $(".app-shell");
    const showInbox = state.view === "dms" && state.social.signedIn;
    shell.classList.toggle("dm-mode", showInbox);
    shell.classList.toggle("dm-list-open", showInbox && state.dmListOpen === true);
    $("#dmListButton").setAttribute("aria-expanded", String(!!dmListCoversChat()));
  }
  function showDMList(open) {
    state.dmListOpen = open;
    syncDMLayout(); renderConversations();
    if (!open && activeConversation()) markConversationRead(state.active);
    recordNavigation();
  }
  function rememberRoom() {
    if (activeConversation()) lastDirectRoom = state.active;
    else if (!isConversationChannel(state.active)) lastTextRoom = state.active;
  }
  function resumeConversation() {
    if (!state.profile || activeConversation() || dmListCoversChat()) return;
    const next = conversation(lastDirectRoom) || state.social.conversations[0];
    if (!next) return;
    rememberRoom(); saveDraft(); clearTyping();
    state.active = next.id; enterMessageRoom(next.id); restoreDraft(); save();
    loadChannel(next.id).then(() => { if (viewingConversation(next.id)) markConversationRead(next.id); });
  }
  function serverContextForChannel(id) {
    for (const server of state.servers || []) { const channel = (server.channels || []).find(item => item.id === id); if (channel) return { server, channel }; }
    return null;
  }
  function isServerOwner(server) {
    if (!server) return false;
    if (server.owned === true) return true;
    const profileId = state.profile?.id;
    if (profileId && server.ownerId === profileId) return true;
    return Boolean(server.ownerId && state.guest?.id) && server.ownerId === `guest-${state.guest.id}`;
  }
  function firstServerChannel(server) {
    const channels = server?.channels || [];
    return channels.find(channel => channel.type === "text" && channel.readOnly !== true) || channels.find(channel => channel.type === "text") || channels.find(channel => channel.type === "announcement") || channels[0] || null;
  }
  function serverChannelGroups(server) {
    const categories = Array.isArray(server?.categories) ? server.categories : [], channels = Array.isArray(server?.channels) ? server.channels : [];
    const groups = categories.map(category => ({ id: category.id, name: category.name, channels: channels.filter(channel => channel.categoryId === category.id) }));
    const known = new Set(categories.map(category => category.id));
    const uncategorized = channels.filter(channel => !channel.categoryId || !known.has(channel.categoryId));
    if (uncategorized.length || !categories.length) groups.push({ id: "", name: categories.length ? "Uncategorized" : "Channels", channels: uncategorized });
    return groups;
  }
  function serverTemplateChoices() { return Array.isArray(state.serverTemplates) && state.serverTemplates.length ? state.serverTemplates.filter(item => item && item.id) : defaultServerTemplates; }
  function discoveryCategories() { return Array.isArray(state.discoveryCategories) && state.discoveryCategories.length ? state.discoveryCategories : defaultDiscoveryCategories; }
  function discoveryLabel(id) { return discoveryCategoryLabels[id] || String(id || "Other").replace(/^./, letter => letter.toUpperCase()); }
  function replaceServer(server) {
    if (!server || typeof server.id !== "string") return;
    state.servers = state.servers.some(item => item.id === server.id) ? state.servers.map(item => item.id === server.id ? server : item) : [...state.servers, server];
  }
  function readOnlyNoticeText() {
    if (state.view === "dms" && !activeConversation()) return state.social.signedIn ? "Choose a conversation in the sidebar, or start a new one." : "Sign in to send private messages and keep them across devices.";
    const conv = activeConversation();
    if (conv) {
      if (!state.social.signedIn) return "Sign in to send private messages and keep them across devices.";
      if (conv.blocked) return conv.blockedByYou ? "You blocked this person. Unblock them in Direct messages to write again." : "Messages are paused while a block is active. You can still read the history.";
      return "";
    }
    return room(state.active).readOnly === true ? "📣 Announcements are read-only. Only the server owner can post here." : "";
  }
  function composerReadOnly() { return Boolean(readOnlyNoticeText()); }
  function canManageParty(item = room(state.active)) { return !!(state.cleanupSupport && state.profile && item.type === "party" && (item.owned === true || item.ownerId === state.profile.id)); }
  function setConnected(value, label) {
    state.connected = value; $("#connectionLabel").textContent = label || (value ? "Connected" : "Reconnecting…");
    $(".member-pill").classList.toggle("offline", !value);
    renderMyStatus();
    $("#connectionLabel").classList.toggle("offline", !value); updateComposer(); renderVoice();
    $("#connectionBanner").classList.toggle("hidden", value);
    $("#connectionBanner").classList.toggle("is-loading", state.loading);
    $("#connectionMessage").textContent = state.loading ? "Finding your conversations…" : state.storageAvailable === false ? "Chat is reconnecting. You can keep writing; your draft stays in this tab." : "Chat is reconnecting. You can keep writing; your draft stays on this device.";
    $("#retryConnection").classList.toggle("hidden", state.loading);
  }
  function sidebarFocus(node) {
    if (!node || typeof node.closest !== "function" || !node.closest("#spaceList, #partyList, #followingList, #serverList, #dmSidebar")) return null;
    const data = node.dataset || {};
    for (const key of ["channel", "serverInvite", "addChannel", "serverSettings", "editChannel", "moveChannel"]) if (data[key] !== undefined) return { key, value: data[key] };
    return null;
  }
  function roomIndicators(id, labels = "") {
    const badges = labels + draftBadge(id) + mentionBadge(id) + unreadBadge(id);
    return badges ? `<small class="space-indicators">${badges}</small>` : "";
  }
  function channelGlyph(channel) { return channel?.type === "voice" ? "◖" : channel?.type === "announcement" ? "📣" : channel?.private ? "🔒" : "#"; }
  function serverChannelRowMarkup(server, channel, isOwner) {
    const selected = state.active === channel.id, glyph = channelGlyph(channel);
    const labels = (channel.type === "announcement" ? '<span class="channel-tag">NEWS</span>' : "") +
      (channel.private ? '<span class="channel-tag private-tag">PRIVATE</span>' : "");
    const tools = isOwner ? `<div class="channel-tools"><button type="button" data-edit-channel="${esc(channel.id)}" aria-label="Edit ${esc(channel.name)}" title="Edit channel">✎</button><button type="button" data-move-channel="${esc(channel.id)}" data-move-dir="up" aria-label="Move ${esc(channel.name)} up" title="Move up">↑</button><button type="button" data-move-channel="${esc(channel.id)}" data-move-dir="down" aria-label="Move ${esc(channel.name)} down" title="Move down">↓</button></div>` : "";
    return `<div class="server-channel-row ${selected ? "selected-row" : ""} ${channel.private ? "is-private" : ""} ${channel.readOnly ? "is-readonly" : ""}" data-server-channel="${esc(channel.id)}" data-channel-category="${esc(channel.categoryId || "")}" data-server-id="${esc(server.id)}" draggable="${isOwner ? "true" : "false"}">${isOwner ? `<span class="channel-drag" aria-hidden="true" title="Drag to move">⋮⋮</span>` : ""}<button type="button" class="space-row server-channel ${selected ? "selected" : ""}" data-channel="${esc(channel.id)}"${selected ? ' aria-current="true"' : ""}><span class="channel-type-icon" aria-hidden="true">${glyph}</span><b title="${esc(channel.name)}">${esc(channel.name)}</b>${roomIndicators(channel.id, labels)}</button>${tools}</div>`;
  }
  function renderRoomList() {
    const rooms = allRooms();
    const previousFocus = sidebarFocus(document.activeElement);
    const row = item => `<button class="space-row ${state.active === item.id ? "selected" : ""}" data-scene="${artFor(item.id)}" data-channel="${esc(item.id)}"${state.view === "chat" && state.active === item.id ? ' aria-current="true"' : ""}><span style="--tile:${esc(item.color || "#6758ad")}">${artFor(item.id) ? symbol(item.id) : esc(item.emoji || "✦")}</span><b title="${esc(item.name)}">${esc(item.name)}</b>${roomIndicators(item.id)}</button>`;
    $("#spaceList").innerHTML = [...defaultRooms, ...state.rooms].map(row).join("");
    $("#partyList").innerHTML = state.parties.map(row).join("");
    $("#partySection").classList.toggle("hidden", !state.parties.length);
    const activeServer = state.servers.find(server => (server.channels || []).some(channel => channel.id === state.active));
    $("#railServers").innerHTML = state.servers.map(server => {
      const first = firstServerChannel(server);
      return `<button type="button" class="rail-server ${activeServer?.id === server.id ? "active" : ""}" data-channel="${esc(first?.id || "")}" data-tip="${esc(server.name)}" aria-label="${esc(server.name)}" style="--h:${hueFor(server.id || server.name)}">${esc(server.emoji || "✳")}</button>`;
    }).join("");
    const followed = rooms.filter(item => state.followingRooms.includes(item.id));
    $("#followingSection").classList.toggle("hidden", followed.length === 0);
    $("#followingList").innerHTML = followed.map(row).join("");
    $("#serverList").innerHTML = state.servers.map(server => {
      const isOwner = isServerOwner(server), canInvite = isOwner || server.membersCanInvite !== false, channelGroups = serverChannelGroups(server), groups = isOwner ? channelGroups : channelGroups.filter(group => group.channels.length), hasCategories = Array.isArray(server.categories) && server.categories.length > 0;
      const preview = server.welcome || server.description || "";
      const categoryMarkup = groups.map(group => `<div class="server-category" data-drop-category="${esc(group.id)}" data-drop-server="${esc(server.id)}">${hasCategories ? `<div class="server-category-label">${esc(group.name)}</div>` : ""}${group.channels.map(channel => serverChannelRowMarkup(server, channel, isOwner)).join("")}</div>`).join("");
      return `<section class="server-group" data-server-group="${esc(server.id)}"><div class="server-heading"><span class="server-heading-title"><i class="server-badge" style="--h:${hueFor(server.id || server.name)}">${esc(server.emoji || "✳")}</i><span><b>${esc(server.name)}</b>${preview ? `<small>${esc(preview)}</small>` : ""}</span></span><div class="server-heading-tools">${canInvite ? `<button type="button" data-server-invite="${esc(server.id)}" title="Invite to ${esc(server.name)}" aria-label="Invite to ${esc(server.name)}">↗</button>` : ""}${isOwner ? `<button type="button" data-add-channel="${esc(server.id)}" title="Add channel to ${esc(server.name)}" aria-label="Add channel to ${esc(server.name)}">＋</button><button type="button" data-server-settings="${esc(server.id)}" title="Settings for ${esc(server.name)}" aria-label="Server settings for ${esc(server.name)}">⚙</button>` : ""}</div></div>${categoryMarkup}</section>`;
    }).join("") || `<button type="button" class="server-start" data-create-server>${symbol("plus")}Create a server</button><button type="button" class="server-start" data-browse-servers>${symbol("discover")}Discover servers</button>`;
    if (previousFocus) {
      const replacement = ["#spaceList", "#partyList", "#followingList", "#serverList"]
        .flatMap(id => [...($(id)?.querySelectorAll?.("button") || [])])
        .find(button => button.dataset[previousFocus.key] === previousFocus.value);
      replacement?.focus({ preventScroll: true });
    }
    // Update the small badges in place. A live event must not replace the
    // card someone is using with a keyboard or a screen reader.
    for (const { id } of defaultRooms) {
      const badges = $(`#homeBadges-${id}`);
      const content = draftBadge(id) + mentionBadge(id) + unreadBadge(id);
      if (badges && badges.innerHTML !== content) badges.innerHTML = content;
    }
    renderVoiceRooms();
    const roomIds = new Set(rooms.filter(item => item.type !== "conversation").map(item => item.id));
    const unread = [...roomIds].reduce((total, id) => total + (state.unread[id] || 0), 0);
    const totalUnread = unread + conversationUnreadTotal();
    document.title = totalUnread ? `(${totalUnread > 99 ? "99+" : totalUnread}) TurboChat` : "TurboChat — find your people";
    for (const [buttonId, badgeId] of [["#roomsButton", "#roomDirectoryBadge"], ["#phoneRooms", "#phoneRoomBadge"]]) {
      const badge = $(badgeId);
      badge.textContent = unread > 99 ? "99+" : unread ? String(unread) : "";
      badge.classList.toggle("hidden", !unread);
      $(buttonId).setAttribute("aria-label", unread ? `Rooms, ${unread} unread ${unread === 1 ? "message" : "messages"}` : "Rooms");
    }
    refreshDirectory?.();
    renderDMNav();
  }
  function applySocial(data, { render = true, quiet = false } = {}) {
    const hadConversation = isConversationChannel(state.active), next = emptySocial();
    if (data && data.signedIn === true) {
      next.signedIn = true; next.friendCode = typeof data.friendCode === "string" ? data.friendCode : "";
      for (const key of ["friends", "incomingRequests", "outgoingRequests", "blocked", "conversations"]) next[key] = Array.isArray(data[key]) ? data[key] : [];
    }
    state.social = next; state.socialLoaded = true; state.socialError = "";
    // Receipt sharing can stop at any time. Retract live markers that a refreshed snapshot no longer allows.
    for (const conv of next.conversations) {
      const list = state.messages[conv.id]; if (!Array.isArray(list)) continue;
      const allowed = new Set(conv.readReceiptMembers || []);
      for (const item of list) if (Array.isArray(item.readBy)) {
        const filtered = item.readBy.filter(id => allowed.has(id));
        if (filtered.length !== item.readBy.length) item.readBy = filtered;
      }
    }
    const keep = new Set(next.conversations.map(conv => conv.id));
    let saved = false;
    for (const conv of next.conversations) if (Number(conv.unread) === 0 && state.unread[conv.id]) { delete state.unread[conv.id]; delete state.mentions[conv.id]; saved = true; }
    for (const key of Object.keys(state.unread)) if (isConversationChannel(key) && !keep.has(key)) { delete state.unread[key]; delete state.mentions[key]; saved = true; }
    if (saved) save();
    if (hadConversation && !keep.has(state.active)) {
      clearTyping(); saveDraft();
      const replacement = next.conversations[0];
      if (replacement) {
        state.active = replacement.id; enterMessageRoom(replacement.id); restoreDraft(); save();
        if (render && state.view === "dms") { loadChannel(replacement.id); markConversationRead(replacement.id); }
      } else {
        state.active = "global"; enterMessageRoom("global"); restoreDraft(); save();
      }
      if (render && state.view === "dms" && !quiet) toast("That conversation is no longer available.");
    }
    if (!render) return;
    if (state.view === "dms" && !activeConversation()) resumeConversation();
    renderRoomList(); renderConversations(); renderDMNav(); updateComposer();
    if (state.view === "dms") { renderHeader(); renderMessages(); }
  }
  async function refreshSocial({ silent = true } = {}) {
    const version = identityVersion, request = ++socialRequestId;
    try {
      const data = await api(`/api/social?guestId=${encodeURIComponent(state.guest.id)}`);
      if (version !== identityVersion || request !== socialRequestId) return false;
      applySocial(data);
      return true;
    } catch (error) {
      if (version === identityVersion && request === socialRequestId && !silent) { state.socialError = error.message; renderConversations(); }
      return false;
    }
  }
  function scheduleSocialRefresh() {
    clearTimeout(socialRefreshTimer);
    socialRefreshTimer = setTimeout(() => { if (state.profile) refreshSocial({ silent: true }); }, 140);
  }
  function renderDMNav() {
    const unread = conversationUnreadTotal();
    for (const [buttonId, badgeId] of [["#dmRailButton", "#dmRailBadge"], ["#dmPhone", "#dmPhoneBadge"]]) {
      const badge = $(badgeId), button = $(buttonId);
      if (!badge || !button) continue;
      badge.textContent = unread > 99 ? "99+" : unread ? String(unread) : "";
      badge.classList.toggle("hidden", !unread);
      button.setAttribute("aria-label", unread ? `Direct messages, ${unread} unread ${unread === 1 ? "message" : "messages"}` : "Direct messages");
    }
  }
  function clearConversationUnread(id) {
    const conv = conversation(id);
    if (conv) conv.unread = 0;
    if (state.unread[id] || state.mentions[id]) { delete state.unread[id]; delete state.mentions[id]; save(); }
  }
  function renderConversations() {
    const body = $("#dmSidebarBody");
    if (!body) return;
    const social = state.social || emptySocial();
    const active = document.activeElement, focusedId = active && typeof active.closest === "function" && active.closest("#dmSidebar") ? active.id : "";
    syncDMLayout();
    if (!social.signedIn) {
      body.innerHTML = "";
      return;
    }
    const conversations = social.conversations || [], requestsIn = social.incomingRequests || [], requestsOut = social.outgoingRequests || [], friends = social.friends || [], blocked = social.blocked || [];
    const conversationRows = conversations.map(conv => {
      const selected = state.view === "dms" && state.active === conv.id, other = conv.type === "dm" ? (conv.members || []).find(member => !member.you) : null, unread = conversationUnreadFor(conv);
      const preview = conv.lastMessage ? `${conv.lastMessage.owned ? "You: " : ""}${conv.lastMessage.text || ""}` : conv.type === "group" ? `${(conv.members || []).length} people · No messages yet` : "No messages yet";
      const presenceClass = other?.online ? "online" : other?.onlineHidden ? "hidden" : "offline";
      return `<button type="button" class="dm-conversation ${selected ? "selected" : ""}" data-conversation="${esc(conv.id)}"${selected ? ' aria-current="true"' : ""}>${avatarHtml({ name: conv.name, emoji: conv.emoji, avatarUrl: conv.avatarUrl }, { className: "dm-avatar avatar", size: "md", presence: conv.type === "dm" ? `<i class="dm-presence ${presenceClass}" aria-hidden="true"></i>` : "" })}<span class="dm-conversation-copy"><b>${esc(conv.name)}${conv.type === "group" ? ` <small>${(conv.members || []).length}</small>` : ""}</b><small>${esc(preview)}</small></span>${draftBadge(conv.id)}${unread ? `<em class="unread-badge" aria-label="${unread} unread ${unread === 1 ? "message" : "messages"}">${unread > 99 ? "99+" : unread}</em>` : ""}</button>`;
    }).join("");
    const incomingRows = requestsIn.map(request => `<div class="dm-request">${avatarHtml(request.from, { className: "avatar", profileId: request.from.id })}<span class="dm-request-copy"><b>${esc(request.from.name)}</b><small>Wants to be friends</small></span><div class="dm-request-actions"><button type="button" class="dm-action primary" data-accept-request="${esc(request.id)}">Accept</button><button type="button" class="dm-action" data-decline-request="${esc(request.id)}">Decline</button></div></div>`).join("");
    const outgoingRows = requestsOut.map(request => `<div class="dm-request">${avatarHtml(request.to, { className: "avatar", profileId: request.to.id })}<span class="dm-request-copy"><b>${esc(request.to.name)}</b><small>Request sent</small></span><div class="dm-request-actions"><button type="button" class="dm-action" data-cancel-request="${esc(request.id)}">Cancel</button></div></div>`).join("");
    const friendRows = friends.map(friend => {
      const status = friend.onlineHidden ? "Status hidden" : friend.online ? (friend.status === "idle" ? "Idle" : friend.status === "dnd" ? "Do not disturb" : "Online") : "Offline";
      const shared = (friend.mutualServers || []).map(server => server.name).filter(Boolean);
      const mutualText = friend.mutualServersHidden ? "Shared servers are private" : shared.length ? `Shared servers: ${esc(shared.slice(0, 3).join(", "))}${shared.length > 3 ? ` +${shared.length - 3}` : ""}` : "No shared servers yet";
      const presenceClass = friend.online ? "online" : friend.onlineHidden ? "hidden" : "offline";
      return `<div class="dm-friend">${avatarHtml(friend, { className: "avatar", profileId: friend.id, presence: `<i class="dm-presence ${presenceClass}" aria-hidden="true"></i>` })}<span class="dm-friend-copy"><b>${esc(friend.name)}</b><small>${esc(status)}${friend.about ? ` · ${esc(friend.about)}` : ""}</small><small class="dm-mutual">${mutualText}</small><span class="dm-friend-actions"><button type="button" class="dm-action primary" data-dm-friend="${esc(friend.id)}">Message</button><button type="button" class="dm-action" data-remove-friend="${esc(friend.id)}">Remove</button><button type="button" class="dm-action danger" data-block-user="${esc(friend.id)}">Block</button></span></span></div>`;
    }).join("");
    const blockedRows = blocked.map(person => `<div class="dm-request">${avatarHtml(person, { className: "avatar", profileId: person.id })}<span class="dm-request-copy"><b>${esc(person.name)}</b><small>Blocked</small></span><div class="dm-request-actions"><button type="button" class="dm-action" data-unblock-user="${esc(person.id)}">Unblock</button></div></div>`).join("");
    const nextAction = friends.length
      ? `<button type="button" id="dmNewGroup" class="secondary-action dm-new-group" data-new-group>${symbol("plus")}New group</button>`
      : `<button type="button" class="secondary-action dm-new-group" data-find-people>${symbol("people")}Find people</button>`;
    const emptyInbox = !conversations.length && !friends.length && !requestsIn.length && !requestsOut.length;
    body.innerHTML = `
      ${emptyInbox ? `<div class="dm-intro"><span class="art-frame" data-scene="community" aria-hidden="true"><span class="scene-art"></span></span>
        <h2>Start a conversation</h2><p>Choose someone in People or share your friend code to get started.</p></div>` : ""}
      <div class="dm-toolbar">${nextAction}<button type="button" class="dm-refresh" data-refresh-social aria-label="Refresh conversations" title="Refresh"><svg class="tc-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 8V3m0 5h-5M20 8A9 9 0 1 0 21 14"/></svg></button></div>
      ${conversations.length ? `<section class="dm-section"><div class="section-title"><span>CONVERSATIONS</span><b>${conversations.length}</b></div><div class="dm-list">${conversationRows}</div></section>` : ""}
      ${requestsIn.length ? `<section class="dm-section"><div class="section-title"><span>FRIEND REQUESTS</span><b>${requestsIn.length}</b></div><div class="dm-list">${incomingRows}</div></section>` : ""}
      ${requestsOut.length ? `<section class="dm-section"><div class="section-title"><span>SENT REQUESTS</span><b>${requestsOut.length}</b></div><div class="dm-list">${outgoingRows}</div></section>` : ""}
      <section class="dm-section dm-code-card"><div class="section-title"><span>ADD A FRIEND</span></div><form id="addFriendForm" class="dm-add-friend"><label for="addFriendQuery">Email or friend code</label><div class="dm-add-row"><input id="addFriendQuery" type="text" maxlength="120" autocomplete="off" spellcheck="false" placeholder="TC-XXXXXXXX"><button type="submit" class="primary-action">Send</button></div><p id="addFriendStatus" class="dm-status" role="status"></p></form><div class="dm-code-row"><span>Your friend code</span><code id="dmFriendCode">${esc(social.friendCode || "—")}</code><button type="button" class="dm-action" data-copy-friend-code>Copy</button></div></section>
      ${friends.length ? `<section class="dm-section"><div class="section-title"><span>FRIENDS</span><b>${friends.length}</b></div><div class="dm-list">${friendRows}</div></section>` : ""}
      ${blocked.length ? `<section class="dm-section"><div class="section-title"><span>BLOCKED</span><b>${blocked.length}</b></div><div class="dm-list">${blockedRows}</div></section>` : ""}
      ${state.socialError ? `<p class="dm-status dm-error" role="alert">${esc(state.socialError)}</p>` : ""}`;
    const form = $("#addFriendForm");
    if (form && form.isConnected) {
      const input = form.querySelector?.("#addFriendQuery") || $("#addFriendQuery");
      if (input) { input.value = addFriendDraft; input.oninput = event => { addFriendDraft = event.target.value; }; }
      form.onsubmit = submitAddFriend;
    }
    if (focusedId) $(`#${focusedId}`)?.focus?.({ preventScroll: true });
  }
  async function submitAddFriend(event) {
    event?.preventDefault?.();
    const input = $("#addFriendQuery"), status = $("#addFriendStatus"), query = String(input?.value || addFriendDraft || "").trim();
    if (!query) { if (status) status.textContent = "Enter an email or friend code."; return; }
    if (socialActionBusy) return;
    socialActionBusy = true; if (status) status.textContent = "Sending…";
    let result = null;
    try {
      result = await api("/api/friends/request", { method: "POST", body: JSON.stringify({ query }) });
      addFriendDraft = ""; if (input) input.value = "";
      if (result.social) applySocial(result.social);
    } catch (error) { if (status) status.textContent = error.message; toast(error.message); }
    finally { socialActionBusy = false; }
    if (result) toast(result.accepted ? "You are now friends." : "Friend request sent.");
  }
  async function socialAction(path, body, successMessage = "") {
    if (socialActionBusy) return null;
    socialActionBusy = true;
    try {
      const result = await api(path, { method: "POST", body: JSON.stringify(body || {}) });
      if (result.social) applySocial(result.social);
      if (successMessage) toast(successMessage);
      return result;
    } catch (error) { toast(error.message); return null; }
    finally { socialActionBusy = false; }
  }
  async function startDirectMessage(friendId) {
    const result = await socialAction("/api/conversations/dm", { userId: friendId });
    if (!result?.conversation?.id) return;
    state.dmListOpen = false; syncDMLayout();
    await selectChannel(result.conversation.id);
  }
  function respondFriendRequest(kind, requestId) {
    if (!["accept", "decline", "cancel"].includes(kind) || !requestId) return;
    return socialAction(`/api/friends/${kind}`, { requestId }, kind === "accept" ? "Friend request accepted." : kind === "decline" ? "Friend request declined." : "Friend request cancelled.");
  }
  function removeFriendAction(friendId) {
    const friend = (state.social.friends || []).find(item => item.id === friendId);
    return socialAction("/api/friends/remove", { friendId }, friend ? `Removed ${friend.name} from friends.` : "Friend removed.");
  }
  function blockUserAction(userId) {
    const person = [...(state.social.friends || []), ...(state.social.blocked || [])].find(item => item.id === userId);
    return socialAction("/api/friends/block", { userId }, person ? `Blocked ${person.name}. Direct messages are paused.` : "Account blocked.");
  }
  function unblockUserAction(userId) {
    const person = (state.social.blocked || []).find(item => item.id === userId);
    return socialAction("/api/friends/unblock", { userId }, person ? `Unblocked ${person.name}.` : "Account unblocked.");
  }
  async function copyFriendCode() {
    const code = state.social.friendCode || "";
    if (!code) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(code);
      toast("Friend code copied.");
    } catch { toast(`Your friend code is ${code}.`); }
  }
  async function markConversationRead(conversationId, messageId = "") {
    if (!state.profile) return;
    if (!conversation(conversationId) || !viewingConversation(conversationId)) return;
    const list = state.messages[conversationId] || [], latest = messageId || list[list.length - 1]?.id || "";
    const key = `${conversationId}:${latest}`, now = Date.now();
    if (now - (conversationReadAt.get(key) || 0) < 1500) return;
    conversationReadAt.set(key, now);
    if (conversationReadAt.size > 500) for (const [itemKey, at] of conversationReadAt) if (now - at > 60000) conversationReadAt.delete(itemKey);
    const version = identityVersion;
    try {
      const result = await api("/api/conversations/read", { method: "POST", body: JSON.stringify({ conversationId, ...(latest ? { messageId: latest } : {}) }) });
      if (version !== identityVersion) return;
      // A late acknowledgement must not mark a newer, unseen message read.
      if (!viewingConversation(conversationId) || (state.messages[conversationId]?.at(-1)?.id || "") !== latest) return;
      if (result.social) applySocial(result.social);
      clearConversationUnread(conversationId); renderConversations(); renderDMNav();
    } catch { /* Keep the badge; opening the conversation or the next message tries again. */ }
  }
  function updateConversationFromMessage(channel, message, ownMessage) {
    const conv = conversation(channel);
    if (!conv || !message) return;
    const current = (state.messages[channel] || []).find(item => item.id === message.id) || message;
    conv.lastMessage = { id: current.id, text: String(current.text || "").slice(0, 140), user: ownMessage ? name() : (current.user || "Someone"), createdAt: current.createdAt || new Date().toISOString(), owned: ownMessage === true };
    state.social.conversations = [conv, ...state.social.conversations.filter(item => item.id !== channel)];
    renderConversations(); renderDMNav();
  }
  function groupCreateModal() {
    if (!state.profile) return authModal("login");
    const friends = state.social.friends || [];
    modal("Start a group chat.", "Choose friends for a private room. Only the people you pick can read it.", `<form id="groupCreateForm"><label for="groupName">Group name<input id="groupName" required minlength="2" maxlength="40" autocomplete="off" placeholder="Weekend plans"></label><fieldset class="template-fieldset"><legend>Add friends</legend><div class="member-picker">${friends.length ? friends.map(friend => `<label class="member-choice"><input type="checkbox" value="${esc(friend.id)}" data-group-member>${avatarHtml(friend, { size: "xs" })}<span>${esc(friend.name)}</span></label>`).join("") : '<p class="field-hint">Add friends first, then start a group.</p>'}</div></fieldset><p id="groupCreateError" class="auth-error" role="alert"></p><button class="submit-button"${friends.length ? "" : " disabled"}>Create group</button></form>`, "#groupName");
    const generation = modalGeneration, version = identityVersion, form = $("#groupCreateForm");
    if (!form) return;
    form.onsubmit = async event => {
      event.preventDefault();
      if (accountBusy || version !== identityVersion || generation !== modalGeneration) return;
      const name = String($("#groupName")?.value || "").trim(), errorNode = $("#groupCreateError"), button = form.querySelector(".submit-button");
      const memberIds = [...(form.querySelectorAll ? form.querySelectorAll("[data-group-member]:checked") : [])].map(input => input.value);
      if (name.length < 2) { if (errorNode) errorNode.textContent = "Give the group a name with at least 2 characters."; return; }
      if (!memberIds.length) { if (errorNode) errorNode.textContent = "Choose at least one friend for the group."; return; }
      setAccountBusy(true); if (errorNode) errorNode.textContent = ""; if (button) button.textContent = "Creating…";
      let result = null;
      try {
        result = await api("/api/conversations/group", { method: "POST", body: JSON.stringify({ name, memberIds }) });
        if (version !== identityVersion) return;
        if (result.social) applySocial(result.social);
      } catch (error) { if (form.isConnected) { if (errorNode) errorNode.textContent = error.message; if (button) button.textContent = "Create group"; } }
      finally { setAccountBusy(false); }
      if (result?.conversation?.id) {
        if (generation === modalGeneration) closeModal();
        state.dmListOpen = false; syncDMLayout();
        await selectChannel(result.conversation.id);
        toast("Group chat created.");
      }
    };
  }
  async function submitConversationUpdate(body, successMessage, { close = true, after } = {}) {
    if (accountBusy) return null;
    setAccountBusy(true); const status = $("#conversationSettingsStatus"); if (status?.isConnected) status.textContent = "Saving…";
    let result = null;
    try {
      result = await api("/api/conversations/update", { method: "POST", body: JSON.stringify(body) });
      if (result.social) applySocial(result.social);
    } catch (error) { if (status?.isConnected) status.textContent = error.message; toast(error.message); }
    finally { setAccountBusy(false); }
    if (result) { if (close) closeModal(); if (after) after(result); if (successMessage) toast(successMessage); }
    return result;
  }
  function conversationSettingsModal(id = state.active) {
    const conv = conversation(id);
    if (!conv) return;
    if (!state.social.signedIn) return authModal("login");
    const isGroup = conv.type === "group", owned = conv.owned === true, other = !isGroup ? (conv.members || []).find(member => !member.you) : null;
    const memberStatus = member => member.onlineHidden ? "Status hidden" : member.online ? (member.status === "idle" ? "Idle" : member.status === "dnd" ? "Do not disturb" : "Online") : "Offline";
    const memberRows = (conv.members || []).map(member => `<div class="settings-channel-row">${avatarHtml(member, { className: "avatar", profileId: member.id, presence: `<i class="dm-presence ${member.online ? "online" : member.onlineHidden ? "hidden" : "offline"}" aria-hidden="true"></i>` })}<span class="dm-member-copy"><b>${esc(member.name)}${member.you ? " (you)" : ""}</b><small>${esc(memberStatus(member))}</small></span>${isGroup && owned && !member.you ? `<button type="button" data-kick-member="${esc(member.id)}">Remove</button>` : ""}</div>`).join("");
    const addCandidates = isGroup && owned ? (state.social.friends || []).filter(friend => !(conv.members || []).some(member => member.id === friend.id)) : [];
    const body = `<div class="server-settings conversation-settings">
      ${isGroup ? `<div class="settings-card"><h3>Group details</h3>${owned ? `<label for="conversationNameInput">Group name<input id="conversationNameInput" maxlength="40" value="${esc(conv.name)}"></label><button type="button" id="saveConversationName" class="secondary-action">Save name</button>` : `<p class="field-hint">Only the group owner can change the name or members.</p>`}</div>` : ""}
      <div class="settings-card"><h3>Read receipts</h3><label class="check-line"><input type="checkbox" id="conversationReceipts"${conv.readReceipts ? " checked" : ""}><span>Share when I have read messages. People here can see “Read by” on their messages. This is off by default.</span></label></div>
      <div class="settings-card"><h3>People (${(conv.members || []).length})</h3><div class="settings-channel-list">${memberRows}</div>${addCandidates.length ? `<label for="conversationAddMember">Add a friend to the group<select id="conversationAddMember">${addCandidates.map(friend => `<option value="${esc(friend.id)}">${esc(friend.emoji || "✦")} ${esc(friend.name)}</option>`).join("")}</select></label><button type="button" id="addConversationMember" class="secondary-action">Add member</button>` : isGroup && owned ? '<p class="field-hint">Every friend is already in this group. Add more friends from Direct messages first.</p>' : ""}</div>
      <div class="settings-card"><h3>Blocking</h3>${other ? (conv.blockedByYou ? `<button type="button" id="conversationUnblock" class="secondary-action">Unblock ${esc(conv.name)}</button>` : `<button type="button" id="conversationBlock" class="danger-outline">Block ${esc(conv.name)}</button>`) : '<p class="field-hint">Block people from your Friends list. Group membership is separate from blocking.</p>'}</div>
      <div class="settings-card danger-zone"><h3>${isGroup ? (owned ? "Delete group" : "Leave group") : "Private conversation"}</h3><p class="field-hint">${isGroup ? (owned ? "Deleting removes the group and its message history for everyone." : "Leaving removes this group from your conversations.") : "Remove a friend in Direct messages to take them off your Friends list. Block them to pause messages. Chat history stays."}</p>${isGroup ? (owned ? '<button type="button" id="conversationDelete" class="danger-outline">Delete group</button>' : '<button type="button" id="conversationLeave" class="danger-outline">Leave group</button>') : ""}</div>
      <p id="conversationSettingsStatus" class="settings-status" role="status"></p>
    </div>`;
    modal(isGroup ? "Group settings" : "Conversation settings", isGroup ? "Manage this private group chat." : "Choose how this direct message works.", body);
    if ($("#conversationReceipts")?.addEventListener) $("#conversationReceipts").onchange = event => submitConversationUpdate({ conversationId: id, readReceipts: event.target.checked === true }, event.target.checked ? "Read receipts are on." : "Read receipts are off.");
    if ($("#saveConversationName")) $("#saveConversationName").onclick = () => { const name = String($("#conversationNameInput")?.value || "").trim(); if (name.length < 2) { const status = $("#conversationSettingsStatus"); if (status) status.textContent = "Give the group a name with at least 2 characters."; return; } submitConversationUpdate({ conversationId: id, name }, "Group name saved."); };
    if ($("#addConversationMember")) $("#addConversationMember").onclick = () => { const memberId = $("#conversationAddMember")?.value || ""; if (!memberId) return; submitConversationUpdate({ conversationId: id, addMemberIds: [memberId] }, "Friend added to the group."); };
    for (const button of $$(".modal [data-kick-member]")) button.onclick = () => submitConversationUpdate({ conversationId: id, removeMemberIds: [button.dataset.kickMember] }, "Member removed from the group.");
    if ($("#conversationBlock")) $("#conversationBlock").onclick = async () => { if (!other) return; const result = await socialAction("/api/friends/block", { userId: other.id }, `Blocked ${other.name}. Direct messages are paused.`); if (result) closeModal(); };
    if ($("#conversationUnblock")) $("#conversationUnblock").onclick = async () => { if (!other) return; const result = await socialAction("/api/friends/unblock", { userId: other.id }, `Unblocked ${other.name}.`); if (result) closeModal(); };
    if ($("#conversationLeave")) $("#conversationLeave").onclick = async () => { if (accountBusy) return; setAccountBusy(true); let result = null; try { result = await api("/api/conversations/leave", { method: "POST", body: JSON.stringify({ conversationId: id }) }); if (result.social) applySocial(result.social); } catch (error) { toast(error.message); } finally { setAccountBusy(false); } if (result) { closeModal(); toast("You left the group."); } };
    if ($("#conversationDelete")) $("#conversationDelete").onclick = async () => { if (accountBusy) return; setAccountBusy(true); let result = null; try { result = await api("/api/conversations/delete", { method: "POST", body: JSON.stringify({ conversationId: id }) }); if (result.social) applySocial(result.social); } catch (error) { toast(error.message); } finally { setAccountBusy(false); } if (result) { closeModal(); toast("Group chat deleted."); } };
  }
  function setMemberPanel(open, remember = true) {
    state.memberPanelOpen = open;
    $("#chatView").classList.toggle("members-collapsed", !open);
    const button = $("#desktopMembers");
    const label = open ? "Hide members" : "Show members";
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", label);
    button.title = label;
    if (remember) save();
  }
  function renderMembers(filter = $("#memberSearch").value.toLowerCase()) {
    const online = state.members || [], query = String(filter ?? "").trim().toLowerCase();
    const members = online.filter(item => String(item.name || "").toLowerCase().includes(query));
    $("#liveCount").textContent = online.length;
    $(".member-pill").setAttribute("aria-label", `${online.length} ${online.length === 1 ? "person" : "people"} online. Open People`);
    $("#onlineCount").textContent = online.length;
    $("#activeMemberCount").textContent = members.length;
    $("#peopleOnline").textContent = online.length;
    $("#registeredCount").textContent = state.registered.toLocaleString();
    const row = item => `<div class="member-row">${avatarHtml(item, { className: "avatar", profileId: item.registered ? item.id : "" })}<span><b style="--name-hue:${hueFor(item.name)}">${esc(item.name)}${item.you === true ? " <small>(you)</small>" : ""}</b><small>${esc(item.about || (item.registered ? "Registered member" : "Guest"))}</small></span><i class="${esc(item.status || "online")}" title="${esc(item.status || "online")}"></i></div>`;
    // A search with no hits is not an empty room. The People page always shows everyone online.
    const emptyMembers = online.length ? `No one online matches “${esc(query)}”. Try another name.` : state.connected ? "You're here first. Say hello." : "Connecting to the chat…";
    const memberHint = online.length ? "Try a shorter name or clear the search." : state.connected ? "Open a room and start the conversation." : "This only takes a moment.";
    $("#memberList").innerHTML = members.length ? members.map(row).join("") : `<div class="empty-state"><span class="empty-orb" aria-hidden="true">✦</span><b>${emptyMembers}</b><small>${memberHint}</small></div>`;
    renderPeople();
  }
  function renderPeople() {
    const filter = $("#peopleFilter").value.trim().toLowerCase(), list = $("#peopleList");
    const visible = (state.members || []).filter(item => item.name?.toLowerCase().includes(filter));
    const focusedId = document.activeElement?.closest?.("#peopleList [data-profile-id]")?.dataset.profileId;
    const emptyPeople = filter ? "No matching people online." : state.connected ? "No one is online right now. Invite a friend." : "Connecting to the chat…";
    const peopleHint = filter ? "Try a different name." : state.connected ? "Share an invite link. Friends can join as guests." : "This only takes a moment.";
    list.innerHTML = visible.length ? visible.map(item => {
      const profile = item.registered && item.id;
      const label = item.you ? "You" : item.registered ? "Member" : "Guest";
      const tag = profile ? "button" : "div";
      const attrs = profile ? ` type="button" data-profile-id="${esc(item.id)}" aria-label="Open ${esc(item.name)}'s profile"` : "";
      return `<${tag} class="person-card"${attrs}>
        ${avatarHtml(item, { className: "avatar" })}
        <span><b>${esc(item.name)}</b><small>${label}</small></span>
        ${profile ? symbol("arrow") : ""}
      </${tag}>`;
    }).join("") : `<div class="empty-state empty-state-wide"><span class="empty-orb" aria-hidden="true">✦</span><b>${emptyPeople}</b><small>${peopleHint}</small></div>`;
    if (focusedId) [...list.querySelectorAll("[data-profile-id]")].find(node => node.dataset.profileId === focusedId)?.focus({ preventScroll: true });
  }
  function renderMessageActions(item) {
    if (item.pending) return '<span class="message-delivery">Sending…</span>';
    if (item.failed) {
      const retry = `<button type="button" class="retry-message" data-retry-message="${esc(item.id)}">Try again</button>`;
      const sendPlain = replySnapshot(item.replyTo) ? `<button type="button" class="retry-message" data-retry-plain="${esc(item.id)}">Send without reply</button>` : "";
      return `<span class="message-delivery failed">${item.uncertain ? "Delivery unconfirmed" : "Not sent"}</span>${retry}${sendPlain}`;
    }
    const who = state.profile ? `user-${state.profile.id}` : `guest-${state.guest.id}`;
    const busy = reactionRequests.has(reactionRequestKey(state.active, item.id));
    const reactions = Object.entries(item.reactions || {}).filter(([, list]) => Array.isArray(list) && list.length).map(([emoji, list]) => {
      const mine = list.some(person => person?.you === true || person?.id === who), label = emojiChoices.find(choice => choice[0] === emoji)?.[1] || emoji;
      const people = list.slice(0, 8).map(person => person?.you === true || person?.id === who ? "You" : person?.name || "Someone").join(", ");
      return `<button type="button" class="reaction ${mine ? "is-mine" : ""}" data-react="${esc(item.id)}" data-emoji="${esc(emoji)}" data-action-key="reaction:${esc(emoji)}" aria-pressed="${mine}" aria-label="${esc(label)}: ${list.length} ${list.length === 1 ? "reaction" : "reactions"}. ${mine ? "Remove your reaction" : "Add your reaction"}" title="${esc(people)}${list.length > 8 ? ` and ${list.length - 8} more` : ""}" ${busy ? 'aria-disabled="true"' : ""}>${esc(emoji)} <span>${list.length}</span></button>`;
    }).join("");
    const picker = `<button type="button" class="message-tool" data-reaction-picker="${esc(item.id)}" data-action-key="react" aria-label="Choose a reaction" aria-haspopup="dialog" ${busy ? 'aria-disabled="true"' : ""} title="React">${symbol("smile")}<span>React</span></button>`;
    const reply = state.replySupport ? `<button type="button" class="message-tool" data-reply="${esc(item.id)}" data-action-key="reply" title="Reply" aria-label="Reply">${symbol("reply")}<span>Reply</span></button>` : "";
    const copy = `<button type="button" class="message-tool" data-copy-message="${esc(item.id)}" data-action-key="copy" aria-label="Copy message text" title="Copy">${symbol("copy")}<span>Copy</span></button>`;
    const owned = state.editSupport && item.owned === true;
    const edit = owned ? `<button type="button" class="message-tool" data-edit-message="${esc(item.id)}" data-action-key="edit" aria-label="Edit your message" title="Edit">${symbol("edit")}<span>Edit</span></button>` : "";
    const remove = owned ? `<button type="button" class="message-tool danger-tool" data-delete-message="${esc(item.id)}" data-action-key="delete" aria-label="Delete your message" title="Delete">${symbol("trash")}<span>Delete</span></button>` : "";
    const report = state.profile && !item.owned && !item.optimistic
      ? `<button type="button" class="message-tool" data-report="message" data-target-id="${esc(item.id)}" data-action-key="report" aria-label="Report message" title="Report">${symbol("report")}<span>Report</span></button>` : "";
    return reactions + `<span class="message-toolbar" role="group" aria-label="Message actions">${picker}${reply}${copy}${edit}${remove}${report}</span>`;
  }
  function renderMessage(item, actions = renderMessageActions(item)) {
    const stamp = new Date(item.createdAt ?? NaN), reply = replySnapshot(item.replyTo);
    const time = Number.isFinite(stamp.getTime()) ? `<time datetime="${stamp.toISOString()}" title="${esc(stamp.toLocaleString())}">${esc(messageTime.format(stamp))}</time>` : "";
    const editedStamp = new Date(item.editedAt ?? NaN);
    const edited = item.editedAt ? `<span class="message-edited"${Number.isFinite(editedStamp.getTime()) ? ` title="${esc(`Edited ${editedStamp.toLocaleString()}`)}"` : ""}>(edited)</span>` : "";
    const quote = reply ? `<button type="button" class="message-quote" data-jump-reply="${esc(reply.id)}" aria-label="Go to original message from ${esc(reply.user)}">${symbol("reply")}<b>${esc(reply.user)}</b><span class="quote-text">${esc(reply.text)}</span></button>` : "";
    const ownMessage = item.owned === true || item.optimistic === true, mentioned = !ownMessage && mentionsName(item.text), activeConv = activeConversation();
    let receipts = "";
    if (ownMessage && activeConv && Array.isArray(item.readBy) && item.readBy.length) {
      const readers = item.readBy.map(id => activeConv.members?.find(member => member.id === id)?.name || "Someone");
      const label = readers.length > 3 ? `${readers.slice(0, 2).join(", ")} and ${readers.length - 2} more` : readers.join(", ");
      receipts = `<div class="message-receipts" title="Read by ${esc(readers.join(", "))}">✓ Read by ${esc(label)}</div>`;
    }
    return `<article class="message${item.failed ? " message-failed" : ""}${mentioned ? " is-mention" : ""}${ownMessage ? " is-own" : ""}" data-message-id="${esc(item.id)}">${avatarHtml({ name: item.user, emoji: item.emoji, avatarUrl: item.avatarUrl }, { className: "avatar", profileId: item.profileId || "" })}<div class="message-body"><div class="message-meta"><b style="--name-hue:${hueFor(item.user || "Guest")}">${esc(item.user || "Guest")}</b>${item.registered ? "<i>member</i>" : ""}${time}${edited}${mentioned ? '<span class="mention-flag">Mentions you</span>' : ""}</div>${quote}<p>${formatMessageText(item.text, ownMessage ? "" : name())}</p><div class="message-actions">${actions}</div>${receipts}</div></article>`;
  }
  function replaceMessageActions(node, html) {
    const actions = node.querySelector(".message-actions");
    const actionKey = button => button && actions.contains(button) ? button.dataset.actionKey : "";
    const focused = actionKey(document.activeElement), opener = actionKey(modalOpener);
    actions.innerHTML = html;
    if (!focused && !opener) return;
    const buttons = [...actions.querySelectorAll("[data-action-key]")];
    const findButton = key => buttons.find(button => button.dataset.actionKey === key)
      || buttons.find(button => button.dataset.actionKey === "react");
    if (opener) modalOpener = findButton(opener);
    if (focused) (findButton(focused) || $("#messages")).focus({ preventScroll: true });
  }
  // Keep existing rows mounted so a delivery event cannot interrupt reading or tapping an older message.
  function syncMessageList(list, rows) {
    if (messageListRoom !== state.active || messageListIdentity !== identityVersion) {
      list.replaceChildren(); messageRows.clear();
      messageListRoom = state.active; messageListIdentity = identityVersion;
    }
    const keep = new Set(rows.map(row => row.key));
    for (const [key, row] of messageRows) {
      if (keep.has(key)) continue;
      row.node.remove(); messageRows.delete(key);
    }
    let cursor = list.firstElementChild;
    for (const row of rows) {
      const previous = messageRows.get(row.key);
      let node = previous?.node;
      if (!node || previous.html !== row.html) {
        const template = document.createElement("template");
        template.innerHTML = row.html;
        const replacement = template.content.firstElementChild;
        if (node && node === cursor) cursor = replacement;
        node?.replaceWith(replacement);
        node = replacement;
        if (row.actions !== undefined) node.querySelector(".message-actions").innerHTML = row.actions;
      } else if (previous.actions !== row.actions) {
        replaceMessageActions(node, row.actions);
      }
      if (node !== cursor) list.insertBefore(node, cursor);
      cursor = node.nextElementSibling;
      messageRows.set(row.key, { ...row, node });
    }
  }
  function renderMessages({ scrollToBottom = false } = {}) {
    const current = room(state.active), rawItems = state.messages[state.active] || [], items = visibleMessages(state.active, rawItems), activeConv = activeConversation();
    const channelContext = serverContextForChannel(state.active), activeServer = channelContext?.server || null;
    $("#manageParty").classList.toggle("hidden", !canManageParty(current));
    $("#partyInvite").classList.toggle("hidden", !state.parties.some(item => item.id === state.active) || !createdPartyInvites.has(state.active));
    $("#serverSettingsButton").classList.toggle("hidden", !activeServer || !isServerOwner(activeServer));
    $("#conversationSettingsButton").classList.toggle("hidden", !activeConv || !state.social.signedIn);
    $("#chatView").classList.toggle("dm-thread", !!activeConv || state.view === "dms");
    $("#chatView").classList.toggle("dm-empty", state.view === "dms" && !activeConv);
    const readOnlyChannel = composerReadOnly(), readOnlyNotice = readOnlyNoticeText();
    $("#readOnlyNotice").textContent = readOnlyNotice;
    $("#readOnlyNotice").classList.toggle("hidden", !readOnlyNotice);
    $("#messageForm").classList.toggle("read-only", readOnlyChannel);
    const feed = $("#messages"), list = $("#messageList");
    if (messageFollow.room !== state.active) enterMessageRoom(state.active);
    const anchor = !scrollToBottom && !messageFollow.pinned ? captureReadingAnchor() : null;
    messageFollow.adjusting = true;
    const finish = () => {
      if (scrollToBottom || messageFollow.pinned) scrollToLatest(scrollToBottom);
      else { restoreReadingAnchor(anchor); messageFollow.anchor = anchor; messageFollow.adjusting = false; updateJumpLatest(); }
    };
    const otherMember = activeConv?.type === "dm" ? (activeConv.members || []).find(member => !member.you) : null;
    const conversationSubtitle = activeConv ? (activeConv.type === "group" ? `Private group · ${(activeConv.members || []).length} members` : (otherMember?.online ? "Online now" : "Offline")) : "";
    const isDMHome = state.view === "dms" && !activeConv;
    const channelInfo = isDMHome ? ["Direct messages", "Private conversations with your friends.", "✉", state.social.signedIn ? "Choose a conversation in the sidebar, or start a new one." : "Sign in to send private messages and keep them across devices."] : activeConv ? [activeConv.name, conversationSubtitle, activeConv.emoji || "✉", activeConv.type === "group" ? "Private group chat" : `Direct messages with ${activeConv.name}`] : info[state.active] || [current.name, current.topic || "Come in and say hello.", current.emoji || "✦", current.topic || "A friendly space for good conversation."];
    renderHeader();
    const publicIntro = state.view === "chat" && !items.length && roomNotes[artFor(state.active)]?.[3];
    $("#topicText").textContent = publicIntro || channelInfo[3];
    const isFollowing = state.followingRooms.includes(state.active);
    $("#followButton").classList.toggle("hidden", !!activeConv || state.view === "dms");
    $("#followButton").textContent = isFollowing ? "✓ Following" : "✧ Follow";
    $("#followButton").classList.toggle("following", isFollowing);
    $("#followButton").setAttribute("aria-pressed", String(isFollowing));
    $("#musicPanel").classList.toggle("hidden", state.active !== "music" || state.view === "dms");
    renderWorldHistory();
    if (state.view === "dms" && !activeConv) {
      const signedIn = state.social.signedIn, hasFriends = signedIn && state.social.friends?.length;
      const introduction = !signedIn
        ? `<h2>Message your friends</h2><p>Sign in to start a direct message or a private group chat on any device.</p>
          <div class="empty-actions"><button class="primary-action" data-open-auth>Sign in</button><button type="button" class="text-action" data-explore-rooms>Explore public rooms</button></div>`
        : hasFriends
          ? `<h2>Pick up a private conversation.</h2><p>Choose a friend to message or bring a few people together in a group.</p>
            <div class="empty-actions"><button class="primary-action" data-new-group>Start a group chat</button><button class="text-action" data-focus-add-friend>Add a friend</button></div>`
          : `<h2>Start a conversation</h2><p>Find someone in People or add a friend with their email or friend code.</p>
            <div class="empty-actions"><button class="primary-action" data-find-people>Find people</button><button class="text-action" data-focus-add-friend>Add a friend</button></div>`;
      const landing = `<div class="welcome-card dm-welcome has-art"><span class="welcome-art art-frame" data-scene="community" aria-hidden="true"><span class="scene-art"></span></span>
        <div><small class="welcome-kicker">PRIVATE CONVERSATIONS</small>${introduction}</div></div>`;
      feed.setAttribute("aria-busy", "false");
      syncMessageList(list, [{ key: "dm-landing", html: landing }]);
      finish(); renderVoice(); return;
    }
    if (!rawItems.length && (state.loading || loadingChannels.has(state.active))) {
      feed.setAttribute("aria-busy", "true");
      const skeleton = widths => `<div class="skeleton-row" aria-hidden="true"><span class="skeleton-avatar"></span><div class="skeleton-lines"><span class="skeleton-line w-25"></span><span class="skeleton-line w-${widths}"></span><span class="skeleton-line w-55"></span></div></div>`;
      syncMessageList(list, [{ key: "loading", html: `<div class="conversation-loading" role="status"><span class="loading-orbit" aria-hidden="true">◌</span><b>Finding your conversations…</b><p class="loading-caption">This only takes a moment.</p>${skeleton(90)}${skeleton(65)}${skeleton(80)}</div>` }]);
      finish(); return;
    }
    feed.setAttribute("aria-busy", "false");
    if (!rawItems.length && state.channelErrors[state.active]) {
      syncMessageList(list, [{ key: "offline", html: `<div class="offline-card"><img src="assets/turbochat-mark.svg" alt="" width="60" height="60"><h2>Couldn’t load this room</h2><p>${state.storageAvailable === false ? "Keep this tab open to keep your draft." : "Your draft stays on this device while you reconnect."}</p><p class="connection-detail">${esc(state.channelErrors[state.active])}</p><button data-retry-channel>Try this room again ↻</button></div>` }]);
      finish(); return;
    }
    const rows = [];
    if (activeServer) {
      const activeChannel = channelContext?.channel || {}, banner = /^https?:\/\//i.test(activeServer.banner || "") ? activeServer.banner : "";
      const welcome = activeServer.welcome || activeServer.description || `This is the start of ${activeServer.name}.`, owner = isServerOwner(activeServer);
      const startAction = !items.length && !readOnlyChannel && activeChannel.type !== "voice" ? `<div class="empty-actions"><button class="primary-action" data-compose>Start the conversation</button>${owner ? `<button class="text-action" data-server-settings="${esc(activeServer.id)}">Server settings</button>` : ""}</div>` : "";
      rows.push({ key: `server-welcome:${activeServer.id}`, html: `<section class="server-welcome" aria-label="${esc(activeServer.name)} welcome">${banner ? `<img class="server-welcome-banner" src="${esc(banner)}" alt="" loading="lazy">` : ""}<div class="server-welcome-copy"><span class="server-welcome-icon" style="--h:${hueFor(activeServer.id || activeServer.name)}" aria-hidden="true">${esc(activeServer.emoji || "✳")}</span><div><small>WELCOME TO ${esc(activeServer.name.toUpperCase())}</small><h2>${esc(activeServer.name)}</h2><p>${esc(welcome)}</p>${activeServer.description && welcome !== activeServer.description ? `<p class="server-welcome-description">${esc(activeServer.description)}</p>` : ""}${startAction}${state.profile && !owner ? `<button type="button" class="text-action" data-report="server" data-target-id="${esc(activeServer.id)}">Report server</button>` : ""}</div></div></section>` });
    }
    if (!items.length && activeConv) {
      const writable = !composerReadOnly();
      rows.push({ key: `conversation-welcome:${activeConv.id}`, html: `<div class="welcome-card dm-welcome"><span aria-hidden="true">${esc(activeConv.emoji || "✉")}</span><div><small class="welcome-kicker">${activeConv.type === "group" ? "PRIVATE GROUP" : "DIRECT MESSAGE"}</small><h2>${activeConv.type === "group" ? `Welcome to ${esc(activeConv.name)}.` : `Say hello to ${esc(activeConv.name)}.`}</h2><p>${esc(channelInfo[3])}</p>${writable ? '<div class="empty-actions"><button class="primary-action" data-compose>Write the first message</button></div>' : ""}</div></div>` });
    } else if (!items.length && state.active === "music") {
      rows.push({ key: "music-welcome", html: `<div class="music-welcome">${symbol("music")}<b>What are you listening to?</b><p>Tell the room about your favorite track.</p></div>` });
    } else if (!items.length && !activeServer) {
      const hiddenHistory = state.active === "global" && worldHistoryReset;
      const heading = hiddenHistory ? "You’re starting with a fresh view." : `Welcome to ${channelInfo[0]}`;
      const art = artFor(state.active);
      const intro = hiddenHistory ? "Earlier messages are hidden on this device. You can bring them back anytime." : channelInfo[3];
      const action = hiddenHistory ? '<button class="primary-action" data-restore-history>Show earlier messages</button>' : '<button class="primary-action" data-compose>Write the first hello</button>';
      const other = hiddenHistory ? '<button class="text-action" data-compose>Write a hello</button>' : '<button class="text-action" data-search-open>Find another room</button>';
      rows.push({ key: "empty", html: `<div class="welcome-card${art ? " has-art" : ""}">
        ${art ? `<span class="welcome-art art-frame" aria-hidden="true" data-scene="${art}"><span class="scene-art"></span></span>` : `<span aria-hidden="true">${esc(channelInfo[2])}</span>`}
        <div><h2>${esc(heading)}</h2><p>${esc(intro)}</p><div class="empty-actions">${action}${other}</div></div>
      </div>` });
    }
    let previousDay = "";
    for (const item of items) {
      const date = new Date(item.createdAt ?? NaN);
      if (Number.isFinite(date.getTime())) {
        const day = date.toDateString();
        if (day !== previousDay) rows.push({ key: `date:${day}`, html: `<div class="day-label">${esc(messageDay.format(date))}</div>` });
        previousDay = day;
      }
      rows.push({ key: `message:${item.id}`, html: renderMessage(item, ""), actions: renderMessageActions(item) });
    }
    syncMessageList(list, rows);
    finish();
    renderVoice();
  }
  // Both copies are compared per viewer: the sender sees owned:true for their own
  // confirmed message, so another author's copied client ID never matches.
  function sameDelivery(first, second) {
    return !!first.clientMessageId && first.clientMessageId === second.clientMessageId && first.text === second.text &&
      (first.replyTo?.id || "") === (second.replyTo?.id || "") && (first.owned === true) === (second.owned === true) && !!first.registered === !!second.registered;
  }
  function messageOrder(first, second) {
    const a = Date.parse(first.createdAt), b = Date.parse(second.createdAt);
    return (a || 0) - (b || 0) || (Number.isFinite(a) && Number.isFinite(b) ? first.id.localeCompare(second.id) : 0);
  }
  // sync marks incoming as the full retained history, so earlier items missing from it were deleted.
  // Items added while the snapshot request was in flight are newer than the snapshot and stay.
  function mergeMessages(channel, incoming, sync = false, baseline = null) {
    const existing = state.messages[channel] || [];
    const delivered = (incoming || []).filter(item => !item.pending && !item.failed && item.clientMessageId);
    if (deliveryToast?.identity === identityVersion && delivered.some(item => sameDelivery(deliveryToast.message, item))) {
      clearTimeout(toastTimer); $("#toast").textContent = ""; $("#toast").classList.remove("show"); deliveryToast = null;
    }
    const retained = existing.filter(item => !(item.pending || item.failed) || !delivered.some(confirmed => sameDelivery(item, confirmed)));
    const byId = new Map(retained.map(item => [item.id, item]));
    const incomingIds = new Set((incoming || []).map(item => item.id));
    if (sync) for (const [id, item] of byId) if (!item.pending && !item.failed && (!baseline || baseline.has(id)) && !incomingIds.has(id)) byId.delete(id);
    for (const item of incoming || []) {
      const previous = byId.get(item.id);
      if (!previous) { byId.set(item.id, item); continue; }
      // A late history snapshot can hold older wording than an edit already applied live.
      const keepNewerEdit = (Date.parse(previous.editedAt) || 0) > (Date.parse(item.editedAt) || 0);
      const updated = { ...previous, ...item, reactions: item.reactions ?? previous.reactions, ...(keepNewerEdit ? { text: previous.text, editedAt: previous.editedAt } : {}) };
      // A send confirmation is built before anyone reads the message. Keep read markers already seen from a live event or snapshot.
      if (Array.isArray(previous.readBy) || Array.isArray(item.readBy)) updated.readBy = [...new Set([...(Array.isArray(previous.readBy) ? previous.readBy : []), ...(Array.isArray(item.readBy) ? item.readBy : [])])];
      else delete updated.readBy;
      byId.set(item.id, updated);
    }
    const merged = [...byId.values()].sort(messageOrder).slice(-250);
    const changed = merged.length !== existing.length || merged.some((item, i) => item.id !== existing[i]?.id || item.text !== existing[i]?.text || item.editedAt !== existing[i]?.editedAt || item.user !== existing[i]?.user || item.emoji !== existing[i]?.emoji || (item.avatarUrl || "") !== (existing[i]?.avatarUrl || "") || item.profileId !== existing[i]?.profileId || !sameReactions(item.reactions, existing[i]?.reactions) || !sameIdList(item.readBy, existing[i]?.readBy) || item.replyTo?.id !== existing[i]?.replyTo?.id || item.replyTo?.text !== existing[i]?.replyTo?.text || item.pending !== existing[i]?.pending || item.failed !== existing[i]?.failed || item.owned !== existing[i]?.owned || !!item.registered !== !!existing[i]?.registered);
    state.messages[channel] = merged;
    return changed;
  }
  function addMessage(channel, item, notifyUnread = true) {
    const existing = state.messages[channel] || [], isNew = !existing.some(message => message.id === item.id), conv = conversation(channel), viewing = viewingChannel(channel);
    // A server-provided owned flag is final. Legacy fallbacks apply only to older payloads without that flag.
    const ownMessage = typeof item.owned === "boolean" ? item.owned
      : (item.userId && item.userId === state.profile?.id) || existing.some(message => ((message.pending || message.failed) && sameDelivery(message, item)) || (message.pending && message.user === item.user && message.text === item.text));
    const mentioned = !ownMessage && mentionsName(item.text);
    const changed = mergeMessages(channel, [item]);
    if (notifyUnread && isNew && !ownMessage && !viewing) {
      state.unread[channel] = (state.unread[channel] || 0) + 1;
      if (mentioned) state.mentions[channel] = (state.mentions[channel] || 0) + 1;
      if (conv) conv.unread = (Number(conv.unread) || 0) + 1;
      save(); renderRoomList(); if (conv) renderConversations();
    }
    // Count unseen lines only while the reader is scrolled up in the open conversation.
    if (isNew && !ownMessage && viewing && !messageFollow.pinned) { messageFollow.unseen += 1; updateJumpLatest(); }
    if (changed && state.active === channel) renderMessages();
    if (conv && isNew) {
      updateConversationFromMessage(channel, item, ownMessage);
      if (viewing && !ownMessage) { clearConversationUnread(channel); markConversationRead(channel, item.id); renderConversations(); renderDMNav(); }
      renderRoomList();
    }
  }
  function toggleFollow(id = state.active) {
    if (!draftsResolved) return toast("Your account is still connecting. Try again in a moment.");
    const item = allRooms().find(room => room.id === id && room.type !== "voice" && room.type !== "conversation");
    if (!item) return;
    const index = state.followingRooms.indexOf(id);
    if (index < 0) {
      state.followingRooms.push(id);
      toast(`Following ${item.name}.`);
    } else {
      state.followingRooms.splice(index, 1);
      toast(`Unfollowed ${item.name}.`);
    }
    save(); renderRoomList();
    if (id === state.active) renderMessages();
  }
  async function loadChannel(id) {
    const version = identityVersion;
    loadingChannels.add(id); delete state.channelErrors[id]; if (state.active === id) renderMessages();
    try { const data = await api(`/api/messages?channel=${encodeURIComponent(id)}&guestId=${encodeURIComponent(state.guest.id)}`); if (version === identityVersion) { mergeMessages(id, data.messages || []); initializeWorldHistory(id); } }
    catch (error) { if (version === identityVersion) state.channelErrors[id] = error.message; }
    finally { loadingChannels.delete(id); if (version === identityVersion && state.active === id) renderMessages(); }
  }
  async function bootstrap() {
    let data, channel = state.active; const version = identityVersion;
    try { data = await api(`/api/bootstrap?channel=${encodeURIComponent(channel)}&guestId=${encodeURIComponent(state.guest.id)}`); }
    catch (error) {
      if (version !== identityVersion) return;
      if (channel === "global" || ![403, 404].includes(error.status)) throw error;
      if (state.active === channel) state.active = "global"; channel = "global"; save(); toast("That saved room is no longer available. You’re back in World chat.");
      data = await api(`/api/bootstrap?channel=global&guestId=${encodeURIComponent(state.guest.id)}`);
    }
    if (version !== identityVersion) return;
    // Bootstrap already holds the latest server snapshots. Start polling after its cursor so old server events cannot roll them back.
    if (Number.isFinite(Number(data.eventSeq))) lastEventSeq = Math.max(lastEventSeq, Number(data.eventSeq));
    let socialData = null;
    try { socialData = await api(`/api/social?guestId=${encodeURIComponent(state.guest.id)}`); } catch { socialData = null; }
    if (version !== identityVersion) return;
    if (socialData) applySocial(socialData, { render: false, quiet: true });
    state.loading = false; delete state.channelErrors[channel]; initializeWorldHistory(channel);
    state.rooms = data.rooms || []; state.parties = data.parties || []; state.servers = [...new Map((data.servers || []).map(server => [server.id, server])).values()];
    state.serverTemplates = Array.isArray(data.serverTemplates) && data.serverTemplates.length ? data.serverTemplates : defaultServerTemplates;
    state.discoveryCategories = Array.isArray(data.discoveryCategories) && data.discoveryCategories.length ? data.discoveryCategories : defaultDiscoveryCategories;
    const accessible = new Set(allRooms().map(item => item.id));
    let prunedSaved = false;
    for (const key of Object.keys(state.unread)) if (!accessible.has(key)) { delete state.unread[key]; prunedSaved = true; }
    for (const key of Object.keys(state.mentions)) if (!accessible.has(key)) { delete state.mentions[key]; prunedSaved = true; }
    const following = state.followingRooms.filter(id => accessible.has(id));
    if (following.length !== state.followingRooms.length) { state.followingRooms = following; prunedSaved = true; }
    if (prunedSaved) save();
    if (data.features?.transport) usePolling = data.features.transport === "poll";
    mergeMessages(channel, data.messages || []); state.members = data.members || []; state.registered = Number(data.registeredCount) || 0; state.replySupport = data.features?.messageReplies === true; state.deliverySupport = data.features?.messageDeliveryIds === true; state.editSupport = data.features?.messageEdit === true; state.cleanupSupport = data.features?.safeSelfCleanup === true;
    if (state.view === "dms") resumeConversation();
    renderRoomList(); renderMessages(); renderMembers(); renderConversations(); syncDMLayout(); updateMusic(data.music || null); restoreDraft();
  }
  function connectLive() {
    state.stream?.close();
    if (usePolling) { pollingHasSnapshot = false; clearInterval(pollTimer); polling = false; pollUpdates(); pollTimer = setInterval(pollUpdates, 900); return; }
    const query = new URLSearchParams({ guestId: state.guest.id, name: name(), peerId: state.peerId });
    const stream = new EventSource(`/api/events?${query}`, { withCredentials: true }); state.stream = stream;
    let seenOpen = false;
    stream.onopen = () => {
      clearTimeout(reconnectTimer); setConnected(true, "Live");
      // A reconnected stream does not replay what it missed, so refresh the open room and presence.
      if (seenOpen) { loadChannel(state.active); if (state.profile) refreshSocial({ silent: true }); api("/api/presence", { method: "POST", body: JSON.stringify({ guestId: state.guest.id, guestName: name() }) }).catch(() => {}); }
      seenOpen = true;
    };
    stream.onerror = () => { setConnected(false, "Reconnecting…"); if (state.voiceRoom || state.joiningVoice) leaveVoice(true); };
    stream.addEventListener("update", event => { let data; try { data = JSON.parse(event.data); } catch { return; } receiveLiveEvent(data); });
  }
  function receiveLiveEvent(data, notifyUnread = true) {
      if (data.type === "message") addMessage(data.channel, data.message, notifyUnread);
      if (data.type === "typing" && data.channel === state.active && data.you !== true && data.id !== `guest-${state.guest.id}` && data.id !== `user-${state.profile?.id}`) { typingPeers.set(data.id, { name: data.name || "Someone", emoji: data.emoji || "✦", avatarUrl: data.avatarUrl || "", profileId: data.profileId || data.id || "" }); renderTyping(); clearTimeout(typingPeers.get(`${data.id}:timer`)); typingPeers.set(`${data.id}:timer`, setTimeout(() => { typingPeers.delete(data.id); renderTyping(); }, 2800)); }
      if (data.type === "typing-stop") { const timer = typingPeers.get(`${data.id}:timer`); if (timer) clearTimeout(timer); typingPeers.delete(data.id); typingPeers.delete(`${data.id}:timer`); if (data.channel === state.active) renderTyping(); }
      if (data.type === "reaction") {
        const item = (state.messages[data.channel] || []).find(message => message.id === data.messageId);
        if (item && !sameReactions(item.reactions, data.reactions)) {
          item.reactions = data.reactions;
          if (state.active === data.channel) renderMessages();
        }
      }
      if (data.type === "message-edit") {
        const item = (state.messages[data.channel] || []).find(message => message.id === data.messageId);
        if (typeof data.text === "string" && data.text.trim()) {
          updateReplyTarget(data.channel, data.messageId, data.text);
          if (item && !item.pending && !item.failed) {
            item.text = data.text; if (data.editedAt) item.editedAt = data.editedAt;
            if (state.active === data.channel) renderMessages();
          }
          if (conversation(data.channel)) scheduleSocialRefresh();
        }
      }
      if (data.type === "message-delete") {
        dropReplyTarget(data.channel, data.messageId, true);
        const list = state.messages[data.channel] || [], index = list.findIndex(message => message.id === data.messageId);
        if (index >= 0) { list.splice(index, 1); if (state.active === data.channel) renderMessages(); }
        if (conversation(data.channel)) scheduleSocialRefresh();
      }
      if (data.type === "presence") {
        state.members = data.members || []; state.registered = Number(data.registeredCount) || 0; renderMembers(); if (mentionPicker.open) refreshMentions();
        const byId = new Map(state.members.map(member => [member.id, member]));
        let messagesChanged = false;
        for (const list of Object.values(state.messages)) for (const item of list || []) {
          if (!item || !item.profileId || !byId.has(item.profileId)) continue;
          const member = byId.get(item.profileId);
          if (item.user !== member.name || item.emoji !== member.emoji || (item.avatarUrl || "") !== (member.avatarUrl || "")) {
            item.user = member.name || item.user; item.emoji = member.emoji || item.emoji; item.avatarUrl = member.avatarUrl || ""; messagesChanged = true;
          }
        }
        if (messagesChanged && ["chat", "dms"].includes(state.view)) renderMessages();
        if (state.profile) scheduleSocialRefresh();
      }
      if (data.type === "profile") applyProfileLiveEvent(data);
      if (data.type === "social") scheduleSocialRefresh();
      // Friendship changes come from the other participant too. Ask for a
      // fresh viewer-specific profile, including any loss of permission.
      if (activeProfilePopup && !socialActionBusy && (data.type === "social" ||
          (data.type === "profile" && data.profileId === activeProfilePopup.profileId))) {
        refreshProfilePopup(activeProfilePopup.profileId);
      }
      if (data.type === "conversation-read" && typeof data.channel === "string") {
        // A read marker covers every earlier message, not only the newest one. Apply it to own messages up to that point.
        const conv = conversation(data.channel), list = state.messages[data.channel] || [], targetIndex = list.findIndex(message => message.id === data.messageId), readerId = data.readerId, selfId = (conv?.members || []).find(member => member.you === true)?.id;
        if (conv && typeof readerId === "string" && readerId !== selfId && targetIndex >= 0) {
          let changed = false;
          for (const [index, item] of list.entries()) {
            if (index > targetIndex || item.owned !== true) continue;
            if (!Array.isArray(item.readBy)) item.readBy = [];
            if (!item.readBy.includes(readerId)) { item.readBy = [...item.readBy, readerId]; changed = true; }
          }
          if (changed && state.active === data.channel) renderMessages();
        } else if (conv && data.messageId && state.active === data.channel && state.view === "dms" && !loadingChannels.has(data.channel)) loadChannel(data.channel);
      }
      if (data.type === "room" && data.room?.type !== "party" && !state.rooms.some(r => r.id === data.room.id)) { state.rooms.unshift(data.room); renderRoomList(); }
      if (data.type === "server" && data.server) {
        const index = state.servers.findIndex(server => server.id === data.server.id);
        if (index < 0) state.servers.unshift(data.server); else state.servers[index] = data.server;
        const accessible = new Set(allRooms().map(item => item.id));
        if (state.voiceRoom && !accessible.has(state.voiceRoom)) leaveVoice(true);
        if (!accessible.has(state.active)) {
          const lost = state.active; state.active = "global"; save(); restoreDraft(); enterMessageRoom("global"); updateComposer();
          if (state.view === "chat") renderMessages();
          toast("That channel is no longer available to you.");
        }
        renderRoomList();
        if (state.view === "chat") { renderMessages(); updateComposer(); }
      }
      if (data.type === "music") updateMusic(data.track);
      if (data.type === "voice" && data.room === (state.voiceRoom || state.joiningVoice)) {
        state.voiceMembers = data.participants || []; renderVoice();
        const generation = voiceConnectionGeneration;
        if (usePolling && state.voiceRoom) connectToVoiceMembers(state.voiceMembers).catch(error => {
          if (generation !== voiceConnectionGeneration) return;
          state.voiceError = error.message; renderVoice();
        });
      }
      if (data.type === "signal" && data.room === state.voiceRoom && data.to === state.peerId) {
        if ((blockedVoicePeers.get(data.from) || 0) > Date.now()) return;
        const generation = voiceConnectionGeneration;
        handleVoiceSignal(data).catch(error => {
          if (generation !== voiceConnectionGeneration) return;
          if (error.status === 409) { dropVoicePeer(data.from); return; }
          state.voiceError = error.message; renderVoice();
        });
      }
      if (data.type === "room-delete" && typeof data.roomId === "string" && state.parties.some(item => item.id === data.roomId)) {
        const wasActive = state.active === data.roomId;
        if (state.voiceRoom === data.roomId || state.joiningVoice === data.roomId) leaveVoice(true);
        forgetPartyLocally(data.roomId);
        if (wasActive) { state.active = "global"; restoreDraft(); enterMessageRoom("global"); }
        save(); renderRoomList(); if (wasActive && state.view === "chat") renderMessages();
        toast("A private party was removed.");
      }
  }
  async function pollUpdates() {
    // A live SSE stream and a polling loop must never replay the same events.
    if (!usePolling || polling) return; polling = true;
    const run = ++pollRun, version = identityVersion;
    try {
      // Hidden tabs poll less often; voice and presence still refresh well inside their expiry windows.
      if (document.hidden && Date.now() - hiddenPollAt < 8000) return;
      hiddenPollAt = Date.now();
      const result = await api(`/api/updates?after=${lastEventSeq}&guestId=${encodeURIComponent(state.guest.id)}&peerId=${encodeURIComponent(state.peerId)}`);
      if (version !== identityVersion) return;
      for (const event of result.events || []) receiveLiveEvent(event, pollingHasSnapshot);
      pollingHasSnapshot = true;
      lastEventSeq = Math.max(lastEventSeq, Number(result.nextSeq) || 0); setConnected(true, "Live");
      // Presence and voice heartbeats are secondary. A limited heartbeat must not
      // mark the chat offline, block sending, or delay live events on later polls.
      if (Date.now() - lastHeartbeat > 10000) {
        try { await api("/api/presence", { method: "POST", body: JSON.stringify({ guestId: state.guest.id, guestName: name() }) }); } catch { /* The next poll tries again. */ }
        if (version !== identityVersion) return;
        lastHeartbeat = Date.now();
      }
      if (state.voiceRoom) {
        try { await refreshVoicePresence(); }
        catch (error) { if (version === identityVersion) { lastVoiceHeartbeat = Date.now(); state.voiceError = error.message; renderVoice(); } }
        if (version !== identityVersion) return;
      }
      const presenceChanged = JSON.stringify(state.members) !== JSON.stringify(result.members || []);
      state.members = result.members || []; state.registered = Number(result.registeredCount ?? state.registered) || 0; if (presenceChanged) { renderMembers(); if (mentionPicker.open) refreshMentions(); }
      // The history refresh is a repair path. Keep the live connection if it fails.
      if (Date.now() - lastMessageSync > 4500) {
        const channel = state.active;
        const baseline = new Set((state.messages[channel] || []).map(item => item.id));
        lastMessageSync = Date.now();
        try {
          const latest = await api(`/api/messages?channel=${encodeURIComponent(channel)}&guestId=${encodeURIComponent(state.guest.id)}`);
          if (version !== identityVersion) return;
          if (mergeMessages(channel, latest.messages || [], true, baseline) && state.active === channel) renderMessages();
        } catch { /* The next poll tries the history again. */ }
      }
    } catch { if (version === identityVersion) setConnected(false, "Reconnecting…"); } finally { if (pollRun === run) polling = false; }
  }
  function renderTyping() {
    const indicator = $("#typingIndicator"); if (!indicator) return;
    const peers = [...typingPeers.entries()].filter(([key]) => !key.endsWith(":timer")).map(([, value]) => value && typeof value === "object" ? value : { name: String(value || "Someone"), emoji: "✦", avatarUrl: "" });
    if (!peers.length) { indicator.textContent = ""; return; }
    const names = peers.map(person => person.name || "Someone");
    const text = `${names.slice(0, 2).join(", ")}${names.length > 2 ? ` and ${names.length - 2} others` : names.length === 1 ? " is" : " are"} typing…`;
    const avatars = peers.slice(0, 3).map(person => avatarHtml(person, { className: "avatar avatar-xs typing-avatar", size: "xs" })).join("");
    indicator.innerHTML = `<span class="typing-avatars" aria-hidden="true">${avatars}</span><span>${esc(text)}</span>`;
    if (!String(indicator.textContent || "").includes(text)) indicator.textContent = text;
  }
  function sendTyping(typing) { if (composerReadOnly()) return; if (localTyping === typing) return; localTyping = typing; api("/api/typing", { method: "POST", body: JSON.stringify({ channel: state.active, typing, guestId: state.guest.id, guestName: name() }) }).catch(() => {}); }
  async function sendMessage(value, retryId = "", withoutReply = false) {
    const content = value.trim(); if (!content || !state.connected || !draftsResolved) return;
    if (composerReadOnly()) return toast(readOnlyNoticeText() || "This conversation is read-only.");
    if (content.length > 700) return toast("Use 700 characters or fewer to send.");
    const channel = state.active, version = identityVersion;
    const retry = retryId && (state.messages[channel] || []).find(item => item.id === retryId);
    if (retryId && !retry?.failed) return;
    const reply = withoutReply ? null : replySnapshot(retryId ? retry?.replyTo : replyDrafts[channel]);
    const clientMessageId = retryId && !withoutReply ? retry.clientMessageId : state.deliverySupport ? crypto.randomUUID() : "";
    if (reply && !state.replySupport) return toast("Replies are updating. Cancel the reply or use Send without reply.");
    if (retryId) state.messages[channel] = (state.messages[channel] || []).filter(item => item.id !== retryId);
    else { $("#messageInput").value = ""; delete replyDrafts[channel]; closeMentionMenu(); saveDraft(); }
    clearTyping();
    const tempId = `pending-${crypto.randomUUID()}`, pending = { id: tempId, user: name(), owned: true, registered: !!state.profile, emoji: state.profile?.emoji || "✦", avatarUrl: state.profile?.avatarUrl || "", text: content, createdAt: new Date().toISOString(), reactions: {}, pending: true, optimistic: true, ...(clientMessageId ? { clientMessageId } : {}), ...(reply ? { replyTo: reply } : {}) };
    mergeMessages(channel, [pending]); if (state.active === channel) renderMessages({ scrollToBottom: true });
    try { const result = await api("/api/messages", { method: "POST", body: JSON.stringify({ channel, text: content, guestId: state.guest.id, guestName: name(), ...(clientMessageId ? { clientMessageId } : {}), ...(reply ? { replyTo: reply.id } : {}) }) }); if (version !== identityVersion) return; state.messages[channel] = (state.messages[channel] || []).filter(item => item.id !== tempId); mergeMessages(channel, [result.message]); if (conversation(channel)) { updateConversationFromMessage(channel, result.message, true); clearConversationUnread(channel); } if (state.active === channel) renderMessages(); }
    catch (error) { if (version !== identityVersion) return; const item = (state.messages[channel] || []).find(item => item.id === tempId); if (!item && (state.messages[channel] || []).some(confirmed => !confirmed.pending && !confirmed.failed && sameDelivery(pending, confirmed))) return; if (item) { item.pending = false; item.failed = true; item.uncertain = error.uncertain === true; } if (state.active === channel) renderMessages(); toast(error.uncertain ? `${error.message} Your text is kept above. Check the conversation before using Try again.` : `${error.message} Your message is kept above. Use Try again to resend.`, pending); }
  }
  async function selectChannel(id) {
    const channel = allRooms().find(item => item.id === id);
    if (!channel) return;
    const targetView = channel.type === "conversation" ? "dms" : "chat";
    navigationGeneration++;
    if (channel.type === "voice") return selectVoiceRoom(id);
    if (targetView === "dms") { state.dmListOpen = false; syncDMLayout(); }
    if (id === state.active && state.view === targetView) { recordNavigation(); await loadChannel(id); if (targetView === "dms") markConversationRead(id); return; }
    rememberRoom(); saveDraft(); clearTyping();
    state.active = id; enterMessageRoom(id); save(); restoreDraft();
    if (targetView === "dms") {
      setView("dms", { openList: false });
      renderRoomList(); renderConversations(); renderMessages(); await loadChannel(id); markConversationRead(id);
    } else {
      renderRoomList(); setView("chat"); renderMessages(); await loadChannel(id);
    }
  }
  function modal(title, subtitle, body, focusSelector) {
    modalGeneration++;
    refreshDirectory = null;
    if (!$("#modalRoot").childElementCount) modalOpener = document.activeElement;
    $("#modalRoot").innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" aria-describedby="modalDescription"><div class="modal-header"><div class="modal-brand"><img src="assets/turbochat-mark.svg" alt="" width="30" height="30"><span>TurboChat</span></div><button class="modal-close" data-close aria-label="Close dialog">×</button></div><div class="modal-content"><h2 id="modalTitle">${esc(title)}</h2><p id="modalDescription">${esc(subtitle)}</p>${body}</div></section></div>`;
    $(".app-shell").inert = true; $("#mobileVoice").inert = true;
    $("[data-close]").addEventListener("click", closeModal); $(".modal-backdrop").addEventListener("click", e => { if (e.target.classList.contains("modal-backdrop")) closeModal(); });
    ((focusSelector && $(focusSelector)) || $(".modal input:not([readonly])") || $(".modal button:not([data-close])") || $("[data-close]")).focus();
  }
  function closeModal() {
    if (accountBusy) return;
    if (profileEditorDirty && $("#profileForm")) {
      let discard = false;
      try { discard = typeof window.confirm === "function" ? window.confirm("Discard your unsaved profile changes?") : true; } catch { discard = false; }
      if (!discard) return;
    }
    profileEditorDirty = false; activeProfilePopup = null; profilePopupToken++;
    modalGeneration++; refreshDirectory = null; $("#modalRoot").innerHTML = ""; $(".app-shell").inert = false; $("#mobileVoice").inert = false; if (modalOpener?.isConnected) modalOpener.focus(); modalOpener = null;
  }
  function openRoomDirectory() {
    if (accountBusy) return;
    const filters = [["all", "All rooms"], ["unread", "Unread"], ["mentions", "Mentions"], ["following", "Following"]];
    modal("Rooms", "Open a conversation or a voice room.", `
      <div class="room-directory">
        <div class="directory-toolbar">
          <input id="roomDirectorySearch" type="search" aria-label="Filter rooms and servers" placeholder="Search rooms and servers" autocomplete="off">
          <button type="button" id="directoryCreate" class="directory-create">＋ Create</button>
        </div>
        <div id="roomDirectoryFilters" class="directory-filters" role="group" aria-label="Show rooms">
          ${filters.map(([id, label]) => `<button type="button" class="directory-filter" data-directory-filter="${id}" aria-pressed="${id === "all"}">${label}</button>`).join("")}
        </div>
        <div class="directory-actions-row">
          <p id="roomDirectoryStatus" class="directory-status" role="status"></p>
          <div class="directory-actions"><button type="button" id="directoryDiscover" class="directory-discover">Discover servers</button><button type="button" id="directoryReadAll" class="directory-read-all">Mark all read</button></div>
        </div>
        <div id="roomDirectoryResults"></div>
      </div>`,
    window.matchMedia?.("(max-width: 760px)").matches ? '[data-directory-filter="all"]' : "#roomDirectorySearch");

    const input = $("#roomDirectorySearch"), results = $("#roomDirectoryResults"), buttons = $("#roomDirectoryFilters"), readAll = $("#directoryReadAll");
    $("#directoryDiscover").onclick = () => { closeModal(); discoveryModal(); };
    let mode = "all", previousMarkup = "", matches = [];
    const hasUnreadRooms = () => allRooms().some(item =>
      item.type !== "conversation" && (state.unread[item.id] || state.mentions[item.id])
    );
    const render = () => {
      const term = input.value.trim().toLowerCase();
      const available = [...new Map(allRooms().filter(item => item.type !== "conversation").map(item => [item.id, item])).values()];
      matches = available.filter(item => {
        if (mode === "unread" && !state.unread[item.id]) return false;
        if (mode === "mentions" && !state.mentions[item.id]) return false;
        if (mode === "following" && !state.followingRooms.includes(item.id)) return false;
        return !term || [item.name, item.serverName, item.topic].some(value => String(value || "").toLowerCase().includes(term));
      });
      for (const button of buttons.querySelectorAll("[data-directory-filter]")) {
        const selected = button.dataset.directoryFilter === mode;
        button.classList.toggle("active", selected);
        button.setAttribute("aria-pressed", String(selected));
      }
      const groups = new Map();
      for (const item of matches) {
        const key = item.serverId ? `server:${item.serverId}` : item.type === "party" ? "parties" : "public";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
      const section = (key, items) => {
        const server = state.servers.find(server => `server:${server.id}` === key);
        const heading = server?.name || (key === "parties" ? "Private parties" : "Public rooms");
        const owned = server ? isServerOwner(server) : false;
        const invite = server && (owned || server.membersCanInvite !== false) ? `<button type="button" data-server-invite="${esc(server.id)}" aria-label="Invite to ${esc(server.name)}">Invite</button>` : "";
        const create = owned ? `<button type="button" data-add-channel="${esc(server.id)}" aria-label="Add channel to ${esc(server.name)}">＋ Channel</button>` : "";
        const settings = owned ? `<button type="button" data-server-settings="${esc(server.id)}" aria-label="Server settings for ${esc(server.name)}">⚙ Settings</button>` : "";
        const report = server && state.profile && !owned ? `<button type="button" data-report="server" data-target-id="${esc(server.id)}" aria-label="Report ${esc(server.name)}">Report</button>` : "";
        return `<section class="directory-section"><div class="directory-heading"><h3>${esc(heading)}</h3><div class="directory-actions">${invite}${create}${settings}${report}</div></div>${items.map(roomRow).join("")}</section>`;
      };
      const roomRow = item => {
        const voice = item.type === "voice";
        const current = voice ? state.view === "voice" && voiceTabRoom() === item.id : state.view === "chat" && state.active === item.id;
        const following = state.followingRooms.includes(item.id);
        const details = voice ? "Voice" : item.type === "party" ? "Private chat" : item.serverId ? (item.type === "announcement" ? "Announcement channel" : item.private ? "Private channel" : "Text channel") : "Public chat";
        const follow = voice ? "" : `<button type="button" class="directory-follow" data-directory-follow="${esc(item.id)}" aria-pressed="${following}" aria-label="Follow ${esc(item.name)}" title="${following ? "Unfollow" : "Follow"} ${esc(item.name)}">${following ? "★" : "☆"}</button>`;
        return `<div class="directory-entry"><button type="button" class="directory-row" data-directory-room="${esc(item.id)}"${current ? ' aria-current="true"' : ""}><span class="directory-glyph" data-scene="${artFor(item.id)}" aria-hidden="true">${symbol(voice ? "voice" : artFor(item.id),item.emoji || "#")}</span><span class="directory-name"><b>${esc(item.name)}</b><small class="directory-meta">${details}${following ? " · Following" : ""}</small></span>${draftBadge(item.id)}${mentionBadge(item.id)}${unreadBadge(item.id)}<span class="directory-arrow" aria-hidden="true">›</span></button>${follow}</div>`;
      };
      const empty = term ? "No matching rooms." : mode === "unread" ? "You’re caught up." : mode === "mentions" ? "No unread mentions. You’re all caught up." : "Star a room to add it to Following.";
      const markup = matches.length ? [...groups].map(([key, items]) => section(key, items)).join("") : `<p class="directory-empty">${empty}</p>`;
      if (markup !== previousMarkup) {
        const focused = document.activeElement;
        const focusedControl = Object.entries(focused?.dataset || {}).find(([key]) => key === "directoryRoom" || key === "directoryFollow");
        results.innerHTML = markup;
        previousMarkup = markup;
        if (focusedControl) {
          const [key, id] = focusedControl;
          const replacement = [...results.querySelectorAll("[data-directory-room], [data-directory-follow]")].find(button => button.dataset[key] === id);
          // When a room is unfollowed in the Following filter, keep the user in the results controls.
          (replacement || buttons.querySelector(".active") || input).focus({ preventScroll: true });
        }
      }
      const status = $("#roomDirectoryStatus");
      const count = `${matches.length} ${matches.length === 1 ? "room" : "rooms"}`;
      if (status.textContent !== count) status.textContent = count;
      readAll.disabled = !hasUnreadRooms();
      // A disabled button loses focus, so hand it to the active filter instead.
      if (readAll.disabled && document.activeElement === readAll) (buttons.querySelector?.(".active") || input).focus({ preventScroll: true });
    };
    readAll.onclick = () => {
      if (!hasUnreadRooms()) return;
      for (const item of allRooms()) {
        if (item.type !== "conversation") { delete state.unread[item.id]; delete state.mentions[item.id]; }
      }
      save();
      renderRoomList(); render();
    };
    input.oninput = render;
    input.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing || matches.length !== 1) return;
      event.preventDefault(); openDirectoryRoom(matches[0].id);
    };
    buttons.onclick = event => {
      const next = event.target.closest("[data-directory-filter]")?.dataset.directoryFilter;
      if (!filters.some(([id]) => id === next)) return;
      mode = next; render();
    };
    $("#directoryCreate").onclick = createRoomMenu;
    refreshDirectory = render;
    render();
  }
  function openDirectoryRoom(id) {
    if (!allRooms().some(item => item.id === id)) return;
    closeModal();
    return selectChannel(id);
  }
  function insertComposerEmoji(emoji, selection) {
    if (!emojiChoices.some(choice => choice[0] === emoji) || selection.version !== identityVersion || selection.channel !== state.active || !draftsResolved) return false;
    const input = $("#messageInput"), start = Math.min(selection.start, input.value.length), end = Math.min(selection.end, input.value.length);
    const value = input.value.slice(0, start) + emoji + input.value.slice(end);
    if (value.length > 700) { toast("Make a little room first. Messages can be up to 700 characters."); return false; }
    input.value = value; closeMentionMenu(); saveDraft();
    closeModal(); input.focus(); input.setSelectionRange(start + emoji.length, start + emoji.length);
    return true;
  }
  // Typing "@" at a word start offers online members whose name contains the typed letters.
  function mentionQuery() {
    const input = $("#messageInput");
    if (typeof input.selectionStart !== "number") return null;
    const before = String(input.value || "").slice(0, input.selectionStart);
    const match = /(?:^|\s)@([^\s@]{0,32})$/.exec(before);
    return match ? { term: match[1], range: { start: before.length - match[1].length - 1, end: input.selectionStart } } : null;
  }
  function mentionCandidates(term) {
    const self = new Set([`guest-${state.guest.id}`, state.profile ? `user-${state.profile.id}` : ""]);
    const query = term.toLowerCase();
    return (state.members || [])
      .filter(member => member && typeof member.name === "string" && member.name.trim() && member.you !== true && !self.has(member.id))
      .filter(member => !query || member.name.toLowerCase().includes(query))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)) || a.name.localeCompare(b.name))
      .slice(0, 6);
  }
  function renderMentionMenu() {
    if (!mentionPicker.open || !mentionPicker.choices.length) return;
    const menu = $("#mentionMenu"), input = $("#messageInput");
    menu.classList.remove("hidden");
    menu.innerHTML = mentionPicker.choices.map((member, index) => `<button type="button" class="mention-choice" id="mentionOption${index}" role="option" data-mention-choice="${index}" aria-selected="${index === mentionPicker.index}"><span aria-hidden="true">${esc(member.emoji || "✦")}</span><b>@${esc(member.name.trim())}</b></button>`).join("");
    // Keep focus in the textarea and name the active option for screen readers.
    input.setAttribute("aria-controls", "mentionMenu"); input.setAttribute("aria-activedescendant", `mentionOption${mentionPicker.index}`);
  }
  function closeMentionMenu() {
    if (!mentionPicker.open) return;
    mentionPicker.open = false; mentionPicker.choices = []; mentionPicker.index = 0; mentionPicker.term = "";
    const menu = $("#mentionMenu"); menu.classList.add("hidden"); menu.innerHTML = "";
    const input = $("#messageInput"); input.removeAttribute?.("aria-controls"); input.removeAttribute?.("aria-activedescendant");
  }
  function refreshMentions() {
    const query = mentionQuery();
    if (!query) return closeMentionMenu();
    const choices = mentionCandidates(query.term);
    if (!choices.length) return closeMentionMenu();
    const termChanged = !mentionPicker.open || mentionPicker.term !== query.term;
    mentionPicker.open = true; mentionPicker.choices = choices; mentionPicker.term = query.term;
    if (termChanged || mentionPicker.index >= choices.length) mentionPicker.index = 0;
    renderMentionMenu();
  }
  function pickMention(index = mentionPicker.index) {
    const member = mentionPicker.choices[index], query = mentionQuery();
    if (!member || !query) return closeMentionMenu();
    const input = $("#messageInput"), insert = `@${member.name.trim()} `;
    const value = String(input.value || ""), next = value.slice(0, query.range.start) + insert + value.slice(query.range.end);
    if (next.length > 700) { toast("Make a little room first. Messages can be up to 700 characters."); return; }
    input.value = next;
    const caret = query.range.start + insert.length;
    input.focus(); input.setSelectionRange?.(caret, caret);
    closeMentionMenu(); saveDraft();
  }
  function emojiPicker(messageId = "") {
    if (accountBusy) return;
    const input = $("#messageInput"), channel = state.active, version = identityVersion;
    if (messageId && reactionRequests.has(reactionRequestKey(channel, messageId))) return;
    const item = messageId && visibleMessages(channel).find(message => message.id === messageId && !message.pending && !message.failed);
    if (messageId && !item) return;
    if (!messageId && !draftsResolved) return toast("Your account is still connecting. Try again in a moment.");
    const selection = { channel, version, start: input.selectionStart ?? input.value.length, end: input.selectionEnd ?? input.value.length };
    modal(messageId ? "A little reaction goes a long way." : "Find your kind of hello.", messageId ? "Pick a reaction. Tap it again on the message to remove it." : "Choose an emoji to add at your cursor.", `${item ? `<blockquote class="picker-context"><b>${esc(item.user || "Guest")}</b><p>${esc(String(item.text || "").slice(0, 160))}</p></blockquote>` : ""}<label class="emoji-search-label" for="emojiSearch">Search emoji</label><input id="emojiSearch" class="search-input" type="search" placeholder="Try love, laugh, music…" autocomplete="off"><div id="emojiChoices" class="emoji-grid" aria-label="Emoji choices"></div><p id="emojiResultStatus" class="picker-status" role="status"></p>`);
    const searchInput = $("#emojiSearch"), choices = $("#emojiChoices");
    const update = () => {
      const term = searchInput.value.trim().toLowerCase();
      const matches = emojiChoices.filter(([emoji, label]) => label.toLowerCase().includes(term) || emoji.includes(term));
      choices.innerHTML = matches.map(([emoji, label]) => `<button type="button" class="emoji-choice" data-choose-emoji="${esc(emoji)}" aria-label="${esc(label)}" title="${esc(label)}">${esc(emoji)}</button>`).join("");
      $("#emojiResultStatus").textContent = matches.length ? `${matches.length} emoji · ${messageId ? "Choose one to react" : "Added to your draft, ready when you are"}` : "No emoji found. Try another word.";
    };
    choices.onclick = event => {
      const button = event.target.closest("[data-choose-emoji]"); if (!button) return;
      if (version !== identityVersion || channel !== state.active) { closeModal(); return; }
      if (messageId) { closeModal(); toggleReaction(messageId, button.dataset.chooseEmoji, channel); }
      else insertComposerEmoji(button.dataset.chooseEmoji, selection);
    };
    searchInput.oninput = update; update(); searchInput.focus();
  }
  async function toggleReaction(messageId, emoji, channel = state.active) {
    const key = reactionRequestKey(channel, messageId), version = identityVersion;
    const item = visibleMessages(channel).find(message => message.id === messageId && !message.pending && !message.failed);
    if (!item || reactionRequests.has(key)) return;
    if (!state.connected) return toast("Reconnect to add a reaction. Your message stays here.");
    reactionRequests.add(key);
    const updateButtons = busy => {
      const row = messageRows.get(`message:${messageId}`)?.node;
      for (const button of row?.querySelectorAll("[data-react], [data-reaction-picker]") || []) {
        if (busy) button.setAttribute("aria-disabled", "true");
        else button.removeAttribute("aria-disabled");
      }
    };
    if (channel === state.active) updateButtons(true);
    try {
      const result = await api("/api/reactions", { method: "POST", body: JSON.stringify({ channel, messageId, emoji, guestId: state.guest.id, guestName: name() }) });
      if (version !== identityVersion) return;
      const current = (state.messages[channel] || []).find(message => message.id === messageId);
      if (current) current.reactions = result.reactions;
    } catch (error) { if (version === identityVersion) toast(error.uncertain ? "Reaction not confirmed. Check the message before trying again." : error.message); }
    finally {
      reactionRequests.delete(key);
      if (version === identityVersion && channel === state.active) { updateButtons(false); renderMessages(); }
    }
  }
  async function copyMessage(messageId) {
    const version = identityVersion, channel = state.active, generation = modalGeneration;
    const item = visibleMessages(channel).find(message => message.id === messageId && !message.pending && !message.failed);
    if (!item) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(item.text);
      if (version === identityVersion && generation === modalGeneration) toast("Message copied.");
    } catch {
      if (version !== identityVersion || channel !== state.active || generation !== modalGeneration) return;
      modal("Copy this message.", "Your browser couldn’t use the clipboard. Select the text below and copy it.", `<label for="copyMessageText">Message text</label><textarea id="copyMessageText" class="copy-message-text" rows="5" readonly>${esc(item.text)}</textarea>`);
      $("#copyMessageText").focus(); $("#copyMessageText").select();
    }
  }
  function reportDialog(targetType, targetId) {
    if (!state.profile || !targetId || !["message", "account", "server"].includes(targetType)) return;
    const channel = state.active;
    const item = targetType === "message" && visibleMessages(channel).find(m => m.id === targetId);
    if (targetType === "message" && (!item || item.pending || item.failed || item.owned)) return;
    const labels = { spam: "Spam", harassment: "Harassment", impersonation: "Impersonation", inappropriate: "Inappropriate content", scam: "Scam", abuse: "Abuse", other: "Other" };
    const context = item ? `<blockquote>${esc(item.text.slice(0, 180))}${item.text.length > 180 ? "…" : ""}</blockquote>` : "";
    modal(`Report ${targetType}`, "TurboChat moderators will review your report. It won’t appear in chat.", `
      <form id="reportForm" class="report-form">
        ${context}
        <label>Reason<select id="reportCategory" required><option value="">Choose a reason</option>
          ${Object.entries(labels).map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}
        </select></label>
        <label>More details (optional)<textarea maxlength="500" id="reportDetails" rows="3" placeholder="What happened?"></textarea></label>
        <p id="reportError" class="form-error" role="alert"></p>
        <div class="modal-actions"><button type="button" id="reportCancel" class="secondary-action">Cancel</button>
          <button type="submit" id="reportSend" class="submit-button">Send report</button></div>
      </form>`, "#reportCategory");
    const generation = modalGeneration, version = identityVersion, form = $("#reportForm");
    $("#reportCancel").onclick = closeModal;
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = $("#reportSend");
      if (generation !== modalGeneration || version !== identityVersion || submit.disabled) return;
      const data = { targetType, targetId, category: $("#reportCategory").value, details: $("#reportDetails").value.trim() };
      if (item) data.channel = channel;
      submit.disabled = true;
      try {
        await api("/api/reports", { method: "POST", body: JSON.stringify(data) });
        if (generation !== modalGeneration || version !== identityVersion) return;
        closeModal(); toast("Report sent to the moderators.");
      } catch (error) {
        if (generation !== modalGeneration || version !== identityVersion) return;
        submit.disabled = false; $("#reportError").textContent = error.message;
      }
    };
  }
  function editableMessage(messageId) {
    const item = visibleMessages(state.active).find(message => message.id === messageId && !message.pending && !message.failed);
    return item && state.editSupport && item.owned === true ? item : null;
  }
  function editMessage(messageId) {
    if (accountBusy) return;
    const item = editableMessage(messageId); if (!item) return;
    const channel = state.active, version = identityVersion;
    modal("Edit your message.", "Everyone in this room sees the new text. Messages can be up to 700 characters.", `<form id="editMessageForm"><label for="editMessageText">Message text</label><textarea id="editMessageText" class="edit-message-text" rows="4" maxlength="700" required>${esc(item.text)}</textarea><p id="editMessageCount" class="edit-message-count" aria-live="polite"></p><p id="editMessageError" class="auth-error" role="alert"></p><button class="submit-button">Save changes</button></form>`, "#editMessageText");
    const generation = modalGeneration, form = $("#editMessageForm"), textarea = $("#editMessageText"), button = form.querySelector(".submit-button"), errorNode = $("#editMessageError"), count = $("#editMessageCount");
    textarea.value = item.text;
    const refreshCount = () => { count.textContent = `${textarea.value.length}/700`; };
    textarea.oninput = refreshCount; refreshCount();
    form.onsubmit = async event => {
      event.preventDefault();
      if (accountBusy || version !== identityVersion || generation !== modalGeneration || channel !== state.active) return;
      const value = textarea.value.trim();
      if (!value) { errorNode.textContent = "Write a message first."; textarea.focus(); return; }
      if (value.length > 700) { errorNode.textContent = "Use 700 characters or fewer to save."; textarea.focus(); return; }
      if (value === item.text) { closeModal(); return; }
      setAccountBusy(true); button.textContent = "Saving…"; errorNode.textContent = "";
      let updated = false, failed = false;
      try {
        const result = await api("/api/messages/edit", { method: "POST", body: JSON.stringify({ channel, messageId, text: value, guestId: state.guest.id }) });
        if (version !== identityVersion) return;
        const current = (state.messages[channel] || []).find(message => message.id === messageId);
        if (current && result.message) { current.text = result.message.text; current.editedAt = result.message.editedAt; }
        if (result.message && typeof result.message.text === "string") updateReplyTarget(channel, messageId, result.message.text);
        if (channel === state.active) renderMessages();
        updated = true;
      } catch (error) {
        if (version !== identityVersion) return;
        if (form.isConnected) { errorNode.textContent = error.message; button.textContent = "Save changes"; }
        failed = true;
      } finally { setAccountBusy(false); }
      if (updated) { if (generation === modalGeneration) closeModal(); toast("Message updated."); }
      else if (failed && errorNode.textContent.includes("no longer here")) { if (generation === modalGeneration) closeModal(); if (channel === state.active) loadChannel(channel); toast(errorNode.textContent); }
    };
  }
  function deleteMessage(messageId) {
    if (accountBusy) return;
    const item = editableMessage(messageId); if (!item) return;
    const channel = state.active, version = identityVersion;
    modal("Delete this message?", "It will be removed for everyone in this room. This cannot be undone.", `<form id="deleteMessageForm"><blockquote class="picker-context"><b>${esc(item.user || "Guest")}</b><p>${esc(String(item.text || "").slice(0, 180))}</p></blockquote><p id="deleteMessageError" class="auth-error" role="alert"></p><button class="submit-button danger-button">Delete message</button></form>`, "#deleteMessageForm .submit-button");
    const generation = modalGeneration, form = $("#deleteMessageForm"), button = form.querySelector(".submit-button"), errorNode = $("#deleteMessageError");
    form.onsubmit = async event => {
      event.preventDefault();
      if (accountBusy || version !== identityVersion || generation !== modalGeneration || channel !== state.active) return;
      setAccountBusy(true); errorNode.textContent = ""; button.textContent = "Deleting…";
      let removed = false, failed = false;
      try {
        await api("/api/messages/delete", { method: "POST", body: JSON.stringify({ channel, messageId, guestId: state.guest.id }) });
        if (version !== identityVersion) return;
        state.messages[channel] = (state.messages[channel] || []).filter(message => message.id !== messageId);
        dropReplyTarget(channel, messageId);
        if (channel === state.active) renderMessages();
        removed = true;
      } catch (error) {
        if (version !== identityVersion) return;
        if (form.isConnected) { errorNode.textContent = error.message; button.textContent = "Delete message"; }
        failed = true;
      } finally { setAccountBusy(false); }
      if (removed) { if (generation === modalGeneration) closeModal(); toast("Message deleted."); }
      else if (failed && form.isConnected) { /* Keep the dialog open so the reason stays visible. */ }
    };
  }
  function setAccountBusy(busy) {
    accountBusy = busy;
    $$("#modalRoot button, #modalRoot input, #modalRoot select").forEach(control => control.disabled = busy);
    $("#modalRoot").setAttribute("aria-busy", String(busy));
    if (busy && $(".modal")) { $(".modal").setAttribute("tabindex", "-1"); $(".modal").focus(); }
  }
  function createRoomMenu() {
    modal("Make a place for your people.", "Choose a space that fits your conversation.", `<div class="modal-actions"><button id="makeServer" class="modal-choice"><b>✳ Community server</b><small>Keep text and voice channels together.</small></button><button id="makeRoom" class="modal-choice"><b># Open conversation</b><small>A public room anyone can join.</small></button><button id="makeParty" class="modal-choice"><b>✦ Invite-only party</b><small>A private conversation for people you invite.</small></button></div>`);
    $("#makeServer").onclick = createServerModal;
    $("#makeRoom").onclick = () => roomForm(false); $("#makeParty").onclick = () => roomForm(true);
  }
  async function openCreatedSpace(channel, version, generation, finish) {
    const owner = draftIdentity;
    renderRoomList();
    if (version !== identityVersion || generation !== modalGeneration) return;
    closeModal(); const closedGeneration = modalGeneration;
    const opening = selectChannel(channel), navigation = navigationGeneration;
    await opening;
    if (version === identityVersion && closedGeneration === modalGeneration && owner === draftIdentity && navigation === navigationGeneration && state.active === channel && state.view === "chat") finish?.();
  }
  function channelMemberCheckboxes(server, selectedIds = [], prefix = "editChannelMember") {
    const selected = new Set(selectedIds || []);
    const candidates = (server.members || []).filter(member => !member.owner && !(member.you && isServerOwner(server)));
    if (!candidates.length) return `<p class="field-hint">No other members yet. Only you can see this channel until more people join.</p>`;
    return `<div class="member-picker">${candidates.map(member => `<label class="member-choice"><input type="checkbox" id="${prefix}-${esc(member.id)}" value="${esc(member.id)}" ${selected.has(member.id) ? "checked" : ""}>${avatarHtml(member, { size: "xs" })}<span>${esc(member.name)}${member.you ? " (you)" : ""}</span></label>`).join("")}</div>`;
  }
  function selectedMemberIds(server, prefix = "editChannelMember") {
    const candidates = (server.members || []).filter(member => !member.owner && !(member.you && isServerOwner(server)));
    return candidates.filter(member => $(`#${prefix}-${member.id}`)?.checked === true).map(member => member.id);
  }
  function serverTemplateCards() {
    const custom = `<button type="button" class="template-card selected" data-server-template="" aria-pressed="true"><span class="template-emoji" aria-hidden="true">✳</span><b>Custom</b><small>Start with one text channel and one voice lounge.</small></button>`;
    return custom + serverTemplateChoices().map(template => `<button type="button" class="template-card" data-server-template="${esc(template.id)}" aria-pressed="false"><span class="template-emoji" aria-hidden="true">${esc(template.emoji || "✳")}</span><b>${esc(template.label || template.id)}</b><small>${esc(template.description || "")}</small></button>`).join("");
  }
  function createServerModal() {
    const iconOptions = ["✳", "🎮", "🎨", "🎧", "🌱", "🚀", "📚", "🪐", "🏡", "📷", "⚽", "✨", "☕"];
    modal("Start your server", "Choose a template or start from scratch. You can change the name, channels, and every setting later.", `<form id="serverForm"><fieldset class="template-fieldset"><legend>Server template</legend><input id="serverTemplate" type="hidden" value=""><div class="template-picker" role="group" aria-label="Server template">${serverTemplateCards()}</div><p id="serverTemplateHint" class="field-hint">Start with a blank canvas: one text channel and one voice lounge.</p></fieldset><label>Server name<input id="serverName" required minlength="2" maxlength="42" placeholder="The late night club"></label><label>Server icon<input id="serverEmoji" list="serverIconChoices" maxlength="8" value="✳" placeholder="✳" autocomplete="off"><datalist id="serverIconChoices">${iconOptions.map(icon => `<option value="${icon}"></option>`).join("")}</datalist></label><label>About this server<input id="serverDescription" maxlength="200" placeholder="What brings your people together?"></label><p id="serverError" class="auth-error" role="alert"></p><button class="submit-button">Create server</button></form>`);
    const form = $("#serverForm"), button = form.querySelector(".submit-button"), errorNode = $("#serverError"), version = identityVersion, owner = draftIdentity, generation = modalGeneration;
    let creating = false;
    form.onsubmit = async event => {
      event.preventDefault(); if (creating || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      creating = true; button.disabled = true; button.textContent = "Creating…"; errorNode.textContent = "";
      try {
        const result = await api("/api/servers", { method: "POST", body: JSON.stringify({ name: $("#serverName").value.trim(), emoji: $("#serverEmoji").value.trim(), description: $("#serverDescription").value.trim(), template: $("#serverTemplate").value || "", guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        state.servers = [result.server, ...state.servers.filter(server => server.id !== result.server.id)];
        const first = firstServerChannel(result.server);
        if (!first) throw new Error("The server was created, but it has no channel yet. Refresh to see it.");
        await openCreatedSpace(first.id, version, generation, () => inviteCreated(result.server, result.inviteCode, "server"));
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) errorNode.textContent = error.message; }
      finally { creating = false; button.disabled = false; button.textContent = "Create server"; }
    };
  }
  function addServerChannelModal(serverId) {
    const server = state.servers.find(item => item.id === serverId); if (!server) return;
    const categories = Array.isArray(server.categories) ? server.categories : [];
    modal(`Add a channel to ${server.name}`, "Text, voice, and announcement channels can be organized into categories and limited to chosen members.", `<form id="serverChannelForm"><label>Channel name<input id="serverChannelName" required maxlength="40" placeholder="general-chat"></label><label>Channel type<select id="serverChannelType"><option value="text"># Text</option><option value="voice">◖ Voice</option><option value="announcement">📣 Announcement (owner posts only)</option></select></label><label>Topic (optional)<input id="serverChannelTopic" maxlength="120" placeholder="What is this channel for?"></label><label>Category<select id="serverChannelCategory"><option value="">No category</option>${categories.map(category => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join("")}</select></label><label class="check-line"><input type="checkbox" id="serverChannelPrivate"> Private channel — only you and chosen members can see it</label><div id="serverChannelMemberPicker" class="member-picker-wrap hidden">${channelMemberCheckboxes(server, [], "addChannelMember")}</div><p id="serverChannelError" class="auth-error" role="alert"></p><button class="submit-button">Add channel</button></form>`);
    const form = $("#serverChannelForm"), button = form.querySelector(".submit-button"), errorNode = $("#serverChannelError"), version = identityVersion, owner = draftIdentity, generation = modalGeneration;
    const syncPrivate = () => $("#serverChannelMemberPicker").classList.toggle("hidden", !$("#serverChannelPrivate").checked);
    $("#serverChannelPrivate").onchange = syncPrivate; syncPrivate();
    let creating = false;
    form.onsubmit = async event => {
      event.preventDefault(); if (creating || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      creating = true; button.disabled = true; errorNode.textContent = "";
      try {
        const isPrivate = !!$("#serverChannelPrivate").checked;
        const result = await api("/api/servers/channels", { method: "POST", body: JSON.stringify({ serverId, name: $("#serverChannelName").value.trim(), type: $("#serverChannelType").value || "text", topic: $("#serverChannelTopic").value.trim(), categoryId: $("#serverChannelCategory").value || "", private: isPrivate, memberIds: isPrivate ? selectedMemberIds(server, "addChannelMember") : [], guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        state.servers = state.servers.map(item => item.id === serverId ? result.server : item);
        await openCreatedSpace(result.channel.id, version, generation);
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) errorNode.textContent = error.message; }
      finally { creating = false; button.disabled = false; }
    };
  }
  async function inviteToServer(serverId) {
    try { const result = await api("/api/servers/invite", { method: "POST", body: JSON.stringify({ id: serverId, guestId: state.guest.id }) }); const server = state.servers.find(item => item.id === serverId); inviteCreated(server, result.inviteCode, "server"); }
    catch (error) { toast(error.message); }
  }
  function serverSettingsModal(serverId) {
    const server = state.servers.find(item => item.id === serverId);
    if (!server || !isServerOwner(server)) return;
    const categories = Array.isArray(server.categories) ? server.categories : [];
    const channelList = (server.channels || []).map(channel => `<div class="settings-channel-row"><span class="channel-type-icon" aria-hidden="true">${channelGlyph(channel)}</span><b>${esc(channel.name)}</b><small>${esc(channel.type === "announcement" ? "Announcement" : channel.type === "voice" ? "Voice" : "Text")}${channel.private ? " · Private" : ""}</small><button type="button" data-edit-channel="${esc(channel.id)}" aria-label="Edit ${esc(channel.name)}">Edit</button></div>`).join("") || `<p class="field-hint">No channels yet.</p>`;
    const categoryOptions = discoveryCategories().map(id => `<option value="${esc(id)}" ${id === (server.discoveryCategory || "communities") ? "selected" : ""}>${esc(discoveryLabel(id))}</option>`).join("");
    modal("Server settings", `Customize ${server.name} and decide how people find and join it.`, `<div class="server-settings">
      <form id="serverSettingsForm" class="settings-card">
        <h3>Profile and discovery</h3>
        <div class="field-grid"><label>Server name<input id="serverSettingsName" required minlength="2" maxlength="42" value="${esc(server.name)}"></label><label>Server icon<input id="serverSettingsEmoji" maxlength="8" value="${esc(server.emoji || "✳")}" placeholder="✳" autocomplete="off"></label></div>
        <label>Description<input id="serverSettingsDescription" maxlength="200" value="${esc(server.description || "")}" placeholder="What brings your people together?"></label>
        <label>Banner image link<input id="serverSettingsBanner" type="url" maxlength="600" value="${esc(server.banner || "")}" placeholder="https://example.com/banner.jpg"></label>
        <label>Welcome message<textarea id="serverSettingsWelcome" rows="3" maxlength="300" placeholder="Say hello to new members.">${esc(server.welcome || "")}</textarea></label>
        <div class="field-grid"><label>Discovery category<select id="serverSettingsCategory">${categoryOptions}</select></label><label>Tags (comma separated)<input id="serverSettingsTags" maxlength="120" value="${esc((server.tags || []).join(", "))}" placeholder="gaming, squad, clips"></label></div>
        <label class="check-line"><input type="checkbox" id="serverSettingsDiscoverable" ${server.discoverable ? "checked" : ""}> List in Discover so anyone can find and join this server</label>
        <label class="check-line"><input type="checkbox" id="serverSettingsMembersInvite" ${server.membersCanInvite !== false ? "checked" : ""}> Members can create invite links</label>
        <p id="serverSettingsError" class="auth-error" role="alert"></p><p id="serverSettingsStatus" class="settings-status" role="status"></p><button class="submit-button">Save server settings</button>
      </form>
      <form id="serverCategoriesForm" class="settings-card">
        <h3>Categories</h3>
        <p class="field-hint">One category per line. The order sets the sidebar. Removing a category moves its channels to Uncategorized. Renaming a line keeps its channels.</p>
        <label>Category names<textarea id="serverCategoriesInput" rows="4" maxlength="400">${esc(categories.map(category => category.name).join("\n"))}</textarea></label>
        <p id="serverCategoriesError" class="auth-error" role="alert"></p><p id="serverCategoriesStatus" class="settings-status" role="status"></p><button class="submit-button">Save categories</button>
      </form>
      <section class="settings-card">
        <h3>Channels</h3>
        <p class="field-hint">Drag channels in the sidebar to reorder them or move them between categories. The ↑ and ↓ buttons move a channel inside its category.</p>
        <div class="settings-channel-list">${channelList}</div>
        <button type="button" id="serverSettingsAddChannel" class="subtle-button" data-add-channel="${esc(server.id)}">＋ Add channel</button>
      </section>
    </div>`);
    const version = identityVersion, owner = draftIdentity, generation = modalGeneration;
    const form = $("#serverSettingsForm"), button = form.querySelector(".submit-button"), errorNode = $("#serverSettingsError"), statusNode = $("#serverSettingsStatus");
    let saving = false;
    form.onsubmit = async event => {
      event.preventDefault(); if (saving || accountBusy || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      saving = true; button.disabled = true; button.textContent = "Saving…"; errorNode.textContent = ""; statusNode.textContent = "";
      try {
        const result = await api("/api/servers/settings", { method: "POST", body: JSON.stringify({
          serverId, guestId: state.guest.id,
          name: $("#serverSettingsName").value.trim(),
          emoji: $("#serverSettingsEmoji").value.trim(),
          description: $("#serverSettingsDescription").value.trim(),
          banner: $("#serverSettingsBanner").value.trim(),
          welcome: $("#serverSettingsWelcome").value.trim(),
          discoverable: !!$("#serverSettingsDiscoverable").checked,
          discoveryCategory: $("#serverSettingsCategory").value || "communities",
          tags: $("#serverSettingsTags").value.split(",").map(tag => tag.trim()).filter(Boolean),
          membersCanInvite: !!$("#serverSettingsMembersInvite").checked
        }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        replaceServer(result.server); renderRoomList(); if (state.view === "chat") renderMessages();
        if (generation === modalGeneration && form.isConnected) statusNode.textContent = "Server settings saved.";
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) errorNode.textContent = error.message; }
      finally { saving = false; button.disabled = false; button.textContent = "Save server settings"; }
    };
    const categoriesForm = $("#serverCategoriesForm"), categoriesButton = categoriesForm.querySelector(".submit-button"), categoriesError = $("#serverCategoriesError"), categoriesStatus = $("#serverCategoriesStatus");
    let savingCategories = false;
    categoriesForm.onsubmit = async event => {
      event.preventDefault(); if (savingCategories || accountBusy || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      savingCategories = true; categoriesButton.disabled = true; categoriesButton.textContent = "Saving…"; categoriesError.textContent = ""; categoriesStatus.textContent = "";
      try {
        const latest = state.servers.find(item => item.id === serverId) || server, existing = Array.isArray(latest.categories) ? latest.categories : [];
        const lines = $("#serverCategoriesInput").value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const used = new Set(), lowered = new Set(lines.map(line => line.toLowerCase()));
        const entries = lines.map((name, index) => {
          let match = existing.find(category => category.name.toLowerCase() === name.toLowerCase() && !used.has(category.id));
          if (!match && existing[index] && !used.has(existing[index].id) && !lowered.has(existing[index].name.toLowerCase())) match = existing[index];
          if (match) { used.add(match.id); return { id: match.id, name }; }
          return { id: "", name };
        });
        const result = await api("/api/servers/categories", { method: "POST", body: JSON.stringify({ serverId, categories: entries, guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        replaceServer(result.server); renderRoomList(); if (state.view === "chat") renderMessages();
        if (generation === modalGeneration && form.isConnected) { $("#serverCategoriesInput").value = (result.server.categories || []).map(category => category.name).join("\n"); categoriesStatus.textContent = "Categories saved."; }
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) categoriesError.textContent = error.message; }
      finally { savingCategories = false; categoriesButton.disabled = false; categoriesButton.textContent = "Save categories"; }
    };
  }
  function channelSettingsModal(serverId, channelId) {
    const server = state.servers.find(item => item.id === serverId), channel = (server?.channels || []).find(item => item.id === channelId);
    if (!server || !channel || !isServerOwner(server)) return;
    const categories = Array.isArray(server.categories) ? server.categories : [], selected = channel.private ? (channel.memberIds || []) : [];
    const categoryOptions = `<option value="">No category</option>${categories.map(category => `<option value="${esc(category.id)}" ${channel.categoryId === category.id ? "selected" : ""}>${esc(category.name)}</option>`).join("")}`;
    modal(`Edit ${channel.type === "voice" ? "◖" : channel.type === "announcement" ? "📣" : "#"} ${channel.name}`, `Change how this channel works in ${server.name}.`, `<form id="serverChannelEditForm"><label>Channel name<input id="editChannelName" required maxlength="40" value="${esc(channel.name)}"></label><label>Channel type<select id="editChannelType"><option value="text" ${channel.type === "text" ? "selected" : ""}># Text</option><option value="voice" ${channel.type === "voice" ? "selected" : ""}>◖ Voice</option><option value="announcement" ${channel.type === "announcement" ? "selected" : ""}>📣 Announcement (owner posts only)</option></select></label><label>Topic<input id="editChannelTopic" maxlength="120" value="${esc(channel.topic || "")}" placeholder="What is this channel for?"></label><label>Category<select id="editChannelCategory">${categoryOptions}</select></label><label class="check-line"><input type="checkbox" id="editChannelPrivate" ${channel.private ? "checked" : ""}> Private channel — only you and chosen members can see it</label><div id="editChannelMemberPicker" class="member-picker-wrap ${channel.private ? "" : "hidden"}">${channelMemberCheckboxes(server, selected, "editChannelMember")}</div><p id="serverChannelEditError" class="auth-error" role="alert"></p><button class="submit-button">Save channel</button></form><div class="danger-zone"><button type="button" id="deleteChannelButton" class="danger-outline">Delete channel</button></div>`);
    const form = $("#serverChannelEditForm"), button = form.querySelector(".submit-button"), errorNode = $("#serverChannelEditError"), version = identityVersion, owner = draftIdentity, generation = modalGeneration;
    const syncPrivate = () => $("#editChannelMemberPicker").classList.toggle("hidden", !$("#editChannelPrivate").checked);
    $("#editChannelPrivate").onchange = syncPrivate; syncPrivate();
    let saving = false;
    form.onsubmit = async event => {
      event.preventDefault(); if (saving || accountBusy || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      saving = true; button.disabled = true; button.textContent = "Saving…"; errorNode.textContent = "";
      try {
        const isPrivate = !!$("#editChannelPrivate").checked;
        const result = await api("/api/servers/channels/update", { method: "POST", body: JSON.stringify({ serverId, channelId, name: $("#editChannelName").value.trim(), type: $("#editChannelType").value || "text", topic: $("#editChannelTopic").value.trim(), categoryId: $("#editChannelCategory").value || "", private: isPrivate, memberIds: isPrivate ? selectedMemberIds(server, "editChannelMember") : [], guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        if (result.channel.type !== "voice" && (state.voiceRoom === channelId || state.joiningVoice === channelId)) leaveVoice(true);
        replaceServer(result.server); renderRoomList(); if (state.view === "chat") { renderMessages(); updateComposer(); }
        if (generation === modalGeneration) { closeModal(); toast("Channel updated."); }
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) errorNode.textContent = error.message; }
      finally { saving = false; button.disabled = false; button.textContent = "Save channel"; }
    };
    const deleteButton = $("#deleteChannelButton");
    let armed = false, deleting = false, removed = false, wasActive = false, nextChannel = "";
    deleteButton.onclick = async () => {
      if (deleting || accountBusy || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      if (!armed) { armed = true; deleteButton.textContent = "Click again to delete"; deleteButton.classList.add("danger-armed"); return; }
      deleting = true; deleteButton.disabled = true; errorNode.textContent = "";
      try {
        const result = await api("/api/servers/channels/delete", { method: "POST", body: JSON.stringify({ serverId, channelId, guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        const removedId = result.channelId || channelId;
        if (state.voiceRoom === removedId || state.joiningVoice === removedId) leaveVoice(true);
        replaceServer(result.server);
        wasActive = state.active === removedId;
        nextChannel = wasActive ? (firstServerChannel(result.server)?.id || "") : "";
        removed = true;
      } catch (error) {
        if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) { errorNode.textContent = error.message; deleteButton.textContent = "Delete channel"; deleteButton.classList.remove("danger-armed"); armed = false; }
      } finally { deleting = false; deleteButton.disabled = false; }
      if (removed) {
        if (generation === modalGeneration) closeModal();
        renderRoomList();
        if (wasActive) {
          if (nextChannel) await selectChannel(nextChannel);
          else { state.active = "global"; save(); restoreDraft(); if (state.view === "chat") renderMessages(); }
        } else if (state.view === "chat") { renderMessages(); updateComposer(); }
        toast("Channel deleted.");
      }
    };
  }
  let discoveryJoining = new Set(), channelOrderBusy = false;
  function discoveryModal() {
    if (accountBusy) return;
    const categories = discoveryCategories();
    const filters = [["", "All"], ...categories.map(id => [id, discoveryLabel(id)])];
    modal("Discover servers", "Find public communities to join. Only servers that turn on discovery appear here.", `<div class="server-discovery"><div class="directory-toolbar"><input id="serverDiscoverySearch" type="search" aria-label="Search public servers" placeholder="Search by name, tag, or topic" autocomplete="off"></div><div id="serverDiscoveryCategories" class="directory-filters" role="group" aria-label="Filter servers by category">${filters.map(([id, label]) => `<button type="button" class="directory-filter ${id === "" ? "active" : ""}" data-discovery-category="${esc(id)}" aria-pressed="${id === ""}">${esc(label)}</button>`).join("")}</div><p id="serverDiscoveryStatus" class="directory-status" role="status"></p><p id="serverDiscoveryError" class="auth-error" role="alert"></p><div id="serverDiscoveryResults" class="discovery-server-list" aria-live="polite"></div></div>`, "#serverDiscoverySearch");
    const version = identityVersion, generation = modalGeneration, input = $("#serverDiscoverySearch"), results = $("#serverDiscoveryResults"), status = $("#serverDiscoveryStatus"), errorNode = $("#serverDiscoveryError"), categoryBar = $("#serverDiscoveryCategories");
    let category = "", requestId = 0;
    const current = () => version === identityVersion && generation === modalGeneration && input.isConnected !== false;
    const renderResults = servers => {
      status.textContent = `${servers.length} public ${servers.length === 1 ? "server" : "servers"} found.`;
      if (!servers.length) { results.innerHTML = `<div class="empty-state"><span class="empty-orb" aria-hidden="true">◎</span><b>No public servers match yet.</b><small>Try another search or category. Or create a server and turn on discovery.</small></div>`; return; }
      results.innerHTML = servers.map(server => {
        const banner = /^https?:\/\//i.test(server.banner || "") ? server.banner : "";
        const action = server.joined ? (server.owned ? "Open your server" : "Open") : "Join server";
        return `<article class="discovery-server-card">${banner ? `<img class="discovery-server-banner" src="${esc(banner)}" alt="" loading="lazy">` : ""}<div class="discovery-server-main"><span class="discovery-server-icon" style="--h:${hueFor(server.id || server.name)}" aria-hidden="true">${esc(server.emoji || "✳")}</span><div><h3>${esc(server.name)}</h3><p>${esc(server.description || server.welcome || "A public server on TurboChat.")}</p><div class="discovery-meta"><span>${esc(discoveryLabel(server.discoveryCategory))}</span>${(server.tags || []).slice(0, 5).map(tag => `<span>#${esc(tag)}</span>`).join("")}<small>${Number(server.memberCount) || 0} ${Number(server.memberCount) === 1 ? "member" : "members"}</small></div></div></div><button type="button" class="${server.joined ? "secondary-action" : "primary-action"}" data-join-discovered-server="${esc(server.id)}">${action}</button></article>`;
      }).join("");
    };
    const load = async () => {
      const run = ++requestId;
      errorNode.textContent = ""; status.textContent = "Finding public servers…"; results.innerHTML = `<div class="conversation-loading" role="status"><span class="loading-orbit" aria-hidden="true">◌</span><b>Looking for servers…</b></div>`;
      try {
        const params = new URLSearchParams({ guestId: state.guest.id });
        const query = input.value.trim(); if (query) params.set("q", query);
        if (category) params.set("category", category);
        const data = await api(`/api/servers/discover?${params.toString()}`);
        if (!current() || run !== requestId) return;
        renderResults(Array.isArray(data.servers) ? data.servers : []);
      } catch (error) { if (!current() || run !== requestId) return; status.textContent = ""; errorNode.textContent = error.message; results.innerHTML = ""; }
    };
    categoryBar.onclick = event => {
      const button = event.target?.closest?.("[data-discovery-category]"); if (!button) return;
      category = button.dataset.discoveryCategory || "";
      if (categoryBar.querySelectorAll) [...categoryBar.querySelectorAll("[data-discovery-category]")].forEach(item => { const active = item === button; item.classList.toggle("active", active); item.setAttribute("aria-pressed", String(active)); });
      load();
    };
    input.oninput = () => { load(); };
    load();
  }
  async function joinDiscoveredServer(serverId) {
    if (!serverId || discoveryJoining.has(serverId) || accountBusy) return;
    discoveryJoining.add(serverId);
    const version = identityVersion, generation = modalGeneration, errorNode = $("#serverDiscoveryError");
    try {
      const result = await api("/api/servers/discover/join", { method: "POST", body: JSON.stringify({ id: serverId, guestId: state.guest.id, guestName: name() }) });
      if (version !== identityVersion) return;
      replaceServer(result.server);
      if (generation === modalGeneration) {
        const first = firstServerChannel(result.server);
        closeModal();
        if (first) await selectChannel(first.id);
        toast(`You joined ${result.server.name}.`);
      } else { renderRoomList(); toast(`You joined ${result.server.name}.`); }
    } catch (error) {
      if (version !== identityVersion) return;
      if (generation === modalGeneration && errorNode?.isConnected !== false) errorNode.textContent = error.message; else toast(error.message);
    } finally { discoveryJoining.delete(serverId); }
  }
  function currentOrderEntries(server) { return serverChannelGroups(server).flatMap(group => group.channels.map(channel => ({ id: channel.id, categoryId: group.id }))); }
  async function submitChannelOrder(serverId, entries, successMessage = "") {
    if (channelOrderBusy) return false;
    const server = state.servers.find(item => item.id === serverId);
    if (!server || !isServerOwner(server)) return false;
    channelOrderBusy = true;
    try {
      const result = await api("/api/servers/channels/reorder", { method: "POST", body: JSON.stringify({ serverId, channels: entries, guestId: state.guest.id }) });
      replaceServer(result.server); renderRoomList();
      if (successMessage) toast(successMessage);
      return true;
    } catch (error) { toast(error.message); return false; }
    finally { channelOrderBusy = false; }
  }
  async function moveChannel(serverId, channelId, direction) {
    const server = state.servers.find(item => item.id === serverId);
    if (!server || !isServerOwner(server) || !["up", "down"].includes(direction)) return false;
    const groups = serverChannelGroups(server), group = groups.find(item => item.channels.some(channel => channel.id === channelId));
    if (!group) return false;
    const index = group.channels.findIndex(channel => channel.id === channelId), swapIndex = index + (direction === "up" ? -1 : 1);
    if (swapIndex < 0 || swapIndex >= group.channels.length) return false;
    const ids = group.channels.map(channel => channel.id);
    [ids[index], ids[swapIndex]] = [ids[swapIndex], ids[index]];
    const entries = groups.flatMap(item => (item.id === group.id ? ids : item.channels.map(channel => channel.id)).map(id => ({ id, categoryId: item.id })));
    return submitChannelOrder(serverId, entries);
  }
  async function dropChannel(serverId, { channelId, targetCategoryId = "", targetChannelId = "", after = false } = {}) {
    const server = state.servers.find(item => item.id === serverId);
    if (!server || !isServerOwner(server) || !channelId) return false;
    const groups = serverChannelGroups(server).map(item => ({ id: item.id, ids: item.channels.map(channel => channel.id) }));
    if (!groups.some(item => item.ids.includes(channelId)) || channelId === targetChannelId) return false;
    for (const item of groups) item.ids = item.ids.filter(id => id !== channelId);
    let targetGroup = targetChannelId ? groups.find(item => item.ids.includes(targetChannelId)) : groups.find(item => item.id === (targetCategoryId || ""));
    if (!targetGroup) targetGroup = groups.find(item => item.id === (targetCategoryId || "")) || (!targetChannelId ? groups[groups.length - 1] : null);
    if (!targetGroup) return false;
    if (targetChannelId && targetGroup.ids.includes(targetChannelId)) {
      const index = targetGroup.ids.indexOf(targetChannelId);
      targetGroup.ids.splice(index + (after ? 1 : 0), 0, channelId);
    } else targetGroup.ids.push(channelId);
    const entries = groups.flatMap(item => item.ids.map(id => ({ id, categoryId: item.id }))), previous = currentOrderEntries(server);
    if (entries.length === previous.length && entries.every((entry, index) => entry.id === previous[index].id && entry.categoryId === previous[index].categoryId)) return false;
    return submitChannelOrder(serverId, entries);
  }
  function bindServerChannelDrag() {
    const list = $("#serverList");
    if (!list || !list.addEventListener) return;
    let dragging = null;
    const clearDrag = () => {
      dragging = null;
      for (const node of list.querySelectorAll?.(".server-channel-row.is-dragging, .server-channel-row.drop-before, .server-channel-row.drop-after, .server-category.drag-over") || []) node.classList?.remove("is-dragging", "drop-before", "drop-after", "drag-over");
    };
    list.addEventListener("dragstart", event => {
      const row = event.target?.closest?.(".server-channel-row[draggable=\"true\"]");
      if (!row || !isServerOwner(state.servers.find(server => server.id === row.dataset.serverId))) return;
      dragging = { serverId: row.dataset.serverId, channelId: row.dataset.serverChannel };
      row.classList?.add("is-dragging");
      if (event.dataTransfer) { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData?.("text/plain", dragging.channelId); }
    });
    list.addEventListener("dragover", event => {
      if (!dragging) return;
      const group = event.target?.closest?.("[data-drop-category]");
      if (!group || group.dataset.dropServer !== dragging.serverId) return;
      event.preventDefault?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      for (const node of list.querySelectorAll?.(".server-category.drag-over") || []) if (node !== group) node.classList?.remove("drag-over");
      group.classList?.add("drag-over");
    });
    list.addEventListener("drop", event => {
      if (!dragging) return;
      const group = event.target?.closest?.("[data-drop-category]");
      if (!group || group.dataset.dropServer !== dragging.serverId) return;
      event.preventDefault?.();
      const source = { ...dragging }, row = event.target?.closest?.(".server-channel-row");
      if (row?.dataset.serverChannel === source.channelId) { clearDrag(); return; }
      const targetChannelId = row && row.dataset.serverId === source.serverId ? row.dataset.serverChannel : "";
      let after = false;
      if (targetChannelId && row?.getBoundingClientRect && typeof event.clientY === "number") { const rect = row.getBoundingClientRect(); after = event.clientY > rect.top + rect.height / 2; }
      clearDrag();
      dropChannel(source.serverId, { channelId: source.channelId, targetCategoryId: group.dataset.dropCategory || "", targetChannelId, after });
    });
    list.addEventListener("dragend", clearDrag);
  }
  function roomForm(isParty) {
    modal(isParty ? "Start a party." : "Start a community room.", "Give people a good reason to join the conversation.", `<form id="roomForm"><label>Name<input id="roomName" required minlength="2" maxlength="42" placeholder="${isParty ? "Friday night crew" : "Book lovers unite"}"></label><label>Conversation starter<input id="roomTopic" maxlength="100" placeholder="What should people talk about?"></label><p id="roomError" class="auth-error" role="alert"></p><button class="submit-button">Create ${isParty ? "party" : "room"} →</button></form>`);
    const form = $("#roomForm"), button = form.querySelector("button"), errorNode = $("#roomError"), version = identityVersion, owner = draftIdentity, generation = modalGeneration;
    let creating = false;
    form.onsubmit = async event => {
      event.preventDefault(); if (creating || version !== identityVersion || owner !== draftIdentity || generation !== modalGeneration) return;
      creating = true; button.disabled = true; errorNode.textContent = "";
      try {
        const result = await api(isParty ? "/api/parties" : "/api/rooms", { method: "POST", body: JSON.stringify({ name: $("#roomName").value.trim(), topic: $("#roomTopic").value.trim(), owner: name(), guestId: state.guest.id }) });
        if (version !== identityVersion || owner !== draftIdentity) return;
        if (isParty) state.parties = [result.room, ...state.parties.filter(item => item.id !== result.room.id)];
        else state.rooms = [result.room, ...state.rooms.filter(item => item.id !== result.room.id)];
        if (isParty && typeof result.inviteCode === "string" && result.inviteCode) createdPartyInvites.set(result.room.id, result.inviteCode);
        await openCreatedSpace(result.room.id, version, generation, () => isParty ? inviteCreated(result.room, result.inviteCode) : toast("Your room is open to everyone."));
      } catch (error) { if (version === identityVersion && owner === draftIdentity && generation === modalGeneration && form.isConnected) errorNode.textContent = error.message; }
      finally { creating = false; button.disabled = false; }
    };
  }
  function packInvite(data) { return btoa(unescape(encodeURIComponent(JSON.stringify(data)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""); }
  function bindInviteCopy(link) {
    const input = $("#inviteLink"), button = $("#copyInvite"), status = $("#inviteCopyStatus"), version = identityVersion;
    const current = () => version === identityVersion && input.isConnected && button.isConnected;
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true; status.textContent = "";
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(link);
        if (current()) status.textContent = "Invite copied.";
      } catch {
        if (!current()) return;
        input.focus(); input.select();
        let copied = false;
        try { copied = document.execCommand?.("copy") === true; } catch {}
        status.textContent = copied ? "Invite copied." : "Your browser couldn’t copy the link. Copy the selected link manually.";
      } finally { if (current()) button.disabled = false; }
    };
  }
  function inviteCreated(item, code, kind = "party") {
    const link = `${appOrigin}${location.pathname}?invite=${packInvite({ kind, id: item.id, inviteCode: code, name: item.name, topic: item.topic })}`;
    modal(`Invite someone to ${item.name}.`, kind === "server" ? "Anyone with this link can join your server." : "Anyone with this invite can join your private party.", `<div class="invite-box"><input id="inviteLink" aria-label="Invite link" aria-describedby="inviteCopyStatus" readonly value="${esc(link)}"><button id="copyInvite" class="submit-button">Copy invite</button></div><p id="inviteCopyStatus" class="invite-copy-status" role="status"></p><button id="doneInvite" class="subtle-button">Done</button>`);
    bindInviteCopy(link);
    $("#doneInvite").onclick = closeModal;
  }
  function inviteCurrentParty() {
    const party = state.parties.find(item => item.id === state.active), code = createdPartyInvites.get(state.active);
    if (party && code) inviteCreated(party, code);
  }
  async function processInvite(version = identityVersion) {
    const encoded = new URLSearchParams(location.search).get("invite"); if (!encoded) return;
    try {
      const data = JSON.parse(decodeURIComponent(escape(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")))));
      if (data.kind === "server") {
        const result = await api("/api/servers/join", { method: "POST", body: JSON.stringify({ id: data.id, inviteCode: data.inviteCode, guestId: state.guest.id, guestName: name() }) });
        if (version !== identityVersion) return;
        state.servers = state.servers.filter(server => server.id !== result.server.id); state.servers.unshift(result.server); state.active = firstServerChannel(result.server)?.id || "global"; renderRoomList();
      } else {
        const result = await api("/api/parties/join", { method: "POST", body: JSON.stringify({ id: data.id, inviteCode: data.inviteCode, guestId: state.guest.id }) });
        if (version !== identityVersion) return;
        state.parties = (state.parties || []).filter(item => item.id !== result.room.id); state.parties.unshift(result.room); state.active = result.room.id;
      }
      state.view = "chat"; save(); history.replaceState({}, "", location.pathname); toast(`You joined ${data.name || "the server"}.`);
    } catch (error) { if (version !== identityVersion) return; history.replaceState({}, "", location.pathname); toast(error.message); }
  }
  function inviteGeneral() {
    const link = `${appOrigin}${location.pathname}`;
    modal("Invite someone to TurboChat.", "Send this link so a friend can join the conversation.", `<div class="invite-box"><input id="inviteLink" aria-label="Invite link" aria-describedby="inviteCopyStatus" readonly value="${esc(link)}"><button id="copyInvite" class="submit-button">Copy link</button></div><p id="inviteCopyStatus" class="invite-copy-status" role="status"></p>`);
    bindInviteCopy(link);
  }
  function authModal(mode = "login", draft = {}) {
    const register = mode === "register";
    modal(register ? "Make room for you." : "Your people are a hello away.", register ? "Create a TurboChat account to keep your profile and server memberships." : "Sign in to your TurboChat account. You can also keep exploring as a guest.", `<div class="auth-tabs"><button id="toLogin" class="${register ? "" : "active"}">Sign in</button><button id="toRegister" class="${register ? "active" : ""}">Create account</button></div><form id="authForm">${register ? `<label>Display name<input id="authName" required minlength="2" maxlength="32" autocomplete="nickname" placeholder="What should we call you?"></label>` : ""}<label>Email<input id="authEmail" type="email" required autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="you@example.com"></label><label>Password<input id="authPassword" type="password" required minlength="${register ? "8" : "1"}" maxlength="128" autocomplete="${register ? "new-password" : "current-password"}" placeholder="${register ? "At least 8 characters" : "Your password"}"></label><button type="button" id="togglePassword" class="password-toggle" aria-pressed="false">Show password</button><p id="authError" class="auth-error" role="alert"></p><button class="submit-button">${register ? "Create account" : "Sign in"} <span aria-hidden="true">↗</span></button></form>${state.sessionExpired ? `<button id="logout" class="subtle-button">Sign out of the ended session</button>` : state.profile ? `<button id="logout" class="subtle-button">Sign out</button>` : ""}<div class="guest-divider"><span>or take a look around</span></div><button id="guestMode" class="subtle-button guest-action">Continue as ${esc(state.guest.name)} →</button>`);
    $("#authEmail").value = draft.email || "";
    if (register) $("#authName").value = draft.name || "";
    $("#authPassword").value = "";
    $("#toLogin").setAttribute("aria-pressed", String(!register)); $("#toRegister").setAttribute("aria-pressed", String(register));
    $("#togglePassword").onclick = () => { const input = $("#authPassword"), show = input.type === "password"; input.type = show ? "text" : "password"; $("#togglePassword").textContent = show ? "Hide password" : "Show password"; $("#togglePassword").setAttribute("aria-pressed", String(show)); };
    const switchMode = next => {
      if (next === mode) return;
      authModal(next, { email: $("#authEmail").value, name: register ? $("#authName").value : draft.name });
    };
    $("#toLogin").onclick = () => switchMode("login"); $("#toRegister").onclick = () => switchMode("register");
    $("#authForm").onsubmit = async e => {
      e.preventDefault(); if (accountBusy) return; const form = e.currentTarget, button = form.querySelector(".submit-button"), errorField = form.querySelector("#authError"); setAccountBusy(true); errorField.textContent = ""; button.textContent = register ? "Creating account…" : "Signing in…";
      let signedIn = null, synced = false;
      try {
        const endpoint = register ? "/api/register" : "/api/login";
        const result = await api(endpoint, { method: "POST", body: JSON.stringify({ name: register ? $("#authName").value.trim() : undefined, email: $("#authEmail").value.trim(), password: $("#authPassword").value, guestId: state.guest.id }) });
        const session = await api("/api/me");
        if (!session.user || session.user.id !== result.user?.id) throw new Error("Sign-in could not be confirmed. The service may not have kept the session, or this browser may be blocking cookies. You can continue as a guest and try again later.");
        signedIn = session.user; synced = await refreshIdentity(session.user);
      } catch (error) { if (form.isConnected) errorField.textContent = error.message; button.textContent = register ? "Create account" : "Sign in"; }
      finally { setAccountBusy(false); }
      if (signedIn) { if (form.isConnected) closeModal(); toast(synced ? `Welcome, ${signedIn.name}.` : `Signed in as ${signedIn.name}. Your conversations are reconnecting.`); }
    };
    // An ended cookie still blocks guest writes, so guest mode must clear it too.
    $("#guestMode").onclick = () => state.profile || state.sessionExpired ? signOut() : closeModal();
    if ($("#logout")) $("#logout").onclick = signOut;
  }
  const profileBadges = [
    ["verified", "Verified", "Identity confirmed by TurboChat staff.", true],
    ["founder", "Founder", "Helped start TurboChat.", true],
    ["administrator", "Administrator", "Helps run TurboChat.", true],
    ["developer", "Developer", "Works on TurboChat features.", true],
    ["moderator", "Moderator", "Helps keep spaces safe and welcoming.", true],
    ["supporter", "Supporter", "Shows support for TurboChat with a cosmetic badge.", false],
    ["night-owl", "Night owl", "Loves late-night conversations.", false],
    ["builder", "Builder", "Builds and shares things with the community.", false]
  ];
  const cosmeticBadgeIds = new Set(profileBadges.filter(item => !item[3]).map(item => item[0]));
  const profileBadgeMap = new Map(profileBadges.map(item => [item[0], { id: item[0], label: item[1], description: item[2], trusted: item[3] }]));
  function profileBadgeLabel(id) { return profileBadgeMap.get(id)?.label || id; }
  function profileBadgeChipsHtml(ids, extraClass = "") {
    return [...new Set(ids || [])].map(id => {
      const badge = profileBadgeMap.get(id) || { id, label: id, description: "Profile badge.", trusted: !cosmeticBadgeIds.has(id) };
      return `<span class="profile-badge ${badge.trusted ? "trusted-badge" : "cosmetic-badge"}${extraClass ? ` ${extraClass}` : ""}" title="${esc(badge.description)}" aria-label="${esc(badge.label)}: ${esc(badge.description)}" tabindex="0"><span class="badge-mark" aria-hidden="true">${badge.trusted ? "◆" : "✦"}</span>${esc(badge.label)}</span>`;
    }).join("");
  }
  function safeAccentColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : "#8f80ff"; }
  function formatAccountDate(value) {
    const time = Date.parse(value || "");
    if (!Number.isFinite(time)) return "";
    try { return new Intl.DateTimeFormat(undefined, { year: "numeric", month: "long", day: "numeric" }).format(new Date(time)); }
    catch { return new Date(time).toLocaleDateString(); }
  }
  function accountDateHtml(p, isSelf) {
    const formatted = formatAccountDate(p.createdAt);
    if (formatted) return `<div><dt>Member since</dt><dd>${esc(formatted)}</dd></div>`;
    if (p.accountAgeHidden) return `<div><dt>Member since</dt><dd class="privacy-muted">Private</dd></div>`;
    if (isSelf) return `<div><dt>Member since</dt><dd class="privacy-muted">Date unavailable for this older account</dd></div>`;
    return `<div><dt>Member since</dt><dd class="privacy-muted">Not available</dd></div>`;
  }
  const PROFILE_IMAGE_RULES = {
    avatar: { label: "avatar", maxDecoded: 384 * 1024, targetDecoded: 340 * 1024, maxWidth: 512, maxHeight: 512, ratio: 1, limitText: "384 KB" },
    banner: { label: "banner", maxDecoded: 600 * 1024, targetDecoded: 560 * 1024, maxWidth: 1280, maxHeight: 640, ratio: 2, limitText: "600 KB" }
  };
  const IMAGE_MIME_BY_EXTENSION = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
  function base64DecodedBytes(dataUrl) {
    const value = String(dataUrl || ""), comma = value.indexOf(",");
    if (comma < 0) return 0;
    const body = value.slice(comma + 1), padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor(body.length * 3 / 4) - padding);
  }
  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("We could not read that file. Try another image."));
      reader.readAsDataURL(file);
    });
  }
  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("That file is not a readable image."));
      img.src = src;
    });
  }
  async function prepareProfileImage(file, kind = "avatar") {
    const rules = PROFILE_IMAGE_RULES[kind] || PROFILE_IMAGE_RULES.avatar;
    if (!file) throw new Error("Choose an image file first.");
    const declared = String(file.type || "").toLowerCase();
    const extension = String(file.name || "").toLowerCase().split(".").pop();
    const mime = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(declared) ? declared : IMAGE_MIME_BY_EXTENSION[extension];
    if (!mime) throw new Error("Use a PNG, JPEG, WebP, or GIF image.");
    if (Number(file.size) > 12 * 1024 * 1024) throw new Error(`That image is too large to open. Choose a file under 12 MB for your ${rules.label}.`);
    const dataUrl = await readFileAsDataUrl(file);
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(dataUrl)) throw new Error("That file is not a readable image.");
    const decoded = base64DecodedBytes(dataUrl);
    if (mime === "image/gif") {
      if (decoded <= rules.maxDecoded) return { dataUrl, size: decoded, width: 0, height: 0, type: "image/gif" };
      throw new Error(`That GIF is larger than ${rules.limitText}. Choose a smaller GIF.`);
    }
    const img = await loadImageElement(dataUrl);
    const sourceW = Number(img.naturalWidth || img.width), sourceH = Number(img.naturalHeight || img.height);
    if (!sourceW || !sourceH) throw new Error("That image has no readable size. Try another image.");
    const canvas = document.createElement("canvas");
    const ctx = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!ctx || typeof canvas.toDataURL !== "function") {
      if (decoded <= rules.targetDecoded) return { dataUrl, size: decoded, width: sourceW, height: sourceH, type: mime };
      throw new Error("This browser cannot resize that image. Choose a smaller image or use a newer browser.");
    }
    let cropW = sourceW, cropH = sourceH;
    if (sourceW / sourceH > rules.ratio) cropW = Math.round(sourceH * rules.ratio);
    else if (sourceW / sourceH < rules.ratio) cropH = Math.round(sourceW / rules.ratio);
    const sx = Math.max(0, Math.round((sourceW - cropW) / 2)), sy = Math.max(0, Math.round((sourceH - cropH) / 2));
    const outW = Math.max(1, Math.min(cropW, rules.maxWidth)), outH = Math.max(1, Math.round(outW / rules.ratio));
    canvas.width = outW; canvas.height = outH;
    if ("imageSmoothingEnabled" in ctx) ctx.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, outW, outH);
    let best = "", bestSize = Infinity;
    for (const [outType, qualities] of [["image/webp", [0.9, 0.82, 0.72, 0.6, 0.5, 0.4]], ["image/jpeg", [0.88, 0.78, 0.66, 0.54, 0.42]]]) {
      for (const quality of qualities) {
        const candidate = canvas.toDataURL(outType, quality);
        if (!candidate.startsWith(`data:${outType}`)) continue;
        const size = base64DecodedBytes(candidate);
        if (size < bestSize) { best = candidate; bestSize = size; }
        if (size <= rules.targetDecoded) return { dataUrl: candidate, size, width: outW, height: outH, type: outType };
      }
    }
    if (best && bestSize <= rules.maxDecoded) return { dataUrl: best, size: bestSize, width: outW, height: outH, type: best.startsWith("data:image/webp") ? "image/webp" : "image/jpeg" };
    throw new Error(`That image is still too large after resizing. Choose a smaller ${rules.label} (limit ${rules.limitText}).`);
  }
  function profileModal() {
    if (!state.profile) return authModal("login");
    const p = state.profile, accent = safeAccentColor(p.accentColor);
    const emojis = ["✦","🌙","🌻","🦊","🐸","🐈","🎧","🚀","🌊","⭐","🍄","🪐"];
    const privacy = p.privacy || {};
    const trusted = Array.isArray(p.trustedBadges) ? p.trustedBadges : [];
    const cosmeticSelected = new Set(Array.isArray(p.cosmeticBadges) ? p.cosmeticBadges : (p.badges || []).filter(id => cosmeticBadgeIds.has(id)));
    const cosmeticRows = profileBadges.filter(item => !item[3]).map(([id, label, description]) => `<label class="badge-option" title="${esc(description)}"><input type="checkbox" value="${esc(id)}" data-profile-badge${cosmeticSelected.has(id) ? " checked" : ""}><span class="badge-option-copy"><b><span class="badge-mark" aria-hidden="true">✦</span>${esc(label)}</b><small>${esc(description)}</small></span></label>`).join("");
    const trustedNote = trusted.length ? `<div class="profile-trusted-badges"><span class="field-label">Trusted badges</span><div class="profile-badge-list" id="profileTrustedBadges">${profileBadgeChipsHtml(trusted)}</div><p class="field-hint">Trusted badges are reviewed by TurboChat. You cannot change them here.</p></div>` : `<p class="field-hint">Trusted badges such as Verified, Founder, Administrator, Developer, and Moderator are reviewed by TurboChat. You cannot assign them here.</p>`;
    const imageControls = (kind, label, hint, value) => {
      const cap = kind === "avatar" ? "Avatar" : "Banner";
      const src = safeAvatarUrl(value);
      const thumb = kind === "avatar" ? profileAvatarHtml({ name: p.name, emoji: p.emoji, avatarUrl: value }, "sm") : src ? `<img src="${esc(src)}" alt="" data-banner-image>` : `<span aria-hidden="true">▰</span>`;
      return `<div class="profile-upload" id="profile${cap}Upload" data-upload-kind="${kind}">
        <div class="profile-upload-head"><span class="profile-upload-thumb${kind === "banner" ? " profile-upload-thumb-banner" : ""}${kind === "banner" && src ? " has-banner" : ""}" id="profile${cap}Thumb">${thumb}</span><div class="profile-upload-copy"><b>${label}</b><small>${hint}</small></div></div>
        <div class="profile-upload-actions"><button type="button" class="secondary-action" id="profile${cap}Pick">Upload ${kind}</button><button type="button" class="subtle-button" id="profile${cap}Remove">Remove ${kind}</button></div>
        <input class="visually-hidden" id="profile${cap}File" type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Upload ${kind} image" tabindex="-1">
        <p class="profile-upload-status" id="profile${cap}Status" role="status" aria-live="polite"></p>
        <label class="field-label" for="profile${cap}Url">Or paste an image link</label>
        <input id="profile${cap}Url" type="text" maxlength="500" inputmode="url" spellcheck="false" placeholder="https://example.com/image.png" value="${esc(/^data:/i.test(value || "") ? "" : (value || ""))}">
      </div>`;
    };
    const body = `<form id="profileForm" novalidate>
      <div class="profile-preview-card" id="profilePreviewCard" style="--profile-accent:${esc(accent)}">
        <div class="profile-banner-preview" id="profileBannerPreview"></div>
        <div class="profile-preview-body">
          <div class="profile-preview-row"><div id="profilePreviewAvatar" class="profile-preview-avatar">${profileAvatarHtml(p, "xl")}</div><div class="profile-preview-copy"><b id="profilePreviewName">${esc(p.displayName || p.name)}</b><small id="profilePreviewMeta">${esc([p.username ? `@${p.username}` : "", p.pronouns].filter(Boolean).join(" · "))}</small><p id="profilePreviewStatus" class="profile-preview-status">${esc(p.customStatus || (p.status === "idle" ? "Idle" : p.status === "dnd" ? "Do not disturb" : "Online"))}</p></div></div>
          <p id="profilePreviewBio" class="profile-preview-bio">${esc(p.bio || p.about || "")}</p>
          <div id="profilePreviewBadges" class="profile-badge-list">${profileBadgeChipsHtml([...cosmeticSelected, ...trusted], "is-preview")}</div>
        </div>
      </div>
      <div class="profile-editor-grid">
        <section class="profile-section"><h3>Identity</h3>
          <label>Display name<input id="profileName" required minlength="2" maxlength="32" value="${esc(p.displayName || p.name)}" autocomplete="nickname"></label>
          <label>Username<input id="profileUsername" minlength="3" maxlength="24" pattern="[A-Za-z0-9_]{3,24}" value="${esc(p.username || "")}" placeholder="yourname" autocomplete="username" spellcheck="false" aria-describedby="profileUsernameHint"><small class="field-hint" id="profileUsernameHint">3–24 letters, numbers, or underscores.</small></label>
          <label>Pronouns<input id="profilePronouns" maxlength="32" value="${esc(p.pronouns || "")}" placeholder="they/them"></label>
          <div class="profile-two-col"><label>Avatar emoji<select id="profileEmoji">${emojis.map(emoji => `<option value="${emoji}" ${p.emoji === emoji ? "selected" : ""}>${emoji}</option>`).join("")}</select></label><label>Accent color<input id="profileAccent" type="color" value="${esc(accent)}"></label></div>
        </section>
        <section class="profile-section"><h3>Images</h3>
          ${imageControls("avatar", "Avatar", "PNG, JPEG, WebP, or GIF. Resized to a square up to 512 px and 384 KB.", p.avatarUrl || "")}
          ${imageControls("banner", "Banner", "PNG, JPEG, WebP, or GIF. Cropped to 2:1 up to 1280 × 640 px and 600 KB.", p.bannerUrl || "")}
        </section>
        <section class="profile-section"><h3>About you</h3>
          <label>Bio<textarea id="profileBio" maxlength="160" placeholder="A little about you">${esc(p.bio || p.about || "")}</textarea></label>
          <label>Custom status<input id="profileCustomStatus" maxlength="80" value="${esc(p.customStatus || "")}" placeholder="What are you up to?"></label>
          <label>Status<select id="profileStatus"><option value="online" ${p.status !== "idle" && p.status !== "dnd" ? "selected" : ""}>Online</option><option value="idle" ${p.status === "idle" ? "selected" : ""}>Idle</option><option value="dnd" ${p.status === "dnd" ? "selected" : ""}>Do not disturb</option></select></label>
        </section>
        <section class="profile-section"><h3>Badges</h3>
          <p class="field-hint">Cosmetic badges are yours to choose. They never grant permissions.</p>
          <div class="badge-options">${cosmeticRows}</div>
          ${trustedNote}
        </section>
        <section class="profile-section"><h3>Privacy</h3>
          <label class="check-line"><input type="checkbox" id="privacyOnline"${privacy.showOnlineStatus !== false ? " checked" : ""}><span><b>Show online status</b><small>Friends can see when you are online.</small></span></label>
          <label class="check-line"><input type="checkbox" id="privacyServers"${privacy.showMutualServers !== false ? " checked" : ""}><span><b>Show mutual servers</b><small>Friends can see servers you both joined.</small></span></label>
          <label class="check-line"><input type="checkbox" id="privacyAge"${privacy.showAccountAge !== false ? " checked" : ""}><span><b>Show account creation date</b><small>People who can view your profile can see your member-since date.</small></span></label>
          <label class="check-line"><input type="checkbox" id="privacyRequests"${privacy.allowFriendRequests !== false ? " checked" : ""}><span><b>Allow friend requests</b><small>Turn this off to stop new friend requests.</small></span></label>
          <label>Profile visibility<select id="privacyVisibility"><option value="public"${privacy.profileVisibility === "friends" || privacy.profileVisibility === "private" ? "" : " selected"}>Public</option><option value="friends"${privacy.profileVisibility === "friends" ? " selected" : ""}>Friends only</option><option value="private"${privacy.profileVisibility === "private" ? " selected" : ""}>Private</option></select><small class="field-hint">Friends only and Private hide your profile from other people.</small></label>
        </section>
      </div>
      <p id="profileError" class="auth-error" role="alert" aria-live="assertive"></p>
      <div class="profile-save-row"><button type="submit" class="submit-button" id="profileSaveButton">Save profile</button><span id="profileUnsavedHint" class="profile-unsaved-hint" role="status" aria-live="polite"></span></div>
    </form>
    ${state.profile?.isAdmin ? `<a id="profileAdmin" class="subtle-button" href="admin.html" target="_blank" rel="noopener">Administration ↗</a>` : ""}
    <button id="profileSignOut" class="subtle-button">Sign out</button>
    ${canManageParty() ? `<button id="profileManageParty" class="subtle-button">Manage this private party</button>` : ""}
    ${state.cleanupSupport ? `<div class="account-danger-zone"><b>Account privacy</b><p>Remove an unused account when you no longer need it. Shared content stays protected.</p><button id="deleteAccountOpen" class="danger-outline" type="button">Delete unused account</button></div>` : ""}`;
    modal("Your profile", "Make your little corner feel like you.", body, "#profileName");
    profileEditorDirty = false;
    const editor = { avatarValue: p.avatarUrl || "", bannerValue: p.bannerUrl || "", avatarBusy: false, bannerBusy: false };
    const valueOf = id => ($(id)?.value || "").trim();
    const checked = id => $(id)?.checked === true;
    const selectedBadges = () => $$("[data-profile-badge]:checked").map(input => input.value);
    const snapshot = () => JSON.stringify({
      name: valueOf("#profileName"), username: valueOf("#profileUsername"), emoji: valueOf("#profileEmoji"), bio: valueOf("#profileBio"),
      pronouns: valueOf("#profilePronouns"), customStatus: valueOf("#profileCustomStatus"), status: valueOf("#profileStatus"), accent: $("#profileAccent")?.value || accent,
      badges: selectedBadges().sort(), privacy: [checked("#privacyOnline"), checked("#privacyServers"), checked("#privacyAge"), checked("#privacyRequests"), valueOf("#privacyVisibility")],
      avatar: editor.avatarValue, banner: editor.bannerValue
    });
    const originalState = snapshot();
    const refreshDirty = () => {
      profileEditorDirty = snapshot() !== originalState;
      const hint = $("#profileUnsavedHint"); if (hint) hint.textContent = profileEditorDirty ? "Unsaved changes" : "";
    };
    const updatePreview = () => {
      const previewName = valueOf("#profileName") || p.name, previewUsername = valueOf("#profileUsername"), previewEmoji = valueOf("#profileEmoji") || p.emoji || "✦";
      const previewAccent = safeAccentColor($("#profileAccent")?.value || accent);
      const card = $("#profilePreviewCard"); if (card) card.style.setProperty("--profile-accent", previewAccent);
      const nameNode = $("#profilePreviewName"); if (nameNode) nameNode.textContent = previewName;
      const meta = $("#profilePreviewMeta"); if (meta) meta.textContent = [previewUsername ? `@${previewUsername}` : "", valueOf("#profilePronouns")].filter(Boolean).join(" · ");
      const statusNode = $("#profilePreviewStatus"); if (statusNode) statusNode.textContent = valueOf("#profileCustomStatus") || (valueOf("#profileStatus") === "idle" ? "Idle" : valueOf("#profileStatus") === "dnd" ? "Do not disturb" : "Online");
      const bioNode = $("#profilePreviewBio"); if (bioNode) bioNode.textContent = valueOf("#profileBio");
      const avatarSlot = $("#profilePreviewAvatar"); if (avatarSlot) avatarSlot.innerHTML = profileAvatarHtml({ name: previewName, emoji: previewEmoji, avatarUrl: editor.avatarValue }, "xl");
      const avatarThumb = $("#profileAvatarThumb"); if (avatarThumb) avatarThumb.innerHTML = profileAvatarHtml({ name: previewName, emoji: previewEmoji, avatarUrl: editor.avatarValue }, "sm");
      const bannerSrc = safeAvatarUrl(editor.bannerValue), bannerNode = $("#profileBannerPreview");
      if (bannerNode) { bannerNode.innerHTML = bannerSrc ? `<img class="profile-banner-image" src="${esc(bannerSrc)}" alt="" data-banner-image>` : ""; bannerNode.classList.toggle("has-banner", !!bannerSrc); }
      const bannerThumb = $("#profileBannerThumb");
      if (bannerThumb) { bannerThumb.innerHTML = bannerSrc ? `<img src="${esc(bannerSrc)}" alt="" data-banner-image>` : `<span aria-hidden="true">▰</span>`; bannerThumb.classList.toggle("has-banner", !!bannerSrc); }
      const badgesNode = $("#profilePreviewBadges"); if (badgesNode) badgesNode.innerHTML = profileBadgeChipsHtml([...selectedBadges(), ...trusted], "is-preview");
    };
    const syncUploadControls = () => {
      const avatarPick = $("#profileAvatarPick"), avatarRemove = $("#profileAvatarRemove"), bannerPick = $("#profileBannerPick"), bannerRemove = $("#profileBannerRemove");
      if (avatarPick) avatarPick.disabled = editor.avatarBusy;
      if (avatarRemove) avatarRemove.disabled = editor.avatarBusy || !editor.avatarValue;
      if (bannerPick) bannerPick.disabled = editor.bannerBusy;
      if (bannerRemove) bannerRemove.disabled = editor.bannerBusy || !editor.bannerValue;
    };
    const handleUpload = async (kind, file) => {
      if (!file) return;
      const isAvatar = kind === "avatar", cap = isAvatar ? "Avatar" : "Banner";
      const status = $(`#profile${cap}Status`), urlInput = $(`#profile${cap}Url`), row = $(`#profile${cap}Upload`), fileInput = $(`#profile${cap}File`);
      const busyKey = isAvatar ? "avatarBusy" : "bannerBusy", valueKey = isAvatar ? "avatarValue" : "bannerValue";
      if (editor[busyKey]) return;
      editor[busyKey] = true;
      if (status) { status.classList.remove("is-error", "is-ready"); status.textContent = isAvatar ? "Preparing avatar…" : "Preparing banner…"; }
      row?.classList.add("is-loading"); syncUploadControls();
      try {
        const result = await prepareProfileImage(file, kind);
        editor[valueKey] = result.dataUrl;
        if (urlInput) { urlInput.value = ""; urlInput.placeholder = isAvatar ? "Uploaded avatar — ready to save" : "Uploaded banner — ready to save"; }
        if (status) { status.textContent = `${cap} ready to save · ${Math.max(1, Math.round(result.size / 1024))} KB`; status.classList.add("is-ready"); }
        updatePreview(); refreshDirty();
      } catch (error) {
        if (status) { status.textContent = error?.message || "That image could not be used."; status.classList.add("is-error"); }
      } finally {
        editor[busyKey] = false; row?.classList.remove("is-loading");
        if (fileInput) fileInput.value = "";
        syncUploadControls();
      }
    };
    const bindImageField = (kind, cap) => {
      const pick = $(`#profile${cap}Pick`), remove = $(`#profile${cap}Remove`), fileInput = $(`#profile${cap}File`), urlInput = $(`#profile${cap}Url`), status = $(`#profile${cap}Status`);
      const valueKey = kind === "avatar" ? "avatarValue" : "bannerValue";
      pick.onclick = () => fileInput?.click?.();
      fileInput.onchange = event => { const file = event.target.files?.[0]; if (file) handleUpload(kind, file); };
      remove.onclick = () => {
        editor[valueKey] = ""; if (urlInput) { urlInput.value = ""; urlInput.placeholder = "https://example.com/image.png"; }
        if (status) { status.classList.remove("is-error", "is-ready"); status.textContent = `${cap} removed. Save to keep this change.`; }
        if (fileInput) fileInput.value = ""; updatePreview(); refreshDirty(); syncUploadControls(); pick?.focus?.();
      };
      urlInput.oninput = () => {
        editor[valueKey] = urlInput.value.trim();
        if (status) { status.classList.remove("is-error", "is-ready"); status.textContent = editor[valueKey] ? "Image link ready to save." : ""; }
        updatePreview(); refreshDirty(); syncUploadControls();
      };
    };
    updatePreview(); syncUploadControls(); bindImageField("avatar", "Avatar"); bindImageField("banner", "Banner");
    for (const id of ["#profileName", "#profileUsername", "#profileEmoji", "#profilePronouns", "#profileCustomStatus", "#profileBio", "#profileStatus", "#profileAccent", "#privacyOnline", "#privacyServers", "#privacyAge", "#privacyRequests", "#privacyVisibility"]) {
      const node = $(id); if (!node) continue;
      node.addEventListener("input", () => { updatePreview(); refreshDirty(); });
      node.addEventListener("change", () => { updatePreview(); refreshDirty(); });
    }
    for (const node of $$("[data-profile-badge]")) node.addEventListener("change", () => { updatePreview(); refreshDirty(); });
    $("#profileForm").onsubmit = async event => {
      event.preventDefault(); if (accountBusy) return;
      const form = event.currentTarget, button = $("#profileSaveButton") || form.querySelector(".submit-button"), errorField = $("#profileError");
      if (errorField) errorField.textContent = "";
      if (editor.avatarBusy || editor.bannerBusy) { if (errorField) errorField.textContent = "Wait for the image to finish preparing."; return; }
      const displayName = valueOf("#profileName"), username = valueOf("#profileUsername");
      if (displayName.length < 2) { if (errorField) errorField.textContent = "Your display name needs at least two characters."; return; }
      if (username && !/^[A-Za-z0-9_]{3,24}$/.test(username)) { if (errorField) errorField.textContent = "Use 3 to 24 letters, numbers, or underscores for your username."; return; }
      setAccountBusy(true); if (button) { button.disabled = true; button.textContent = "Saving…"; }
      const hint = $("#profileUnsavedHint"); if (hint) hint.textContent = "Saving changes…";
      let savedProfile = false;
      try {
        const payload = {
          name: displayName, displayName, username, emoji: valueOf("#profileEmoji"), bio: valueOf("#profileBio"), about: valueOf("#profileBio").slice(0, 100),
          pronouns: valueOf("#profilePronouns"), customStatus: valueOf("#profileCustomStatus"), status: valueOf("#profileStatus"), accentColor: safeAccentColor($("#profileAccent")?.value || accent),
          badges: selectedBadges(), privacy: { showOnlineStatus: checked("#privacyOnline"), showMutualServers: checked("#privacyServers"), showAccountAge: checked("#privacyAge"), allowFriendRequests: checked("#privacyRequests"), profileVisibility: valueOf("#privacyVisibility") || "public" }
        };
        if (editor.avatarValue !== (p.avatarUrl || "")) payload.avatarUrl = editor.avatarValue;
        if (editor.bannerValue !== (p.bannerUrl || "")) payload.bannerUrl = editor.bannerValue;
        const result = await api("/api/profile", { method: "POST", body: JSON.stringify(payload) });
        state.profile = result.user; profileEditorDirty = false;
        applyOwnProfileCaches(state.profile); updateIdentity(); updateProfileViews(); savedProfile = true;
      } catch (error) {
        if (form.isConnected) { if (errorField) errorField.textContent = error.message || "Your profile could not be saved."; if (button) { button.disabled = false; button.textContent = "Save profile"; } }
        refreshDirty();
      } finally { setAccountBusy(false); }
      if (savedProfile) { closeModal(); toast("Profile saved."); }
    };
    $("#profileSignOut").onclick = signOut;
    if ($("#profileManageParty")) $("#profileManageParty").onclick = partyDeletionModal;
    if ($("#deleteAccountOpen")) $("#deleteAccountOpen").onclick = accountDeletionModal;
  }
  function updateProfileViews() {
    renderMembers(); renderMessages(); renderConversations(); renderDMNav(); renderVoice();
    if (state.profile) scheduleSocialRefresh();
  }
  function profilePopupBody(profileId, data, token) {
    const p = data.profile || {};
    const mutual = Array.isArray(data.mutualServers) ? data.mutualServers : [];
    const friendship = data.friendship || "none";
    const isSelf = friendship === "self";
    const accent = safeAccentColor(p.accentColor);
    const banner = safeAvatarUrl(p.bannerUrl);
    const statusLine = p.onlineHidden ? "Status hidden" : p.customStatus || (p.status === "idle" ? "Idle" : p.status === "dnd" ? "Do not disturb" : data.online === true ? "Online" : "Offline");
    const badges = Array.isArray(p.badges) ? p.badges : [];
    const mutualBlock = mutual.length
      ? `<section class="profile-popup-section"><h4>Mutual servers</h4><div class="mutual-server-list">${mutual.map(server => `<span class="mutual-server">${esc(server.emoji || "✳")} ${esc(server.name)}</span>`).join("")}</div></section>`
      : data.mutualServersHidden ? `<section class="profile-popup-section"><h4>Mutual servers</h4><p class="profile-muted">Shared servers are private.</p></section>` : "";
    return `<div class="profile-popup" id="profilePopupRoot" data-profile-id="${esc(profileId)}" data-popup-request="${esc(token)}" style="--profile-accent:${esc(accent)}">
      <div class="profile-banner${banner ? " has-banner" : ""}">${banner ? `<img class="profile-banner-image" src="${esc(banner)}" alt="" data-banner-image>` : ""}</div>
      <div class="profile-popup-body">
        <div class="profile-popup-head">${profileAvatarHtml(p, "xl")}<div class="profile-popup-copy"><h3>${esc(p.displayName || p.name || "Member")}</h3><p class="profile-username">${esc([p.username ? `@${p.username}` : "", p.pronouns].filter(Boolean).join(" · "))}</p><p class="profile-status-line">${esc(statusLine)}</p></div></div>
        ${badges.length ? `<div class="profile-badge-list">${profileBadgeChipsHtml(badges)}</div>` : ""}
        ${p.bio ? `<p class="profile-bio">${esc(p.bio)}</p>` : ""}
        <dl class="profile-details">${accountDateHtml(p, isSelf)}<div><dt>Status</dt><dd${p.onlineHidden ? ' class="privacy-muted"' : ""}>${esc(p.onlineHidden ? "Hidden" : data.online === true ? "Online" : "Offline")}</dd></div></dl>
        ${mutualBlock}
        <p id="profileActionError" class="profile-action-error" role="alert" aria-live="assertive"></p>
        <div class="profile-actions">
          ${isSelf ? `<button type="button" id="profilePopupEdit" class="submit-button">Edit profile</button>` : ""}
          ${!isSelf && state.profile ? friendshipControlsHtml(friendship, profileId, p, data.requestId || "") : ""}
          ${!isSelf && state.profile ? `<button type="button" class="text-action" data-report="account" data-target-id="${esc(profileId)}">Report account</button>` : ""}
          ${state.profile && friendship === "friends" ? `<button type="button" id="profilePopupMessage" class="secondary-action">Message</button>` : ""}
        </div>
      </div>
    </div>`;
  }
  function bindProfilePopupControls(profileId) {
    const edit = $("#profilePopupEdit"); if (edit) edit.onclick = () => { closeModal(); profileModal(); };
    const messageButton = $("#profilePopupMessage"); if (messageButton) messageButton.onclick = async () => { closeModal(); await startDirectMessage(profileId); };
    bindProfileFriendshipButtons(profileId);
  }
  function renderProfilePopup(profileId, data, token) {
    const p = data.profile || {};
    modal(p.displayName || p.name || "Profile", "", profilePopupBody(profileId, data, token));
    activeProfilePopup = { profileId, data: { ...data, profile: p }, token };
    bindProfilePopupControls(profileId);
  }
  async function openProfilePopup(profileId) {
    if (!profileId || accountBusy) return;
    const token = String(++profilePopupToken);
    modal("Loading profile…", "", `<div class="profile-popup profile-popup-loading" id="profilePopupRoot" data-profile-id="${esc(profileId)}" data-popup-request="${token}" role="status" aria-live="polite"><span class="profile-loading-spinner" aria-hidden="true"></span><p>Loading profile…</p></div>`);
    activeProfilePopup = { profileId, data: null, token };
    await refreshProfilePopup(profileId);
  }
  async function refreshProfilePopup(profileId) {
    const popup = activeProfilePopup, version = identityVersion;
    if (popup?.profileId !== profileId || $("#profilePopupRoot")?.dataset.popupRequest !== popup.token) return;
    const request = Symbol();
    popup.request = request;
    const current = () => popup === activeProfilePopup && version === identityVersion && popup.request === request &&
      $("#profilePopupRoot")?.dataset.popupRequest === popup.token;
    try {
      const query = `userId=${encodeURIComponent(profileId)}${state.profile ? "" : `&guestId=${encodeURIComponent(state.guest.id)}`}`;
      const data = await api(`/api/profile?${query}`);
      if (!current() || JSON.stringify(popup.data) === JSON.stringify(data)) return;
      renderProfilePopup(profileId, data, popup.token);
    } catch (error) {
      if (!current()) return;
      const status = Number(error?.status) || 0;
      if (popup.data && ![401, 403, 404].includes(status)) return;
      const root = $("#profilePopupRoot");
      popup.data = null;
      $("#modalTitle").textContent = "Profile";
      root.className = "profile-popup profile-popup-error";
      const message = String(error?.message || "That profile is not available.");
      const privateView = status === 403 && /private/i.test(message), missingView = status === 404;
      const heading = privateView ? "This profile is private" : status === 403 ? "This profile is not available" : missingView ? "Profile not found" : "We couldn't open this profile";
      const detail = privateView ? "This person limits who can view their profile." : missingView ? "This profile is not available. The account may have been removed." : message;
      const canRetry = status !== 403 && status !== 404;
      root.setAttribute("role", "alert");
      root.innerHTML = `<span class="profile-error-mark" aria-hidden="true">${status === 403 || missingView ? "🔒" : "!"}</span><h3>${esc(heading)}</h3><p>${esc(detail)}</p><div class="profile-actions">${canRetry ? `<button type="button" id="profilePopupRetry" class="secondary-action">Try again</button>` : ""}<button type="button" id="profilePopupClose" class="subtle-button">Close</button></div>`;
      if ($("#profilePopupRetry")) $("#profilePopupRetry").onclick = () => openProfilePopup(profileId);
      if ($("#profilePopupClose")) $("#profilePopupClose").onclick = () => closeModal();
    }
  }
  function friendshipControlsHtml(friendship, profileId, profileData, requestId = "") {
    if (friendship === "outgoing") return `<button type="button" data-profile-action="cancel" data-request-id="${esc(requestId || outgoingRequestId(profileId))}" class="secondary-action">Cancel request</button><button type="button" data-profile-action="block" class="danger-outline">Block</button>`;
    if (friendship === "incoming") {
      const id = requestId || incomingRequestId(profileId);
      return `<button type="button" data-profile-action="accept" data-request-id="${esc(id)}" class="submit-button">Accept</button><button type="button" data-profile-action="decline" data-request-id="${esc(id)}" class="secondary-action">Decline</button><button type="button" data-profile-action="block" class="danger-outline">Block</button>`;
    }
    if (friendship === "friends") return `<button type="button" data-profile-action="remove" class="danger-outline">Remove friend</button><button type="button" data-profile-action="block" class="danger-outline">Block</button>`;
    if (friendship === "blocked-by-you") return `<button type="button" data-profile-action="unblock" class="secondary-action">Unblock</button>`;
    if (friendship === "blocked") return `<p class="field-hint">This account is not available.</p>`;
    const allow = profileData?.privacy?.allowFriendRequests !== false;
    return `${allow ? `<button type="button" data-profile-action="request" class="submit-button">Add friend</button>` : "<p class=\"field-hint\">This account is not accepting friend requests.</p>"}<button type="button" data-profile-action="block" class="danger-outline">Block</button>`;
  }
  function outgoingRequestId(profileId) {
    const request = (state.social.outgoingRequests || []).find(item => item.to?.id === profileId);
    return request?.id || "";
  }
  function incomingRequestId(profileId) {
    const request = (state.social.incomingRequests || []).find(item => item.from?.id === profileId);
    return request?.id || "";
  }
  function bindProfileFriendshipButtons(profileId) {
    for (const button of $$("[data-profile-action]")) {
      button.onclick = async () => {
        if (socialActionBusy || accountBusy) return;
        const action = button.dataset.profileAction;
        const requestId = button.dataset.requestId || (action === "cancel" ? outgoingRequestId(profileId) : action === "accept" || action === "decline" ? incomingRequestId(profileId) : "");
        const errorNode = $("#profileActionError");
        if (errorNode) errorNode.textContent = "";
        const specs = {
          request: ["/api/friends/request", { userId: profileId }, "Friend request sent.", "outgoing", "Sending…"],
          cancel: ["/api/friends/cancel", { requestId }, "Friend request cancelled.", "none", "Cancelling…"],
          accept: ["/api/friends/accept", { requestId }, "Friend request accepted.", "friends", "Accepting…"],
          decline: ["/api/friends/decline", { requestId }, "Friend request declined.", "none", "Declining…"],
          remove: ["/api/friends/remove", { friendId: profileId }, "Friend removed.", "none", "Removing…"],
          block: ["/api/friends/block", { userId: profileId }, "Account blocked.", "blocked-by-you", "Blocking…"],
          unblock: ["/api/friends/unblock", { userId: profileId }, "Account unblocked.", "none", "Unblocking…"]
        };
        const spec = specs[action]; if (!spec) return;
        const [path, body, successMessage, nextFriendship, busyLabel] = spec;
        if ((action === "cancel" || action === "accept" || action === "decline") && !requestId) {
          if (errorNode) errorNode.textContent = "That request changed. Refreshing the profile…";
          await refreshProfilePopup(profileId); return;
        }
        const popup = activeProfilePopup;
        if (popup) popup.request = null;
        socialActionBusy = true;
        const all = $$("[data-profile-action]");
        for (const item of all) { item.disabled = true; if (item === button) { item.dataset.originalLabel = item.textContent; item.textContent = busyLabel; item.setAttribute("aria-busy", "true"); } }
        let result = null, failure = "";
        try {
          result = await api(path, { method: "POST", body: JSON.stringify(body) });
          if (result.social) applySocial(result.social);
        } catch (error) { failure = error?.message || "That action did not complete. Try again."; }
        finally { socialActionBusy = false; }
        if (failure || !result) {
          for (const item of all) { item.disabled = false; item.removeAttribute?.("aria-busy"); if (item === button && item.dataset.originalLabel) item.textContent = item.dataset.originalLabel; }
          if (errorNode) errorNode.textContent = failure || "That action did not complete. Try again.";
          return;
        }
        toast(successMessage);
        if (!popup || popup !== activeProfilePopup || $("#profilePopupRoot")?.dataset.popupRequest !== popup.token) return;
        if (action === "block") { closeModal(); return; }
        if (activeProfilePopup && activeProfilePopup.profileId === profileId && $("#profilePopupRoot")) {
          activeProfilePopup.data = { ...activeProfilePopup.data, friendship: nextFriendship, requestId: "" };
          renderProfilePopup(profileId, activeProfilePopup.data, activeProfilePopup.token);
          refreshProfilePopup(profileId);
        }
      };
    }
  }
  function forgetPartyLocally(partyId) {
    state.parties = state.parties.filter(item => item.id !== partyId);
    delete state.messages[partyId]; delete state.unread[partyId]; delete state.mentions[partyId]; delete drafts[partyId]; delete replyDrafts[partyId]; delete state.channelErrors[partyId];
    createdPartyInvites.delete(partyId);
    state.followingRooms = state.followingRooms.filter(id => id !== partyId);
  }
  function partyDeletionModal() {
    const party = state.parties.find(item => item.id === state.active);
    if (!party || !canManageParty(party)) return;
    modal("Remove this private party?", "Only a party used exclusively by you can be removed here. Shared conversations are protected. This permanently removes this party and its saved messages.", `<form id="partyDeleteForm"><label>Type the party name to confirm<input id="partyDeleteName" required maxlength="42" autocomplete="off" spellcheck="false" placeholder="${esc(party.name)}"></label><p id="partyDeleteError" class="auth-error" role="alert"></p><button class="submit-button danger-button">Delete my private party</button></form>`);
    $("#partyDeleteForm").onsubmit = async event => {
      event.preventDefault(); if (accountBusy) return;
      const form = event.currentTarget, errorField = form.querySelector("#partyDeleteError"), button = form.querySelector(".submit-button"), confirmation = $("#partyDeleteName").value;
      if (confirmation !== party.name) { errorField.textContent = "Type the party name exactly as shown."; return; }
      setAccountBusy(true); errorField.textContent = ""; button.textContent = "Deleting…"; let removed = false;
      try {
        await api("/api/parties/delete", { method: "POST", body: JSON.stringify({ id: party.id, confirmName: confirmation }) });
        if (state.voiceRoom === party.id || state.joiningVoice === party.id) await leaveVoice(true);
        clearTyping(); forgetPartyLocally(party.id);
        if (state.active === party.id) { state.active = "global"; restoreDraft(); enterMessageRoom("global"); setView("chat"); }
        save(); renderRoomList(); renderMessages(); removed = true;
      } catch (error) { if (form.isConnected) errorField.textContent = error.message; button.textContent = "Delete my private party"; }
      finally { setAccountBusy(false); }
      if (removed) { closeModal(); toast("Your private party was deleted."); }
    };
  }
  function accountDeletionModal() {
    if (!state.profile || !state.cleanupSupport) return;
    const accountId = state.profile.id;
    modal("Delete an unused account?", "This permanently removes your sign-in and profile. Accounts with saved messages, servers or private parties cannot be removed here. Delete your sole-use private parties first; shared spaces and other people's content are protected.", `<form id="accountDeleteForm"><label>Current password<input id="accountDeletePassword" type="password" required maxlength="128" autocomplete="current-password"></label><label>Type DELETE to confirm<input id="accountDeleteConfirm" required autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="DELETE"></label><p id="accountDeleteError" class="auth-error" role="alert"></p><button class="submit-button danger-button">Permanently delete unused account</button></form>`);
    $("#accountDeleteForm").onsubmit = async event => {
      event.preventDefault(); if (accountBusy) return;
      const form = event.currentTarget, errorField = form.querySelector("#accountDeleteError"), button = form.querySelector(".submit-button");
      const confirmation = $("#accountDeleteConfirm").value, password = $("#accountDeletePassword").value;
      if (confirmation !== "DELETE") { errorField.textContent = "Type DELETE to confirm."; return; }
      setAccountBusy(true); errorField.textContent = ""; button.textContent = "Deleting…"; let removed = false, synced = false;
      try {
        await api("/api/account/delete", { method: "POST", body: JSON.stringify({ password, confirmation }) });
        removed = true; synced = await refreshIdentity(null, true);
        delete draftBooks[`user-${accountId}`]; delete replyBooks[`user-${accountId}`]; delete unreadBooks[`user-${accountId}`]; delete followingBooks[`user-${accountId}`]; save();
      } catch (error) { if (form.isConnected) errorField.textContent = error.message; button.textContent = "Permanently delete unused account"; }
      finally { setAccountBusy(false); }
      if (removed) { closeModal(); toast(synced ? "Your unused account was deleted. You can continue as a guest." : "Your unused account was deleted. Conversations are reconnecting."); }
    };
  }
  async function refreshIdentity(profile, resetChannel = false) {
    clearTimeout(reconnectTimer); saveDraft(); clearTyping(); identityVersion++; state.sessionExpired = false; createdPartyInvites.clear(); state.stream?.close(); clearInterval(pollTimer);
    const version = identityVersion; let synced = false;
    if (state.voiceRoom || state.joiningVoice) await leaveVoice(true);
    if (version !== identityVersion) return false;
    state.profile = profile; state.voiceSelection = ""; if (resetChannel) state.active = "global"; chooseDrafts(profile);
    clearTimeout(socialRefreshTimer); socialRequestId++; state.social = emptySocial(); state.socialLoaded = false; state.socialError = ""; state.dmListOpen = false; addFriendDraft = ""; conversationReadAt.clear();
    state.messages = {}; state.parties = []; state.servers = []; state.members = [];
    const restored = unreadBook(draftIdentity); state.unread = restored.unread; state.mentions = restored.mentions; lastEventSeq = 0; lastHeartbeat = 0; lastMessageSync = 0;
    state.loading = true; setConnected(false, "Loading conversations…");
    updateIdentity(); renderRoomList(); renderMessages(); renderMembers();
    try { await bootstrap(); if (version !== identityVersion) return false; setView(state.view); if (version !== identityVersion) return false; synced = true; return true; }
    catch (error) {
      if (version !== identityVersion) return false;
      state.loading = false; state.channelErrors[state.active] = error.message; setConnected(false, "Reconnecting…"); renderMessages();
      reconnectTimer = setTimeout(() => { if (version === identityVersion) start(); }, 8000); return false;
    } finally { if (synced && version === identityVersion) connectLive(); }
  }
  async function signOut() {
    if (accountBusy) return; setAccountBusy(true);
    let signedOut = false, synced = false;
    try {
      saveDraft(); clearTyping();
      if (state.voiceRoom || state.joiningVoice) await leaveVoice(true);
      await api("/api/logout", { method: "POST", body: "{}" });
      signedOut = true; synced = await refreshIdentity(null, true);
    } catch (error) { toast(error.message); }
    finally { setAccountBusy(false); }
    if (signedOut) { closeModal(); toast(synced ? "Signed out." : "Signed out. Your conversations are reconnecting."); }
  }
  function renderMyStatus() {
    const account = state.profile;
    const status = !state.connected ? "offline" : account?.privacy?.showOnlineStatus === false ? "hidden" : account?.status || "online";
    const label = { idle: "Idle", dnd: "Do not disturb", offline: "Connecting…", hidden: "Invisible" }[status] || "Online";
    $("#profileButtonMeta").textContent = `${account ? "@" + (account.username || "member") : "Guest"} · ${label}`;
    $("#profileButtonAvatar").dataset.status = status;
  }
  function updateIdentity() {
    const signedIn = !!state.profile, display = signedIn ? state.profile.name : state.guest.name, emoji = signedIn ? (state.profile.emoji || "✦") : "✦";
    const avatarSrc = signedIn ? state.profile.avatarUrl : "";
    $("#identityHint").textContent = signedIn ? `Signed in as ${display}` : `Chatting as ${state.guest.name}`;
    $("#profileButtonAvatar").innerHTML = avatarHtml({ name: display, emoji, avatarUrl: avatarSrc }, { className: "avatar account-avatar", size: "lg" });
    $("#profileButtonName").textContent = display;
    renderMyStatus();
    $("#profileButton").setAttribute("aria-label", signedIn ? `Your account: ${display}` : "Your account");
    const topProfile = $("#topProfile");
    if (topProfile) {
      topProfile.classList.toggle("guest", !signedIn);
      topProfile.innerHTML = signedIn ? avatarHtml({ name: display, emoji, avatarUrl: avatarSrc }, { className: "avatar account-avatar", size: "sm" }) : "Sign in";
      topProfile.setAttribute("aria-label", signedIn ? `Your account: ${display}` : "Sign in");
      topProfile.setAttribute("title", signedIn ? `${display} · Your account` : "Sign in");
    }
    $("#discoverAccount").textContent = signedIn ? "Your profile" : "Sign in";
    const adminButton = $("#adminButton");
    if (adminButton) adminButton.classList.toggle("hidden", !(signedIn && state.profile?.isAdmin));
    $("#discoverIdentity").textContent = signedIn ? `Signed in as ${display}` : "You’re exploring as a guest.";
  }
  const originalTracks = [
    ["neon", "Neon Postcards", "Retro pop · 112 BPM", "neon-postcards.wav"],
    ["midnight", "Midnight Arcade", "Synthwave · 118 BPM", "midnight-arcade.wav"],
    ["dreamwave", "Dreamwave Radio", "Dream pop · 96 BPM", "dreamwave-radio.wav"],
    ["orbit", "Slow Orbit", "Ambient pop · 82 BPM", "slow-orbit.wav"]
  ];
  let displayedMusicDetails, displayedMusicPlayer;
  function setMusicLibrary(open) {
    const toggle = $("#musicToggle");
    const insideLibrary = $("#musicLibrary").contains(document.activeElement);
    $("#musicLibrary").classList.toggle("hidden", !open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Close" : "Share music";
    if (!open && insideLibrary) toggle.focus({ preventScroll: true });
    if (state.active === "music" && messageFollow.pinned) scrollToLatest(false);
  }
  let songDraftVersion = 0, sharingSong = false;
  function updateMusic(track) {
    if (track === undefined || Date.parse(track?.createdAt) < Date.parse(state.music?.createdAt)) return;
    let url;
    if (track) {
      try { url = new URL(track.url); } catch { /* Unusable saved track. */ }
      if (!url || !["http:", "https:"].includes(url.protocol)) {
        if (state.music) return;
        track = null;
        url = undefined;
      }
    }
    state.music = track;
    const note = $("#homeNote-music");
    if (note) {
      note.textContent = track?.title ? `♫ ${track.title}` : roomNotes.music[3];
      note.classList.toggle("playing", Boolean(track?.title));
      note.title = track?.title || "";
    }
    const details = track
      ? `<div class="current-track"><div><b>${esc(track.title)}</b><small>Shared by ${esc(track.submittedBy)}</small></div></div>`
      : '<div class="no-track"><b>Start the soundtrack</b><small>Pick a track or share a link.</small></div>';
    if (details !== displayedMusicDetails) {
      $("#musicTrack").innerHTML = details;
      displayedMusicDetails = details;
    }
    let player = "";
    if (url) {
      let yt = "";
      const path = url.pathname.split("/");
      if (url.hostname === "youtu.be") yt = path[1] || "";
      else if (/(^|\.)youtube\.com$/.test(url.hostname)) {
        const pathVideo = ["shorts", "live", "embed", "v"].includes(path[1]) ? path[2] : "";
        yt = pathVideo || url.searchParams.get("v") || "";
      }
      if (/^[\w-]{11}$/.test(yt)) player = `<iframe class="embed-player" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(yt)}?rel=0" title="Shared YouTube player" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
      else if (/(^|\.)soundcloud\.com$/.test(url.hostname)) player = `<iframe class="embed-player" src="https://w.soundcloud.com/player/?url=${encodeURIComponent(url.href)}&auto_play=false" title="Shared SoundCloud player" allow="autoplay"></iframe>`;
      else player = `<audio controls preload="metadata" aria-label="Shared audio player" src="${esc(url.href)}"></audio>`;
    }
    // The POST response and live update can describe the same track. Keep the
    // mounted player for the same source so playback and controls stay intact.
    if (player !== displayedMusicPlayer) {
      $("#musicPlayer").innerHTML = player;
      displayedMusicPlayer = player;
    }
  }
  async function shareOriginalTrack(id) {
    const original = originalTracks.find(([key]) => key === id);
    if (!original) return;
    const [, title, , file] = original, version = identityVersion;
    try {
      const result = await api("/api/music", { method: "POST", body: JSON.stringify({ title, url: new URL(`/media/${file}`, appOrigin).href, guestName: name() }) });
      if (identityVersion !== version) return;
      updateMusic(result.track);
      setMusicLibrary(false);
      toast(`Shared ${title} in Now Playing.`);
    } catch (error) { if (identityVersion === version) toast(error.message); }
  }
  async function shareMusic(event) {
    event.preventDefault();
    if (sharingSong) return;
    const form = event.currentTarget, button = form.querySelector("button");
    const version = identityVersion, draftVersion = songDraftVersion;
    const title = $("#musicTitle").value, url = $("#musicUrl").value;
    sharingSong = true;
    button.setAttribute("aria-disabled", "true");
    button.textContent = "Sharing…";
    try {
      const result = await api("/api/music", { method: "POST", body: JSON.stringify({ title: title.trim(), url: url.trim(), guestName: name() }) });
      if (identityVersion !== version) return;
      updateMusic(result.track);
      if (songDraftVersion === draftVersion) { form.reset(); setMusicLibrary(false); }
      toast("Song shared in Now Playing.");
    } catch (error) { if (identityVersion === version) toast(error.message); }
    finally {
      sharingSong = false;
      button.setAttribute("aria-disabled", "false");
      button.textContent = "Share song";
    }
  }
  function voiceTabRoom(rooms = allRooms().filter(item => item.type !== "conversation")) {
    return [state.voiceSelection, state.voiceRoom, state.joiningVoice, state.active].find(id => rooms.some(item => item.id === id)) || "global";
  }
  let voiceRoomListMarkup = "";
  function renderVoiceRooms() {
    const rooms = allRooms().filter(item => item.type !== "conversation"), selectedRoom = voiceTabRoom(rooms);
    const list = $("#voiceRoomList");
    const markup = rooms.map(item => {
      const selected = selectedRoom === item.id;
      const label = state.voiceRoom === item.id ? "In call" : selected ? "Selected" : "";
      const name = item.serverName ? `${item.serverName} / ${item.name}` : item.name;
      return `<button type="button" class="voice-room-option ${selected ? "selected" : ""}" data-voice-room="${esc(item.id)}" aria-pressed="${selected}" data-scene="${artFor(item.id)}"><span aria-hidden="true">${symbol(artFor(item.id),item.emoji || "✦")}</span><b>${esc(name)}</b>${label ? `<small>${label}</small>` : ""}</button>`;
    }).join("");
    if (markup === voiceRoomListMarkup) return;
    const focused = document.activeElement?.dataset?.voiceRoom;
    list.innerHTML = markup;
    voiceRoomListMarkup = markup;
    if (focused) [...list.querySelectorAll("[data-voice-room]")].find(button => button.dataset.voiceRoom === focused)?.focus({ preventScroll: true });
  }
  function selectVoiceRoom(id) {
    if (!allRooms().some(item => item.id === id && item.type !== "conversation")) return;
    if (state.voiceSelection !== id && !state.voiceRoom) state.voiceError = "";
    state.voiceSelection = id;
    setView("voice");
  }
  function renderHeader() {
    const current = room(state.active), details = info[state.active] || [current.name, current.topic || "Come in and say hello.", current.emoji || "✦"];
    const headings = { discover: ["Explore", "TurboChat", "✳"], people: ["Your people", "See who’s online and invite friends.", "♧"], voice: ["Voice chat", "Choose a room and join when you’re ready.", "◖"] };
    let heading;
    if (state.view === "dms") {
      const conv = activeConversation();
      if (conv) {
        const other = conv.type === "dm" ? (conv.members || []).find(member => !member.you) : null;
        heading = [conv.name, conv.type === "group" ? `Private group · ${(conv.members || []).length} members` : (other?.online ? "Online now" : "Offline"), conv.emoji || "✉"];
      } else heading = ["Direct messages", "Private conversations with your friends.", "✉"];
    } else heading = headings[state.view] || details;
    $("#channelTitle").textContent = heading[0]; $("#channelSubtitle").textContent = heading[1];
    const icon = state.view === "chat" ? artFor(state.active) : state.view;
    $("#channelGlyph").innerHTML = symbol(icon, heading[2]);
    $("#channelGlyph").dataset.scene = icon;
  }
  // Keep private room IDs and invite links out of the URL. Only restore destinations
  // still available to the same identity in this tab.
  function recordNavigation(replace = false) {
    if (restoringNavigation || state.loading || !draftsResolved || typeof history.pushState !== "function") return;
    const view = state.view, list = !!dmListCoversChat();
    const channel = view === "voice" ? voiceTabRoom() :
      view === "chat" || (view === "dms" && !list && activeConversation()) ? state.active : "";
    const previous = history.state?.turboChat;
    if (previous?.scope === historyScope && previous.view === view && previous.channel === channel && previous.list === list) return;
    const method = replace || previous?.scope !== historyScope ? "replaceState" : "pushState";
    try {
      history[method]({ ...history.state, turboChat: { scope: historyScope, view, channel, list } }, "");
    } catch { /* Some embedded browsers limit writes to session history. */ }
  }
  function restoreNavigation(event) {
    const route = event.state?.turboChat;
    if (!route || state.loading || !draftsResolved) return;
    if ($("#modalRoot").childElementCount) {
      closeModal();
      if ($("#modalRoot").childElementCount) { recordNavigation(); return; }
    }
    const target = route.scope === historyScope ? allRooms().find(item => item.id === route.channel) : null;
    restoringNavigation = true;
    try {
      if (route.scope !== historyScope) setView("discover");
      else if (route.view === "voice" && target && target.type !== "conversation") selectVoiceRoom(target.id);
      else if (route.view === "dms" && route.list) setView("dms", { openList: true });
      else if (route.view === "dms" && target?.type === "conversation") selectChannel(target.id);
      else if (route.view === "chat" && target && !["voice", "conversation"].includes(target.type)) selectChannel(target.id);
      else if (route.view === "people" || route.view === "dms") setView(route.view);
      else setView("discover");
    } finally {
      restoringNavigation = false; recordNavigation(true);
    }
  }
  function setView(view, { openList } = {}) {
    if (!["discover", "chat", "people", "voice", "dms"].includes(view)) return;
    navigationGeneration++;
    const previousView = state.view;
    rememberRoom();
    if (view === "chat" && isConversationChannel(state.active)) {
      const roomId = allRooms().some(item => item.id === lastTextRoom && !["voice", "conversation"].includes(item.type)) ? lastTextRoom : "global";
      saveDraft(); clearTyping();
      state.active = roomId; enterMessageRoom(roomId); restoreDraft(); renderRoomList();
      loadChannel(roomId);
    }
    if (previousView !== view) state.voiceMobileOpen = false;
    state.view = view;
    state.dmListOpen = view === "dms" && (openList ?? (previousView !== "dms" || state.dmListOpen === true));
    $(".main-panel").dataset.view = view;
    for (const button of $$(".sidebar .space-row[data-channel]")) {
      if (view === "chat" && button.dataset.channel === state.active) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    save(); syncDMLayout(); renderHeader();
    if (view === "dms") {
      if (activeConversation()) markConversationRead(state.active);
      else resumeConversation();
      renderConversations(); refreshSocial({ silent: true });
    }
    if (view === "chat" && (state.unread[state.active] || state.mentions[state.active])) { delete state.unread[state.active]; delete state.mentions[state.active]; save(); renderRoomList(); }
    $("#chatView").classList.toggle("hidden", !["chat", "dms"].includes(view));
    ["discover", "people", "voice"].forEach(name => $(`#${name}View`).classList.toggle("hidden", name !== view));
    $$('button[data-view]').forEach(button => { button.classList.toggle("active", button.dataset.view === view); button.setAttribute("aria-pressed", String(button.dataset.view === view)); });
    if (view === "voice") renderVoice();
    recordNavigation();
    if (["chat", "dms"].includes(view)) { renderMessages(); updateComposer(); }
    updateJumpLatest();
    if (["chat", "dms"].includes(view) && !["chat", "dms"].includes(previousView)) {
      if (messageFollow.pinned) scrollToLatest(false);
      else restoreReadingAnchor(messageFollow.anchor);
    }
  }
  function voiceRouteProblem() {
    for (const pc of voicePeers.values()) {
      if (pc.connectionState === "connected" || pc.signalingState === "closed") continue;
      // A remote track can exist even when the browser found no usable route.
      const sdp = pc.localDescription?.sdp;
      if (pc.iceGatheringState === "complete" && sdp && !/^a=candidate:/m.test(sdp)) {
        return "No voice connection on this network. Try another network and reconnect.";
      }
      if (pc.__orbitTimedOut || pc.connectionState === "failed") return "Couldn’t reach the other caller. Try reconnecting.";
    }
    return "";
  }
  function renderVoice() {
    const joined = Boolean(state.voiceRoom);
    const sideRoom = state.voiceRoom || state.joiningVoice || state.active;
    const tabRoom = voiceTabRoom();
    const showTabControls = joined && state.voiceRoom === tabRoom;
    const otherCall = joined && !showTabControls;
    const others = state.voiceMembers.filter(item => item.peerId !== state.peerId).length;
    const relayReady = relaySocket && relaySocket.readyState === window.WebSocket?.OPEN;
    const peerAudioReady = [...voicePeers.values()].some(peer => peer.connectionState === "connected");
    const audioReady = joined && (usePolling ? peerAudioReady : relayReady);
    const routeProblem = joined && usePolling && !peerAudioReady ? voiceRouteProblem() : "";
    const warning = state.voiceError || routeProblem;
    let audioLabel = "Connecting audio…";
    if (audioReady) audioLabel = "Voice connected";
    else if (usePolling) audioLabel = others ? "Connecting to callers…" : "Waiting for someone";
    if (!state.connected) audioLabel = "Chat reconnecting";
    else if (warning) audioLabel = "Voice needs attention";
    const roomRoster = others ? `${others} ${others === 1 ? "person" : "people"} here` : "waiting for someone";
    let status = "Join voice to start talking";
    if (warning) status = warning;
    else if (state.joiningVoice) status = `Joining ${room(state.joiningVoice).name}…`;
    else if (joined) status = audioReady && state.connected ? `${audioLabel} · ${roomRoster}` : audioLabel;
    else if (!state.connected) status = "Connect to chat first";
    const participants = joined ? state.voiceMembers.map(item => {
      const self = item.peerId === state.peerId;
      const muted = self ? state.muted || state.deafened : item.muted || item.deafened;
      return `<span class="voice-person${muted ? " muted" : ""}">${avatarHtml({ name: item.name, emoji: item.emoji, avatarUrl: item.avatarUrl }, { className: "voice-avatar avatar", size: "xs", profileId: item.profileId || "" })}<span class="voice-name">${esc(item.name)}${self ? " (you)" : ""}</span>${muted ? '<span class="voice-muted" aria-label="Muted" title="Muted">⌁</span>' : ""}</span>`;
    }).join("") : "";
    const unavailable = Boolean(state.joiningVoice) || (!state.connected && !joined);
    const joinLabel = state.joiningVoice ? "Joining…" : joined ? "Leave voice" : "Join voice";
    const muteLabel = state.muted ? "Unmute" : "Mute";
    const deafenLabel = state.deafened ? "Undeafen" : "Deafen";

    $("#voiceRoomName").textContent = `${room(sideRoom).name} voice`;
    $("#voiceToggle").textContent = joinLabel;
    $("#voiceToggle").disabled = unavailable;
    $("#voiceMute").classList.toggle("hidden", !joined);
    $("#voiceDeafen").classList.toggle("hidden", !joined);
    $("#voiceMute").textContent = muteLabel;
    $("#voiceDeafen").textContent = deafenLabel;
    $("#voiceStatus").textContent = status;
    $("#voiceDot").classList.toggle("active", joined && !warning && state.connected);
    $("#mobileVoiceCount").textContent = state.voiceMembers.length;
    $("#rightPanel").classList.toggle("mobile-open", state.voiceMobileOpen);
    $("#voiceParticipants").innerHTML = participants;
    $("#mobileVoice").setAttribute("aria-expanded", String(state.voiceMobileOpen));
    $("#mobileVoice").setAttribute("aria-label", state.voiceMobileOpen ? "Hide members and voice controls" : "Show members and voice controls");
    $("#mobileVoice").classList.toggle("joined", joined);

    $("#voiceArt").dataset.scene = artFor(tabRoom) || "community";
    $("#voiceTabLabel").textContent = !showTabControls ? "SELECTED ROOM" : warning ? "AUDIO ISSUE" : "IN CALL";
    $("#voiceTabRoomName").textContent = `${room(tabRoom).name} voice`;
    $("#voiceTabStatus").textContent = otherCall ? `You’re in ${room(state.voiceRoom).name}. Leave that call to join this room.` : status;
    $("#voiceTabRetry").classList.toggle("hidden", !showTabControls || !routeProblem || !state.connected);
    $("#voiceTabDot").classList.toggle("active", showTabControls && !warning && state.connected);
    $("#voiceTabParticipants").innerHTML = (showTabControls && participants) || `<p>${showTabControls ? "Waiting for someone to join." : otherCall ? "Your current call is still open." : "Your call starts when you join."}</p>`;
    $("#voiceTabJoin").textContent = otherCall ? "Leave current call" : joinLabel;
    $("#voiceTabJoin").disabled = unavailable;
    $("#voiceTabMute").classList.toggle("hidden", !showTabControls);
    $("#voiceTabDeafen").classList.toggle("hidden", !showTabControls);
    $("#voiceTabMute").textContent = muteLabel;
    $("#voiceTabDeafen").textContent = deafenLabel;
    $(".voice-wave").classList.toggle("is-active", showTabControls && state.connected && !state.muted && !state.deafened && !warning && (!others || audioReady));

    $("#voiceDock").classList.toggle("hidden", !joined);
    $("#voiceDock").classList.toggle("voice-warning", joined && Boolean(warning || !state.connected));
    $("#voiceDockRoom").textContent = joined ? room(state.voiceRoom).name : "";
    let dockStatus = audioLabel;
    if (joined && state.connected && !warning) {
      if (state.deafened) dockStatus = "Deafened";
      else if (state.muted) dockStatus = "Mic muted";
    }
    $("#voiceDockStatus").textContent = joined ? dockStatus : "";
    $("#voiceDockMute").textContent = muteLabel;
    $("#voiceDockMute").setAttribute("aria-label", `${muteLabel} microphone`);
    $("#voiceDockMute").setAttribute("aria-pressed", String(state.muted));
    $("#phoneVoiceTab").classList.toggle("joined", joined);
    renderVoiceRooms();
  }
  function voiceSocketUrl() {
    const base = new URL(appOrigin);
    const url = new URL("/api/voice/audio", base); url.protocol = base.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("room", state.voiceRoom); url.searchParams.set("peerId", state.peerId); url.searchParams.set("guestId", state.guest.id); return url.href;
  }
  async function captureVoiceMic() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 }, sampleSize: { ideal: 16 },
      echoCancellation: true, noiseSuppression: true, autoGainControl: true
    } });
    for (const track of stream.getAudioTracks()) track.contentHint = "speech";
    return stream;
  }
  const voiceDecoder = new TextDecoder();
  // Realm-safe check: audio buffers can cross window or worker boundaries.
  const isArrayBuffer = value => Object.prototype.toString.call(value) === "[object ArrayBuffer]";
  function decodeVoicePacket(buffer) {
    if (!isArrayBuffer(buffer) || buffer.byteLength < 10) return null;
    const view = new DataView(buffer), idLength = view.getUint16(0, false);
    if (buffer.byteLength < 2 + idLength + 6) return null;
    const from = voiceDecoder.decode(new Uint8Array(buffer, 2, idLength));
    const offset = 2 + idLength, rate = view.getUint32(offset, true), start = offset + 4;
    // A peer ID with an odd byte length leaves the samples on an odd offset; copy them to align.
    const samples = start % 2 ? new Int16Array(buffer.slice(start)) : new Int16Array(buffer, start);
    if (!rate || !samples.length) return null;
    return { from, rate, samples };
  }
  function receiveAudio(buffer) {
    if (!audioContext || !outputGain) return;
    const packet = decodeVoicePacket(buffer);
    if (!packet) return;
    const { from, rate, samples } = packet;
    const audio = audioContext.createBuffer(1, samples.length, rate), channel = audio.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = audioContext.createBufferSource(); source.buffer = audio; source.connect(outputGain);
    const start = Math.max(audioContext.currentTime + .04, outputSchedule.get(from) || 0); source.start(start); outputSchedule.set(from, start + audio.duration);
  }
  function sendAudio(event) {
    const output = event.outputBuffer.getChannelData(0); output.fill(0);
    if (!relaySocket || relaySocket.readyState !== WebSocket.OPEN || state.muted || state.deafened) return;
    const input = event.inputBuffer.getChannelData(0), step = audioContext.sampleRate / VOICE_SAMPLE_RATE, count = Math.floor(input.length / step);
    if (!count) return;
    const packet = new ArrayBuffer(4 + count * 2), view = new DataView(packet); view.setUint32(0, VOICE_SAMPLE_RATE, true);
    for (let i = 0; i < count; i++) {
      const position = i * step, index = Math.floor(position), fraction = position - index;
      const sample = input[index] * (1 - fraction) + (input[Math.min(index + 1, input.length - 1)] || 0) * fraction;
      view.setInt16(4 + i * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
    }
    relaySocket.send(packet);
  }
  function connectVoiceAudio() {
    relaySocket = new WebSocket(voiceSocketUrl()); relaySocket.binaryType = "arraybuffer";
    relaySocket.onopen = () => { state.voiceError = ""; renderVoice(); };
    relaySocket.onmessage = event => receiveAudio(event.data);
    relaySocket.onerror = () => { if (state.voiceRoom) { state.voiceError = "Voice audio could not connect. Check this server’s network access."; renderVoice(); } };
    relaySocket.onclose = () => { if (state.voiceRoom) { state.voiceError = "Voice audio disconnected. Leave and rejoin voice."; renderVoice(); } };
    micSource = audioContext.createMediaStreamSource(mic); micProcessor = audioContext.createScriptProcessor(1024, 1, 1);
    outputGain = audioContext.createGain(); outputGain.gain.value = state.deafened ? 0 : 1; outputGain.connect(audioContext.destination);
    micProcessor.onaudioprocess = sendAudio; micSource.connect(micProcessor); micProcessor.connect(audioContext.destination);
  }
  let voiceJoinAttempt = null, voicePresenceRequest = null, pendingVoiceLeave = null;
  let voiceConnectionGeneration = 0;

  async function requestVoiceJoin(details) {
    try { return await api("/api/voice/join", { method: "POST", body: JSON.stringify(details) }); }
    catch (error) {
      if (error.status !== 409) throw error;
      // Another caller held this peer slot. Take a fresh peer ID and try once.
      details.peerId = state.peerId = crypto.randomUUID();
      return api("/api/voice/join", { method: "POST", body: JSON.stringify(details) });
    }
  }
  async function refreshVoicePresence() {
    if (!state.voiceRoom || Date.now() - lastVoiceHeartbeat <= 5000 || voicePresenceRequest) return;
    const roomId = state.voiceRoom, version = identityVersion, generation = voiceConnectionGeneration;
    const current = () => version === identityVersion && generation === voiceConnectionGeneration && state.voiceRoom === roomId;
    const request = requestVoiceJoin({ room: roomId, peerId: state.peerId, guestId: state.guest.id, guestName: name() });
    voicePresenceRequest = request;
    try {
      const result = await request;
      if (!current()) return;
      lastVoiceHeartbeat = Date.now();
      await connectToVoiceMembers(result.participants || []);
    } catch (error) {
      if (current()) throw error;
    } finally {
      if (voicePresenceRequest === request) voicePresenceRequest = null;
    }
  }
  function closeVoiceContext(context) {
    return context && context.state !== "closed" ? context.close().catch(() => {}) : Promise.resolve();
  }
  function disposeVoiceAttempt(attempt) {
    if (!attempt) return;
    attempt.stream?.getTracks().forEach(track => track.stop());
    attempt.stream = null;
    const context = attempt.context;
    attempt.context = null;
    return closeVoiceContext(context);
  }
  async function retryVoiceConnection() {
    const selected = state.voiceRoom, version = identityVersion;
    if (!selected || voiceTabRoom() !== selected || !voiceRouteProblem()) return;
    const settings = { muted: state.muted, deafened: state.deafened };
    const generation = voiceConnectionGeneration + 1;
    await leaveVoice(true);
    if (voiceConnectionGeneration !== generation || identityVersion !== version || state.voiceRoom ||
        state.joiningVoice || !state.connected || voiceTabRoom() !== selected || state.view !== "voice") return;
    state.peerId = crypto.randomUUID();
    await joinVoice("tab", settings);
  }
  async function joinVoice(origin = "sidebar", settings = null) {
    if (state.voiceRoom) return leaveVoice();
    if (voiceJoinAttempt) return;
    if (!state.connected) return toast("Wait for chat to reconnect before joining voice.");
    if (!navigator.mediaDevices?.getUserMedia) return toast("Microphone access needs HTTPS or localhost.");
    if (usePolling && !window.RTCPeerConnection) return toast("This browser does not support secure WebRTC voice.");

    const roomId = origin === "tab" ? voiceTabRoom() : state.active;
    if (!allRooms().some(item => item.id === roomId)) return toast("This voice room is no longer available.");
    const version = identityVersion;
    const details = { room: roomId, peerId: state.peerId, guestId: state.guest.id, guestName: name() };
    const attempt = { details, context: null, stream: null, request: null };
    const current = () => voiceJoinAttempt === attempt && version === identityVersion && state.connected;
    voiceJoinAttempt = attempt;
    state.joiningVoice = roomId;
    state.voiceError = "";
    renderVoice();
    try {
      if (!usePolling) {
        attempt.context = new AudioContext();
        await attempt.context.resume();
        if (!current()) return;
      }
      attempt.stream = await captureVoiceMic();
      if (!current()) return;
      if (pendingVoiceLeave) await pendingVoiceLeave;
      if (!current()) return;
      attempt.request = requestVoiceJoin(details);
      const result = await attempt.request;
      if (!current()) {
        if (voiceJoinAttempt === attempt) await leaveVoice(true);
        return;
      }
      mic = attempt.stream;
      if (settings) {
        state.muted = settings.muted;
        state.deafened = settings.deafened;
        for (const track of mic.getAudioTracks()) track.enabled = !state.muted && !state.deafened;
      }
      audioContext = attempt.context;
      attempt.stream = null;
      attempt.context = null;
      state.voiceRoom = roomId;
      state.joiningVoice = false;
      state.voiceMembers = result.participants || [];
      lastVoiceHeartbeat = Date.now();
      if (usePolling) {
        blockedVoicePeers.clear();
        if (settings?.muted || settings?.deafened) {
          await setVoiceDevice();
          if (!current()) return;
        }
        await connectToVoiceMembers(state.voiceMembers);
      } else {
        connectVoiceAudio();
        renderVoice();
      }
    } catch (error) {
      if (voiceJoinAttempt !== attempt) return;
      const cleanup = leaveVoice(true);
      if (version === identityVersion) {
        const messages = {
          NotAllowedError: "Allow microphone access in your browser, then join again.",
          NotFoundError: "No microphone found. Connect a microphone, then join again.",
          NotReadableError: "Your microphone is busy. Close other audio apps and try again."
        };
        state.voiceError = messages[error.name] || error.message;
        renderVoice();
        toast(state.voiceError);
      }
      await cleanup;
    } finally {
      if (voiceJoinAttempt === attempt) {
        voiceJoinAttempt = null;
        state.joiningVoice = false;
        renderVoice();
      }
      await disposeVoiceAttempt(attempt);
    }
  }
  async function leaveVoice(silent = false) {
    voiceConnectionGeneration++;
    const attempt = voiceJoinAttempt;
    const previous = state.voiceRoom || state.joiningVoice;
    const details = attempt?.details || { room: previous, peerId: state.peerId, guestId: state.guest.id };
    const pendingUpdate = voicePresenceRequest || attempt?.request;
    if (state.voiceRoom || attempt?.request) {
      const sendLeave = () => api("/api/voice/leave", { method: "POST", body: JSON.stringify(details) }).catch(() => {});
      const request = pendingUpdate ? pendingUpdate.catch(() => {}).then(sendLeave) : sendLeave();
      pendingVoiceLeave = request;
      request.finally(() => { if (pendingVoiceLeave === request) pendingVoiceLeave = null; });
    }

    voiceJoinAttempt = null;
    state.voiceRoom = "";
    state.joiningVoice = false;
    state.voiceMembers = [];
    state.muted = false;
    state.deafened = false;
    state.voiceError = "";
    lastVoiceHeartbeat = 0;
    for (const pc of voicePeers.values()) {
      closeVoicePeer(pc);
    }
    voicePeers.clear();
    pendingIce.clear();
    voiceSignalQueues.clear();
    incomingVoiceSignals.clear();
    blockedVoicePeers.clear();
    $("#remoteAudio").replaceChildren();
    const socket = relaySocket;
    relaySocket = null;
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.close();
    }
    micProcessor?.disconnect();
    micSource?.disconnect();
    outputGain?.disconnect();
    micProcessor = null;
    micSource = null;
    outputGain = null;
    mic?.getTracks().forEach(track => track.stop());
    mic = null;
    const context = audioContext;
    audioContext = null;
    outputSchedule.clear();
    renderVoice();
    if (!silent && previous) toast("You left voice.");
    await Promise.all([disposeVoiceAttempt(attempt), closeVoiceContext(context), pendingVoiceLeave]);
  }
  async function setVoiceDevice() {
    mic?.getAudioTracks().forEach(track => track.enabled = !state.muted && !state.deafened); if (outputGain) outputGain.gain.value = state.deafened ? 0 : 1; $("#remoteAudio").querySelectorAll("audio").forEach(audio => audio.muted = state.deafened); renderVoice();
    if (!state.voiceRoom) return;
    try { await api("/api/voice/state", { method: "POST", body: JSON.stringify({ room: state.voiceRoom, peerId: state.peerId, muted: state.muted, deafened: state.deafened, guestId: state.guest.id }) }); } catch (error) { toast(error.message); }
  }
  async function sendVoiceSignal(targetId, signal) {
    const generation = voiceConnectionGeneration;
    const room = state.voiceRoom;
    const previous = voiceSignalQueues.get(targetId) || Promise.resolve();
    const next = previous.catch(() => {}).then(() => {
      if (!room || generation !== voiceConnectionGeneration) return;
      return api("/api/voice/signal", { method: "POST", body: JSON.stringify({ room, peerId: state.peerId, targetId, signal, guestId: state.guest.id }) });
    });
    voiceSignalQueues.set(targetId, next);
    try { await next; } finally { if (voiceSignalQueues.get(targetId) === next) voiceSignalQueues.delete(targetId); }
  }
  function closeVoicePeer(pc) {
    clearTimeout(pc.__orbitOfferRetry);
    clearTimeout(pc.__orbitConnectTimer);
    pc.close();
  }
  function waitForIceGathering(pc) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise(resolve => {
      // Give the initial description a short window for candidates. Any late
      // ones follow it on the same ordered signaling queue.
      const timeout = setTimeout(finish, 1200);
      function finish() { clearTimeout(timeout); pc.removeEventListener("icegatheringstatechange", onState); resolve(); }
      function onState() { if (pc.iceGatheringState === "complete") finish(); }
      pc.addEventListener("icegatheringstatechange", onState);
    });
  }
  async function connectToVoiceMembers(participants) {
    const generation = voiceConnectionGeneration;
    const now = Date.now();
    for (const [peerId, expiresAt] of blockedVoicePeers) if (expiresAt <= now) blockedVoicePeers.delete(peerId);
    const liveParticipants = (participants || []).filter(item => !blockedVoicePeers.has(item.peerId));
    const activePeers = new Set(liveParticipants.map(item => item.peerId));
    for (const [peerId, pc] of voicePeers) if (!activePeers.has(peerId)) {
      closeVoicePeer(pc); voicePeers.delete(peerId); pendingIce.delete(peerId); outputSchedule.delete(peerId);
      document.querySelector(`[data-peer-audio="${CSS.escape(peerId)}"]`)?.remove();
    }
    state.voiceMembers = liveParticipants; renderVoice();
    for (const participant of liveParticipants) {
      if (generation !== voiceConnectionGeneration || !state.voiceRoom) return;
      if (participant.peerId === state.peerId) continue;
      // One side creates the offer, even when both users join at nearly the same time.
      try { await connectVoicePeer(participant.peerId, state.peerId > participant.peerId); }
      catch (error) {
        if (generation !== voiceConnectionGeneration) return;
        if (error.status !== 409) throw error;
        dropVoicePeer(participant.peerId);
      }
    }
  }
  function dropVoicePeer(peerId) {
    const pc = voicePeers.get(peerId); if (pc) { closeVoicePeer(pc); }
    voicePeers.delete(peerId); pendingIce.delete(peerId); voiceSignalQueues.delete(peerId); incomingVoiceSignals.delete(peerId); outputSchedule.delete(peerId);
    // A 409 can also mean the other join was lost in a concurrent hosted store write.
    // Retry after the next heartbeat instead of suppressing the peer for a long time.
    blockedVoicePeers.set(peerId, Date.now() + 4500);
    state.voiceMembers = state.voiceMembers.filter(item => item.peerId !== peerId);
    document.querySelector(`[data-peer-audio="${CSS.escape(peerId)}"]`)?.remove(); renderVoice();
  }
  async function connectVoicePeer(peerId, offerer) {
    if (voicePeers.has(peerId) || !mic) return voicePeers.get(peerId);
    const pc = new RTCPeerConnection({ iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" },
      { urls: "stun:stun.cloudflare.com:53" }
    ] });
    voicePeers.set(peerId, pc);
    const current = () => state.voiceRoom && voicePeers.get(peerId) === pc;
    for (const track of mic.getTracks()) {
      const sender = pc.addTrack(track, mic);
      if (track.kind === "audio" && sender.setParameters) {
        try {
          const parameters = sender.getParameters();
          parameters.encodings ||= [{}];
          parameters.encodings[0].maxBitrate = 64000;
          await sender.setParameters(parameters);
        } catch { /* Keep the browser's default Opus settings if tuning is unsupported. */ }
      }
    }
    if (!current()) return;
    pc.__orbitConnectTimer = setTimeout(() => {
      if (!current() || pc.connectionState === "connected") return;
      pc.__orbitTimedOut = true;
      renderVoice();
    }, 20000);
    pc.onicegatheringstatechange = () => { if (current()) renderVoice(); };
    pc.onicecandidate = event => {
      const candidate = event.candidate;
      if (!current() || !candidate?.candidate || !pc.__orbitSentSDP || pc.__orbitSentSDP.includes(candidate.candidate)) return;
      sendVoiceSignal(peerId, { candidate }).catch(error => {
        if (current() && error.status === 409) dropVoicePeer(peerId);
      });
    };
    pc.ontrack = event => {
      if (!current()) return;
      let audio = document.querySelector(`[data-peer-audio="${CSS.escape(peerId)}"]`);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.playsInline = true;
        audio.dataset.peerAudio = peerId;
        audio.muted = state.deafened;
        $("#remoteAudio").append(audio);
      }
      audio.srcObject = event.streams[0] || new MediaStream([event.track]);
      audio.play().catch(() => {
        if (!current()) return;
        state.voiceError = "Voice connected. Tap the page once to enable audio playback.";
        renderVoice();
      });
    };
    pc.onconnectionstatechange = () => {
      if (!current()) return;
      if (pc.connectionState === "connected") {
        clearTimeout(pc.__orbitOfferRetry);
        clearTimeout(pc.__orbitConnectTimer);
        pc.__orbitTimedOut = false;
      } else if (pc.connectionState === "disconnected") {
        // Brief Wi-Fi handoffs can recover on their own.
        clearTimeout(pc.__orbitConnectTimer);
        pc.__orbitConnectTimer = setTimeout(() => {
          if (!current() || pc.connectionState !== "disconnected") return;
          pc.__orbitTimedOut = true;
          renderVoice();
        }, 5000);
      }
      renderVoice();
    };
    if (offerer) {
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer); await waitForIceGathering(pc);
      if (!current()) return;
      const description = pc.localDescription;
      pc.__orbitSentSDP = description.sdp;
      try { await sendVoiceSignal(peerId, { description }); }
      catch (error) { if (error.status !== 409) throw error; }
      scheduleVoiceOfferRetry(peerId, pc, description);
    }
    return pc;
  }
  function scheduleVoiceOfferRetry(peerId, pc, description, attempt = 0) {
    clearTimeout(pc.__orbitOfferRetry);
    if (attempt >= 8 || pc.remoteDescription || pc.signalingState === "closed") return;
    pc.__orbitOfferRetry = setTimeout(async () => {
      if (!state.voiceRoom || voicePeers.get(peerId) !== pc || pc.remoteDescription || pc.signalingState === "closed") return;
      try { await sendVoiceSignal(peerId, { description }); }
      catch (error) { if (error.status !== 409) { state.voiceError = error.message; renderVoice(); } }
      scheduleVoiceOfferRetry(peerId, pc, description, attempt + 1);
    }, 2200);
  }
  const incomingVoiceSignals = new Map();
  async function handleVoiceSignal(event) {
    // Process one peer's offers, answers, and candidates in arrival order. A retried
    // offer can produce a second answer while the first is still being applied.
    const generation = voiceConnectionGeneration;
    const previous = incomingVoiceSignals.get(event.from) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => generation === voiceConnectionGeneration ? applyVoiceSignal(event) : undefined);
    incomingVoiceSignals.set(event.from, task);
    try { return await task; }
    finally { if (incomingVoiceSignals.get(event.from) === task) incomingVoiceSignals.delete(event.from); }
  }
  async function applyVoiceSignal(event) {
    if (event.room !== state.voiceRoom) return;
    const signal = event.signal || {}; let pc = voicePeers.get(event.from);
    if (!pc && signal.description?.type === "offer") pc = await connectVoicePeer(event.from, false);
    if (!pc || pc.signalingState === "closed") return;
    const description = signal.description;
    if (description) {
      const type = description.type;
      if (type === "offer") {
        // The caller retried the same offer: resend the answer already prepared for it.
        if (pc.remoteDescription?.sdp === description.sdp && pc.localDescription?.type === "answer") {
          await sendVoiceSignal(event.from, { description: pc.localDescription }); return;
        }
        if (pc.signalingState !== "stable") return;
        await pc.setRemoteDescription(description);
        const answer = await pc.createAnswer(); await pc.setLocalDescription(answer); await waitForIceGathering(pc);
        if (voicePeers.get(event.from) !== pc || pc.signalingState === "closed") return;
        pc.__orbitSentSDP = pc.localDescription.sdp;
        await sendVoiceSignal(event.from, { description: pc.localDescription });
      } else if (type === "answer") {
        clearTimeout(pc.__orbitOfferRetry);
        // A retried offer can produce a second answer after the first one completed.
        if (pc.signalingState === "have-local-offer") await pc.setRemoteDescription(description);
        else if (pc.signalingState !== "stable" || pc.remoteDescription?.type !== "answer") return;
      } else return;
      const queued = pendingIce.get(event.from) || []; pendingIce.delete(event.from);
      for (const candidate of queued) await Promise.resolve(pc.addIceCandidate(candidate)).catch(() => {});
    }
    if (signal.candidate) {
      if (pc.remoteDescription) await Promise.resolve(pc.addIceCandidate(signal.candidate)).catch(() => {});
      else { const queued = pendingIce.get(event.from) || []; queued.push(signal.candidate); pendingIce.set(event.from, queued); }
    }
  }
  function showRules() { modal("A small promise to each other.", "TurboChat works best when everyone gets to be a person here.", `<ul class="rules"><li>Be curious before you judge. People arrive with different stories.</li><li>Make room for quieter voices. A thoughtful reply goes a long way.</li><li>Keep personal information personal. Share only what feels right to you.</li><li>If someone asks you to stop, let the conversation breathe.</li></ul>`); }
  function search() {
    modal("Find a conversation", "Search rooms, servers, DMs, or recent messages.", `<input id="searchInput" class="search-input" aria-label="Search rooms and messages" aria-controls="searchResults" placeholder="Type a name or keyword…" autocomplete="off"><div class="search-tabs"><button class="active" data-search-mode="rooms" aria-pressed="true">Rooms</button><button data-search-mode="messages" aria-pressed="false">Messages</button></div><p id="searchStatus" class="search-status" role="status"></p><button id="searchRetry" class="subtle-button search-retry hidden" type="button">Retry unavailable rooms ↻</button><div id="searchResults" class="search-results" aria-live="polite" aria-busy="false"></div>`);
    let mode = "rooms", historyPromise = null, historyRequested = false, loading = false;
    const generation = modalGeneration, version = identityVersion;
    const cache = new Map(Object.entries(state.messages)), loaded = new Set(), failed = new Set();
    const results = $("#searchResults"), input = $("#searchInput"), status = $("#searchStatus"), retry = $("#searchRetry");
    const current = () => input.isConnected && generation === modalGeneration && version === identityVersion;
    const textRooms = () => [...new Map(allRooms().filter(item => item.type !== "voice").map(item => [item.id, item])).values()];
    const roomResults = term => {
      const rank = item => {
        if (term) return item.name.toLowerCase().startsWith(term) ? 0 : 1;
        if (state.unread[item.id] || conversationUnreadFor(conversation(item.id))) return 0;
        if (item.id === state.active) return 1;
        return state.followingRooms.includes(item.id) ? 2 : 3;
      };
      const rooms = allRooms().filter(item => !term || [
        item.name, item.topic, item.serverName, artFor(item.id), info[item.id]?.[1], info[item.id]?.[3]
      ].some(value => value?.toLowerCase().includes(term)));
      rooms.sort((a, b) => rank(a) - rank(b));
      return rooms.slice(0, term ? 50 : 8).map(item => {
        const scene = artFor(item.id);
        const icon = item.type === "conversation" ? "dms" : item.type === "voice" ? "voice" : scene;
        const detail = item.serverName || roomNotes[scene]?.[3] || item.topic || (item.type === "party" ? "Private party" : "Room");
        const unread = state.unread[item.id] || conversationUnreadFor(conversation(item.id));
        return `<button type="button" data-search-room="${esc(item.id)}" data-scene="${scene}">
          <span class="result-icon" aria-hidden="true">${symbol(icon, item.emoji || "✦")}</span>
          <span class="result-title"><b>${esc(item.name)}</b><small>${esc(detail)}</small></span>
          ${unread ? `<span class="result-count">${unread} unread</span>` : symbol("arrow")}
        </button>`;
      }).join("") || '<p class="empty-state">No matching rooms or conversations.</p>';
    };
    const messageResults = term => {
      const words = term.split(/\s+/).filter(Boolean), hits = [], available = new Set(textRooms().map(item => item.id));
      for (const [channel, messages] of cache) {
        if (!available.has(channel)) continue;
        for (const item of visibleMessages(channel, messages)) {
          const content = String(item.text || "").toLowerCase();
          if (words.every(word => content.includes(word))) hits.push({ channel, item });
        }
      }
      hits.sort((a, b) => new Date(b.item.createdAt || 0) - new Date(a.item.createdAt || 0));
      return hits.slice(0, 30).map(({ channel, item }) => `<button class="message-search-result" data-search-message="${esc(item.id)}" data-search-channel="${esc(channel)}"><b>${esc(item.user || "Guest")} <small>in ${esc(room(channel).name)}</small></b><span>${highlightText(String(item.text || "").slice(0, 180), words)}</span></button>`).join("") || `<p class="empty-state">${loading || failed.size ? "No matches in messages loaded so far." : "No matching recent messages."}</p>`;
    };
    const showResults = html => {
      if (results.innerHTML === html) return;
      const focused = document.activeElement;
      const result = focused?.closest?.("[data-search-message], [data-search-room]");
      const selection = result && results.contains(result) ? { ...result.dataset } : null;
      results.innerHTML = html;
      if (selection) {
        const replacement = [...results.querySelectorAll("[data-search-message], [data-search-room]")].find(button => selection.searchMessage ? button.dataset.searchMessage === selection.searchMessage && button.dataset.searchChannel === selection.searchChannel : button.dataset.searchRoom === selection.searchRoom);
        (replacement || input).focus({ preventScroll: true });
      }
    };
    const render = term => {
      const messageSearch = mode === "messages" && term.length >= 2;
      results.setAttribute("aria-busy", String(messageSearch && loading));
      retry.classList.toggle("hidden", !messageSearch || loading || !failed.size);
      status.textContent = !messageSearch ? "" : loading ? "Searching recent history… Available matches appear below." : failed.size ? `Couldn’t refresh ${failed.size} ${failed.size === 1 ? "room" : "rooms"}. Showing available messages; retry to complete the search.` : `Searched recent history in ${loaded.size} ${loaded.size === 1 ? "room" : "rooms"}. Showing up to 30 matches.`;
      if (mode === "rooms") { showResults(roomResults(term)); return; }
      if (term.length < 2) { showResults(`<p class="empty-state">Type at least two characters to search messages.</p>`); return; }
      showResults(messageResults(term));
    };
    const loadHistory = async id => {
      try {
        const data = await api(`/api/messages?channel=${encodeURIComponent(id)}&guestId=${encodeURIComponent(state.guest.id)}`);
        if (!current()) return;
        const messages = new Map((cache.get(id) || []).map(item => [item.id, item]));
        for (const item of data.messages || []) messages.set(item.id, item);
        cache.set(id, [...messages.values()].sort(messageOrder).slice(-250)); loaded.add(id); failed.delete(id);
      } catch { if (current()) failed.add(id); }
    };
    const loadHistories = () => {
      if (historyPromise || !current()) return;
      historyRequested = true; loading = true; render(input.value.trim().toLowerCase());
      historyPromise = (async () => {
        const rooms = textRooms().filter(item => !loaded.has(item.id));
        for (let i = 0; i < rooms.length && current(); i += 6) {
          await Promise.all(rooms.slice(i, i + 6).map(item => loadHistory(item.id)));
          if (current()) render(input.value.trim().toLowerCase());
        }
      })().finally(() => {
        loading = false; historyPromise = null;
        if (current()) render(input.value.trim().toLowerCase());
      });
    };
    const update = () => {
      const term = input.value.trim().toLowerCase(); render(term);
      if (mode === "messages" && term.length >= 2 && !historyRequested) loadHistories();
    };
    $$("[data-search-mode]").forEach(button => button.onclick = () => {
      mode = button.dataset.searchMode;
      $$("[data-search-mode]").forEach(tab => { const selected = tab === button; tab.classList.toggle("active", selected); tab.setAttribute("aria-pressed", String(selected)); }); update();
    });
    retry.onclick = () => { input.focus(); loadHistories(); };
    input.onkeydown = results.onkeydown = event => {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const buttons = [...results.querySelectorAll("[data-search-message], [data-search-room]")];
      if (!buttons.length) return;
      if (event.target === input && event.key === "Enter") {
        event.preventDefault(); buttons[0].click(); return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const index = buttons.indexOf(event.target);
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : index + (event.key === "ArrowDown" ? 1 : -1);
      (buttons[next] || input).focus();
    };
    input.oninput = update; input.focus(); update();
  }
  function bind() {
    initMessageScrolling();
    // Failed avatar and banner images fall back to the emoji or gradient without breaking the layout.
    document.addEventListener("error", event => {
      const img = event.target;
      if (!img || img.tagName !== "IMG") return;
      if (img.hasAttribute?.("data-avatar-image")) {
        img.closest?.(".avatar-wrap")?.classList.add("avatar-broken");
        img.remove?.();
      } else if (img.hasAttribute?.("data-banner-image")) {
        img.closest?.(".profile-banner, .profile-banner-preview, .profile-popup, .profile-preview-card")?.classList.add("banner-broken");
        img.remove?.();
      }
    }, true);
    window.addEventListener("beforeunload", event => {
      if (!profileEditorDirty) return;
      event.preventDefault(); event.returnValue = "";
    });
    const shortcut = $("#searchOpen kbd");
    if (shortcut) shortcut.textContent = /mac|iphone|ipad/i.test(`${navigator.platform || ""} ${navigator.userAgent || ""}`) ? "⌘ K" : "Ctrl K";
    setMemberPanel(state.memberPanelOpen, false);
    $("#desktopMembers").onclick = () => setMemberPanel(!state.memberPanelOpen);
    $("#roomsButton").onclick = $("#phoneRooms").onclick = openRoomDirectory;
    document.addEventListener("click", event => {
      if (state.view === "dms" && state.dmListOpen && !event.target.closest?.("#dmSidebar, #dmListButton, #dmRailButton, #dmPhone")) { state.dmListOpen = false; syncDMLayout(); renderConversations(); }
      const report = event.target.closest("[data-report]");
      if (report) return reportDialog(report.dataset.report, report.dataset.targetId);
      const profileAvatar = event.target.closest?.(".avatar[data-profile-id], .person-card[data-profile-id]");
      if (profileAvatar && !event.target.closest?.(".modal-backdrop")) openProfilePopup(profileAvatar.dataset.profileId);
      const showcaseChoice = event.target.closest("[data-showcase-select]"); if (showcaseChoice) selectShowcase(Number(showcaseChoice.dataset.showcaseSelect));
      if (mentionPicker.open && !event.target.closest?.("[data-mention-choice]") && !event.target.closest?.("#mentionMenu") && !event.target.closest?.("#messageInput")) closeMentionMenu();
      if (event.target.closest("[data-compose]")) { const composeView = activeConversation() ? "dms" : "chat"; if (state.view !== composeView) setView(composeView); $("#messageInput").focus(); }
      if (event.target.closest("[data-restore-history]") && state.active === "global") return restoreWorldHistory();
      if (event.target.closest("[data-all-rooms]")) return openRoomDirectory();
      if (event.target.closest("[data-create-server]")) return createServerModal();
      if (event.target.closest("[data-browse-servers]")) return discoveryModal();
      if (event.target.closest("[data-search-open]")) search();
      if (event.target.closest("[data-retry-channel]")) state.connected ? loadChannel(state.active) : start();
      const addChannel = event.target.closest("[data-add-channel]"); if (addChannel) addServerChannelModal(addChannel.dataset.addChannel);
      const inviteServer = event.target.closest("[data-server-invite]"); if (inviteServer) inviteToServer(inviteServer.dataset.serverInvite);
      const templateCard = event.target.closest("[data-server-template]");
      if (templateCard) {
        const picker = templateCard.closest?.(".template-picker"), key = templateCard.dataset.serverTemplate || "", template = serverTemplateChoices().find(item => item.id === key);
        $("#serverTemplate").value = key;
        $("#serverTemplateHint").textContent = template ? `${template.description} Includes ${template.channelCount} channels in ${template.categoryCount} categories.` : "Start with a blank canvas: one text channel and one voice lounge.";
        if (template) { $("#serverEmoji").value = template.emoji || "✳"; $("#serverDescription").value = template.description || ""; }
        if (picker?.querySelectorAll) [...picker.querySelectorAll("[data-server-template]")].forEach(button => { const active = (button.dataset.serverTemplate || "") === key; button.classList.toggle("selected", active); button.setAttribute("aria-pressed", String(active)); });
        return;
      }
      const settingsButton = event.target.closest("[data-server-settings]"); if (settingsButton) return serverSettingsModal(settingsButton.dataset.serverSettings);
      const editChannel = event.target.closest("[data-edit-channel]"); if (editChannel) { const context = serverContextForChannel(editChannel.dataset.editChannel); if (context) return channelSettingsModal(context.server.id, context.channel.id); }
      const moveChannelButton = event.target.closest("[data-move-channel]"); if (moveChannelButton) { const context = serverContextForChannel(moveChannelButton.dataset.moveChannel); if (context) return moveChannel(context.server.id, moveChannelButton.dataset.moveChannel, moveChannelButton.dataset.moveDir); }
      const joinDiscovered = event.target.closest("[data-join-discovered-server]"); if (joinDiscovered) return joinDiscoveredServer(joinDiscovered.dataset.joinDiscoveredServer);
      if (event.target.closest("[data-find-people]")) return setView("people");
      if (event.target.closest("[data-explore-rooms]")) {
        $("#discoverView").scrollTop = 0;
        return setView("discover");
      }
      const openAuth = event.target.closest("[data-open-auth]"); if (openAuth) return authModal("login");
      const refreshSocialButton = event.target.closest("[data-refresh-social]"); if (refreshSocialButton) { refreshSocial({ silent: false }); renderConversations(); return; }
      const copyCode = event.target.closest("[data-copy-friend-code]"); if (copyCode) return copyFriendCode();
      const acceptRequest = event.target.closest("[data-accept-request]"); if (acceptRequest) return respondFriendRequest("accept", acceptRequest.dataset.acceptRequest);
      const declineRequest = event.target.closest("[data-decline-request]"); if (declineRequest) return respondFriendRequest("decline", declineRequest.dataset.declineRequest);
      const cancelRequest = event.target.closest("[data-cancel-request]"); if (cancelRequest) return respondFriendRequest("cancel", cancelRequest.dataset.cancelRequest);
      const dmConversation = event.target.closest("[data-conversation]"); if (dmConversation) { state.dmListOpen = false; syncDMLayout(); selectChannel(dmConversation.dataset.conversation); return; }
      const dmFriend = event.target.closest("[data-dm-friend]"); if (dmFriend) return startDirectMessage(dmFriend.dataset.dmFriend);
      const removeFriendButton = event.target.closest("[data-remove-friend]"); if (removeFriendButton) return removeFriendAction(removeFriendButton.dataset.removeFriend);
      const blockButton = event.target.closest("[data-block-user]"); if (blockButton) return blockUserAction(blockButton.dataset.blockUser);
      const unblockButton = event.target.closest("[data-unblock-user]"); if (unblockButton) return unblockUserAction(unblockButton.dataset.unblockUser);
      const newGroup = event.target.closest("[data-new-group]"); if (newGroup) return groupCreateModal();
      const focusAddFriend = event.target.closest("[data-focus-add-friend]"); if (focusAddFriend) { state.dmListOpen = true; syncDMLayout(); renderConversations(); $("#addFriendQuery")?.focus?.(); return; }
      const channel = event.target.closest("[data-channel]"); if (channel) selectChannel(channel.dataset.channel);
      const directoryRoom = event.target.closest("[data-directory-room]"); if (directoryRoom) return openDirectoryRoom(directoryRoom.dataset.directoryRoom);
      const directoryFollow = event.target.closest("[data-directory-follow]"); if (directoryFollow) return toggleFollow(directoryFollow.dataset.directoryFollow);
      const voiceRoom = event.target.closest("[data-voice-room]"); if (voiceRoom) selectVoiceRoom(voiceRoom.dataset.voiceRoom);
      const searchRoom = event.target.closest("[data-search-room]"); if (searchRoom) { const id = searchRoom.dataset.searchRoom; closeModal(); selectChannel(id); }
      const searchMessage = event.target.closest("[data-search-message]"); if (searchMessage) {
        const id = searchMessage.dataset.searchMessage, channelId = searchMessage.dataset.searchChannel; closeModal();
        selectChannel(channelId).then(() => requestAnimationFrame(() => {
          const target = document.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
          if (target) { pauseMessageFollow(); target.scrollIntoView({ block: "center", behavior: scrollBehavior() }); target.classList.add("search-highlight"); setTimeout(() => target.classList.remove("search-highlight"), 1800); }
        }));
      }
      const track = event.target.closest("[data-track]"); if (track) shareOriginalTrack(track.dataset.track);
      const react = event.target.closest("[data-react]"); if (react) toggleReaction(react.dataset.react, react.dataset.emoji);
      const reactionPicker = event.target.closest("[data-reaction-picker]"); if (reactionPicker) emojiPicker(reactionPicker.dataset.reactionPicker);
      const copy = event.target.closest("[data-copy-message]"); if (copy) copyMessage(copy.dataset.copyMessage);
      const mentionChoice = event.target.closest("[data-mention-choice]"); if (mentionChoice) return pickMention(Number(mentionChoice.dataset.mentionChoice));
      const editMessageButton = event.target.closest("[data-edit-message]"); if (editMessageButton) editMessage(editMessageButton.dataset.editMessage);
      const deleteMessageButton = event.target.closest("[data-delete-message]"); if (deleteMessageButton) deleteMessage(deleteMessageButton.dataset.deleteMessage);
      const retry = event.target.closest("[data-retry-message]"); if (retry) { const item = (state.messages[state.active] || []).find(item => item.id === retry.dataset.retryMessage); if (item?.failed) sendMessage(item.text, item.id); }
      const retryPlain = event.target.closest("[data-retry-plain]"); if (retryPlain) { const item = (state.messages[state.active] || []).find(item => item.id === retryPlain.dataset.retryPlain); if (item?.failed) sendMessage(item.text, item.id, true); }
      const reply = event.target.closest("[data-reply]"); if (reply) startReply(reply.dataset.reply);
      const original = event.target.closest("[data-jump-reply]"); if (original) jumpToMessage(original.dataset.jumpReply);
    });
    $("#createSpace").onclick = $("#railCreate").onclick = createRoomMenu; $("#createServer").onclick = createServerModal; $("#discoverServers").onclick = discoveryModal; $("#searchOpen").onclick = $("#mobileSearch").onclick = search; $("#inviteButton").onclick = $("#peopleInvite").onclick = inviteGeneral;
    $("#followButton").onclick = () => toggleFollow();
    $("#serverSettingsButton").onclick = () => { const context = serverContextForChannel(state.active); if (context && isServerOwner(context.server)) serverSettingsModal(context.server.id); };
    $("#conversationSettingsButton").onclick = () => { if (activeConversation()) conversationSettingsModal(state.active); };
    $("#dmSidebarClose").onclick = () => { showDMList(false); $("#dmListButton").focus(); };
    $("#dmListButton").onclick = () => { showDMList(!state.dmListOpen); if (state.dmListOpen) $("#dmSidebarClose").focus(); };
    $("#manageParty").onclick = partyDeletionModal;
    $("#partyInvite").onclick = inviteCurrentParty;
    $("#retryConnection").onclick = start;
    $("#showcasePrevious").onclick = () => selectShowcase(showcaseIndex - 1);
    $("#showcaseNext").onclick = () => selectShowcase(showcaseIndex + 1);
    const showcase = $("#roomShowcase");
    showcase.onkeydown = showcaseKeydown;
    let previewTouch = null;
    showcase.onpointerdown = event => {
      previewTouch = event.pointerType === "touch" && event.isPrimary && !event.target.closest("button")
        ? { x: event.clientX, y: event.clientY, id: event.pointerId } : null;
    };
    showcase.onpointercancel = () => { previewTouch = null; };
    showcase.onpointerup = event => {
      const start = previewTouch;
      previewTouch = null;
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (Math.abs(dx) > Math.max(48, Math.abs(dy) * 1.5)) selectShowcase(showcaseIndex + (dx < 0 ? 1 : -1));
    };
    renderHomeRooms();
    renderShowcase();
    $("#discoverAccount").onclick = () => state.profile ? profileModal() : authModal();
    $("#helpButton").onclick = $("#peopleRules").onclick = showRules; $("#profileButton").onclick = $("#topProfile").onclick = () => state.profile ? profileModal() : authModal();
    $("#messageForm").onsubmit = e => { e.preventDefault(); if (!composerReadOnly()) sendMessage($("#messageInput").value); };
    $("#cancelReply").onclick = cancelReply;
    $("#messageInput").oninput = e => { if (composerReadOnly()) { updateComposer(); return; } saveDraft(); refreshMentions(); clearTimeout(typingStopTimer); if (e.currentTarget.value.trim()) { if (!localTyping) { clearTimeout(typingTimer); typingTimer = setTimeout(() => sendTyping(true), 180); } typingStopTimer = setTimeout(() => sendTyping(false), 1600); } else { clearTimeout(typingTimer); sendTyping(false); } };
    $("#messageInput").onclick = () => refreshMentions();
    $("#messageInput").onkeydown = e => {
      if (composerReadOnly()) return;
      if (mentionPicker.open) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); mentionPicker.index = (mentionPicker.index + (e.key === "ArrowDown" ? 1 : -1) + mentionPicker.choices.length) % mentionPicker.choices.length; renderMentionMenu(); return; }
        if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); pickMention(); return; }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation?.(); closeMentionMenu(); return; }
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); clearTimeout(typingTimer); clearTimeout(typingStopTimer); sendTyping(false); sendMessage(e.currentTarget.value); }
    };
    window.addEventListener("resize", updateComposer);
    window.addEventListener("popstate", restoreNavigation);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { hiddenPollAt = 0; pollUpdates(); } });
    $("#emojiButton").onclick = () => emojiPicker();
    $("#musicToggle").onclick = () => setMusicLibrary($("#musicToggle").getAttribute("aria-expanded") !== "true");
    $("#musicForm").onsubmit = shareMusic;
    $("#musicForm").oninput = () => { songDraftVersion++; };
    const trackCards = originalTracks.map(([id, title, mood]) => `<button type="button" data-track="${id}" class="track-card" aria-label="Share ${title}"><span aria-hidden="true">${symbol("music")}</span><b>${title}</b><small>${mood}</small><i>Share</i></button>`).join("");
    $("#musicPlayback").innerHTML = `<div class="originals"><div class="originals-title"><b>TurboChat Originals</b><small>Share a track with everyone here</small></div><div class="track-grid">${trackCards}</div></div>`;
    $("#memberSearch").oninput = e => renderMembers(e.target.value.toLowerCase());
    $("#peopleFilter").oninput = renderPeople;
    $("#voiceToggle").onclick = () => joinVoice();
    $("#voiceTabJoin").onclick = () => joinVoice("tab");
    $("#voiceTabRetry").onclick = retryVoiceConnection;
    $("#voiceMute").onclick = $("#voiceTabMute").onclick = $("#voiceDockMute").onclick = () => { state.muted = !state.muted; return setVoiceDevice(); };
    $("#voiceDeafen").onclick = $("#voiceTabDeafen").onclick = () => { state.deafened = !state.deafened; return setVoiceDevice(); };
    $("#mobileVoice").onclick = () => {
      state.voiceMobileOpen = !state.voiceMobileOpen; renderVoice();
      if (state.voiceMobileOpen) $("#closeMembers").focus({ preventScroll: true });
    };
    $("#closeMembers").onclick = () => {
      state.voiceMobileOpen = false; renderVoice(); $("#mobileVoice").focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", event => {
      if (state.voiceMobileOpen && !event.target.closest("#rightPanel, #mobileVoice, #modalRoot")) {
        state.voiceMobileOpen = false; renderVoice();
      }
    });
    $("#voiceDockOpen").onclick = () => selectVoiceRoom(state.voiceRoom);
    $("#voiceDockLeave").onclick = () => leaveVoice();
    bindServerChannelDrag();
    $$("button[data-view]").forEach(button => button.onclick = () => {
      if (button.dataset.view === "discover") $("#discoverView").scrollTop = 0;
      if (button.dataset.view === "dms" && state.view === "dms") { showDMList(true); return; }
      setView(button.dataset.view);
    });
    document.addEventListener("keydown", e => {
      if (accountBusy) { if (e.key === "Tab") { e.preventDefault(); $(".modal")?.focus(); } return; }
      if (e.isComposing) return;
      const avatarTarget = e.target?.closest?.(".avatar[data-profile-id]");
      if (avatarTarget && (e.key === "Enter" || e.key === " ") && !avatarTarget.closest?.(".modal-backdrop")) { e.preventDefault(); openProfilePopup(avatarTarget.dataset.profileId); return; }
      if (e.key === "Escape" && !$(".modal") && state.view === "dms" && state.dmListOpen) { e.preventDefault(); showDMList(false); $("#dmListButton")?.focus?.(); return; }
      if (e.key === "Escape" && !$(".modal") && state.voiceMobileOpen) { e.preventDefault?.(); $("#closeMembers").onclick(); return; }
      if (e.key === "Escape" && draftsResolved && !$(".modal") && replyDrafts[state.active]) { e.preventDefault(); cancelReply(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (!$(".modal")) search(); }
      if (e.key === "Escape") { closeModal(); state.voiceMobileOpen = false; renderVoice(); }
      if (e.key === "Tab" && $(".modal")) { const controls = $$(".modal button:not([disabled]), .modal input:not([disabled]), .modal select:not([disabled]), .modal textarea:not([disabled]), .modal a[href]").filter(item => item.getClientRects().length); const first = controls[0], last = controls.at(-1); if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); } }
    });
    window.addEventListener("pagehide", () => { if (state.voiceRoom) navigator.sendBeacon(`/api/voice/leave`, new Blob([JSON.stringify({ room: state.voiceRoom, peerId: state.peerId, guestId: state.guest.id })], { type: "application/json" })); relaySocket?.close(); micProcessor?.disconnect(); micSource?.disconnect(); mic?.getTracks().forEach(track => track.stop()); audioContext?.close(); state.stream?.close(); });
    syncDMLayout(); renderConversations();
  }
  async function start() {
    const version = identityVersion;
    clearTimeout(reconnectTimer); state.loading = true; setConnected(false, "Connecting…"); save(); setView(state.view); renderMessages();
    try {
      const me = await api("/api/me"); if (version !== identityVersion) return;
      // An ended cookie blocks every guest write. Clear it first so guest browsing works at once.
      let sessionExpired = !me.user && me.sessionEnded === true, clearedEndedSession = false;
      if (sessionExpired) {
        try { await api("/api/logout", { method: "POST", body: "{}" }); if (version !== identityVersion) return; sessionExpired = false; clearedEndedSession = true; }
        catch { /* Keep the marker so the sign-in dialog can still clear the cookie. */ }
      }
      state.profile = me.user; state.sessionExpired = sessionExpired; chooseDrafts(me.user); await processInvite(version); if (version !== identityVersion) return;
      await bootstrap(); if (version !== identityVersion) return;
      updateIdentity(); setView(state.view); connectLive();
      if (clearedEndedSession) toast("Your previous sign-in ended. You’re browsing as a guest.");
    } catch (error) { if (version !== identityVersion) return; state.loading = false; state.channelErrors[state.active] = error.message; setConnected(false, "Reconnecting…"); renderMessages(); reconnectTimer = setTimeout(start, 8000); }
  }
  bind(); renderMessages(); updateIdentity(); start();
})();
