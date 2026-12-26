import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import vm from "node:vm";

const source = await readFile(new URL("../app.js", import.meta.url), "utf8");
const entry = "bind(); renderMessages(); updateIdentity(); start();";
assert.ok(source.includes(entry), "The test harness must replace only the application startup.");
// Expose functions in the test-only copy; production does not export internals.
const testSource = source.replace(entry, "globalThis.app = { state, drafts, openRoomDirectory, setMemberPanel, formatMessageText, insertComposerEmoji, emojiPicker, toggleReaction, copyMessage, canManageParty, toggleFollow, partyDeletionModal, accountDeletionModal, profileModal, openProfilePopup, refreshProfilePopup, replyDrafts, startReply, cancelReply, jumpToMessage, renderMessage, chooseDrafts, addMessage, setView, renderRoomList, saveDraft, restoreDraft, selectChannel, pollUpdates, sendMessage, receiveLiveEvent, typingPeers, bind, renderMessages, renderVoice, setConnected, loadChannel, bootstrap, scrollBehavior, renderShowcase, selectShowcase, showcaseKeydown, messageFollow, scrollToLatest, scheduleBottomScroll, handleFeedScroll, pauseMessageFollow, initMessageScrolling, enterMessageRoom, visibleMessages, hideWorldHistory, restoreWorldHistory, api, authModal, refreshIdentity, start, signOut, roomForm, createServerModal, addServerChannelModal, serverSettingsModal, channelSettingsModal, discoveryModal, joinDiscoveredServer, moveChannel, dropChannel, serverChannelGroups, closeModal, inviteGeneral, inviteCreated, editMessage, deleteMessage, connectLive, requestVoiceJoin, decodeVoicePacket, handleVoiceSignal, voicePeers, conversation, activeConversation, applySocial, refreshSocial, renderConversations, renderDMNav, syncDMLayout, conversationUnreadFor, conversationUnreadTotal, markConversationRead, startDirectMessage, respondFriendRequest, removeFriendAction, blockUserAction, unblockUserAction, submitAddFriend, socialAction, groupCreateModal, conversationSettingsModal, submitConversationUpdate, readOnlyNoticeText, composerReadOnly, updateConversationFromMessage, sameIdList, copyFriendCode, reportDialog, showDMList, updateMusic };");

// Response metadata is a fixture-only wrapper; application payloads stay unchanged.
const mockHttp = (data, options = {}) => ({ fixtureResponse: { data, status: 200, ...options } });

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture({ storage = new Map(), request = () => undefined, reducedMotion = false, storageBlocked = false, locationSearch = "", replySupport = true, deliverySupport = false, navigator = {}, copy = () => false, eventSource = null, localHost = false, history = null, compact = false } = {}) {
  const elements = new Map(), requests = [], timers = new Map(), timerDelays = new Map(), intervals = new Map(), listeners = new Map(), historyChanges = [];
  const frames = new Map(), windowListeners = new Map(), fontListeners = new Map(), resizeObservers = [], fontReady = deferred();
  let timerId = 0, frameId = 0, activeElement = null;
  const sidebarContainers = ["#spaceList", "#partyList", "#followingList", "#serverList"];
  const addListener = (collection, type, listener) => {
    if (!collection.has(type)) collection.set(type, []);
    collection.get(type).push(listener);
  };
  const dispatch = (collection, type, event = {}) => {
    for (const listener of collection.get(type) || []) listener({ type, ...event });
  };
  // Model only the feed's shallow DOM. Browser integration checks native focus;
  // these nodes let the unit suite detect replacement of otherwise unchanged rows.
  const firstElementMarkup = html => {
    const tags = /<\/?([a-z][\w:-]*)\b[^>]*>/gi;
    const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
    let start = -1, depth = 0;
    for (const match of html.matchAll(tags)) {
      if (start < 0) start = match.index;
      if (match[0].startsWith("</")) depth--;
      else if (!voidTags.has(match[1].toLowerCase()) && !match[0].endsWith("/>")) depth++;
      if (depth === 0) return { html: html.slice(start, match.index + match[0].length), end: match.index + match[0].length };
    }
    return null;
  };
  const feedRow = html => {
    let original = html, actions = null, actionStart = 0, actionEnd = 0;
    const node = {
      parentNode: null, dataset: {},
      querySelectorAll: () => [],
      querySelector(selector) {
        if (selector !== ".message-actions" || !/^<article\b/i.test(original)) return null;
        if (!actions) {
          const match = /<div\b[^>]*class="message-actions"[^>]*>/.exec(original);
          if (!match) return null;
          const block = firstElementMarkup(original.slice(match.index));
          actionStart = match.index + match[0].length;
          actionEnd = match.index + block.html.lastIndexOf("</div>");
          let content = original.slice(actionStart, actionEnd);
          actions = { updates: 0, contains: () => false, querySelectorAll: () => [] };
          Object.defineProperty(actions, "innerHTML", { get: () => content, set: value => { content = value; actions.updates++; } });
        }
        return actions;
      },
      remove() {
        if (!this.parentNode) return;
        const siblings = this.parentNode.children, index = siblings.indexOf(this);
        if (index >= 0) siblings.splice(index, 1);
        this.parentNode = null;
      },
      replaceWith(replacement) { const parent = this.parentNode; if (parent) { parent.insertBefore(replacement, this); this.remove(); } }
    };
    for (const [, name, value] of html.slice(0, html.indexOf(">") + 1).matchAll(/data-([\w-]+)="([^"]*)"/g)) node.dataset[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    Object.defineProperties(node, {
      outerHTML: { get: () => actions ? original.slice(0, actionStart) + actions.innerHTML + original.slice(actionEnd) : original },
      innerHTML: {
        get: () => node.outerHTML.slice(node.outerHTML.indexOf(">") + 1, node.outerHTML.lastIndexOf("</")),
        set(value) { original = original.slice(0, original.indexOf(">") + 1) + value + original.slice(original.lastIndexOf("</")); actions = null; }
      },
      nextElementSibling: { get: () => node.parentNode?.children[node.parentNode.children.indexOf(node) + 1] || null },
      isConnected: { get: () => !!node.parentNode?.isConnected }
    });
    return node;
  };
  const feedChildren = node => {
    node.children = [];
    node.insertBefore = (child, next) => {
      if (child === next) return child;
      assert.ok(next === null || node.children.includes(next), "insertBefore requires a current sibling or null");
      child.remove?.();
      const index = next === null ? node.children.length : node.children.indexOf(next);
      node.children.splice(index, 0, child); child.parentNode = node; return child;
    };
    node.replaceChildren = (...children) => {
      for (const child of node.children) child.parentNode = null;
      node.children.length = 0;
      for (const child of children) node.insertBefore(child, null);
    };
    Object.defineProperties(node, {
      firstElementChild: { get: () => node.children[0] || null },
      innerHTML: {
        get: () => node.children.map(child => child.outerHTML).join(""),
        set(html) {
          node.replaceChildren();
          let remaining = String(html);
          for (let parsed; (parsed = firstElementMarkup(remaining)); remaining = remaining.slice(parsed.end)) node.insertBefore(feedRow(parsed.html), null);
        }
      }
    });
  };
  const element = selector => {
    if (!elements.has(selector)) {
      const classes = new Set(), attributes = new Map(), eventListeners = new Map();
      let scrollTop = 0;
      const node = {
        value: "", textContent: "", innerHTML: "", style: {}, dataset: {}, isConnected: true,
        scrollHeight: 180, clientHeight: 120, disabled: false,
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, enabled) { if (enabled ?? !classes.has(name)) classes.add(name); else classes.delete(name); }
        },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: name => attributes.get(name),
        removeAttribute: name => attributes.delete(name),
        addEventListener: (type, listener) => addListener(eventListeners, type, listener),
        contains(child) { return child === this || (child && this.contains(child.parentNode)); },
        focus(options) { this.focused = true; this.focusOptions = options; activeElement = this; },
        setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
        select() { this.selected = true; this.setSelectionRange(0, this.value.length); },
        replaceChildren() { this.innerHTML = ""; },
        scrollTo(options) { this.scrollTop = options.top; this.lastScroll = options; },
        dispatchEvent(event) {
          const detail = { target: this, ...event, currentTarget: this };
          this[`on${event.type}`]?.(detail);
          dispatch(eventListeners, event.type, detail);
        },
        querySelector: child => element(child.startsWith("#") ? child : `${selector} ${child}`),
        querySelectorAll: child => selector === "#roomDirectoryFilters" && child === "[data-directory-filter]" ? directoryFilters
          : sidebarContainers.includes(selector) && child === "button" ? node.sidebarButtons() : []
      };
      Object.defineProperty(node, "scrollTop", {
        get: () => Math.min(scrollTop, Math.max(0, node.scrollHeight - node.clientHeight)),
        set: value => { scrollTop = Math.max(0, Math.min(Number(value) || 0, node.scrollHeight - node.clientHeight)); }
      });
      if (selector === "#messageList") feedChildren(node);
      if (sidebarContainers.includes(selector)) {
        let html = "", buttons = [];
        node.sidebarButtons = () => buttons;
        Object.defineProperty(node, "innerHTML", {
          get: () => html,
          set: value => {
            html = String(value);
            buttons = [...html.matchAll(/<button\b([^>]*)>/g)].map(match => {
              const button = { dataset: {}, focused: undefined, closest: query => typeof query === "string" && query.includes(selector) ? {} : null };
              button.focus = options => { button.focused = true; button.focusOptions = options; activeElement = button; };
              for (const [, name, text] of match[1].matchAll(/data-([\w-]+)="([^"]*)"/g)) button.dataset[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = text;
              return button;
            });
          }
        });
      }
      elements.set(selector, node);
    }
    return elements.get(selector);
  };
  const showcaseChoices = Array.from({ length: 5 }, (_, index) => {
    const choice = element(`#showcaseChoices [data-showcase-select="${index}"]`);
    choice.dataset.showcaseSelect = String(index);
    return choice;
  });
  const searchModes = ["rooms", "messages"].map(mode => {
    const tab = element(`[data-search-mode="${mode}"]`); tab.dataset.searchMode = mode; return tab;
  });
  const directoryFilters = ["all", "unread", "following"].map(filter => {
    const button = element(`#roomDirectoryFilters [data-directory-filter="${filter}"]`); button.dataset.directoryFilter = filter; return button;
  });
  const context = vm.createContext({
    location: localHost ? { hostname: "localhost", protocol: "http:", port: "3000", origin: "http://localhost:3000", pathname: "/", search: locationSearch } : { hostname: "orbit.test", protocol: "https:", port: "", origin: "https://orbit.test", pathname: "/", search: locationSearch },
    ...(eventSource ? { EventSource: eventSource } : {}),
    history: history || { replaceState: (...args) => historyChanges.push(args) },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { if (storageBlocked) throw new Error("Browser storage is unavailable"); storage.set(key, value); } },
    crypto: { randomUUID }, URL, URLSearchParams, console, Event, AbortController, btoa, atob, TextDecoder, TextEncoder,
    document: {
      execCommand: copy,
      get activeElement() { return activeElement; },
      createElement(tag) {
        assert.equal(tag, "template", "the feed fixture supports inert HTML templates only");
        const template = { content: { firstElementChild: null } };
        Object.defineProperty(template, "innerHTML", { set: html => { const parsed = firstElementMarkup(String(html)); template.content.firstElementChild = parsed ? feedRow(parsed.html) : null; } });
        return template;
      },
      querySelector: selector => selector === ".modal" ? (String(element("#modalRoot").innerHTML).includes('class="modal"') ? element(".modal") : null) : element(selector),
      querySelectorAll: selector => selector === "#showcaseChoices [data-showcase-select]" ? showcaseChoices : selector === "[data-search-mode]" ? searchModes : selector.includes("[data-directory-filter]") ? directoryFilters : [],
      addEventListener: (type, listener) => listeners.set(type, listener),
      fonts: { ready: fontReady.promise, addEventListener: (type, listener) => addListener(fontListeners, type, listener) }
    },
    window: { addEventListener: (type, listener) => addListener(windowListeners, type, listener), matchMedia: query => ({ matches: query.includes("max-width") ? compact : reducedMotion }) }, navigator,
    setTimeout: (callback, delay) => { timers.set(++timerId, callback); timerDelays.set(timerId, delay); return timerId; },
    clearTimeout: id => { timers.delete(id); timerDelays.delete(id); },
    setInterval: callback => { intervals.set(++timerId, callback); return timerId; },
    clearInterval: id => intervals.delete(id),
    requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: id => frames.delete(id),
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); resizeObservers.push(this); }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    },
    fetch: async (url, options = {}) => {
      const parsed = new URL(url, context.location.origin);
      const record = { url: parsed, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null, signal: options.signal };
      requests.push(record);
      const abortable = async work => {
        let onAbort;
        try {
          return await Promise.race([Promise.resolve().then(work), new Promise((resolve, reject) => {
            onAbort = () => reject(options.signal.reason);
            if (options.signal?.aborted) onAbort();
            else options.signal?.addEventListener("abort", onAbort, { once: true });
          })]);
        } finally { options.signal?.removeEventListener("abort", onAbort); }
      };
      const custom = await abortable(() => request(record));
      if (custom?.fixtureResponse) {
        const response = custom.fixtureResponse;
        return { ok: response.status >= 200 && response.status < 300, status: response.status, json: () => abortable(() => {
          if (response.jsonError) throw response.jsonError;
          return response.data;
        }) };
      }
      const data = custom ?? (parsed.pathname === "/api/messages" ? { messages: [] } : { events: [], members: [], nextSeq: 0 });
      return { ok: true, status: 200, json: async () => data };
    }
  });
  vm.runInContext(testSource, context, { filename: "app.js" });
  context.app.state.replySupport = replySupport;
  context.app.state.deliverySupport = deliverySupport;
  const flushFrames = () => {
    for (let pass = 0; frames.size; pass++) {
      assert.ok(pass < 30, "Bottom-follow work must settle instead of scheduling frames forever.");
      const batch = [...frames.values()]; frames.clear();
      for (const callback of batch) callback(performance.now());
    }
  };
  const resize = target => {
    for (const observer of resizeObservers) {
      const targets = [...observer.targets].filter(node => !target || node === target);
      if (targets.length) observer.callback(targets.map(node => ({ target: node })), observer);
    }
  };
  return { app: context.app, element, requests, timers, timerDelays, intervals, storage, listeners, frames, flushFrames, resize, historyChanges, windowEvent: (type, event) => dispatch(windowListeners, type, event), fontEvent: type => dispatch(fontListeners, type), finishFonts: async () => { fontReady.resolve(); await fontReady.promise; } };
}

test("pending identity Escape cannot erase saved account replies or text before ownership is confirmed", async () => {
  const me = deferred(), started = deferred();
  const oldDrafts = { global: "Fabricated account World text", music: "Fabricated account music text" };
  const oldReplies = {
    global: { id: "fabricated-world-reply", user: "Saved person", text: "Saved World reply" },
    music: { id: "fabricated-music-reply", user: "Saved person", text: "Saved music reply" }
  };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "escape-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-escape-account", drafts: oldDrafts, draftsByIdentity: { "user-escape-account": oldDrafts }, replyDrafts: oldReplies, replyDraftsByIdentity: { "user-escape-account": oldReplies } })]]);
  const { app, element, listeners } = fixture({ storage, request(record) {
    if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
  } });
  app.bind(); const startup = app.start(); await started.promise;
  for (const channel of ["global", "music", "global", "travel", "music"]) {
    await app.selectChannel(channel);
    listeners.get("keydown")({ key: "Escape", preventDefault() {} });
    const saved = JSON.parse(storage.get("orbit.chat.v3"));
    assert.deepEqual(saved.replyDraftsByIdentity["user-escape-account"], oldReplies, "Escape must not mutate an unverified account's saved replies");
    assert.deepEqual(saved.draftsByIdentity["user-escape-account"], oldDrafts);
    assert.equal(element("#messageInput").value, "");
    assert.equal(element("#replyPreview").classList.contains("hidden"), true);
  }
  me.resolve({ user: null }); await startup;
  app.chooseDrafts({ id: "escape-account" });
  assert.equal(element("#messageInput").value, oldDrafts.music);
  assert.equal(app.replyDrafts.music.id, "fabricated-music-reply");
});

test("pending identity reply cancellation cannot change any owner's book or become a deferred cancellation", async () => {
  for (const profile of [{ id: "cancel-old", name: "Saved account" }, { id: "cancel-other", name: "Other account" }, null]) {
    const me = deferred(), started = deferred(), guestId = "cancel-guest";
    const owners = ["user-cancel-old", "user-cancel-other", `guest-${guestId}`];
    const books = Object.fromEntries(owners.map(owner => [owner, { global: `${owner} saved World text`, music: `${owner} saved music text` }]));
    const replies = Object.fromEntries(owners.map(owner => [owner, {
      global: { id: `${owner}-world-reply`, user: "Fabricated person", text: `${owner} World reply` },
      music: { id: `${owner}-music-reply`, user: "Fabricated person", text: `${owner} music reply` }
    }]));
    const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: guestId, name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-cancel-old", drafts: books["user-cancel-old"], draftsByIdentity: books, replyDrafts: replies["user-cancel-old"], replyDraftsByIdentity: replies })]]);
    const { app, element, listeners } = fixture({ storage, request(record) {
      if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
    } });
    app.bind(); const startup = app.start(); await started.promise;
    for (const channel of ["global", "music", "global", "music"]) {
      await app.selectChannel(channel);
      const waiting = `New ${channel} text while connecting`;
      element("#messageInput").value = waiting; app.saveDraft();
      app.cancelReply();
      assert.equal(element("#messageInput").value, waiting, "Cancel cannot drop newly typed text while ownership is pending");
      assert.equal(element("#replyPreview").classList.contains("hidden"), true);
      const saved = JSON.parse(storage.get("orbit.chat.v3"));
      assert.deepEqual(saved.draftsByIdentity, books);
      assert.deepEqual(saved.replyDraftsByIdentity, replies);
    }
    me.resolve({ user: profile }); await startup;
    const owner = profile ? `user-${profile.id}` : `guest-${guestId}`;
    assert.equal(element("#messageInput").value, `${books[owner].music}\n\nNew music text while connecting`);
    assert.equal(app.replyDrafts.music.id, `${owner}-music-reply`, "A hidden reply must not be cancelled later merely because Escape/cancel ran before ownership was known");
    assert.equal(element("#replyPreview").classList.contains("hidden"), false);
    const textBeforeCancel = element("#messageInput").value;
    let prevented = false;
    listeners.get("keydown")({ key: "Escape", preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.equal(app.replyDrafts.music, undefined);
    assert.equal(element("#messageInput").value, textBeforeCancel);
    assert.equal(app.replyDrafts.global.id, `${owner}-world-reply`);
    const saved = JSON.parse(storage.get("orbit.chat.v3"));
    for (const untouched of owners.filter(candidate => candidate !== owner)) {
      assert.deepEqual(saved.draftsByIdentity[untouched], books[untouched]);
      assert.deepEqual(saved.replyDraftsByIdentity[untouched], replies[untouched]);
    }
    assert.equal(saved.replyDraftsByIdentity[owner].music, undefined);
    assert.equal(saved.replyDraftsByIdentity[owner].global.id, `${owner}-world-reply`);
  }
});

test("pending identity blocks direct reply and send actions even if connection and capability flags are ready", async () => {
  const me = deferred(), started = deferred();
  const oldDrafts = { global: "Saved account text before action" };
  const oldReplies = { global: { id: "saved-reply-before-action", user: "Saved person", text: "Saved reply before action" } };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "action-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-action-account", drafts: oldDrafts, draftsByIdentity: { "user-action-account": oldDrafts }, replyDrafts: oldReplies, replyDraftsByIdentity: { "user-action-account": oldReplies } })]]);
  const { app, element, requests } = fixture({ storage, request(record) {
    if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
  } });
  const startup = app.start(); await started.promise;
  app.state.connected = true; app.state.replySupport = true;
  app.state.messages.global = [{ id: "fabricated-live-reply", user: "Another fabricated person", text: "A live message available while connecting" }];
  element("#messageInput").value = "Keep pending text before actions"; app.saveDraft();
  app.startReply("fabricated-live-reply");
  await app.sendMessage(element("#messageInput").value);
  assert.equal(requests.some(record => record.method === "POST" && record.url.pathname === "/api/messages"), false);
  assert.equal(element("#messageInput").value, "Keep pending text before actions");
  assert.equal(element("#replyPreview").classList.contains("hidden"), true);
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.deepEqual(saved.draftsByIdentity["user-action-account"], oldDrafts);
  assert.deepEqual(saved.replyDraftsByIdentity["user-action-account"], oldReplies);
  me.resolve({ user: { id: "action-account", name: "Saved account" } }); await startup;
  assert.equal(element("#messageInput").value, `${oldDrafts.global}\n\nKeep pending text before actions`);
  assert.equal(app.replyDrafts.global.id, "saved-reply-before-action");
});

test("pending identity room switches cannot expose or delete saved account drafts", async () => {
  const me = deferred(), started = deferred();
  const accountDrafts = { global: "Fabricated saved World draft", music: "Fabricated saved music draft", travel: "Fabricated saved travel draft" };
  const accountReplies = { music: { id: "fabricated-reply", user: "Fabricated person", text: "Saved account reply context" } };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "fabricated-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-fabricated-account", drafts: accountDrafts, draftsByIdentity: { "user-fabricated-account": accountDrafts }, replyDrafts: accountReplies, replyDraftsByIdentity: { "user-fabricated-account": accountReplies } })]]);
  const { app, element } = fixture({ storage, request(record) {
    if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
  } });
  const startup = app.start(); await started.promise;
  assert.equal(element("#messageInput").value, "");
  for (const channel of ["music", "travel", "global", "music", "global"]) {
    await app.selectChannel(channel);
    assert.equal(element("#messageInput").value, "", "Saved account text must stay hidden while identity is unknown");
    assert.equal(element("#replyPreview").classList.contains("hidden"), true);
    const saved = JSON.parse(storage.get("orbit.chat.v3"));
    assert.deepEqual(saved.draftsByIdentity["user-fabricated-account"], accountDrafts);
    assert.deepEqual(saved.replyDraftsByIdentity["user-fabricated-account"], accountReplies);
  }
  me.resolve({ user: null }); await startup;
  assert.equal(element("#messageInput").value, "");
  app.chooseDrafts({ id: "fabricated-account" });
  assert.equal(element("#messageInput").value, accountDrafts.global, "The original account can still recover its untouched draft");
});

test("pending identity typing stays with each room and survives same-account, different-account, and guest resolution", async () => {
  for (const profile of [{ id: "saved-account", name: "Saved account" }, { id: "other-account", name: "Other account" }, null]) {
    const me = deferred(), started = deferred();
    const oldDrafts = { global: "Saved account World draft", music: "Saved account music draft", travel: "Untouched saved travel draft" };
    const oldReplies = {
      music: { id: "saved-music-reply", user: "Saved person", text: "Saved music reply" },
      makers: { id: "reply-without-text", user: "Saved person", text: "An empty old reply" },
      lounge: { id: "reply-before-cleared-typing", user: "Saved person", text: "A reply with no saved text" }
    };
    const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "pending-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-saved-account", drafts: oldDrafts, draftsByIdentity: { "user-saved-account": oldDrafts }, replyDrafts: oldReplies, replyDraftsByIdentity: { "user-saved-account": oldReplies } })]]);
    const { app, element } = fixture({ storage, request(record) {
      if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
    } });
    const startup = app.start(); await started.promise;
    const incoming = { global: "New World text while connecting", music: "New music text while connecting", makers: "Fresh makers text" };
    for (const channel of ["music", "global", "makers"]) {
      await app.selectChannel(channel);
      assert.equal(element("#messageInput").value, "");
      element("#messageInput").value = incoming[channel]; app.saveDraft();
      assert.match(element("#draftHint").textContent, /this tab/);
      assert.equal(element("#replyPreview").classList.contains("hidden"), true);
      assert.deepEqual(JSON.parse(storage.get("orbit.chat.v3")).draftsByIdentity["user-saved-account"], oldDrafts);
    }
    await app.selectChannel("lounge");
    element("#messageInput").value = "Temporary text while connecting"; app.saveDraft();
    element("#messageInput").value = ""; app.saveDraft();
    assert.deepEqual(JSON.parse(storage.get("orbit.chat.v3")).replyDraftsByIdentity["user-saved-account"], oldReplies);
    for (const channel of ["music", "global", "makers", "music"]) {
      await app.selectChannel(channel);
      assert.equal(element("#messageInput").value, incoming[channel], "Only newly typed text is visible before identity resolves");
    }
    me.resolve({ user: profile }); await startup;
    const sameAccount = profile?.id === "saved-account";
    for (const channel of ["global", "music", "makers"]) {
      await app.selectChannel(channel);
      const expected = sameAccount && oldDrafts[channel] ? `${oldDrafts[channel]}\n\n${incoming[channel]}` : incoming[channel];
      assert.equal(element("#messageInput").value, expected);
    }
    assert.equal(app.replyDrafts.makers, undefined, "Fresh text must not inherit a reply with no saved text");
    await app.selectChannel("lounge");
    assert.equal(element("#messageInput").value, "");
    assert.equal(app.replyDrafts.lounge, undefined, "Typing and clearing before confirmation must not revive an empty old reply");
    assert.equal(element("#replyPreview").classList.contains("hidden"), true);
    if (sameAccount) assert.equal(app.replyDrafts.music.id, "saved-music-reply", "Combined saved text retains its visible reply context");
    const persisted = JSON.parse(storage.get("orbit.chat.v3"));
    if (!sameAccount) {
      assert.deepEqual(persisted.draftsByIdentity["user-saved-account"], oldDrafts);
      assert.deepEqual(persisted.replyDraftsByIdentity["user-saved-account"], oldReplies);
    }
    await app.selectChannel("travel");
    assert.equal(element("#messageInput").value, sameAccount ? oldDrafts.travel : "");
    const owner = profile ? `user-${profile.id}` : "guest-pending-guest";
    assert.equal(persisted.draftsByIdentity[owner].makers, incoming.makers);
  }
});

test("pending identity leaves untouched same-account drafts and replies available after confirmation", async () => {
  const me = deferred(), started = deferred(), profile = { id: "untouched-account", name: "Untouched account" };
  const oldDrafts = { global: "Untouched World draft", music: "Untouched music draft" };
  const oldReplies = { music: { id: "untouched-reply", user: "Saved person", text: "An untouched saved reply" } };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "untouched-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-untouched-account", drafts: oldDrafts, draftsByIdentity: { "user-untouched-account": oldDrafts }, replyDrafts: oldReplies, replyDraftsByIdentity: { "user-untouched-account": oldReplies } })]]);
  const { app, element } = fixture({ storage, request(record) {
    if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
  } });
  const startup = app.start(); await started.promise;
  for (const channel of ["music", "travel", "global", "music"]) {
    await app.selectChannel(channel); assert.equal(element("#messageInput").value, "");
  }
  me.resolve({ user: profile }); await startup;
  assert.equal(element("#messageInput").value, oldDrafts.music);
  assert.equal(element("#replyPreview").classList.contains("hidden"), false);
  assert.equal(element("#replyUser").textContent, "Saved person");
  assert.equal(app.replyDrafts.music.id, "untouched-reply");
  await app.selectChannel("global"); assert.equal(element("#messageInput").value, oldDrafts.global);
  const persisted = JSON.parse(storage.get("orbit.chat.v3"));
  assert.deepEqual(persisted.draftsByIdentity["user-untouched-account"], oldDrafts);
  assert.deepEqual(persisted.replyDraftsByIdentity["user-untouched-account"], oldReplies);
});

test("pending identity draft conflicts retain both full texts across room restores and remain unsendable above the limit", async () => {
  const me = deferred(), started = deferred(), oldText = `Saved ${"a".repeat(390)}`, incomingText = `Pending ${"b".repeat(390)}`;
  const oldDrafts = { global: oldText };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "long-guest", name: "Guest" }, active: "global", view: "chat", draftIdentity: "user-long-account", drafts: oldDrafts, draftsByIdentity: { "user-long-account": oldDrafts } })]]);
  const { app, element } = fixture({ storage, request(record) {
    if (record.url.pathname === "/api/me") { started.resolve(); return me.promise; }
  } });
  const startup = app.start(); await started.promise;
  element("#messageInput").value = incomingText; app.saveDraft();
  await app.selectChannel("music"); await app.selectChannel("global");
  assert.equal(element("#messageInput").value, incomingText);
  me.resolve({ user: { id: "long-account", name: "Long account" } }); await startup;
  const combined = `${oldText}\n\n${incomingText}`;
  assert.ok(combined.length > 700); assert.equal(element("#messageInput").value, combined);
  await app.selectChannel("music"); await app.selectChannel("global");
  app.setConnected(true);
  assert.equal(element("#messageInput").value, combined, "Restoring the room must not truncate either text");
  assert.equal(app.drafts.global, combined);
  assert.equal(element("#charCount").textContent, combined.length);
  assert.equal(element("#sendButton").disabled, true);
  assert.match(element("#draftHint").textContent, /700 characters or fewer/);
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).draftsByIdentity["user-long-account"].global, combined);
});

test("damaged saved settings open safely and preserve the original before saving a new guest", () => {
  for (const raw of ["null", "[]", "42", '"old settings"', "{unfinished"]) {
    const storage = new Map([["orbit.chat.v3", raw]]);
    const { app, element } = fixture({ storage });
    app.bind(); app.chooseDrafts(null); app.renderMessages();
    assert.equal(typeof app.state.guest.id, "string");
    assert.match(app.state.guest.name, /^Guest /);
    assert.equal(app.state.storageAvailable, true);
    assert.equal([...storage].find(([key]) => key.startsWith("orbit.chat.v3.recovery."))?.[1], raw);
    element("#messageInput").value = "Recovered and ready to chat";
    app.saveDraft();
    assert.equal(JSON.parse(storage.get("orbit.chat.v3")).drafts.global, "Recovered and ready to chat");
  }
});

test("recovery storage failure keeps the damaged original and new drafts usable in memory", () => {
  const storage = new Map([["orbit.chat.v3", "null"]]);
  const { app, element } = fixture({ storage, storageBlocked: true });
  app.chooseDrafts(null);
  element("#messageInput").value = "Keep this draft in the tab"; app.saveDraft();
  assert.equal(storage.get("orbit.chat.v3"), "null");
  assert.equal(app.state.storageAvailable, false);
  app.restoreDraft();
  assert.equal(element("#messageInput").value, "Keep this draft in the tab");
  assert.equal(element("#draftHint").textContent, "Draft kept in this tab");
});

test("invalid saved guest details cannot break identity display or replace valid drafts", () => {
  for (const guest of [42, "old guest", {}, { id: "", name: "" }, { id: "old", name: 17 }]) {
    const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest, drafts: { global: "Still here" } })]]);
    const { app, element } = fixture({ storage });
    app.chooseDrafts(null); app.bind();
    assert.match(app.state.guest.name, /^Guest /);
    assert.equal(element("#messageInput").value, "Still here");
  }
});

test("a stalled poll times out, releases its lock, and reconnects on the next attempt", async () => {
  const started = deferred(), stalled = deferred(); let attempts = 0;
  const testCase = fixture({ request(record) {
    if (record.url.pathname === "/api/updates" && ++attempts === 1) { started.resolve(); return stalled.promise; }
  } });
  const { app, element, requests, timers, timerDelays } = testCase;
  app.state.connected = true;
  const poll = app.pollUpdates(); await started.promise;
  const deadline = [...timerDelays].find(([, delay]) => delay === 15000)?.[0];
  assert.ok(deadline, "A stalled request must have a bounded deadline");
  timers.get(deadline)(); await poll;
  assert.equal(app.state.connected, false);
  assert.match(element("#connectionLabel").textContent, /Reconnecting/);
  assert.equal(requests.find(record => record.url.pathname === "/api/updates").signal.aborted, true);
  assert.equal(timers.size, 0, "Request deadlines are removed after failure");
  await app.pollUpdates();
  assert.equal(requests.filter(record => record.url.pathname === "/api/updates").length, 2);
  assert.equal(app.state.connected, true);
  assert.equal(timers.size, 0, "Successful requests also remove their deadlines");
});

test("a limited heartbeat or failed history refresh keeps a live polling connection usable", async () => {
  const limited = () => mockHttp({ error: "Too many attempts. Wait a few minutes and try again." }, { status: 429 });
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/updates") return { events: [], members: [], nextSeq: 3 };
    if (record.url.pathname === "/api/presence" || record.url.pathname === "/api/voice/join") return limited();
    if (record.url.pathname === "/api/messages") return mockHttp({ error: "The chat service could not complete this request." }, { status: 500 });
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.voiceRoom = "global";
  await app.pollUpdates();
  assert.equal(app.state.connected, true, "a limited heartbeat does not mark chat offline");
  assert.doesNotMatch(element("#connectionLabel").textContent, /Reconnecting/);
  assert.equal(app.state.voiceRoom, "global", "a limited voice heartbeat keeps the call until the user leaves");
  assert.match(app.state.voiceError, /Too many attempts/);
  assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.method === "GET"));
  await app.pollUpdates();
  assert.equal(requests.filter(record => record.url.pathname === "/api/presence").length, 1, "a failed heartbeat waits for the next heartbeat interval before retrying");
  assert.equal(requests.filter(record => record.url.pathname === "/api/voice/join").length, 1, "a failed voice heartbeat waits too instead of hitting the rate limit on every poll");
  assert.equal(app.state.connected, true);
});

test("unreadable responses fail clearly while a valid server rejection keeps its message and status", async () => {
  const cases = [
    [mockHttp(null, { jsonError: new SyntaxError("Unexpected HTML") }), /unreadable response/],
    [mockHttp([]), /unreadable response/], [mockHttp(null), /unreadable response/],
    [mockHttp("proxy response"), /unreadable response/],
    [mockHttp(null, { status: 502, jsonError: new SyntaxError("Unexpected HTML") }), /unavailable \(502\)/]
  ];
  for (const [response, message] of cases) {
    const { app, timers } = fixture({ request: () => response });
    await assert.rejects(app.api("/api/me"), message);
    assert.equal(timers.size, 0);
  }
  const { app, timers } = fixture({ request: () => mockHttp({ error: "That password was not accepted." }, { status: 401 }) });
  await assert.rejects(app.api("/api/login", { method: "POST", body: "{}" }), error => {
    assert.equal(error.message, "That password was not accepted.");
    assert.equal(error.status, 401); assert.notEqual(error.uncertain, true); return true;
  });
  assert.equal(timers.size, 0);
});

test("an unconfirmed send retains its text, warns about delivery, and never retries automatically", async () => {
  const started = deferred(), stalled = deferred();
  const { app, element, requests, timers, timerDelays } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return stalled.promise; }
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.view = "chat";
  element("#messageInput").value = "Keep this unconfirmed message";
  const send = app.sendMessage(element("#messageInput").value); await started.promise;
  element("#messageInput").value = "A newer draft"; app.saveDraft();
  const deadline = [...timerDelays].find(([, delay]) => delay === 15000)?.[0]; assert.ok(deadline);
  timers.get(deadline)(); await send;
  const item = app.state.messages.global[0];
  assert.equal(item.text, "Keep this unconfirmed message"); assert.equal(item.failed, true); assert.equal(item.uncertain, true);
  assert.equal(element("#messageInput").value, "A newer draft");
  assert.match(element("#messageList").innerHTML, /Delivery unconfirmed/);
  assert.match(element("#toast").textContent, /Check the conversation before using Try again/);
  for (const callback of [...timers.values()]) callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.filter(record => record.method === "POST" && record.url.pathname === "/api/messages").length, 1);
});

test("creating a room or party opens its chat while preserving the active call and old draft", async () => {
  for (const isParty of [false, true]) {
    const created = { id: isParty ? "party-created" : "room-created", name: "A new conversation", type: isParty ? "party" : "channel" };
    const { app, element, requests } = fixture({ request: record => record.url.pathname === (isParty ? "/api/parties" : "/api/rooms") ? { room: created, inviteCode: "test-invite" } : undefined });
    app.chooseDrafts(null); app.state.view = "discover"; app.state.voiceRoom = "global";
    element("#messageInput").value = "Keep my World draft";
    app.roomForm(isParty); element("#roomName").value = created.name; element("#roomTopic").value = "A topic";
    const form = element("#roomForm"); await form.onsubmit({ preventDefault() {}, currentTarget: form });
    assert.equal(app.state.active, created.id); assert.equal(app.state.view, "chat");
    assert.equal(app.messageFollow.room, created.id); assert.equal(app.state.voiceRoom, "global");
    assert.equal(app.drafts.global, "Keep my World draft"); assert.equal(element("#messageInput").value, "");
    assert.ok(!requests.some(record => record.url.pathname === "/api/voice/leave"), "opening a text conversation must not hang up an active call");
    assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === created.id));
    assert.equal(element("#chatView").classList.contains("hidden"), false);
    if (isParty) assert.match(element("#modalRoot").innerHTML, /Invite someone to A new conversation/);
  }
});

test("a completed creation preserves a newer dialog and does not pull the user into a dismissed conversation", async () => {
  for (const isParty of [false, true]) {
    const response = deferred(), started = deferred();
    const created = { id: isParty ? "late-party" : "late-room", name: "Delayed conversation", type: isParty ? "party" : "channel" };
    const { app, element, requests } = fixture({ request(record) {
      if (record.url.pathname === (isParty ? "/api/parties" : "/api/rooms")) { started.resolve(); return response.promise; }
    } });
    app.chooseDrafts(null); app.state.view = "chat";
    app.roomForm(isParty); element("#roomName").value = created.name;
    const form = element("#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
    await started.promise;
    app.closeModal(); app.inviteGeneral();
    const newerDialog = element("#modalRoot").innerHTML;
    response.resolve({ room: created, inviteCode: "synthetic-invite" }); await creating;
    assert.equal(element("#modalRoot").innerHTML, newerDialog, "A late creation must not replace the next dialog");
    assert.equal(app.state.active, "global");
    assert.equal((isParty ? app.state.parties : app.state.rooms)[0].id, created.id, "An accepted creation stays available to its current identity");
    assert.equal(requests.some(record => record.url.pathname === "/api/messages"), false, "A dismissed creation must not navigate");
  }
});

test("room and party creations from an earlier identity cannot leak into the current session", async () => {
  for (const isParty of [false, true]) {
    const response = deferred(), started = deferred();
    const { app, element } = fixture({ request(record) {
      if (record.url.pathname === (isParty ? "/api/parties" : "/api/rooms")) { started.resolve(); return response.promise; }
    } });
    app.chooseDrafts(null); app.roomForm(isParty); element("#roomName").value = "Old identity conversation";
    const form = element("#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
    await started.promise;
    app.closeModal(); await app.refreshIdentity({ id: "different-account", name: "Different account" }, true);
    app.inviteGeneral(); const newerDialog = element("#modalRoot").innerHTML;
    response.resolve({ room: { id: "old-identity-space", name: "Old identity conversation", type: isParty ? "party" : "channel" }, inviteCode: "old-code" });
    await creating;
    assert.equal(app.state.active, "global"); assert.equal(app.state.rooms.length, 0); assert.equal(app.state.parties.length, 0);
    assert.equal(element("#modalRoot").innerHTML, newerDialog);
    assert.equal(app.state.profile.id, "different-account");
  }
});

test("server and channel creation results respect dismissal and identity changes", async () => {
  for (const channel of [false, true]) for (const changeIdentity of [false, true]) {
    const response = deferred(), started = deferred();
    const original = { id: "existing-server", name: "Existing server", channels: [{ id: "existing-text", name: "Existing text", type: "text" }] };
    const createdChannel = { id: "new-server-text", name: "New text", type: "text" };
    const createdServer = { id: channel ? original.id : "created-server", name: "Created server", channels: [...(channel ? original.channels : []), createdChannel] };
    const endpoint = channel ? "/api/servers/channels" : "/api/servers";
    const { app, element, requests } = fixture({ request(record) {
      if (record.url.pathname === endpoint) { started.resolve(); return response.promise; }
    } });
    app.chooseDrafts(null); app.state.servers = [original];
    if (channel) app.addServerChannelModal(original.id); else app.createServerModal();
    element(channel ? "#serverChannelName" : "#serverName").value = "Created name";
    const form = element(channel ? "#serverChannelForm" : "#serverForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
    await started.promise; app.closeModal();
    if (changeIdentity) await app.refreshIdentity({ id: "new-creation-account", name: "New account" }, true);
    app.inviteGeneral(); const newerDialog = element("#modalRoot").innerHTML;
    response.resolve({ server: createdServer, channel: createdChannel, inviteCode: "synthetic-server-code" }); await creating;
    assert.equal(element("#modalRoot").innerHTML, newerDialog); assert.equal(app.state.active, "global");
    assert.equal(app.state.servers.length, changeIdentity ? 0 : channel ? 1 : 2);
    if (!changeIdentity) assert.ok(app.state.servers.some(server => server.channels.some(item => item.id === createdChannel.id)));
    assert.equal(requests.some(record => record.url.pathname === "/api/messages"), false);
  }
});

test("space creations reject duplicate submissions and keep late failures out of replacement forms", async () => {
  for (const kind of ["room", "party", "server", "channel"]) {
    const response = deferred(), started = deferred();
    const endpoint = { room: "/api/rooms", party: "/api/parties", server: "/api/servers", channel: "/api/servers/channels" }[kind];
    const { app, element, requests } = fixture({ request(record) {
      if (record.url.pathname === endpoint) { started.resolve(); return response.promise; }
    } });
    app.chooseDrafts(null); app.state.servers = [{ id: "server-for-channel", name: "Existing server", channels: [] }];
    const open = () => kind === "server" ? app.createServerModal() : kind === "channel" ? app.addServerChannelModal("server-for-channel") : app.roomForm(kind === "party");
    const formId = kind === "server" ? "#serverForm" : kind === "channel" ? "#serverChannelForm" : "#roomForm";
    const nameId = kind === "server" ? "#serverName" : kind === "channel" ? "#serverChannelName" : "#roomName";
    const errorId = kind === "server" ? "#serverError" : kind === "channel" ? "#serverChannelError" : "#roomError";
    open(); element(nameId).value = "Original name";
    const form = element(formId), submit = form.onsubmit;
    const creating = submit({ preventDefault() {}, currentTarget: form }); await started.promise;
    await submit({ preventDefault() {}, currentTarget: form });
    assert.equal(requests.filter(record => record.url.pathname === endpoint).length, 1, "Only one creation may be in flight per form");
    app.closeModal(); open(); element(nameId).value = "Replacement form name";
    response.resolve(mockHttp({ error: "Old creation failed" }, { status: 400 })); await creating;
    assert.equal(element(errorId).textContent, ""); assert.equal(element(nameId).value, "Replacement form name");
    await submit({ preventDefault() {}, currentTarget: form });
    assert.equal(requests.filter(record => record.url.pathname === endpoint).length, 1, "A detached handler cannot submit a replacement form's fields");
  }
});

test("a creation invitation does not replace a dialog opened while its conversation loads", async () => {
  for (const server of [false, true]) {
    const history = deferred(), started = deferred();
    const created = { id: "created-space", name: "Created space", type: "party", channels: [{ id: "created-space-text", name: "Text", type: "text" }] };
    const expectedChannel = server ? created.channels[0].id : created.id;
    const { app, element } = fixture({ request(record) {
      if (record.url.pathname === (server ? "/api/servers" : "/api/parties")) return server ? { server: created, inviteCode: "code" } : { room: created, inviteCode: "code" };
      if (record.url.pathname === "/api/messages") { started.resolve(); return history.promise; }
    } });
    app.chooseDrafts(null);
    if (server) app.createServerModal(); else app.roomForm(true);
    element(server ? "#serverName" : "#roomName").value = created.name;
    const form = element(server ? "#serverForm" : "#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
    await started.promise; assert.equal(app.state.active, expectedChannel);
    app.inviteGeneral(); const newerDialog = element("#modalRoot").innerHTML;
    history.resolve({ messages: [] }); await creating;
    assert.equal(element("#modalRoot").innerHTML, newerDialog);
  }
});

test("late creation invitations respect newer view and channel navigation, including a return", async () => {
  for (const server of [false, true]) for (const destination of ["discover", "return", "channel-return", "owner"]) {
    const history = deferred(), started = deferred();
    let histories = 0;
    const created = { id: "navigation-party", name: "Navigation party", type: "party", channels: [{ id: "navigation-text", name: "Text", type: "text" }] };
    const channel = server ? created.channels[0].id : created.id;
    const { app, element } = fixture({ request(record) {
      if (record.url.pathname === (server ? "/api/servers" : "/api/parties")) return server ? { server: created, inviteCode: "navigation-code" } : { room: created, inviteCode: "navigation-code" };
      if (record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === channel && histories++ === 0) { started.resolve(); return history.promise; }
    } });
    app.chooseDrafts(null);
    if (server) app.createServerModal(); else app.roomForm(true);
    element(server ? "#serverName" : "#roomName").value = created.name;
    const form = element(server ? "#serverForm" : "#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
    await started.promise;
    if (destination === "owner") app.chooseDrafts({ id: "new-history-owner" });
    else if (destination === "channel-return") { await app.selectChannel("travel"); await app.selectChannel(channel); }
    else { app.setView("discover"); if (destination === "return") app.setView("chat"); }
    history.resolve({ messages: [] }); await creating;
    assert.equal(app.state.view, destination === "discover" ? "discover" : "chat");
    assert.equal(element("#modalRoot").innerHTML, "", "A newer navigation intent cancels the automatic invitation, even when the user returns");
  }
});

test("dismissed accepted party invitations remain available only to the current session", async () => {
  const response = deferred(), started = deferred(), created = { id: "recoverable-party", name: "Recoverable party", type: "party" };
  const { app, element, storage, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/parties") { started.resolve(); return response.promise; }
  } });
  app.chooseDrafts(null); app.bind(); app.roomForm(true); element("#roomName").value = created.name;
  const form = element("#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
  await started.promise; app.closeModal(); app.setView("discover");
  response.resolve({ room: created, inviteCode: "recoverable-private-code" }); await creating;
  assert.equal(element("#modalRoot").innerHTML, "");
  await app.selectChannel(created.id);
  assert.equal(element("#partyInvite").classList.contains("hidden"), false);
  element("#partyInvite").onclick();
  const markup = element("#modalRoot").innerHTML;
  assert.match(markup, /Invite someone to Recoverable party/);
  const link = new URL(markup.match(/id="inviteLink"[^>]*value="([^"]+)"/)[1]);
  assert.equal(JSON.parse(atob(link.searchParams.get("invite"))).inviteCode, "recoverable-private-code");
  assert.equal([...storage.values()].some(value => value.includes("recoverable-private-code")), false, "Private invite capabilities must not be persisted");
  app.closeModal(); element("#peopleInvite").onclick();
  assert.match(element("#modalRoot").innerHTML, /Invite someone to TurboChat/, "People invite keeps its general-site destination");
  app.closeModal(); await app.refreshIdentity({ id: "next-invite-owner", name: "Next identity" }, true);
  app.state.parties = [created]; await app.selectChannel(created.id);
  assert.equal(element("#partyInvite").classList.contains("hidden"), true, "An old identity's invite cannot reappear");
  element("#partyInvite").onclick();
  assert.equal(element("#modalRoot").innerHTML, "");
  assert.equal(requests.some(record => /\/api\/parties\/join/.test(record.url.pathname)), false);
});

test("resolving a different draft owner removes session-only party invitations", async () => {
  const created = { id: "previous-party", name: "Previous party", type: "party" };
  const { app, element } = fixture({ request: record => record.url.pathname === "/api/parties" ? { room: created, inviteCode: "previous-owner-code" } : undefined });
  app.chooseDrafts(null); app.bind(); app.roomForm(true); element("#roomName").value = created.name;
  const form = element("#roomForm"); await form.onsubmit({ preventDefault() {}, currentTarget: form });
  app.closeModal(); app.chooseDrafts({ id: "resolved-different-owner" }); app.renderMessages();
  assert.equal(element("#partyInvite").classList.contains("hidden"), true);
  element("#partyInvite").onclick();
  assert.equal(element("#modalRoot").innerHTML, "");
});

test("a pending creation cannot regain invite access after its draft owner changes", async () => {
  const response = deferred(), started = deferred();
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/parties") { started.resolve(); return response.promise; }
  } });
  app.chooseDrafts(null); app.bind(); app.roomForm(true); element("#roomName").value = "Previous session party";
  const form = element("#roomForm"), creating = form.onsubmit({ preventDefault() {}, currentTarget: form });
  await started.promise; app.closeModal(); app.chooseDrafts({ id: "newly-resolved-owner" });
  response.resolve({ room: { id: "previous-session-party", name: "Previous session party", type: "party" }, inviteCode: "stale-code" }); await creating;
  assert.equal(app.state.parties.length, 0);
  assert.equal(element("#modalRoot").innerHTML, "");
});

test("successful server and channel creations still open the accepted destination", async () => {
  for (const isChannel of [false, true]) {
    const original = { id: "original-server", name: "Original server", channels: [{ id: "original-text", name: "Original text", type: "text" }] };
    const channel = { id: "accepted-text", name: "Accepted text", type: "text" };
    const server = { id: isChannel ? original.id : "accepted-server", name: "Accepted server", channels: isChannel ? [...original.channels, channel] : [channel] };
    const endpoint = isChannel ? "/api/servers/channels" : "/api/servers";
    const { app, element, requests } = fixture({ request: record => record.url.pathname === endpoint ? { server, channel, inviteCode: "accepted-code" } : undefined });
    app.chooseDrafts(null); app.state.servers = [original]; app.state.view = "discover";
    element("#messageInput").value = "Keep original World draft";
    if (isChannel) app.addServerChannelModal(original.id); else app.createServerModal();
    element(isChannel ? "#serverChannelName" : "#serverName").value = "Accepted name";
    const form = element(isChannel ? "#serverChannelForm" : "#serverForm");
    await form.onsubmit({ preventDefault() {}, currentTarget: form });
    assert.equal(app.state.active, channel.id); assert.equal(app.state.view, "chat");
    assert.equal(app.drafts.global, "Keep original World draft");
    assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === channel.id));
    if (isChannel) assert.equal(element("#modalRoot").innerHTML, "");
    else assert.match(element("#modalRoot").innerHTML, /Invite someone to Accepted server/);
  }
});

test("a rejected room creation keeps the form values and presents its error beside the form", async () => {
  const { app, element } = fixture({ request: record => record.url.pathname === "/api/rooms" ? mockHttp({ error: "Choose another room name." }, { status: 400 }) : undefined });
  app.roomForm(false); element("#roomName").value = "My room"; element("#roomTopic").value = "Keep this topic";
  const form = element("#roomForm"); await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(element("#roomError").textContent, "Choose another room name.");
  assert.equal(form.querySelector("button").disabled, false);
  assert.equal(element("#roomName").value, "My room"); assert.equal(element("#roomTopic").value, "Keep this topic");
  assert.equal(app.state.active, "global"); assert.equal(app.state.rooms.length, 0);
});

test("switching account modes preserves identity fields without keeping passwords or persisting the draft", () => {
  const { app, element, storage } = fixture();
  app.authModal();
  element("#authEmail").value = "first@example.test"; element("#authPassword").value = "only-in-this-form";
  element("#toLogin").onclick();
  assert.equal(element("#authPassword").value, "only-in-this-form", "Selecting the current mode must leave its form intact");
  element("#toRegister").onclick();
  assert.equal(element("#authEmail").value, "first@example.test"); assert.equal(element("#authPassword").value, "");
  assert.equal(element("#toRegister").getAttribute("aria-pressed"), "true");
  element("#authName").value = "My display name"; element("#authEmail").value = "edited@example.test"; element("#authPassword").value = "new-secret";
  element("#toLogin").onclick();
  assert.equal(element("#authEmail").value, "edited@example.test"); assert.equal(element("#authPassword").value, "");
  assert.equal(element("#toLogin").getAttribute("aria-pressed"), "true");
  element("#toRegister").onclick();
  assert.equal(element("#authName").value, "My display name"); assert.equal(element("#authEmail").value, "edited@example.test");
  app.authModal();
  assert.equal(element("#authEmail").value, "", "A new sign-in visit must not retain the previous dialog draft");
  assert.equal([...storage.values()].some(value => /edited@example|new-secret|My display name/.test(value)), false);
});

test("both invitation flows copy their exact link and announce success only after the clipboard confirms", async () => {
  for (const created of [false, true]) {
    const copied = [], pending = deferred();
    const { app, element } = fixture({ navigator: { clipboard: { writeText: text => { copied.push(text); return pending.promise; } } } });
    if (created) app.inviteCreated({ id: "private-fixture", name: 'My <party> \"name\"', topic: "Music" }, "fixture-code");
    else app.inviteGeneral();
    const button = element("#copyInvite"), status = element("#inviteCopyStatus");
    const first = button.onclick(); await button.onclick();
    assert.equal(copied.length, 1); assert.equal(button.disabled, true); assert.equal(status.textContent, "");
    const link = new URL(copied[0]);
    assert.equal(link.origin, "https://orbit.test");
    if (created) {
      const invite = JSON.parse(atob(link.searchParams.get("invite").replace(/-/g, "+").replace(/_/g, "/")));
      assert.equal(invite.id, "private-fixture"); assert.equal(invite.inviteCode, "fixture-code");
    } else assert.equal(link.href, "https://orbit.test/");
    assert.match(element("#modalRoot").innerHTML, /aria-label="Invite link" aria-describedby="inviteCopyStatus"/);
    pending.resolve(); await first;
    assert.equal(status.textContent, "Invite copied."); assert.equal(button.disabled, false);
  }
});

test("blocked invite copying offers selected manual text and never claims an unsuccessful copy", async () => {
  for (const result of [false, true, "throw"]) {
    let attempts = 0;
    const { app, element } = fixture({ navigator: { clipboard: { writeText: async () => { throw new Error("Clipboard blocked"); } } }, copy(command) { attempts++; assert.equal(command, "copy"); if (result === "throw") throw new Error("Copy blocked"); return result; } });
    app.inviteGeneral(); await element("#copyInvite").onclick();
    assert.equal(attempts, 1); assert.equal(element("#inviteLink").selected, true); assert.equal(element("#inviteLink").focused, true);
    assert.equal(element("#copyInvite").disabled, false);
    if (result === true) assert.equal(element("#inviteCopyStatus").textContent, "Invite copied.");
    else assert.match(element("#inviteCopyStatus").textContent, /couldn’t copy.*manually/);
    assert.notEqual(element("#toast").textContent, "Invite copied.");
  }
});

test("a closed invite cannot reclaim focus or report late clipboard results", async () => {
  for (const failed of [false, true]) {
    const pending = deferred(); let attempts = 0;
    const { app, element } = fixture({ navigator: { clipboard: { writeText: () => pending.promise } }, copy() { attempts++; return true; } });
    app.inviteGeneral();
    const input = element("#inviteLink"), status = element("#inviteCopyStatus"), copied = element("#copyInvite").onclick();
    input.isConnected = false;
    if (failed) pending.reject(new Error("Late clipboard failure")); else pending.resolve();
    await copied;
    assert.equal(status.textContent, ""); assert.equal(input.focused, undefined); assert.equal(attempts, 0);
  }
});

test("a confirmed sign-in survives a conversation outage and schedules recovery without claiming sign-in failed", async () => {
  const profile = { id: "verified-test-person", name: "Test person" };
  const { app, element, requests, timerDelays, intervals, storage } = fixture({ request(record) {
    if (["/api/login", "/api/me"].includes(record.url.pathname)) return { user: profile };
    if (record.url.pathname === "/api/bootstrap") return mockHttp({ error: "Conversations are unavailable." }, { status: 503 });
  } });
  app.chooseDrafts(null); element("#messageInput").value = "Keep this guest draft";
  app.authModal(); element("#authEmail").value = "person@example.test"; element("#authPassword").value = "fixture-password";
  const form = element("#authForm"); await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(app.state.profile.id, profile.id); assert.equal(app.state.connected, false); assert.equal(app.state.loading, false);
  assert.equal(app.drafts.global, undefined);
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).draftsByIdentity[`guest-${app.state.guest.id}`].global, "Keep this guest draft");
  assert.match(element("#identityHint").textContent, /Signed in as Test person/);
  assert.equal(element("#modalRoot").innerHTML, ""); assert.equal(element("#authError").textContent, "");
  assert.match(element("#toast").textContent, /Signed in as Test person.*conversations are reconnecting/);
  assert.equal(element("#connectionBanner").classList.contains("hidden"), false);
  assert.ok([...timerDelays.values()].includes(8000)); assert.equal(intervals.size, 0);
  assert.equal(requests.filter(record => record.url.pathname === "/api/login").length, 1);
  element("#messageInput").value = "Keep this account draft"; app.saveDraft();
  await app.signOut();
  assert.equal(app.state.profile, null); assert.equal(app.state.connected, false);
  assert.equal(element("#messageInput").value, "Keep this guest draft");
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).draftsByIdentity[`user-${profile.id}`].global, "Keep this account draft");
  assert.match(element("#toast").textContent, /Signed out.*conversations are reconnecting/);
});

test("an accepted login without a confirmed session stays a guest and offers a truthful retry", async () => {
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/login") return { user: { id: "unconfirmed-person", name: "Test person" } };
    if (record.url.pathname === "/api/me") return { user: null };
  } });
  app.authModal(); const form = element("#authForm");
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(app.state.profile, null);
  assert.match(element("#authError").textContent, /Sign-in could not be confirmed/);
  assert.equal(form.querySelector(".submit-button").disabled, false);
  assert.equal(requests.some(record => record.url.pathname === "/api/bootstrap"), false);
});

test("stale startup session results and failures cannot overwrite a newer confirmed identity", async () => {
  for (const fails of [false, true]) {
    const session = deferred(), started = deferred(), profile = { id: "new-person", name: "New identity" };
    const { app, element, timerDelays } = fixture({ request(record) {
      if (record.url.pathname === "/api/me") { started.resolve(); return session.promise; }
      if (record.url.pathname === "/api/bootstrap") return mockHttp({ error: "Reconnect later" }, { status: 503 });
    } });
    const startup = app.start(); await started.promise;
    assert.equal(await app.refreshIdentity(profile), false);
    const before = [...timerDelays].filter(([, delay]) => delay === 8000);
    if (fails) session.reject(new Error("Stale connection failure")); else session.resolve({ user: null });
    await startup;
    assert.equal(app.state.profile.id, profile.id); assert.equal(app.state.channelErrors.global, "Reconnect later");
    assert.match(element("#identityHint").textContent, /New identity/);
    assert.deepEqual([...timerDelays].filter(([, delay]) => delay === 8000), before, "The stale startup cannot replace the current recovery timer");
  }
});

test("an invite response from an earlier identity cannot join a room after identity changes", async () => {
  const join = deferred(), started = deferred(), profile = { id: "new-person", name: "New identity" };
  const invite = btoa(JSON.stringify({ kind: "party", id: "old-private-party", inviteCode: "old-code", name: "Old invitation" }));
  const { app, requests, historyChanges } = fixture({ locationSearch: `?invite=${encodeURIComponent(invite)}`, request(record) {
    if (record.url.pathname === "/api/me") return { user: null };
    if (record.url.pathname === "/api/parties/join") { started.resolve(); return join.promise; }
    if (record.url.pathname === "/api/bootstrap") return mockHttp({ error: "Reconnect later" }, { status: 503 });
  } });
  const startup = app.start(); await started.promise;
  await app.refreshIdentity(profile);
  join.resolve({ room: { id: "old-private-party", name: "Old invitation", type: "party" } }); await startup;
  assert.equal(app.state.profile.id, profile.id); assert.equal(app.state.active, "global");
  assert.equal(app.state.parties.length, 0); assert.equal(app.state.view, "discover");
  assert.equal(historyChanges.length, 0);
  assert.equal(requests.filter(record => record.url.pathname === "/api/bootstrap").length, 1);
});

test("a delayed room poll cannot put the previous room's messages in the newly selected room", async () => {
  const response = deferred(), started = deferred();
  const { app } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "global") {
      started.resolve(); return response.promise;
    }
  } });
  const poll = app.pollUpdates();
  await started.promise;
  await app.selectChannel("music");
  response.resolve({ messages: [{ id: "world-only", text: "World history", createdAt: "2026-10-27T12:00:00Z" }] });
  await poll;
  assert.equal(app.state.active, "music");
  assert.equal(app.state.messages.global[0].id, "world-only");
  assert.equal(app.state.messages.music.length, 0);
});

test("room drafts survive switching rooms and reloading the application", async () => {
  const { app, element, storage } = fixture();
  app.chooseDrafts(null);
  element("#messageInput").value = "A world draft";
  app.saveDraft();
  await app.selectChannel("music");
  assert.equal(element("#messageInput").value, "");
  element("#messageInput").value = "A music draft";
  app.saveDraft();
  await app.selectChannel("global");
  assert.equal(element("#messageInput").value, "A world draft");
  const reload = fixture({ storage });
  reload.app.chooseDrafts(null); reload.app.restoreDraft();
  assert.equal(reload.app.state.active, "global");
  assert.equal(reload.element("#messageInput").value, "A world draft");
  await reload.app.selectChannel("music");
  assert.equal(reload.element("#messageInput").value, "A music draft");
});

test("a failed send preserves newer text and keeps the unsent message available to retry", async () => {
  const response = deferred();
  const { app, element } = fixture({ request: record => record.method === "POST" && record.url.pathname === "/api/messages" ? response.promise : undefined });
  app.chooseDrafts(null); app.state.connected = true;
  element("#messageInput").value = "First message";
  app.saveDraft();
  const sending = app.sendMessage(element("#messageInput").value);
  element("#messageInput").value = "Newer draft";
  app.saveDraft();
  response.reject(new Error("Network unavailable"));
  await sending;
  assert.equal(element("#messageInput").value, "Newer draft");
  assert.equal(app.drafts.global, "Newer draft");
  assert.equal(app.state.messages.global[0].text, "First message");
  assert.equal(app.state.messages.global[0].failed, true);
  assert.equal(app.state.messages.global[0].pending, false);
  assert.match(element("#messageList").innerHTML, /Try again/);
});

test("a failed send in the previous room cannot replace the active room's draft", async () => {
  const response = deferred();
  const { app, element } = fixture({ request: record => record.method === "POST" && record.url.pathname === "/api/messages" ? response.promise : undefined });
  app.chooseDrafts(null); app.state.connected = true;
  element("#messageInput").value = "Unsent World message";
  const sending = app.sendMessage(element("#messageInput").value);
  await app.selectChannel("music");
  element("#messageInput").value = "Keep this music draft";
  app.saveDraft();
  response.reject(new Error("Network unavailable"));
  await sending;
  assert.equal(app.state.active, "music");
  assert.equal(element("#messageInput").value, "Keep this music draft");
  assert.equal(app.drafts.music, "Keep this music draft");
  assert.equal(app.state.messages.music.length, 0);
  assert.equal(app.state.messages.global[0].failed, true);
});

test("typing-stop clears both the peer and its visible typing indicator", () => {
  const { app, element, timers } = fixture();
  app.receiveLiveEvent({ type: "typing", id: "other-guest", name: "Someone", channel: "global" });
  assert.match(element("#typingIndicator").textContent, /Someone is typing/);
  assert.equal(timers.size, 1);
  app.receiveLiveEvent({ type: "typing-stop", id: "other-guest", channel: "global" });
  assert.equal(element("#typingIndicator").textContent, "");
  assert.equal(app.typingPeers.size, 0);
  assert.equal(timers.size, 0);
});

test("Enter during IME composition does not send or suppress text confirmation", () => {
  const { app, element, requests } = fixture();
  app.bind(); app.state.connected = true;
  const input = element("#messageInput"); input.value = "入力中";
  let prevented = 0;
  for (const composition of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
    input.onkeydown({ key: "Enter", shiftKey: false, currentTarget: input, preventDefault: () => prevented++, ...composition });
  }
  assert.equal(prevented, 0);
  assert.equal(input.value, "入力中");
  assert.equal(requests.length, 0);
  assert.equal(app.state.messages.global, undefined);
});

test("initial loading does not claim an empty conversation or offer a premature first message", () => {
  const { app, element } = fixture();
  app.renderMessages();
  assert.equal(element("#messages").getAttribute("aria-busy"), "true");
  assert.match(element("#messageList").innerHTML, /Finding your conversations/);
  assert.doesNotMatch(element("#messageList").innerHTML, /A FRESH START|data-compose|Write the first hello/);
  app.state.loading = false;
  app.renderMessages();
  assert.equal(element("#messages").getAttribute("aria-busy"), "false");
  assert.match(element("#messageList").innerHTML, /A FRESH START|data-compose/);
});

test("the first-hello action focuses the composer without sending a message", () => {
  const { app, element, listeners, requests } = fixture();
  app.bind(); app.state.loading = false;
  const action = { dataset: {} };
  listeners.get("click")({ target: { closest: selector => selector === "[data-compose]" ? action : null } });
  assert.equal(app.state.view, "chat");
  assert.equal(element("#messageInput").focused, true);
  assert.equal(requests.length, 0);
});

test("a failed room load shows a recoverable error and leaves the saved draft intact", async () => {
  const pending = deferred();
  let attempts = 0;
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages") return ++attempts === 1 ? pending.promise : { messages: [] };
  } });
  app.chooseDrafts(null); app.state.loading = false;
  element("#messageInput").value = "Keep this draft"; app.saveDraft();
  const loading = app.loadChannel("global");
  assert.equal(element("#messages").getAttribute("aria-busy"), "true");
  pending.reject(new Error("Network <unavailable>"));
  await loading;
  assert.equal(element("#messages").getAttribute("aria-busy"), "false");
  assert.match(element("#messageList").innerHTML, /data-retry-channel/);
  assert.match(element("#messageList").innerHTML, /Network &lt;unavailable&gt;/);
  assert.doesNotMatch(element("#messageList").innerHTML, /data-compose/);
  assert.equal(element("#messageInput").value, "Keep this draft");
  assert.equal(app.drafts.global, "Keep this draft");
  await app.loadChannel("global");
  assert.equal(app.state.channelErrors.global, undefined);
  assert.match(element("#messageList").innerHTML, /data-compose/);
});

test("connection feedback explains offline sending while keeping composition available", () => {
  const { app, element } = fixture();
  element("#messageInput").value = "Draft during a reconnect";
  app.setConnected(false);
  assert.equal(element("#connectionBanner").classList.contains("hidden"), false);
  assert.match(element("#connectionMessage").textContent, /Finding your conversations/);
  assert.equal(element("#retryConnection").classList.contains("hidden"), true);
  app.state.loading = false; app.setConnected(false);
  assert.match(element("#connectionMessage").textContent, /keep writing/);
  assert.equal(element("#retryConnection").classList.contains("hidden"), false);
  assert.equal(element("#sendButton").disabled, true);
  assert.equal(element("#messageInput").disabled, false);
  app.setConnected(true);
  assert.equal(element("#connectionBanner").classList.contains("hidden"), true);
  assert.equal(element("#sendButton").disabled, false);
});

test("conversation pinning reaches the exact bottom without animation for either motion preference", () => {
  for (const reducedMotion of [false, true]) {
    const { app, element, flushFrames } = fixture({ reducedMotion });
    app.state.loading = false; app.state.view = "chat";
    app.renderMessages({ scrollToBottom: true });
    flushFrames();
    assert.equal(app.scrollBehavior(), reducedMotion ? "auto" : "smooth");
    assert.equal(element("#messages").lastScroll.behavior, "auto");
    assert.equal(element("#messages").scrollTop, element("#messages").scrollHeight - element("#messages").clientHeight);
  }
});

test("a long conversation follows content, viewport, media, and font layout changes to its actual bottom", async () => {
  const { app, element, flushFrames, resize, windowEvent, fontEvent, finishFonts } = fixture();
  app.bind(); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = Array.from({ length: 200 }, (_, index) => ({ id: `long-${index}`, text: `Conversation line ${index}`, createdAt: "2026-10-27T12:00:00Z" }));
  const feed = element("#messages"), list = element("#messageList");
  feed.scrollHeight = 24500; feed.clientHeight = 600;
  app.renderMessages();
  feed.scrollHeight = 25240; // Content settles after the first render.
  flushFrames();
  assert.equal(feed.scrollTop, 24640);
  assert.equal(app.messageFollow.pinned, true);
  assert.equal((list.innerHTML.match(/data-message-id=/g) || []).length, 200);
  for (const relayout of [() => resize(list), () => resize(feed), () => windowEvent("resize"), () => feed.dispatchEvent({ type: "load" }), () => fontEvent("loadingdone"), finishFonts]) {
    feed.scrollHeight += 137; feed.clientHeight -= 11;
    await relayout(); flushFrames();
    assert.equal(feed.scrollTop, feed.scrollHeight - feed.clientHeight);
  }
  feed.scrollHeight = 100; feed.clientHeight = 600; resize(list); flushFrames();
  assert.equal(feed.scrollTop, 0);
});

test("entering a room waits for its asynchronous history and ignores a previous room's queued scroll", async () => {
  const response = deferred();
  const { app, element, frames, flushFrames } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "music") return response.promise;
  } });
  app.bind(); app.state.loading = false; app.state.view = "chat";
  const feed = element("#messages"); feed.scrollHeight = 8000; feed.clientHeight = 500;
  app.renderMessages();
  const oldFrame = [...frames.values()][0];
  const opening = app.selectChannel("music");
  assert.equal(feed.getAttribute("aria-busy"), "true");
  feed.scrollHeight = 18600;
  response.resolve({ messages: [{ id: "music-history", text: "Last music message", createdAt: "2026-10-27T12:00:00Z" }] });
  await opening; flushFrames();
  assert.equal(app.messageFollow.room, "music");
  assert.match(element("#messageList").innerHTML, /Last music message/);
  assert.equal(feed.scrollTop, 18100);
  feed.dispatchEvent({ type: "wheel", deltaY: -100 }); feed.scrollTop = 300;
  feed.dispatchEvent({ type: "scroll" });
  oldFrame(); flushFrames();
  assert.equal(feed.scrollTop, 300);
  assert.equal(app.messageFollow.pinned, false);
});

test("manual history reading cancels queued following and stays put until Jump to latest", () => {
  const { app, element, frames, flushFrames, resize, windowEvent } = fixture();
  app.bind(); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = [{ id: "existing", text: "Existing conversation", createdAt: "2026-10-27T12:00:00Z" }];
  const feed = element("#messages"); feed.scrollHeight = 9000; feed.clientHeight = 600;
  app.renderMessages(); flushFrames();
  app.scheduleBottomScroll();
  const staleFrame = [...frames.values()][0];
  feed.dispatchEvent({ type: "wheel", deltaY: -120 }); feed.scrollTop = 700;
  feed.dispatchEvent({ type: "scroll" });
  app.state.messages.global.push({ id: "incoming", text: "A new incoming message", createdAt: "2026-10-27T12:01:00Z" });
  feed.scrollHeight += 2000; app.renderMessages();
  resize(element("#messageList")); windowEvent("resize"); feed.dispatchEvent({ type: "load" });
  staleFrame(); flushFrames();
  assert.equal(feed.scrollTop, 700);
  assert.equal(app.messageFollow.pinned, false);
  assert.equal(element("#jumpLatest").classList.contains("hidden"), false);
  element("#jumpLatest").onclick(); flushFrames();
  assert.equal(feed.scrollTop, 10400);
  assert.equal(app.messageFollow.pinned, true);
  assert.equal(element("#jumpLatest").classList.contains("hidden"), true);
});

test("late layout growth above a reader preserves the same visible message", () => {
  const { app, element, flushFrames, resize } = fixture();
  app.bind(); app.state.loading = false; app.state.view = "chat";
  const feed = element("#messages"); feed.scrollHeight = 6000; feed.clientHeight = 600;
  app.renderMessages(); flushFrames(); feed.scrollTop = 500;
  let growth = 0;
  const article = { dataset: { messageId: "reading-line" }, getBoundingClientRect: () => ({ top: 120 + growth - (feed.scrollTop - 500), bottom: 200 + growth - (feed.scrollTop - 500) }) };
  feed.getBoundingClientRect = () => ({ top: 100 }); feed.querySelectorAll = () => [article];
  feed.dispatchEvent({ type: "wheel", deltaY: -100 }); feed.dispatchEvent({ type: "scroll" });
  growth = 96; feed.scrollHeight += growth; resize(element("#messageList")); flushFrames();
  assert.equal(feed.scrollTop, 596);
  assert.equal(article.getBoundingClientRect().top, 120);
  assert.equal(app.messageFollow.pinned, false);
});

test("sending while reading history resumes following through optimistic and accepted message layout", async () => {
  const response = deferred();
  const { app, element, flushFrames } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") return response.promise;
  } });
  app.chooseDrafts(null); app.bind(); app.state.loading = false; app.state.view = "chat"; app.state.connected = true;
  const feed = element("#messages"); feed.scrollHeight = 6000; feed.clientHeight = 600;
  app.renderMessages(); flushFrames();
  feed.dispatchEvent({ type: "wheel", deltaY: -100 }); feed.scrollTop = 500; feed.dispatchEvent({ type: "scroll" });
  feed.scrollHeight = 6200;
  const sending = app.sendMessage("A reply from here"); flushFrames();
  assert.equal(app.messageFollow.pinned, true);
  assert.equal(feed.scrollTop, 5600);
  assert.match(element("#messageList").innerHTML, /Sending…/);
  feed.scrollHeight = 6570;
  response.resolve({ message: { id: "accepted-own-message", text: "A reply from here", createdAt: "2026-10-27T12:01:00Z" } });
  await sending; flushFrames();
  assert.equal(feed.scrollTop, 5970);
  assert.match(element("#messageList").innerHTML, /accepted-own-message/);
  assert.doesNotMatch(element("#messageList").innerHTML, /Sending…/);
});

test("World shows earlier messages on first visit, keeps new arrivals after explicit Hide, and remembers Restore across reload", async () => {
  const old = [{ id: "initial-world-history", text: "Earlier shared World text", createdAt: "2026-10-27T12:00:00Z" }];
  const fresh = { id: "after-initial-view", text: "A new arrival after the clean view", createdAt: "2026-10-27T12:00:01Z" };
  for (const method of ["bootstrap", "loadChannel"]) {
    const response = deferred();
    const { app, element, storage, requests } = fixture({ request: record => ["/api/bootstrap", "/api/messages"].includes(record.url.pathname) ? response.promise : undefined });
    app.bind(); app.state.view = "chat"; if (method === "loadChannel") app.state.loading = false;
    const loading = method === "bootstrap" ? app.bootstrap() : app.loadChannel("global");
    assert.notEqual(JSON.parse(storage.get("orbit.chat.v3") || "{}").worldHistoryInitialized, true);
    response.resolve({ messages: old }); await loading;
    assert.deepEqual([...app.visibleMessages("global")].map(item => item.id), [old[0].id]);
    assert.match(element("#messageList").innerHTML, /Earlier shared World text/);
    assert.equal(element("#worldHistoryToggle").textContent, "Hide earlier texts");
    assert.equal(JSON.parse(storage.get("orbit.chat.v3")).worldHistoryReset, null);
    element("#worldHistoryToggle").onclick();
    assert.equal(app.visibleMessages("global").length, 0);
    assert.equal(app.state.messages.global.length, 1);
    assert.match(element("#messageList").innerHTML, /fresh view/i);
    assert.equal(element("#worldHistoryToggle").textContent, "Restore history");
    assert.equal(JSON.parse(storage.get("orbit.chat.v3")).worldHistoryInitialized, true);
    app.receiveLiveEvent({ type: "message", channel: "global", message: fresh });
    assert.deepEqual([...app.visibleMessages("global")].map(item => item.id), [fresh.id]);
    const refreshed = fixture({ storage, request: record => ["/api/bootstrap", "/api/messages"].includes(record.url.pathname) ? { messages: [...old, fresh] } : undefined });
    refreshed.app.bind(); await refreshed.app.bootstrap();
    assert.deepEqual([...refreshed.app.visibleMessages("global")].map(item => item.id), [fresh.id]);
    refreshed.element("#worldHistoryToggle").onclick();
    assert.equal(refreshed.app.visibleMessages("global").length, 2);
    const restored = JSON.parse(storage.get("orbit.chat.v3"));
    assert.equal(restored.worldHistoryInitialized, true); assert.equal(restored.worldHistoryReset, null);
    const reloaded = fixture({ storage, request: record => ["/api/bootstrap", "/api/messages"].includes(record.url.pathname) ? { messages: [...old, fresh] } : undefined });
    reloaded.app.bind(); await reloaded.app.bootstrap(); await reloaded.app.loadChannel("global");
    assert.equal(reloaded.app.visibleMessages("global").length, 2);
    assert.match(reloaded.element("#messageList").innerHTML, /Earlier shared World text/);
    assert.equal(reloaded.element("#worldHistoryToggle").textContent, "Hide earlier texts");
    assert.ok([...requests, ...refreshed.requests, ...reloaded.requests].every(record => record.method === "GET"));
  }
});

test("World history hiding persists locally through reload and history refresh while preserving new messages and other data", async () => {
  const old = [
    { id: "world-old", user: "Earlier", text: "Old World text", createdAt: "2026-10-26T12:00:00Z" },
    { id: "world-cutoff", user: "Latest earlier", text: "Cutoff World text", createdAt: "2026-10-27T12:00:00Z" }
  ];
  const unsent = [
    { id: "pending-local", text: "Pending local text", pending: true, createdAt: "2026-10-25T12:00:00Z" },
    { id: "failed-local", text: "Failed local text", failed: true, createdAt: "2026-10-25T12:00:00Z" }
  ];
  const fresh = [
    { id: "same-time-new", text: "New message at the same timestamp", createdAt: "2026-10-27T12:00:00Z" },
    { id: "world-new", text: "New World text", createdAt: "2026-10-27T12:00:01Z" },
    { id: "unloaded-earlier", text: "An older backfilled message", createdAt: "2026-10-25T12:00:00Z" }
  ];
  const other = [{ id: "music-old", text: "Keep this music text", createdAt: "2026-10-25T12:00:00Z" }];
  const { app, element, storage, requests } = fixture();
  app.bind(); app.state.loading = false; app.state.view = "chat";
  const profile = { id: "local-profile", name: "Keep profile" }; app.state.profile = profile; app.chooseDrafts(profile);
  const history = [...old, ...unsent]; app.state.messages.global = history; app.state.messages.music = other;
  app.state.followingRooms = ["music"]; app.drafts.music = "Keep music draft";
  element("#messageInput").value = "Keep World draft"; app.saveDraft();
  app.renderMessages(); element("#worldHistoryToggle").onclick();
  assert.equal(requests.length, 0);
  assert.equal(app.state.messages.global, history);
  assert.equal(app.state.messages.music, other);
  assert.equal(app.state.profile, profile);
  assert.equal(element("#messageInput").value, "Keep World draft");
  assert.deepEqual([...app.visibleMessages("global")].map(item => item.id), ["pending-local", "failed-local"]);
  assert.deepEqual([...app.visibleMessages("music")].map(item => item.id), ["music-old"]);
  assert.match(element("#worldHistoryStatus").textContent, /hidden in this browser/);
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.deepEqual(saved.worldHistoryReset.ids, ["world-old", "world-cutoff"]);
  assert.equal(saved.drafts.global, "Keep World draft"); assert.equal(saved.drafts.music, "Keep music draft");
  assert.deepEqual(saved.followingBooks["user-local-profile"], ["music"]);
  assert.equal(saved.followingRooms, undefined, "Following is stored by identity, not in one shared list");
  const reload = fixture({ storage, request: record => record.url.pathname === "/api/messages" ? { messages: [...old, ...unsent, ...fresh] } : undefined });
  reload.app.chooseDrafts(profile); assert.deepEqual([...reload.app.state.followingRooms], ["music"]); reload.app.bind(); reload.app.state.loading = false;
  await reload.app.loadChannel("global"); reload.app.restoreDraft();
  assert.deepEqual([...reload.app.visibleMessages("global")].map(item => item.id).sort(), ["failed-local", "pending-local", "same-time-new", "world-new"]);
  assert.doesNotMatch(reload.element("#messageList").innerHTML, /Old World text|Cutoff World text|older backfilled/);
  assert.match(reload.element("#messageList").innerHTML, /New World text/);
  assert.equal(reload.element("#messageInput").value, "Keep World draft");
  const beforeRestore = reload.requests.length;
  reload.element("#worldHistoryToggle").onclick();
  assert.equal(reload.requests.length, beforeRestore);
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).worldHistoryReset, null);
  assert.equal(reload.app.visibleMessages("global").length, 7);
  assert.match(reload.element("#messageList").innerHTML, /Old World text|Cutoff World text/);
  assert.equal(reload.app.drafts.music, "Keep music draft");
  assert.ok(reload.requests.every(record => record.method === "GET"));
});

test("World history controls are room-scoped and describe tab-only hiding when storage is blocked", async () => {
  const { app, element, storage, requests } = fixture({ storageBlocked: true });
  app.bind(); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = [{ id: "existing-world", text: "Earlier text", createdAt: "2026-10-27T12:00:00Z" }];
  app.renderMessages(); element("#worldHistoryToggle").onclick();
  assert.equal(app.visibleMessages("global").length, 0); assert.equal(storage.size, 0);
  assert.match(element("#worldHistoryStatus").textContent, /hidden in this tab/);
  assert.match(element("#worldHistoryStatus").textContent, /Earlier texts hidden in this tab/);
  assert.match(element("#toast").textContent, /hidden in this tab/);
  await app.selectChannel("music");
  assert.equal(element("#worldHistoryBar").classList.contains("hidden"), true);
  app.hideWorldHistory(); assert.equal(app.visibleMessages("global").length, 0);
  await app.selectChannel("global");
  assert.equal(element("#worldHistoryBar").classList.contains("hidden"), false);
  element("#worldHistoryToggle").onclick();
  assert.equal(app.visibleMessages("global").length, 1);
  assert.ok(requests.every(record => record.method === "GET"));
});

test("reply actions use visible message identities after earlier World history is hidden", () => {
  const { app, element, listeners, requests } = fixture();
  app.chooseDrafts(null); app.bind(); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = [{ id: "hidden-reply", user: "Earlier person", text: "Earlier text", createdAt: "2026-10-27T12:00:00Z" }];
  app.hideWorldHistory();
  app.state.messages.global.push({ id: "visible-reply", user: "New person", text: "A new thought", createdAt: "2026-10-27T12:00:01Z" });
  app.renderMessages();
  assert.match(element("#messageList").innerHTML, /data-reply="visible-reply"/);
  assert.doesNotMatch(element("#messageList").innerHTML, /data-reply="hidden-reply"/);
  element("#messageInput").value = "My thought";
  const reply = id => listeners.get("click")({ target: { closest: selector => selector === "[data-reply]" ? { dataset: { reply: id } } : null } });
  reply("visible-reply"); assert.equal(element("#messageInput").value, "My thought");
  assert.equal(app.replyDrafts.global.id, "visible-reply");
  reply("hidden-reply"); assert.equal(element("#messageInput").value, "My thought");
  assert.equal(app.replyDrafts.global.id, "visible-reply");
  assert.equal(requests.length, 0);
});

test("message search respects the local World history cutoff while retaining other rooms' results", async () => {
  const old = { id: "search-hidden", user: "Earlier", text: "Shared search phrase from earlier", createdAt: "2026-10-27T12:00:00Z" };
  const other = { id: "search-music", user: "Music person", text: "Shared search phrase in music", createdAt: "2026-10-26T12:00:00Z" };
  const fresh = { id: "search-visible", user: "New person", text: "Shared search phrase from today", createdAt: "2026-10-27T12:00:01Z" };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages") return { messages: record.url.searchParams.get("channel") === "global" ? [old, fresh] : [] };
  } });
  app.bind(); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = [old]; app.state.messages.music = [other]; app.hideWorldHistory();
  app.state.messages.global.push(fresh);
  element("#searchOpen").onclick();
  const input = element("#searchInput"); input.isConnected = true; input.value = "shared search phrase";
  element('[data-search-mode="messages"]').onclick();
  await new Promise(resolve => setImmediate(resolve));
  const results = element("#searchResults").innerHTML;
  assert.match(results, /data-search-message="search-visible"/);
  assert.match(results, /data-search-message="search-music"/);
  assert.doesNotMatch(results, /data-search-message="search-hidden"|Shared search phrase from earlier/);
  assert.ok(requests.every(record => record.method === "GET"));
});

test("message search refreshes partially cached histories and skips voice channels", async () => {
  const old = { id: "older-music", user: "Listener", text: "Find this older chorus", createdAt: "2026-11-20T12:00:00Z" };
  const recent = { id: "cached-music", user: "Listener", text: "A newer live arrival", createdAt: "2026-11-23T12:00:00Z" };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages") return { messages: record.url.searchParams.get("channel") === "music" ? [old, recent] : [] };
  } });
  app.bind(); app.state.messages.music = [recent];
  app.state.servers = [{ id: "search-server", name: "Our server", channels: [{ id: "server-text", name: "Notes", type: "text" }, { id: "voice-room", name: "Voice", type: "voice" }] }];
  element("#messageInput").value = "Keep composing"; app.saveDraft();
  element("#searchOpen").onclick(); element("#searchInput").value = "older chorus";
  element('[data-search-mode="messages"]').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element("#searchResults").innerHTML, /data-search-message="older-music"/);
  assert.equal(requests.filter(record => record.url.searchParams.get("channel") === "music").length, 1);
  assert.ok(requests.some(record => record.url.searchParams.get("channel") === "server-text"));
  assert.ok(requests.every(record => record.url.searchParams.get("channel") !== "voice-room"));
  assert.match(element("#searchStatus").textContent, /recent history in 6 rooms/i);
  assert.equal(element("#messageInput").value, "Keep composing");
  assert.equal(app.state.messages.music.length, 1, "search uses its own snapshot without changing the conversation");
});

test("partial search failure keeps available matches and retries only rooms that failed", async () => {
  let failures = 1;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname !== "/api/messages") return;
    if (record.url.searchParams.get("channel") === "music") {
      if (failures--) return mockHttp({ error: "Temporary outage" }, { status: 503 });
      return { messages: [{ id: "recovered-search", text: "Chorus from retained history" }] };
    }
    return { messages: [] };
  } });
  app.bind(); app.state.messages.music = [{ id: "cached-search", text: "Chorus already available" }];
  element("#searchOpen").onclick(); element("#searchInput").value = "chorus";
  element('[data-search-mode="messages"]').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element("#searchResults").innerHTML, /cached-search/);
  assert.match(element("#searchStatus").textContent, /Couldn’t refresh 1 room/);
  assert.equal(element("#searchRetry").classList.contains("hidden"), false);
  assert.equal(element("#searchResults").getAttribute("aria-busy"), "false");
  element("#searchRetry").onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element("#searchResults").innerHTML, /recovered-search/);
  assert.doesNotMatch(element("#searchStatus").textContent, /Couldn’t/);
  assert.equal(element("#searchRetry").classList.contains("hidden"), true);
  assert.equal(requests.filter(record => record.url.searchParams.get("channel") === "music").length, 2);
  assert.equal(requests.filter(record => record.url.searchParams.get("channel") === "travel").length, 1);
});

test("search history completion respects the latest query and selected search mode", async () => {
  const response = deferred();
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages") return response.promise;
  } });
  app.bind(); element("#searchOpen").onclick(); element("#searchInput").value = "first phrase";
  const messagesTab = element('[data-search-mode="messages"]'), roomsTab = element('[data-search-mode="rooms"]');
  messagesTab.onclick();
  assert.equal(element("#searchResults").getAttribute("aria-busy"), "true");
  assert.equal(messagesTab.getAttribute("aria-pressed"), "true");
  element("#searchInput").value = "music"; roomsTab.onclick();
  response.resolve({ messages: [{ id: "first-hit", text: "First phrase" }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element("#searchResults").innerHTML, /data-search-room="music"/);
  assert.doesNotMatch(element("#searchResults").innerHTML, /first-hit/);
  assert.equal(element("#searchStatus").textContent, "");
  assert.equal(element("#searchResults").getAttribute("aria-busy"), "false");
  assert.equal(messagesTab.getAttribute("aria-pressed"), "false");
  assert.equal(roomsTab.getAttribute("aria-pressed"), "true");
  element("#searchInput").value = "changed phrase"; messagesTab.onclick();
  assert.doesNotMatch(element("#searchResults").innerHTML, /first-hit/);
  assert.match(element("#searchResults").innerHTML, /No matching recent messages/);
});

test("a closed search stops scheduling history batches and cannot update a replacement dialog", async () => {
  const response = deferred();
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages") return response.promise;
  } });
  app.bind(); app.state.rooms = Array.from({ length: 12 }, (_, i) => ({ id: `extra-${i}`, name: `Extra ${i}`, type: "channel" }));
  element("#searchOpen").onclick(); element("#searchInput").value = "find me";
  element('[data-search-mode="messages"]').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 6, "history concurrency is bounded");
  app.inviteGeneral();
  element("#searchResults").innerHTML = "Replacement dialog content";
  response.resolve({ messages: [{ id: "late-search", text: "Find me late" }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 6, "closing the search prevents another batch");
  assert.equal(element("#searchResults").innerHTML, "Replacement dialog content");
});

test("voice animation represents only a joined, unmuted, healthy voice session", () => {
  const { app, element } = fixture();
  app.state.connected = true;
  app.renderVoice();
  assert.equal(element(".voice-wave").classList.contains("is-active"), false);
  app.state.voiceRoom = "global"; app.renderVoice();
  assert.equal(element(".voice-wave").classList.contains("is-active"), true);
  for (const [key, value] of [["muted", true], ["deafened", true], ["voiceError", "Audio disconnected"]]) {
    app.state[key] = value; app.renderVoice();
    assert.equal(element(".voice-wave").classList.contains("is-active"), false);
    app.state[key] = key === "voiceError" ? "" : false;
  }
});

test("the mobile voice panel opens only on request and closes without leaving voice", () => {
  const { app, element, listeners, requests } = fixture();
  app.bind(); app.state.connected = true; app.state.voiceRoom = "global";
  app.renderVoice();
  const panel = element("#rightPanel"), toggle = element("#mobileVoice");
  assert.equal(panel.classList.contains("mobile-open"), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-label"), "Show members and voice controls");
  toggle.onclick();
  assert.equal(panel.classList.contains("mobile-open"), true);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(toggle.getAttribute("aria-label"), "Hide members and voice controls");
  assert.equal(app.state.voiceRoom, "global");
  toggle.onclick();
  assert.equal(panel.classList.contains("mobile-open"), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(app.state.voiceRoom, "global");
  toggle.onclick();
  listeners.get("keydown")({ key: "Escape" });
  assert.equal(app.state.voiceMobileOpen, false);
  assert.equal(panel.classList.contains("mobile-open"), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(app.state.voiceRoom, "global");
  assert.equal(requests.length, 0);
});

test("blocked browser storage keeps the draft in memory and never claims it was saved on the device", async () => {
  const { app, element, storage } = fixture({ storageBlocked: true });
  app.chooseDrafts(null); app.state.loading = false;
  element("#messageInput").value = "A draft kept in this tab";
  app.saveDraft();
  assert.equal(app.state.storageAvailable, false);
  assert.equal(app.drafts.global, "A draft kept in this tab");
  assert.equal(storage.size, 0);
  assert.equal(element("#draftHint").textContent, "Draft kept in this tab");
  app.setConnected(false);
  assert.match(element("#connectionMessage").textContent, /stays in this tab/);
  assert.doesNotMatch(element("#connectionMessage").textContent, /on this device/);
  app.state.channelErrors.global = "The room could not load";
  app.renderMessages();
  assert.match(element("#messageList").innerHTML, /Keep this tab open to keep your draft/);
  assert.doesNotMatch(element("#messageList").innerHTML, /stays on this device/);
  await app.selectChannel("music");
  await app.selectChannel("global");
  assert.equal(element("#messageInput").value, "A draft kept in this tab");
  assert.equal(element("#draftHint").textContent, "Draft kept in this tab");
});

test("music share settles after the submit event and preserves newer form edits", async () => {
  let response = deferred();
  const { app, element, requests } = fixture({ request: record => record.url.pathname === "/api/music" ? response.promise : undefined });
  app.bind();
  const form = element("#musicForm"), button = form.querySelector("button");
  const title = element("#musicTitle"), url = element("#musicUrl");
  form.reset = () => { title.value = ""; url.value = ""; };
  const submit = () => {
    const event = { currentTarget: form, preventDefault() {} };
    const settled = form.onsubmit(event);
    event.currentTarget = null;
    return settled;
  };
  const track = { title: "The first pick", url: "https://orbit.test/media/slow-orbit.wav", createdAt: "2026-11-25T12:00:00Z" };
  title.value = track.title; url.value = track.url;
  const first = submit();
  assert.equal(button.getAttribute("aria-disabled"), "true");
  await submit();
  assert.equal(requests.length, 1, "Repeated submits must wait for the current share.");
  response.resolve({ track }); await first;
  assert.equal(element("#toast").textContent, "Song shared in Now Playing.");
  assert.deepEqual([title.value, url.value], ["", ""]);
  assert.equal(button.getAttribute("aria-disabled"), "false");

  response = deferred();
  title.value = track.title; url.value = track.url;
  const second = submit();
  title.value = "My new pick"; url.value = "https://orbit.test/media/midnight-arcade.wav"; form.oninput();
  response.resolve({ track }); await second;
  assert.deepEqual([title.value, url.value], ["My new pick", "https://orbit.test/media/midnight-arcade.wav"]);
});

test("shared music refreshes track details without rebuilding the same player or restoring an old track", () => {
  const { app, element } = fixture();
  const player = element("#musicPlayer");
  let html = "", replacements = 0;
  Object.defineProperty(player, "innerHTML", { get: () => html, set: value => { html = value; replacements++; } });
  const track = { title: "My pick", url: "https://orbit.test/media/neon-postcards.wav", createdAt: "2026-11-25T12:01:00Z" };
  const update = track => app.receiveLiveEvent({ type: "music", track });
  update(track);
  update({ ...track });
  update({ ...track, title: "An older pick", url: "https://orbit.test/media/slow-orbit.wav", createdAt: "2026-11-25T12:00:00Z" });
  assert.equal(replacements, 1);
  assert.match(element("#musicTrack").innerHTML, /My pick/);
  update({ ...track, title: "Updated title", createdAt: "2026-11-25T12:02:00Z" });
  assert.equal(replacements, 1);
  assert.match(element("#musicTrack").innerHTML, /Updated title/);
  update({ ...track, url: "https://orbit.test/media/midnight-arcade.wav", createdAt: "2026-11-25T12:03:00Z" });
  assert.equal(replacements, 2);
  assert.match(player.innerHTML, /midnight-arcade\.wav/);
});

test("shared YouTube video links use their video player across supported URL forms", () => {
  const id = "aBcd_12-345";
  for (const url of [
    `https://www.youtube.com/watch?v=${id}&t=12`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=shared`,
    `https://youtu.be/${id}/`,
    `https://www.youtube.com/shorts/${id}?feature=share`,
    `https://www.youtube.com/shorts/${id}?v=other-video`,
    `https://www.youtube.com/live/${id}?si=shared`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/v/${id}`
  ]) {
    const { app, element } = fixture();
    app.receiveLiveEvent({ type: "music", track: { title: "Shared video", url } });
    const player = element("#musicPlayer").innerHTML;
    assert.match(player, new RegExp(`youtube-nocookie\\.com/embed/${id}\\?rel=0`), url);
    assert.doesNotMatch(player, /<audio/, url);
  }
  for (const url of [
    `https://youtube.com.evil.test/shorts/${id}`,
    `https://notyoutube.com/live/${id}`,
    `https://youtu.be.evil.test/${id}`,
    "https://www.youtube.com/shorts/invalid-id"
  ]) {
    const { app, element } = fixture();
    app.receiveLiveEvent({ type: "music", track: { title: "Other source", url } });
    assert.doesNotMatch(element("#musicPlayer").innerHTML, /youtube-nocookie/, url);
  }
});

test("public room previews wrap selection and update the open action without navigating or autoplay", () => {
  const { app, element, requests, timers, intervals } = fixture();
  app.bind();
  assert.equal(element("#showcaseOpen").dataset.channel, "global");
  element("#showcasePrevious").onclick();
  assert.equal(element("#showcaseOpen").dataset.channel, "lounge");
  assert.match(element("#showcaseSelection").textContent, /05 \/ 05 — The Slow Lounge/);
  element("#showcaseNext").onclick();
  assert.equal(element("#showcaseOpen").dataset.channel, "global");
  app.selectShowcase(2);
  assert.equal(element("#showcaseOpen").dataset.channel, "travel");
  assert.match(element("#showcaseOpen").textContent, /Open Somewhere New/);
  for (let index = 0; index < 5; index++) {
    assert.equal(element(`#showcaseChoices [data-showcase-select="${index}"]`).getAttribute("aria-pressed"), String(index === 2));
  }
  assert.equal(app.state.active, "global");
  assert.equal(app.state.view, "discover");
  assert.equal(requests.length, 0);
  assert.equal(timers.size, 0);
  assert.equal(intervals.size, 0);
});

test("the room showcase contains public descriptions and never includes private content or identities", () => {
  const { app, element } = fixture();
  app.state.rooms = [{ id: "custom-room", name: "Custom sensitive name" }];
  app.state.parties = [{ id: "private-party", name: "Private party name", type: "party" }];
  app.state.servers = [{ id: "private-server", name: "Private server name", channels: [{ id: "secret-channel", name: "Secret channel name" }] }];
  app.state.messages.global = [{ id: "private-message", user: "Private member name", text: "Private message contents" }];
  app.state.profile = { id: "private-person", name: "Private profile name" };
  for (let index = 0; index < 5; index++) {
    app.selectShowcase(index);
    const markup = element("#showcaseCards").innerHTML;
    assert.match(markup, /Public room/i);
    assert.match(markup, /aria-label="Selected public room:/);
    assert.doesNotMatch(markup, /Custom sensitive|Private party|Private server|Secret channel|Private member|Private message|Private profile/);
  }
});

test("showcase keyboard selection stays inside its controls and respects modifiers and composition", () => {
  const { app, element, requests } = fixture();
  app.bind();
  const handler = element("#roomShowcase").onkeydown;
  let prevented = 0;
  const event = (key, inside = true, extra = {}) => ({
    key, target: { closest: selector => inside && selector === "#showcaseChoices [data-showcase-select]" ? {} : null },
    preventDefault: () => prevented++, ...extra
  });
  handler(event("ArrowRight"));
  assert.equal(element("#showcaseOpen").dataset.channel, "music");
  assert.equal(element('#showcaseChoices [data-showcase-select="1"]').focused, true);
  handler(event("End"));
  assert.equal(element("#showcaseOpen").dataset.channel, "lounge");
  handler(event("Home"));
  assert.equal(element("#showcaseOpen").dataset.channel, "global");
  handler(event("ArrowLeft"));
  assert.equal(element("#showcaseOpen").dataset.channel, "lounge");
  assert.equal(prevented, 4);
  for (const ignored of [event("ArrowRight", false), event("ArrowRight", true, { ctrlKey: true }), event("ArrowRight", true, { metaKey: true }), event("ArrowRight", true, { altKey: true }), event("ArrowRight", true, { isComposing: true }), event("a"), event("Enter")]) handler(ignored);
  assert.equal(prevented, 4);
  assert.equal(element("#showcaseOpen").dataset.channel, "lounge");
  assert.equal(app.state.active, "global");
  assert.equal(requests.length, 0);
});

test("touch or click previews select only, while the explicit open action navigates to that public room", () => {
  const { app, element, listeners, requests } = fixture();
  app.bind();
  const click = listeners.get("click");
  click({ target: { closest: selector => selector === "[data-showcase-select]" ? { dataset: { showcaseSelect: "1" } } : null } });
  assert.equal(element("#showcaseOpen").dataset.channel, "music");
  assert.equal(app.state.active, "global");
  assert.equal(requests.length, 0);
  click({ target: { closest: selector => selector === "[data-channel]" ? element("#showcaseOpen") : null } });
  assert.equal(app.state.active, "music");
  assert.equal(app.state.view, "chat");
  assert.ok(requests.some(request => request.url.pathname === "/api/messages" && request.url.searchParams.get("channel") === "music"));
});

test("changing a public room preview preserves the current room and its multiline draft", async () => {
  const { app, element, requests, storage } = fixture();
  app.chooseDrafts(null); app.bind(); app.state.loading = false;
  element("#messageInput").value = "Keep the World draft"; app.saveDraft();
  await app.selectChannel("music");
  element("#messageInput").value = "A music draft\nwith a second line"; app.saveDraft();
  app.state.view = "discover";
  const requestCount = requests.length;
  app.selectShowcase(2);
  assert.equal(element("#showcaseOpen").dataset.channel, "travel");
  assert.equal(app.state.active, "music");
  assert.equal(element("#messageInput").value, "A music draft\nwith a second line");
  assert.equal(app.drafts.global, "Keep the World draft");
  assert.equal(app.drafts.music, "A music draft\nwith a second line");
  assert.equal(requests.length, requestCount);
  const reload = fixture({ storage }); reload.app.chooseDrafts(null); reload.app.restoreDraft();
  assert.equal(reload.app.state.active, "music");
  assert.equal(reload.element("#messageInput").value, "A music draft\nwith a second line");
});

test("opening a public room and submitting its composer sends there while retaining another room's draft", async () => {
  const { app, element, listeners, requests } = fixture({ request(record) {
    if (record.method === "POST" && record.url.pathname === "/api/messages") return {
      message: { id: "accepted-travel-message", text: record.body.text, user: "Local guest", createdAt: "2026-10-27T12:00:00Z", reactions: {} }
    };
  } });
  app.chooseDrafts(null); app.bind(); app.state.loading = false; app.state.connected = true;
  element("#messageInput").value = "Keep my World draft"; app.saveDraft();
  app.selectShowcase(2);
  listeners.get("click")({ target: { closest: selector => selector === "[data-channel]" ? element("#showcaseOpen") : null } });
  assert.equal(app.state.active, "travel");
  assert.equal(app.state.view, "chat");
  assert.equal(element("#messageInput").value, "");
  element("#messageInput").value = "A new thought\nfor this room"; app.saveDraft();
  let prevented = 0;
  element("#messageForm").onsubmit({ preventDefault: () => prevented++ });
  await new Promise(resolve => setImmediate(resolve));
  const sent = requests.filter(request => request.method === "POST" && request.url.pathname === "/api/messages");
  assert.equal(prevented, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.channel, "travel");
  assert.equal(sent[0].body.text, "A new thought\nfor this room");
  assert.ok(app.state.messages.travel.some(message => message.id === "accepted-travel-message"));
  assert.equal(element("#messageInput").value, "");
  assert.equal(element("#sendButton").disabled, true);
  assert.equal(app.drafts.travel, undefined);
  assert.equal(app.drafts.global, "Keep my World draft");
  await app.selectChannel("global");
  assert.equal(element("#messageInput").value, "Keep my World draft");
});

test("guest and account drafts remain private and restore across identity switches and reloads", async () => {
  const { app, element, storage } = fixture();
  const firstAccount = { id: "first-account" }, secondAccount = { id: "second-account" };
  app.chooseDrafts(null);
  element("#messageInput").value = "Guest World draft"; app.saveDraft();

  app.chooseDrafts(firstAccount);
  assert.equal(element("#messageInput").value, "");
  assert.equal(app.drafts.global, undefined);
  element("#messageInput").value = "First account World draft"; app.saveDraft();
  await app.selectChannel("music");
  element("#messageInput").value = "First account music draft"; app.saveDraft();

  app.chooseDrafts(secondAccount);
  assert.equal(element("#messageInput").value, "");
  assert.equal(app.drafts.global, undefined);
  element("#messageInput").value = "Second account music draft"; app.saveDraft();
  app.chooseDrafts(firstAccount);
  assert.equal(element("#messageInput").value, "First account music draft");
  assert.equal(app.drafts.global, "First account World draft");

  app.chooseDrafts(null);
  assert.equal(element("#messageInput").value, "");
  await app.selectChannel("global");
  assert.equal(element("#messageInput").value, "Guest World draft");

  const reload = fixture({ storage });
  reload.app.chooseDrafts(secondAccount);
  assert.equal(reload.element("#messageInput").value, "");
  await reload.app.selectChannel("music");
  assert.equal(reload.element("#messageInput").value, "Second account music draft");
  reload.app.chooseDrafts(firstAccount);
  assert.equal(reload.element("#messageInput").value, "First account music draft");
  await reload.app.selectChannel("global");
  assert.equal(reload.element("#messageInput").value, "First account World draft");
});

test("legacy unowned drafts bind to the resolved account without becoming guest drafts", () => {
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "legacy-guest", name: "Guest" }, drafts: { global: "Legacy account draft" } })]]);
  const { app, element } = fixture({ storage });
  const account = { id: "legacy-account" };
  app.chooseDrafts(account);
  assert.equal(element("#messageInput").value, "Legacy account draft");
  app.chooseDrafts(null);
  assert.equal(element("#messageInput").value, "");
  assert.equal(app.drafts.global, undefined);
  app.chooseDrafts(account);
  assert.equal(element("#messageInput").value, "Legacy account draft");
  const reload = fixture({ storage });
  reload.app.chooseDrafts(null);
  assert.equal(reload.element("#messageInput").value, "");
  reload.app.chooseDrafts(account);
  assert.equal(reload.element("#messageInput").value, "Legacy account draft");
});

test("unread counts deduplicate live messages and treat only the open chat as read", () => {
  const { app } = fixture();
  app.state.loading = false; app.state.active = "global"; app.state.view = "discover";
  const world = { id: "world-live", text: "A World message", createdAt: "2026-10-27T12:00:00Z" };
  app.addMessage("global", world);
  assert.equal(app.state.unread.global, 1, "the current channel is unread while its chat view is closed");
  app.addMessage("global", world);
  assert.equal(app.state.unread.global, 1, "a repeated live event must not increment unread");
  app.setView("chat");
  assert.equal(app.state.unread.global || 0, 0);
  app.addMessage("global", { ...world, id: "world-visible" });
  assert.equal(app.state.unread.global || 0, 0);

  const music = { id: "music-live", text: "A music message", createdAt: "2026-10-27T12:00:01Z" };
  app.addMessage("music", music);
  app.addMessage("music", { ...music, reactions: { "💜": ["another-member"] } });
  assert.equal(app.state.unread.music, 1, "updates to an existing message are not new unread messages");
  app.setView("voice");
  app.addMessage("global", { ...world, id: "world-while-in-voice" });
  assert.equal(app.state.unread.global, 1);
  app.setView("chat");
  assert.equal(app.state.unread.global || 0, 0);
  assert.equal(app.state.unread.music, 1, "reading World must leave another room's unread count intact");
});

test("opening an unread room clears that room's count while retaining the other rooms' counts", async () => {
  const { app } = fixture();
  app.state.loading = false; app.state.view = "chat";
  app.addMessage("music", { id: "music-unread", text: "Music", createdAt: "2026-10-27T12:00:00Z" });
  app.addMessage("travel", { id: "travel-unread", text: "Travel", createdAt: "2026-10-27T12:00:01Z" });
  assert.equal(app.state.unread.music, 1);
  assert.equal(app.state.unread.travel, 1);
  await app.selectChannel("music");
  assert.equal(app.state.active, "music");
  assert.equal(app.state.view, "chat");
  assert.equal(app.state.unread.music || 0, 0);
  assert.equal(app.state.unread.travel, 1);
});

test("the first polling snapshot restores history without treating old events as new unread messages", () => {
  const { app } = fixture();
  app.state.view = "chat"; app.state.active = "global";
  app.receiveLiveEvent({ type: "message", channel: "music", message: { id: "snapshot-message", text: "Earlier music conversation" } }, false);
  assert.equal(app.state.messages.music[0].id, "snapshot-message");
  assert.equal(app.state.unread.music, undefined);
  app.receiveLiveEvent({ type: "message", channel: "music", message: { id: "new-live-message", text: "A new arrival" } });
  assert.equal(app.state.unread.music, 1);
});

test("a sender's accepted message is not marked unread after switching away", () => {
  const { app } = fixture();
  app.state.view = "chat"; app.state.active = "global"; app.state.profile = { id: "the-sender" };
  app.addMessage("music", { id: "own-accepted", userId: "the-sender", text: "My message" });
  assert.equal(app.state.unread.music, undefined);
  app.state.profile = null;
  app.state.messages.music = [{ id: "pending-local", pending: true, user: "Guest", text: "My guest message" }];
  app.addMessage("music", { id: "guest-accepted", user: "Guest", text: "My guest message" });
  assert.equal(app.state.unread.music, undefined);
  // Another tab of the same guest sends the message. The server marks it owned, with no local pending copy.
  app.addMessage("travel", { id: "guest-owned-other-tab", owned: true, user: "Guest", text: "From my other tab" });
  assert.equal(app.state.unread.travel, undefined, "an owned guest message from another tab is not unread for me");
  app.state.view = "chat"; app.state.active = "global"; app.enterMessageRoom("global"); app.pauseMessageFollow();
  app.addMessage("global", { id: "guest-owned-newer", owned: true, user: "Guest", text: "Mine while reading older lines @Guest" });
  assert.equal(app.messageFollow.unseen, 0, "my own guest message does not raise the new-message counter");
  app.addMessage("global", { id: "friend-newer", owned: false, user: "Friend", text: "Their newer line" });
  assert.equal(app.messageFollow.unseen, 1);
});

test("reply context preserves a full draft and follows its room and account through reload", async () => {
  const { app, element, storage } = fixture();
  app.chooseDrafts(null); app.state.loading = false;
  const original = { id: "reply-original", user: "First person", text: "Original conversation" };
  app.state.messages.global = [original];
  element("#messageInput").value = "x".repeat(700); app.saveDraft(); app.startReply(original.id);
  assert.equal(element("#messageInput").value.length, 700);
  assert.equal(app.replyDrafts.global.id, original.id);
  assert.equal(element("#replyUser").textContent, original.user);
  await app.selectChannel("music");
  assert.equal(element("#replyPreview").classList.contains("hidden"), true);
  await app.selectChannel("global");
  assert.equal(element("#replyPreview").classList.contains("hidden"), false);
  const reload = fixture({ storage }); reload.app.chooseDrafts(null);
  assert.equal(reload.app.replyDrafts.global.id, original.id);
  assert.equal(reload.element("#messageInput").value.length, 700);
  reload.app.chooseDrafts({ id: "other-account" });
  assert.equal(reload.app.replyDrafts.global, undefined);
  assert.equal(reload.element("#replyPreview").classList.contains("hidden"), true);
  reload.app.chooseDrafts(null); reload.app.cancelReply();
  assert.equal(reload.app.replyDrafts.global, undefined);
  assert.equal(reload.element("#messageInput").value.length, 700);
});

test("sending a reply keeps optimistic context and sends only the target identifier", async () => {
  const response = deferred();
  const { app, element, requests } = fixture({ request: record => record.method === "POST" && record.url.pathname === "/api/messages" ? response.promise : undefined });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  app.state.messages.global = [{ id: "original", user: "Friend", text: "What are you making?" }];
  app.startReply("original"); element("#messageInput").value = "A new project"; app.saveDraft();
  const sending = app.sendMessage(element("#messageInput").value);
  const request = requests.find(record => record.url.pathname === "/api/messages" && record.method === "POST");
  assert.equal(request.body.replyTo, "original");
  assert.equal(app.state.messages.global.find(item => item.pending).replyTo.user, "Friend");
  assert.equal(app.replyDrafts.global, undefined);
  response.resolve({ message: { id: "accepted-reply", user: "Me", text: "A new project", replyTo: { id: "original", user: "Friend", text: "What are you making?" } } });
  await sending;
  assert.equal(app.state.messages.global.find(item => item.id === "accepted-reply").replyTo.id, "original");
  assert.match(element("#messageList").innerHTML, /data-jump-reply="original"/);
});

test("a failed reply retains context and can be retried without it without changing a newer draft", async () => {
  let attempts = 0;
  const { app, element, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.method !== "POST" || record.url.pathname !== "/api/messages") return;
    if (++attempts === 1) throw new Error("Original no longer available");
    return { message: { id: "retry-accepted", user: "Me", text: record.body.text } };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  app.state.messages.global = [{ id: "old-original", user: "Friend", text: "Earlier" }, { id: "new-original", user: "Friend", text: "New topic" }];
  app.startReply("old-original"); element("#messageInput").value = "My reply"; app.saveDraft(); await app.sendMessage("My reply");
  const failed = app.state.messages.global.find(item => item.failed);
  assert.equal(failed.replyTo.id, "old-original");
  assert.match(element("#messageList").innerHTML, /data-retry-plain=/);
  element("#messageInput").value = "A newer draft"; app.saveDraft(); app.startReply("new-original");
  await app.sendMessage(failed.text, failed.id, true);
  const outgoing = requests.filter(record => record.method === "POST" && record.url.pathname === "/api/messages");
  assert.equal(outgoing[1].body.replyTo, undefined);
  assert.notEqual(outgoing[0].body.clientMessageId, outgoing[1].body.clientMessageId, "Sending changed reply context starts a new delivery");
  assert.equal(element("#messageInput").value, "A newer draft");
  assert.equal(app.replyDrafts.global.id, "new-original");
});

test("reply quotes escape user content and respect intentionally hidden World history", () => {
  const { app, element } = fixture();
  const html = app.renderMessage({ id: "safe-reply", text: "Answer", replyTo: { id: "unsafe-original", user: "<img onerror=bad>", text: "<script>bad()</script>" } });
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-jump-reply="unsafe-original"/);
  app.state.loading = false; app.state.messages.global = [{ id: "hidden-original", text: "Earlier", createdAt: "2026-10-27T12:00:00Z" }];
  app.hideWorldHistory(); app.jumpToMessage("hidden-original");
  assert.match(element("#toast").textContent, /hidden history/);
  assert.equal(element("#worldHistoryToggle").focused, true);
  assert.equal(app.visibleMessages("global").length, 0);
});

test("an older API keeps regular messaging working and cannot silently drop saved reply context", async () => {
  const { app, element, requests } = fixture({ replySupport: false, request(record) {
    if (record.method === "POST" && record.url.pathname === "/api/messages") return { message: { id: "plain-accepted", text: record.body.text } };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  app.state.messages.global = [{ id: "original", user: "Friend", text: "Earlier topic" }];
  app.startReply("original"); assert.equal(app.replyDrafts.global, undefined);
  assert.doesNotMatch(app.renderMessage(app.state.messages.global[0]), /data-reply=/);
  element("#messageInput").value = "Ordinary message"; await app.sendMessage("Ordinary message");
  assert.equal(requests.filter(item => item.method === "POST" && item.url.pathname === "/api/messages").length, 1);
  app.replyDrafts.global = { id: "original", user: "Friend", text: "Earlier topic" };
  element("#messageInput").value = "Keep this saved reply"; app.saveDraft();
  assert.equal(element("#sendButton").disabled, true);
  assert.match(element("#draftHint").textContent, /Replies are updating/);
  await app.sendMessage(element("#messageInput").value);
  assert.equal(requests.filter(item => item.method === "POST" && item.url.pathname === "/api/messages").length, 1);
  assert.equal(element("#messageInput").value, "Keep this saved reply");
  app.cancelReply(); assert.equal(element("#sendButton").disabled, false);
});

test("reply controls follow the API capability declared by bootstrap", async () => {
  let supported = false;
  const { app } = fixture({ request(record) {
    if (record.url.pathname === "/api/bootstrap") return { messages: [], rooms: [], parties: [], servers: [], features: supported ? { messageReplies: true } : undefined };
  } });
  await app.bootstrap(); assert.equal(app.state.replySupport, false);
  supported = true; await app.bootstrap(); assert.equal(app.state.replySupport, true);
});

test("private-party management is shown only for a signed-in owner on a capable backend", () => {
  const { app, element } = fixture();
  app.state.loading = false; app.state.active = "party-owned";
  app.state.parties = [{ id: "party-owned", type: "party", name: "My private party", ownerId: "owner" }];
  app.state.profile = { id: "owner", name: "Owner" };
  app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), true);
  app.state.cleanupSupport = true;
  app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), false);
  app.state.profile = { id: "another-person" }; app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), true);
  app.state.profile = { id: "owner" }; delete app.state.parties[0].ownerId;
  app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), true, "legacy display names must not be treated as ownership proof");
  app.state.parties[0].owned = true;
  app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), false, "the server owned flag marks a party owner without an account ID");
  app.state.parties[0].owned = false;
  app.renderMessages(); assert.equal(element("#manageParty").classList.contains("hidden"), true);
});

test("party removal requires exact confirmation and clears only that party's local state", async () => {
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/parties/delete") return { ok: true };
  } });
  app.state.profile = { id: "owner" }; app.state.cleanupSupport = true; app.state.loading = false; app.state.active = "party-owned";
  app.state.parties = [{ id: "party-owned", type: "party", name: "My private party", ownerId: "owner" }, { id: "party-retained", type: "party", name: "Keep this party", ownerId: "owner" }];
  app.state.messages = { "party-owned": [{ id: "mine", text: "Mine" }], "party-retained": [{ id: "keep", text: "Keep this history" }] };
  app.chooseDrafts(app.state.profile); app.drafts["party-owned"] = "Private draft"; app.drafts.global = "World draft";
  app.state.unread["party-owned"] = 3; app.state.mentions["party-owned"] = 2; app.toggleFollow("party-owned");
  app.partyDeletionModal(); const form = element("#partyDeleteForm");
  element("#partyDeleteName").value = "Wrong name"; await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.match(element("#partyDeleteError").textContent, /exactly/); assert.equal(requests.length, 0);
  element("#partyDeleteName").value = "My private party"; await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.find(record => record.url.pathname === "/api/parties/delete").body.confirmName, "My private party");
  assert.equal(app.state.active, "global"); assert.equal(app.drafts["party-owned"], undefined); assert.equal(app.drafts.global, "World draft");
  assert.equal(app.state.messages["party-retained"][0].text, "Keep this history"); assert.equal(app.state.parties.length, 1);
  assert.equal(app.state.unread["party-owned"], undefined); assert.equal(app.state.mentions["party-owned"], undefined, "removing a party clears its mention badge too");
  assert.equal(app.state.followingRooms.includes("party-owned"), false, "removing a party stops following it");
});

test("unused-account removal requires confirmation and retains the account when reauthentication fails", async () => {
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/account/delete") return mockHttp({ error: "Current password did not match." }, { status: 401 });
  } });
  app.state.profile = { id: "owner", name: "Owner" }; app.state.cleanupSupport = true; app.chooseDrafts(app.state.profile);
  element("#messageInput").value = "Keep my local draft"; app.saveDraft(); app.accountDeletionModal();
  const form = element("#accountDeleteForm"); element("#accountDeleteConfirm").value = "delete";
  await form.onsubmit({ preventDefault() {}, currentTarget: form }); assert.equal(requests.length, 0);
  element("#accountDeleteConfirm").value = "DELETE"; element("#accountDeletePassword").value = "wrong-test-password";
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.match(element("#accountDeleteError").textContent, /password did not match/);
  assert.equal(app.state.profile.id, "owner"); assert.equal(app.drafts.global, "Keep my local draft");
});

test("deleting an unused account also clears its saved local books", async () => {
  const { app, element, storage } = fixture({ request(record) {
    if (record.url.pathname === "/api/account/delete") return { ok: true };
  } });
  const account = { id: "delete-me", name: "Delete Me" };
  app.state.profile = account; app.state.cleanupSupport = true; app.chooseDrafts(account);
  app.toggleFollow("music"); app.drafts.music = "Account-only draft"; app.saveDraft();
  app.state.unread.music = 1; app.saveDraft();
  app.accountDeletionModal();
  element("#accountDeleteConfirm").value = "DELETE"; element("#accountDeletePassword").value = "isolated-test-password";
  const form = element("#accountDeleteForm");
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.equal(app.state.profile, null);
  assert.equal(saved.followingBooks["user-delete-me"], undefined, "the deleted account's Following list is removed");
  assert.equal(saved.draftsByIdentity["user-delete-me"], undefined);
  assert.equal(saved.unreadByIdentity["user-delete-me"], undefined);
  assert.ok(saved.followingBooks[`guest-${app.state.guest.id}`], "the guest book stays");
  assert.equal(JSON.stringify(saved).includes("Account-only draft"), false);
});

test("message links escape surrounding text and attributes while preserving URL punctuation", () => {
  const { app } = fixture();
  const html = app.formatMessageText('<b>Hello</b> https://example.com/find?q=one&next=two, (https://example.org/wiki/Thing_(example)).');
  assert.match(html, /^&lt;b&gt;Hello&lt;\/b&gt; /);
  assert.match(html, /href="https:\/\/example\.com\/find\?q=one&amp;next=two"/);
  assert.match(html, />https:\/\/example\.com\/find\?q=one&amp;next=two<\/a>, /);
  assert.match(html, /href="https:\/\/example\.org\/wiki\/Thing_\(example\)"/);
  assert.match(html, /<\/a>\)\.$/);
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.equal((html.match(/target="_blank" rel="noopener noreferrer nofollow ugc"/g) || []).length, 2);
  const injection = app.formatMessageText('https://example.com/" onclick="alert(1)"><img src=x onerror=bad>');
  assert.doesNotMatch(injection, /<img|<script|href="[^"]*" onclick=/);
  assert.match(injection, /&quot; onclick=&quot;alert\(1\)&quot;&gt;&lt;img/);
});

test("only explicit valid HTTP web links without embedded credentials are clickable", () => {
  const { app } = fixture();
  for (const unsafe of ["javascript:alert(1)", "data:text/html,<script>bad()</script>", "ftp://example.com/file", "//example.com/path", "http://user:password@example.com/", "https://someone@example.com/", "https://"]) {
    assert.doesNotMatch(app.formatMessageText(unsafe), /<a /, unsafe);
  }
  const html = app.formatMessageText("HTTP://example.com/path! then https://example.net/ok?");
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.match(html, /href="http:\/\/example\.com\/path"/);
  assert.match(html, /<\/a>! then /);
  assert.match(html, /<\/a>\?$/);
});

test("composer emoji replaces the selected text and persists its draft without dropping a reply", () => {
  const { app, element, storage, requests } = fixture();
  app.chooseDrafts(null); app.state.messages.global = [{ id: "emoji-original", user: "Friend", text: "Keep this context" }];
  app.startReply("emoji-original");
  const input = element("#messageInput"); input.value = "Hello replace friend"; app.saveDraft();
  assert.equal(app.insertComposerEmoji("👋", { channel: "global", version: 0, start: 6, end: 13 }), true);
  assert.equal(input.value, "Hello 👋 friend");
  assert.equal(input.selectionStart, 8); assert.equal(input.selectionEnd, 8);
  assert.equal(input.focused, true);
  assert.equal(app.replyDrafts.global.id, "emoji-original");
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.equal(saved.draftsByIdentity[`guest-${app.state.guest.id}`].global, input.value);
  assert.equal(saved.replyDraftsByIdentity[`guest-${app.state.guest.id}`].global.id, "emoji-original");
  assert.equal(requests.length, 0, "choosing emoji must not send a message");
});

test("emoji insertion respects the full 700-unit message limit without truncating existing text", () => {
  const { app, element } = fixture(); app.chooseDrafts(null);
  const input = element("#messageInput"), select = { channel: "global", version: 0, start: 698, end: 698 };
  input.value = "a".repeat(698); app.saveDraft();
  assert.equal(app.insertComposerEmoji("👋", select), true);
  assert.equal(input.value.length, 700); assert.equal(input.value, "a".repeat(698) + "👋");
  input.value = "b".repeat(699); app.saveDraft(); input.setSelectionRange(699, 699);
  app.replyDrafts.global = { id: "keep-reply", user: "Friend", text: "Reply stays" };
  assert.equal(app.insertComposerEmoji("👋", { ...select, start: 699, end: 699 }), false);
  assert.equal(input.value, "b".repeat(699)); assert.equal(app.drafts.global, input.value);
  assert.equal(input.selectionStart, 699); assert.equal(app.replyDrafts.global.id, "keep-reply");
  assert.match(element("#toast").textContent, /700 characters/);
  input.value = "c".repeat(700); app.saveDraft();
  assert.equal(app.insertComposerEmoji("👋", { ...select, start: 200, end: 202 }), true);
  assert.equal(input.value, "c".repeat(200) + "👋" + "c".repeat(498));
  assert.equal(input.value.length, 700);
});

test("stale emoji selections cannot write into another account or room's draft", () => {
  const { app, element } = fixture();
  const input = element("#messageInput"), selection = { channel: "global", version: 0, start: 0, end: 0 };
  input.value = "Unresolved account";
  assert.equal(app.insertComposerEmoji("👋", selection), false);
  app.chooseDrafts(null); input.value = "Keep this text"; app.saveDraft();
  for (const [emoji, invalid] of [["👋", { ...selection, version: 1 }], ["👋", { ...selection, channel: "music" }], ["not-an-emoji", selection]]) {
    assert.equal(app.insertComposerEmoji(emoji, invalid), false);
    assert.equal(input.value, "Keep this text"); assert.equal(app.drafts.global, "Keep this text");
  }
});

test("searchable composer picker uses the captured caret and offers an understandable empty state", () => {
  const { app, element, requests } = fixture(); app.chooseDrafts(null);
  const input = element("#messageInput"); input.value = "Play this song"; input.setSelectionRange(5, 9); app.saveDraft();
  app.emojiPicker();
  assert.match(element("#modalRoot").innerHTML, /Search emoji/);
  element("#emojiSearch").value = "no-such-emoji"; element("#emojiSearch").oninput();
  assert.equal(element("#emojiChoices").innerHTML, ""); assert.match(element("#emojiResultStatus").textContent, /No emoji found/);
  element("#emojiSearch").value = "MuSiC"; element("#emojiSearch").oninput();
  assert.match(element("#emojiChoices").innerHTML, /data-choose-emoji="🎵"/);
  assert.doesNotMatch(element("#emojiChoices").innerHTML, /data-choose-emoji="🍕"/);
  element("#emojiChoices").onclick({ target: { closest: () => ({ dataset: { chooseEmoji: "🎵" } }) } });
  assert.equal(input.value, "Play 🎵 song"); assert.equal(input.selectionStart, 7);
  assert.equal(element("#modalRoot").innerHTML, ""); assert.equal(app.drafts.global, input.value);
  assert.equal(requests.length, 0);
});

test("reaction controls identify your prefixed account or guest identity and escape participant names", () => {
  const { app } = fixture();
  const item = { id: "reaction-own", text: "Hello", reactions: { "💜": [{ id: `guest-${app.state.guest.id}`, name: "Guest" }, { id: "user-other", name: '<img src=x onerror="bad">' }] } };
  let html = app.renderMessage(item);
  assert.match(html, /class="reaction is-mine"/); assert.match(html, /aria-pressed="true"/);
  assert.match(html, /title="You, &lt;img/); assert.doesNotMatch(html, /<img src=x/);
  app.state.profile = { id: "registered", name: "Registered" };
  html = app.renderMessage(item); assert.match(html, /aria-pressed="false"/);
  item.reactions["💜"] = [{ id: "registered", name: "Incorrect raw id" }];
  assert.match(app.renderMessage(item), /aria-pressed="false"/);
  item.reactions["💜"] = [{ id: "user-registered", name: "Registered" }];
  assert.match(app.renderMessage(item), /aria-pressed="true"/);
  item.reactions.broken = null;
  assert.doesNotThrow(() => app.renderMessage(item), "malformed legacy reaction entries must not break the feed");
});

test("reactions wait for confirmation, block duplicate toggles, and preserve the reading position", async () => {
  const response = deferred(), started = deferred();
  const { app, element, requests, flushFrames } = fixture({ request(record) {
    if (record.url.pathname === "/api/reactions") { started.resolve(); return response.promise; }
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.view = "chat";
  const original = { id: "reaction-target", user: "Friend", text: "Keep reading", reactions: { "💜": [{ id: "user-friend", name: "Friend" }] } };
  app.state.messages.global = [original];
  const feed = element("#messages"); feed.scrollHeight = 5000; feed.clientHeight = 600; feed.scrollTop = 350;
  app.enterMessageRoom("global");
  app.messageFollow.pinned = false; app.messageFollow.anchor = { top: 350 };
  const pending = app.toggleReaction(original.id, "💜"); await started.promise;
  assert.equal(original.reactions["💜"].length, 1, "no optimistic count before the server confirms");
  assert.match(app.renderMessage(original), /data-emoji="💜"[^>]*disabled/);
  await app.toggleReaction(original.id, "💜");
  assert.equal(requests.filter(record => record.url.pathname === "/api/reactions").length, 1);
  response.resolve({ reactions: { "💜": [...original.reactions["💜"], { id: `guest-${app.state.guest.id}`, name: "Me" }] } });
  await pending; flushFrames();
  assert.equal(app.state.messages.global[0].reactions["💜"].length, 2);
  assert.match(element("#messageList").innerHTML, /aria-pressed="true"/);
  assert.doesNotMatch(app.renderMessage(original), /data-emoji="💜"[^>]*disabled/);
  assert.equal(feed.scrollTop, 350);
});

test("a rejected reaction keeps existing counts, composer text and reply context", async () => {
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/reactions") return mockHttp({ error: "That message is no longer here." }, { status: 404 });
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  const reactions = { "💜": [{ id: "user-friend", name: "Friend" }] };
  app.state.messages.global = [{ id: "durable-only", user: "Friend", text: "A visible message", reactions }];
  app.startReply("durable-only"); element("#messageInput").value = "Keep my unfinished reply"; app.saveDraft();
  await app.toggleReaction("durable-only", "💜");
  assert.equal(JSON.stringify(app.state.messages.global[0].reactions), JSON.stringify(reactions));
  assert.equal(element("#messageInput").value, "Keep my unfinished reply"); assert.equal(app.drafts.global, "Keep my unfinished reply");
  assert.equal(app.replyDrafts.global.id, "durable-only"); assert.match(element("#toast").textContent, /no longer here/);
  assert.doesNotMatch(app.renderMessage(app.state.messages.global[0]), /data-emoji="💜"[^>]*disabled/);
});

test("reaction responses from a previous session cannot alter the next account's cached message", async () => {
  const response = deferred(), started = deferred();
  const { app } = fixture({ request(record) {
    if (record.url.pathname === "/api/reactions") { started.resolve(); return response.promise; }
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  app.state.messages.global = [{ id: "shared-message", text: "Earlier session", reactions: {} }];
  const pending = app.toggleReaction("shared-message", "💜"); await started.promise;
  await app.refreshIdentity({ id: "next-account", name: "Next account" }, true);
  app.state.messages.global = [{ id: "shared-message", text: "Current account snapshot", reactions: {} }];
  response.resolve({ reactions: { "💜": [{ id: "guest-previous", name: "Previous session" }] } });
  await pending;
  assert.equal(app.state.profile.id, "next-account");
  assert.equal(Object.keys(app.state.messages.global[0].reactions).length, 0);
  assert.equal(app.state.messages.global[0].text, "Current account snapshot");
});

test("copy sends exact message text to the clipboard and provides escaped manual fallback", async () => {
  const copied = [], message = { id: "copy-target", text: 'Raw <text> & "quotes"\nSecond line' };
  const success = fixture({ navigator: { clipboard: { writeText: async text => copied.push(text) } } });
  success.app.state.messages.global = [message];
  await success.app.copyMessage(message.id);
  assert.deepEqual(copied, [message.text]); assert.equal(success.element("#toast").textContent, "Message copied.");
  assert.equal(success.element("#modalRoot").innerHTML, "");
  const fallback = fixture(); fallback.app.chooseDrafts(null); fallback.app.state.messages.global = [message];
  fallback.element("#messageInput").value = "My own draft"; fallback.app.saveDraft();
  await fallback.app.copyMessage(message.id);
  assert.match(fallback.element("#modalRoot").innerHTML, /readonly>Raw &lt;text&gt; &amp; &quot;quotes&quot;/);
  assert.doesNotMatch(fallback.element("#modalRoot").innerHTML, /Raw <text>/);
  assert.equal(fallback.element("#copyMessageText").selected, true);
  assert.equal(fallback.element("#messageInput").value, "My own draft"); assert.equal(fallback.app.drafts.global, "My own draft");
});

test("message tools cannot act on pending, failed or deliberately hidden messages", async () => {
  const copied = [], { app, element, requests } = fixture({ navigator: { clipboard: { writeText: async text => copied.push(text) } } });
  app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  app.state.messages.global = [{ id: "hidden-tool-target", text: "Earlier text", createdAt: "2026-10-27T12:00:00Z" }];
  app.hideWorldHistory();
  app.state.messages.global.push({ id: "pending-tool-target", text: "Sending", pending: true }, { id: "failed-tool-target", text: "Unsent", failed: true });
  for (const id of ["hidden-tool-target", "pending-tool-target", "failed-tool-target"]) {
    app.emojiPicker(id); await app.toggleReaction(id, "💜"); await app.copyMessage(id);
  }
  assert.equal(requests.length, 0); assert.deepEqual(copied, []); assert.equal(element("#modalRoot").innerHTML, "");
});

test("live arrivals preserve existing message rows, reply context and the composer draft", () => {
  const { app, element } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.messages.global = [
    { id: "mounted-original", user: "Friend", text: "A message I am reading", createdAt: "2026-11-19T12:00:00Z" },
    { id: "mounted-reply", user: "Another friend", text: "An answer", replyTo: { id: "mounted-original", user: "Friend", text: "A message I am reading" }, createdAt: "2026-11-19T12:01:00Z" }
  ];
  app.renderMessages();
  const list = element("#messageList"), find = id => list.children.find(node => node.dataset.messageId === id);
  const original = find("mounted-original"), reply = find("mounted-reply"), originalActions = original.querySelector(".message-actions");
  const replyActions = reply.querySelector(".message-actions"), originalWrites = originalActions.updates;
  app.startReply("mounted-original"); element("#messageInput").value = "My unfinished reply"; app.saveDraft();
  app.addMessage("global", { id: "mounted-arrival", user: "New friend", text: "A new hello", createdAt: "2026-11-19T12:02:00Z" });
  assert.equal(find("mounted-original"), original); assert.equal(find("mounted-reply"), reply);
  assert.equal(original.isConnected, true); assert.equal(reply.isConnected, true);
  assert.equal(original.querySelector(".message-actions"), originalActions); assert.equal(originalActions.updates, originalWrites);
  app.receiveLiveEvent({ type: "reaction", channel: "global", messageId: "mounted-reply", reactions: { "💜": [{ id: "user-friend", name: "Friend" }] } });
  assert.equal(find("mounted-reply"), reply, "a reaction must update controls without replacing its message body");
  assert.equal(reply.querySelector(".message-actions"), replyActions);
  assert.match(reply.outerHTML, /data-jump-reply="mounted-original"/); assert.match(reply.outerHTML, /data-emoji="💜"/);
  assert.equal(originalActions.updates, originalWrites);
  assert.equal(element("#messageInput").value, "My unfinished reply"); assert.equal(app.drafts.global, "My unfinished reply");
  assert.equal(app.replyDrafts.global.id, "mounted-original");
});

test("identical polling and reaction snapshots leave mounted rows and controls untouched", () => {
  const { app, element } = fixture(); app.state.loading = false;
  const message = { id: "unchanged-row", user: "Friend", text: "Keep this mounted", createdAt: "2026-11-19T12:00:00Z", reactions: { "💜": [{ id: "user-friend", name: "Friend" }] } };
  app.state.messages.global = [message]; app.renderMessages();
  const list = element("#messageList"), before = [...list.children], row = list.children.find(node => node.dataset.messageId === message.id);
  const actions = row.querySelector(".message-actions"), writes = actions.updates;
  for (let count = 0; count < 3; count++) {
    app.addMessage("global", JSON.parse(JSON.stringify(message)));
    app.receiveLiveEvent({ type: "reaction", channel: "global", messageId: message.id, reactions: JSON.parse(JSON.stringify(message.reactions)) });
    app.renderMessages();
  }
  assert.deepEqual(list.children, before); assert.equal(row.querySelector(".message-actions"), actions); assert.equal(actions.updates, writes);
  assert.equal((list.innerHTML.match(/data-message-id=/g) || []).length, 1);
});

test("history inserted before existing messages changes order without replacing their nodes", () => {
  const { app, element } = fixture(); app.state.loading = false;
  app.state.messages.music = [{ id: "later-history", text: "Already visible", createdAt: "2026-11-19T12:00:00Z" }];
  app.state.active = "music"; app.renderMessages();
  const list = element("#messageList"), later = list.children.find(node => node.dataset.messageId === "later-history");
  app.addMessage("music", { id: "earlier-history", text: "Backfilled earlier conversation", createdAt: "2026-11-18T12:00:00Z" });
  const messages = list.children.filter(node => node.dataset.messageId);
  assert.deepEqual(messages.map(node => node.dataset.messageId), ["earlier-history", "later-history"]);
  assert.equal(messages[1], later); assert.equal(later.isConnected, true);
  assert.match(list.innerHTML, /November 18, 2026/); assert.match(list.innerHTML, /November 19, 2026/);
});

test("channel and account switches remove previous private DOM while preserving identity-scoped drafts", async () => {
  const { app, element } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.active = "party-mounted";
  app.state.parties = [{ id: "party-mounted", name: "Private mounted party", type: "party" }];
  app.state.messages["party-mounted"] = [{ id: "private-mounted", user: "Friend", text: "Private party text", createdAt: "2026-11-19T12:00:00Z" }];
  app.renderMessages();
  const list = element("#messageList"), privateNode = list.children.find(node => node.dataset.messageId === "private-mounted");
  element("#messageInput").value = "Private party draft"; app.saveDraft();
  await app.selectChannel("music");
  assert.equal(privateNode.isConnected, false); assert.doesNotMatch(list.innerHTML, /Private party text/);
  assert.equal(app.drafts["party-mounted"], "Private party draft");
  await app.selectChannel("party-mounted");
  assert.equal(element("#messageInput").value, "Private party draft");
  const reopened = list.children.find(node => node.dataset.messageId === "private-mounted");
  assert.notEqual(reopened, privateNode); assert.equal(reopened.isConnected, true);
  await app.refreshIdentity({ id: "next-mounted-account", name: "Next account" }, true);
  assert.equal(reopened.isConnected, false); assert.doesNotMatch(list.innerHTML, /Private party text/);
  assert.equal(app.drafts["party-mounted"], undefined); assert.equal(element("#messageInput").value, "");
});

test("pending and failed delivery updates preserve unrelated message rows and newer reply drafts", async () => {
  const response = deferred(), started = deferred();
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return response.promise; }
  } });
  app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  app.state.messages.global = [{ id: "unrelated-mounted", user: "Friend", text: "Keep reading this", createdAt: "2026-11-19T12:00:00Z" }];
  app.renderMessages();
  const list = element("#messageList"), unrelated = list.children.find(node => node.dataset.messageId === "unrelated-mounted");
  element("#messageInput").value = "A message in flight"; app.saveDraft();
  const sending = app.sendMessage(element("#messageInput").value); await started.promise;
  const pending = app.state.messages.global.find(item => item.pending);
  assert.match(list.innerHTML, /Sending…/); assert.equal(list.children.find(node => node.dataset.messageId === unrelated.dataset.messageId), unrelated);
  app.startReply("unrelated-mounted"); element("#messageInput").value = "A newer unsent reply"; app.saveDraft();
  response.resolve(mockHttp({ error: "Chat could not accept the message." }, { status: 400 })); await sending;
  assert.equal(list.children.find(node => node.dataset.messageId === unrelated.dataset.messageId), unrelated);
  assert.equal(app.state.messages.global.find(item => item.id === pending.id).failed, true);
  assert.match(list.innerHTML, /data-retry-message=/);
  assert.equal(element("#messageInput").value, "A newer unsent reply"); assert.equal(app.replyDrafts.global.id, "unrelated-mounted");
});

test("a late send confirmation respects scrolling back into history after pressing Send", async () => {
  const response = deferred(), started = deferred();
  const { app, element, flushFrames } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return response.promise; }
  } });
  app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.connected = true;
  app.state.messages.global = [{ id: "reading-during-send", text: "Some earlier history", createdAt: "2026-11-19T12:00:00Z" }];
  const feed = element("#messages"); feed.scrollHeight = 7000; feed.clientHeight = 600;
  app.renderMessages(); flushFrames();
  const sending = app.sendMessage("An outgoing message"); await started.promise; flushFrames();
  feed.dispatchEvent({ type: "wheel", deltaY: -200 }); feed.scrollTop = 400; feed.dispatchEvent({ type: "scroll" });
  response.resolve({ message: { id: "accepted-after-reading", text: "An outgoing message", createdAt: "2026-11-19T12:01:00Z" } });
  await sending; flushFrames();
  assert.equal(feed.scrollTop, 400); assert.equal(app.messageFollow.pinned, false);
  assert.equal(element("#jumpLatest").classList.contains("hidden"), false);
  assert.match(element("#messageList").innerHTML, /accepted-after-reading/); assert.doesNotMatch(element("#messageList").innerHTML, /Sending…/);
});

test("the room directory shows joined spaces with escaped labels and leaves composition untouched", () => {
  const { app, element, requests } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.rooms = [{ id: "room-directory", name: "A public room", topic: "A public topic", type: "channel" }];
  app.state.parties = [{ id: "party-directory", name: '<img src=x onerror="bad">', type: "party" }];
  app.state.servers = [{ id: "server-directory", name: "Design friends", description: "Make things together", channels: [{ id: "channel-directory", name: "studio", type: "text" }, { id: "voice-directory", name: "workshop", type: "voice" }] }];
  app.state.messages.global = [{ id: "directory-reply", user: "Friend", text: "Keep this reply context" }];
  app.startReply("directory-reply"); element("#messageInput").value = "Keep my multiline\ndraft"; app.saveDraft();
  app.openRoomDirectory();
  const results = element("#roomDirectoryResults").innerHTML;
  for (const id of ["global", "music", "room-directory", "party-directory", "channel-directory", "voice-directory"]) assert.match(results, new RegExp(`data-directory-room="${id}"`));
  assert.doesNotMatch(results, /data-channel=|<img src=x/); assert.match(results, /&lt;img src=x/);
  const selected = /<button\b[^>]*data-directory-room="global"[^>]*>/.exec(results)?.[0];
  assert.match(selected || "", /aria-current="true"/);
  assert.equal(app.state.active, "global"); assert.equal(app.state.view, "chat");
  assert.equal(element("#messageInput").value, "Keep my multiline\ndraft"); assert.equal(app.replyDrafts.global.id, "directory-reply");
  assert.equal(requests.length, 0);
});

test("directory search and unread/following filters update live without selecting a room", () => {
  const { app, element } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.parties = [{ id: "party-filtered", name: "Close friends", type: "party" }];
  app.state.servers = [{ id: "server-filtered", name: "Design friends", channels: [{ id: "channel-filtered", name: "studio", type: "text" }] }];
  app.state.followingRooms = ["music", "party-filtered", "party-not-joined"];
  app.state.unread = { music: 1 }; app.openRoomDirectory();
  const search = element("#roomDirectorySearch"), results = element("#roomDirectoryResults");
  const filter = value => element("#roomDirectoryFilters").onclick({ target: { closest: selector => selector === "[data-directory-filter]" ? { dataset: { directoryFilter: value } } : null } });
  search.value = "DeSiGn"; search.oninput();
  assert.match(results.innerHTML, /data-directory-room="channel-filtered"/); assert.doesNotMatch(results.innerHTML, /data-directory-room="music"/);
  search.value = ""; search.oninput(); filter("unread");
  assert.equal(element('#roomDirectoryFilters [data-directory-filter="unread"]').getAttribute("aria-pressed"), "true");
  assert.equal(element('#roomDirectoryFilters [data-directory-filter="all"]').getAttribute("aria-pressed"), "false");
  assert.match(results.innerHTML, /data-directory-room="music"/); assert.doesNotMatch(results.innerHTML, /data-directory-room="travel"/);
  app.addMessage("travel", { id: "directory-live-unread", user: "Friend", text: "A new postcard" });
  assert.match(results.innerHTML, /data-directory-room="travel"/, "an open unread list should reflect a new message");
  filter("following");
  assert.match(results.innerHTML, /data-directory-room="music"/); assert.match(results.innerHTML, /data-directory-room="party-filtered"/);
  assert.doesNotMatch(results.innerHTML, /data-directory-room="travel"|party-not-joined/);
  search.value = "no matching room anywhere"; search.oninput();
  assert.doesNotMatch(results.innerHTML, /data-directory-room=/);
  assert.match(results.innerHTML, /no|try|find/i);
  assert.equal(app.state.active, "global"); assert.equal(app.state.view, "chat");
});

test("phone and tablet room badges reflect available unread conversations and cap their visible totals", () => {
  const { app, element } = fixture(); app.state.loading = false; app.state.view = "chat";
  app.state.unread = { music: 120, travel: 4, "party-not-joined": 30 }; app.renderRoomList();
  for (const selector of ["#roomDirectoryBadge", "#phoneRoomBadge"]) assert.equal(element(selector).textContent, "99+");
  for (const selector of ["#roomsButton", "#phoneRooms"]) {
    assert.match(element(selector).getAttribute("aria-label"), /124/);
    assert.doesNotMatch(element(selector).getAttribute("aria-label"), /154/);
  }
  app.addMessage("music", { id: "badge-live", user: "Friend", text: "A new song" });
  app.addMessage("music", { id: "badge-live", user: "Friend", text: "A new song" });
  assert.match(element("#roomsButton").getAttribute("aria-label"), /125/);
  app.state.unread = {}; app.renderRoomList();
  for (const selector of ["#roomDirectoryBadge", "#phoneRoomBadge"]) assert.notEqual(element(selector).textContent, "99+", "clearing unread must remove stale totals");
});

test("directory text selection opens its chat, clears only that unread count and keeps the call", async () => {
  const { app, element, listeners, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.voiceRoom = "global"; app.state.unread = { music: 2, travel: 3 };
  element("#messageInput").value = "Keep the World draft"; app.saveDraft(); app.openRoomDirectory();
  listeners.get("click")({ target: { closest: selector => selector === "[data-directory-room]" ? { dataset: { directoryRoom: "music" } } : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.active, "music"); assert.equal(app.state.view, "chat"); assert.equal(app.state.unread.music || 0, 0); assert.equal(app.state.unread.travel, 3);
  assert.equal(app.state.voiceRoom, "global"); assert.equal(app.drafts.global, "Keep the World draft"); assert.equal(element("#modalRoot").innerHTML, "");
  assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "music"));
  assert.ok(!requests.some(record => record.url.pathname === "/api/voice/leave" || record.url.pathname === "/api/voice/join"));
});

test("directory voice selection previews voice without moving the text room, draft or active call", async () => {
  const { app, element, listeners, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.active = "music"; app.state.voiceRoom = "global";
  app.state.servers = [{ id: "server-voice-directory", name: "Friends", channels: [{ id: "voice-directory-preview", name: "hangout", type: "voice" }] }];
  element("#messageInput").value = "Keep my music draft"; app.saveDraft(); app.openRoomDirectory();
  listeners.get("click")({ target: { closest: selector => selector === "[data-directory-room]" ? { dataset: { directoryRoom: "voice-directory-preview" } } : null } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.view, "voice"); assert.equal(app.state.voiceSelection, "voice-directory-preview"); assert.equal(app.state.active, "music");
  assert.equal(app.state.voiceRoom, "global"); assert.equal(element("#messageInput").value, "Keep my music draft"); assert.equal(app.drafts.music, "Keep my music draft");
  assert.match(element("#voiceTabJoin").textContent, /leave current call/i); assert.equal(element("#voiceTabMute").classList.contains("hidden"), true);
  assert.equal(element("#modalRoot").innerHTML, "");
  assert.ok(!requests.some(record => record.url.pathname.startsWith("/api/voice/")), "previewing voice must never start or end a call");
  const selected = app.state.voiceSelection;
  await app.selectChannel("voice-not-joined");
  assert.equal(app.state.active, "music"); assert.equal(app.state.voiceSelection, selected);
});

test("the member panel toggle remembers its preference while preserving chat and voice state", () => {
  const { app, element, storage, requests, flushFrames } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.voiceRoom = "global"; app.state.messages.global = [{ id: "member-toggle-reading", user: "Friend", text: "Keep this message mounted" }];
  app.renderMessages(); flushFrames();
  const list = element("#messageList"), row = list.children.find(node => node.dataset.messageId === "member-toggle-reading");
  app.startReply("member-toggle-reading"); element("#messageInput").value = "My unfinished reply"; app.saveDraft();
  const feed = element("#messages"); feed.scrollHeight = 5000; feed.clientHeight = 600; feed.scrollTop = 320;
  app.messageFollow.pinned = false; app.messageFollow.anchor = { top: 320 };
  assert.equal(element("#desktopMembers").getAttribute("aria-expanded"), "true");
  element("#desktopMembers").onclick(); flushFrames();
  assert.equal(element("#chatView").classList.contains("members-collapsed"), true);
  assert.equal(element("#desktopMembers").getAttribute("aria-expanded"), "false"); assert.match(element("#desktopMembers").getAttribute("aria-label"), /show/i);
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).memberPanelOpen, false);
  assert.equal(list.children.find(node => node.dataset.messageId === "member-toggle-reading"), row);
  assert.equal(feed.scrollTop, 320); assert.equal(element("#messageInput").value, "My unfinished reply"); assert.equal(app.replyDrafts.global.id, "member-toggle-reading");
  assert.equal(app.state.voiceRoom, "global"); assert.equal(requests.length, 0);
  const reloaded = fixture({ storage }); reloaded.app.bind();
  assert.equal(reloaded.element("#chatView").classList.contains("members-collapsed"), true); assert.equal(reloaded.element("#desktopMembers").getAttribute("aria-expanded"), "false");
  reloaded.element("#desktopMembers").onclick();
  assert.equal(reloaded.element("#chatView").classList.contains("members-collapsed"), false); assert.match(reloaded.element("#desktopMembers").getAttribute("aria-label"), /hide/i);
});

test("member panel preferences default safely and remain usable when browser storage is blocked", () => {
  for (const value of [undefined, null, "false", 0]) {
    const storage = new Map([["orbit.chat.v3", JSON.stringify({ memberPanelOpen: value })]]);
    const { app, element } = fixture({ storage }); app.bind();
    assert.equal(element("#chatView").classList.contains("members-collapsed"), false);
    assert.equal(element("#desktopMembers").getAttribute("aria-expanded"), "true");
  }
  const { app, element } = fixture({ storageBlocked: true }); app.bind(); app.chooseDrafts(null);
  element("#messageInput").value = "Keep writing with storage blocked"; app.saveDraft();
  assert.doesNotThrow(() => app.setMemberPanel(false)); assert.equal(element("#chatView").classList.contains("members-collapsed"), true);
  assert.doesNotThrow(() => app.setMemberPanel(true)); assert.equal(element("#chatView").classList.contains("members-collapsed"), false);
  assert.equal(element("#messageInput").value, "Keep writing with storage blocked"); assert.equal(app.drafts.global, element("#messageInput").value);
});

test("the voice dock follows the joined call and opens controls without replacing the text draft", async () => {
  const { app, element, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true; app.state.active = "music";
  app.renderVoice(); assert.equal(element("#voiceDock").classList.contains("hidden"), true);
  app.state.voiceRoom = "global"; app.state.voiceSelection = "global"; app.renderVoice();
  assert.equal(element("#voiceDock").classList.contains("hidden"), false); assert.match(element("#voiceDockRoom").textContent, /World/);
  assert.equal(element("#phoneVoiceTab").classList.contains("joined"), true);
  element("#messageInput").value = "Music notes while talking"; app.saveDraft();
  element("#voiceDockOpen").onclick();
  assert.equal(app.state.view, "voice"); assert.equal(app.state.active, "music"); assert.equal(app.state.voiceRoom, "global");
  assert.equal(element("#messageInput").value, "Music notes while talking");
  element("#voiceDockMute").onclick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.muted, true);
  assert.ok(requests.some(record => record.url.pathname === "/api/voice/state" && record.body.room === "global" && record.body.muted === true));
  assert.ok(!requests.some(record => record.url.pathname === "/api/voice/join" || record.url.pathname === "/api/voice/leave"));
  element("#voiceDockLeave").onclick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.voiceRoom, ""); assert.equal(element("#voiceDock").classList.contains("hidden"), true); assert.equal(element("#phoneVoiceTab").classList.contains("joined"), false);
  assert.equal(element("#messageInput").value, "Music notes while talking"); assert.equal(app.drafts.music, "Music notes while talking");
});

test("voice signals process in order and duplicate answers cannot break a stable call", async () => {
  const { app, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/voice/signal") return {};
  } });
  app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true; app.state.voiceRoom = "global"; app.state.peerId = "peer-self";

  let remoteAnswers = 0;
  const offerer = {
    signalingState: "have-local-offer", remoteDescription: null, localDescription: { type: "offer", sdp: "offer-sdp" },
    addIceCandidate: async () => {},
    async setRemoteDescription(description) {
      if (description.type !== "answer" || this.signalingState !== "have-local-offer") throw new Error(`Failed to set remote answer sdp: Called in wrong state: ${this.signalingState}`);
      this.remoteDescription = description; this.signalingState = "stable"; remoteAnswers++;
    }
  };
  app.voicePeers.set("peer-answerer", offerer);
  const answerSignal = { from: "peer-answerer", to: "peer-self", room: "global", signal: { description: { type: "answer", sdp: "answer-sdp" } } };
  await app.handleVoiceSignal(answerSignal);
  await app.handleVoiceSignal(answerSignal);
  assert.equal(remoteAnswers, 1, "a second copy of the answer is ignored after the call becomes stable");
  assert.equal(offerer.signalingState, "stable");

  let remoteOffers = 0, createdAnswers = 0;
  const answerer = {
    signalingState: "stable", remoteDescription: null, localDescription: null, iceGatheringState: "complete",
    addEventListener() {}, removeEventListener() {},
    async setRemoteDescription(description) {
      if (description.type !== "offer" || this.signalingState !== "stable") throw new Error(`Called in wrong state: ${this.signalingState}`);
      this.remoteDescription = description; this.signalingState = "have-remote-offer"; remoteOffers++;
    },
    async createAnswer() { createdAnswers++; return { type: "answer", sdp: "answer-sdp" }; },
    async setLocalDescription(description) { this.localDescription = description; this.signalingState = "stable"; },
    async addIceCandidate() {}
  };
  app.voicePeers.set("peer-offerer", answerer);
  const offer = { from: "peer-offerer", room: "global", signal: { description: { type: "offer", sdp: "offer-sdp" } } };
  await Promise.all([app.handleVoiceSignal(offer), app.handleVoiceSignal({ ...offer, signal: { description: { ...offer.signal.description } } })]);
  assert.equal(remoteOffers, 1, "the same remote offer is applied once");
  assert.equal(createdAnswers, 1);
  const replies = requests.filter(record => record.url.pathname === "/api/voice/signal" && record.body.targetId === "peer-offerer");
  assert.equal(replies.length, 2, "a retried offer receives the already prepared answer again");
  assert.ok(replies.every(record => record.body.signal.description.sdp === "answer-sdp"));
  assert.equal(answerer.signalingState, "stable");
  assert.equal(app.state.voiceError, "");
});

test("directory Enter opens its sole search result and respects IME text confirmation", async () => {
  const { app, element, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat";
  app.state.rooms = [{ id: "room-keyboard-directory", name: "Unique keyboard room", type: "channel" }];
  element("#messageInput").value = "A draft before searching"; app.saveDraft(); app.openRoomDirectory();
  const search = element("#roomDirectorySearch"); search.value = "Unique keyboard"; search.oninput();
  assert.equal(element("#roomDirectoryStatus").textContent, "1 room");
  let prevented = false;
  search.onkeydown({ key: "Enter", isComposing: true, preventDefault() { prevented = true; } });
  assert.equal(prevented, false); assert.equal(app.state.active, "global"); assert.equal(requests.length, 0);
  search.onkeydown({ key: "Enter", isComposing: false, preventDefault() { prevented = true; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prevented, true); assert.equal(app.state.active, "room-keyboard-directory"); assert.equal(app.state.view, "chat");
  assert.equal(element("#modalRoot").innerHTML, ""); assert.equal(app.drafts.global, "A draft before searching");
  assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "room-keyboard-directory"));
});

test("delivery IDs survive retries while preserving a newer composer draft", async () => {
  let attempts = 0;
  const { app, element, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname !== "/api/messages" || record.method !== "POST") return;
    if (++attempts === 1) throw new TypeError("Connection lost after send");
    return { message: { id: "accepted-replay", text: record.body.text, clientMessageId: record.body.clientMessageId, owned: true, registered: false } };
  } });
  app.state.connected = true; app.state.loading = false; app.chooseDrafts(null);
  await app.sendMessage("One intended message");
  const failed = app.state.messages.global.find(item => item.failed);
  assert.ok(failed.clientMessageId); assert.equal(failed.uncertain, true);
  element("#messageInput").value = "A newer draft"; app.saveDraft();
  await app.sendMessage(failed.text, failed.id);
  const writes = requests.filter(record => record.method === "POST" && record.url.pathname === "/api/messages");
  assert.equal(writes.length, 2); assert.equal(writes[0].body.clientMessageId, writes[1].body.clientMessageId);
  assert.equal(app.state.messages.global.length, 1); assert.equal(app.state.messages.global[0].id, "accepted-replay");
  assert.equal(element("#toast").classList.contains("show"), false);
  assert.equal(element("#messageInput").value, "A newer draft"); assert.equal(app.drafts.global, "A newer draft");
});

test("live delivery confirmation removes its optimistic row even when the HTTP response is lost", async () => {
  const pending = deferred(), started = deferred();
  const { app, element, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return pending.promise; }
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.view = "chat";
  const sending = app.sendMessage("The server already has this"); await started.promise;
  const write = requests.find(record => record.method === "POST" && record.url.pathname === "/api/messages");
  element("#messageInput").value = "Keep this next message"; app.saveDraft();
  app.receiveLiveEvent({ type: "message", channel: "global", message: { id: "live-confirmed", text: write.body.text, clientMessageId: write.body.clientMessageId, owned: true, registered: false } });
  assert.equal(app.state.messages.global.length, 1); assert.equal(app.state.messages.global[0].id, "live-confirmed");
  pending.reject(new TypeError("The HTTP response was interrupted")); await sending;
  assert.equal(app.state.messages.global.length, 1); assert.equal(app.state.messages.global[0].failed, undefined);
  assert.equal(element("#toast").textContent, ""); assert.equal(element("#messageInput").value, "Keep this next message");
});

test("a history refresh reconciles failed delivery without merging separate identical messages", async () => {
  const confirmed = [];
  const { app, element, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname !== "/api/messages") return;
    if (record.method === "GET") return { messages: confirmed };
    confirmed.push({ id: `stored-${confirmed.length}`, text: record.body.text, clientMessageId: record.body.clientMessageId, owned: true, registered: false });
    throw new TypeError("Response lost");
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  await app.sendMessage("Repeat these exact words"); assert.equal(app.state.messages.global[0].failed, true);
  await app.loadChannel("global"); assert.equal(app.state.messages.global.length, 1); assert.equal(app.state.messages.global[0].failed, undefined);
  assert.equal(element("#toast").classList.contains("show"), false);
  await app.sendMessage("Repeat these exact words"); await app.loadChannel("global");
  assert.equal(app.state.messages.global.length, 2);
  const ids = requests.filter(record => record.method === "POST" && record.url.pathname === "/api/messages").map(record => record.body.clientMessageId);
  assert.notEqual(ids[0], ids[1]); assert.equal(app.state.messages.global.some(item => item.pending || item.failed), false);
});

test("delivery correlation does not accept another author's message with a copied client ID", async () => {
  const pending = deferred(), started = deferred();
  const { app, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return pending.promise; }
  } });
  app.state.profile = { id: "account-a", name: "A" }; app.chooseDrafts(app.state.profile); app.state.connected = true; app.state.loading = false;
  const sending = app.sendMessage("My outgoing message"); await started.promise;
  const write = requests.find(record => record.method === "POST" && record.url.pathname === "/api/messages");
  app.receiveLiveEvent({ type: "message", channel: "global", message: { id: "another-author", text: write.body.text, clientMessageId: write.body.clientMessageId, owned: false, registered: true } });
  assert.equal(app.state.messages.global.some(item => item.pending), true);
  pending.resolve({ message: { id: "my-confirmation", text: write.body.text, clientMessageId: write.body.clientMessageId, owned: true, registered: true } }); await sending;
  assert.equal(app.state.messages.global.length, 2); assert.equal(app.state.messages.global.some(item => item.pending), false);
});

test("a late unauthorized send cannot change the new account's draft, messages or feedback", async () => {
  const pending = deferred(), started = deferred();
  const { app, element } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return pending.promise; }
  } });
  app.state.profile = { id: "old-account", name: "Old" }; app.chooseDrafts(app.state.profile); app.state.connected = true;
  const sending = app.sendMessage("An old-account request"); await started.promise;
  await app.refreshIdentity({ id: "new-account", name: "New" }, true);
  element("#messageInput").value = "New account's draft"; app.saveDraft();
  pending.resolve(mockHttp({ error: "Your sign-in has ended." }, { status: 401 })); await sending;
  assert.equal(app.state.profile.id, "new-account"); assert.equal(element("#messageInput").value, "New account's draft");
  assert.equal(app.drafts.global, "New account's draft"); assert.equal((app.state.messages.global || []).length, 0); assert.equal(element("#toast").textContent, "");
});

test("delivery IDs are sent only when the API advertises support", async () => {
  for (const supported of [false, true]) {
    const { app, requests } = fixture({ request(record) {
      if (record.url.pathname === "/api/bootstrap") return { messages: [], features: supported ? { messageDeliveryIds: true } : {} };
      if (record.url.pathname === "/api/messages" && record.method === "POST") return { message: { id: "accepted", text: record.body.text } };
    } });
    app.chooseDrafts(null); await app.bootstrap(); app.state.connected = true; await app.sendMessage("Compatible ordinary message");
    const write = requests.find(record => record.method === "POST" && record.url.pathname === "/api/messages");
    assert.equal(typeof write.body.clientMessageId, supported ? "string" : "undefined");
  }
});

test("late message-copy results cannot replace a newer account dialog or steal its focus", async () => {
  for (const rejected of [false, true]) {
    const pending = deferred();
    const { app, element } = fixture({ navigator: { clipboard: { writeText: () => pending.promise } } });
    app.state.messages.global = [{ id: "copy-race", text: "Copy this text" }];
    const copying = app.copyMessage("copy-race");
    app.authModal(); element("#authEmail").value = "keep-my-account-draft@example.invalid";
    if (rejected) pending.reject(new Error("Clipboard denied late")); else pending.resolve();
    await copying;
    assert.match(element("#modalRoot").innerHTML, /id="authForm"/); assert.doesNotMatch(element("#modalRoot").innerHTML, /id="copyMessageText"/);
    assert.equal(element("#authEmail").value, "keep-my-account-draft@example.invalid"); assert.equal(element("#copyMessageText").focused, undefined); assert.equal(element("#toast").textContent, "");
  }
});

test("closing an intervening dialog also cancels an earlier message-copy fallback", async () => {
  const pending = deferred(), { app, element } = fixture({ navigator: { clipboard: { writeText: () => pending.promise } } });
  app.state.messages.global = [{ id: "copy-before-dialog", text: "Earlier request" }];
  const copying = app.copyMessage("copy-before-dialog"); app.authModal(); element("#guestMode").onclick();
  assert.equal(element("#modalRoot").innerHTML, ""); pending.reject(new Error("Late clipboard denial")); await copying;
  assert.equal(element("#modalRoot").innerHTML, ""); assert.equal(element("#copyMessageText").focused, undefined);
});

test("polling reconciles delivery after both retained events and a pruned event cursor", async () => {
  for (const eventRetained of [false, true]) {
    let confirmed;
    const { app } = fixture({ deliverySupport: true, request(record) {
      if (record.url.pathname === "/api/messages" && record.method === "POST") {
        confirmed = { id: "poll-confirmed", text: record.body.text, clientMessageId: record.body.clientMessageId, owned: true, registered: false };
        throw new TypeError("Response interrupted");
      }
      if (record.url.pathname === "/api/updates") return { events: eventRetained ? [{ type: "message", channel: "global", message: confirmed }] : [], members: [], nextSeq: 900 };
      if (record.url.pathname === "/api/messages") return { messages: [confirmed] };
    } });
    app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
    await app.sendMessage("Recover through polling"); assert.equal(app.state.messages.global[0].failed, true);
    await app.pollUpdates();
    assert.equal(app.state.messages.global.length, 1); assert.equal(app.state.messages.global[0].id, "poll-confirmed");
    assert.equal(app.state.messages.global[0].failed, undefined); assert.equal(app.state.connected, true);
  }
});

test("equal-time live events and history snapshots retain the same deterministic order", async () => {
  const messages = ["opaque-z", "opaque-a"].map(id => ({ id, text: id, createdAt: "2026-01-01T00:00:00.000Z" }));
  const { app } = fixture({ request: record => record.url.pathname === "/api/messages" ? { messages } : undefined });
  app.state.loading = false;
  for (const message of messages) app.receiveLiveEvent({ type: "message", channel: "global", message });
  assert.deepEqual(Array.from(app.state.messages.global, item => item.id), ["opaque-a", "opaque-z"]);
  await app.loadChannel("global");
  assert.deepEqual(Array.from(app.state.messages.global, item => item.id), ["opaque-a", "opaque-z"]);
});

test("an expired current session shows a definite failed send and preserves newer text", async () => {
  const pending = deferred(), started = deferred();
  const { app, element } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return pending.promise; }
  } });
  app.state.profile = { id: "expired-account", name: "Expired sender" }; app.chooseDrafts(app.state.profile); app.state.connected = true;
  const sending = app.sendMessage("Keep the rejected text above"); await started.promise;
  element("#messageInput").value = "A newer account draft"; app.saveDraft();
  pending.resolve(mockHttp({ error: "Your sign-in has ended. Sign in again, or sign out to continue as a guest." }, { status: 401 })); await sending;
  assert.equal(app.state.messages.global[0].failed, true); assert.equal(app.state.messages.global[0].uncertain, false);
  assert.match(element("#messageList").innerHTML, /Not sent/); assert.match(element("#toast").textContent, /sign-in has ended/);
  assert.equal(element("#messageInput").value, "A newer account draft"); assert.equal(app.drafts.global, "A newer account draft");
  assert.equal(app.state.profile.id, "expired-account", "A failed old request must not silently switch identity");
  app.authModal();
  assert.match(element("#modalRoot").innerHTML, /id="logout"[^>]*>Sign out of the ended session</, "an ended live session is labelled clearly even while the old profile is shown");
});

test("delivery recovery clears only its own warning and preserves newer unrelated feedback", async () => {
  let confirmed;
  const { app, element } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname !== "/api/messages") return;
    if (record.method === "GET") return { messages: [confirmed] };
    confirmed = { id: "delivered-with-newer-notice", text: record.body.text, clientMessageId: record.body.clientMessageId, owned: true, registered: false };
    throw new TypeError("Lost confirmation");
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false;
  await app.sendMessage("A delivery awaiting history");
  app.restoreWorldHistory(); const notice = element("#toast").textContent;
  await app.loadChannel("global");
  assert.equal(app.state.messages.global.length, 1); assert.equal(element("#toast").textContent, notice);
  assert.equal(element("#toast").classList.contains("show"), true);
});

test("owned messages show edit and delete controls only when the API supports editing", async () => {
  let supported = false;
  const { app } = fixture({ request(record) {
    if (record.url.pathname === "/api/bootstrap") return { messages: [], rooms: [], parties: [], servers: [], features: supported ? { messageEdit: true } : undefined };
  } });
  await app.bootstrap(); assert.equal(app.state.editSupport, false);
  const mine = { id: "owned-one", user: "Me", text: "Mine", owned: true, createdAt: "2026-11-19T12:00:00Z" };
  assert.doesNotMatch(app.renderMessage(mine), /data-edit-message|data-delete-message/);
  supported = true; await app.bootstrap(); assert.equal(app.state.editSupport, true);
  const ownHtml = app.renderMessage(mine);
  assert.match(ownHtml, /data-edit-message="owned-one"/); assert.match(ownHtml, /data-delete-message="owned-one"/);
  for (const other of [{ ...mine, id: "theirs", owned: false }, { id: "legacy", user: "Me", text: "Mine", createdAt: "2026-11-19T12:00:00Z" }]) {
    assert.doesNotMatch(app.renderMessage(other), /data-edit-message|data-delete-message/);
  }
  const editedHtml = app.renderMessage({ ...mine, editedAt: "2026-11-19T12:05:00Z" });
  assert.match(editedHtml, /\(edited\)/);
});

test("live edit and delete events update or remove only the matching visible message", () => {
  const { app, element } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.editSupport = true;
  app.state.messages.global = [
    { id: "live-edit", user: "Me", text: "Before", createdAt: "2026-11-19T12:00:00Z", owned: true },
    { id: "live-keep", user: "Friend", text: "Keep me", createdAt: "2026-11-19T12:01:00Z", owned: false }
  ];
  app.renderMessages();
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "live-edit", text: "After <b>", editedAt: "2026-11-19T12:02:00Z" });
  assert.equal(app.state.messages.global[0].text, "After <b>"); assert.equal(app.state.messages.global[0].editedAt, "2026-11-19T12:02:00Z");
  const editedFeed = element("#messageList").innerHTML;
  assert.match(editedFeed, /After &lt;b&gt;/); assert.doesNotMatch(editedFeed, /After <b>/); assert.match(editedFeed, /\(edited\)/);
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "live-keep", text: "   " });
  assert.equal(app.state.messages.global[1].text, "Keep me", "an empty edit event is ignored");
  app.receiveLiveEvent({ type: "message-delete", channel: "global", messageId: "live-edit" });
  assert.deepEqual(app.state.messages.global.map(item => item.id), ["live-keep"]);
  assert.doesNotMatch(element("#messageList").innerHTML, /data-message-id="live-edit"/);
  assert.match(element("#messageList").innerHTML, /Keep me/);
  app.receiveLiveEvent({ type: "message-delete", channel: "music", messageId: "live-keep" });
  assert.equal(app.state.messages.global.length, 1, "events from other rooms do not touch this room");
});

test("the edit dialog validates text, saves through the API and updates the message", async () => {
  const target = { id: "owned-target", user: "Me", text: "Original text", owned: true, createdAt: "2026-11-19T12:00:00Z" };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages/edit") return { message: { ...target, text: record.body.text, editedAt: "2026-11-19T12:10:00Z" } };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.editSupport = true;
  app.state.messages.global = [target]; app.renderMessages();
  app.editMessage("owned-target");
  const form = element("#editMessageForm"), textarea = element("#editMessageText");
  assert.equal(textarea.value, "Original text"); assert.equal(element("#editMessageCount").textContent, "13/700");
  assert.equal(textarea.focused, true);
  textarea.value = "   "; await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.length, 0); assert.match(element("#editMessageError").textContent, /Write a message first/);
  textarea.value = "x".repeat(701); await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.length, 0); assert.match(element("#editMessageError").textContent, /700 characters/);
  textarea.value = "Original text"; await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.length, 0, "saving unchanged text closes the dialog without a request");
  assert.equal(element("#modalRoot").innerHTML, "");
  app.editMessage("owned-target");
  const again = element("#editMessageForm"); element("#editMessageText").value = "Edited text";
  await again.onsubmit({ preventDefault() {}, currentTarget: again });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body, { channel: "global", messageId: "owned-target", text: "Edited text", guestId: app.state.guest.id });
  assert.equal(app.state.messages.global[0].text, "Edited text"); assert.equal(app.state.messages.global[0].editedAt, "2026-11-19T12:10:00Z");
  assert.equal(element("#toast").textContent, "Message updated."); assert.equal(element("#modalRoot").innerHTML, "");
  assert.match(element("#messageList").innerHTML, /\(edited\)/);
});

test("deleting asks for confirmation, removes only the chosen owned message and reports failures", async () => {
  let fail = false;
  const owned = { id: "owned-delete", user: "Me", text: "Remove <me>", owned: true, createdAt: "2026-11-19T12:00:00Z" };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages/delete") return fail ? mockHttp({ error: "That message is no longer here." }, { status: 404 }) : { ok: true };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.editSupport = true; app.state.view = "chat";
  app.state.messages.global = [owned, { id: "keep-other", user: "Me", text: "Keep me", owned: false, createdAt: "2026-11-19T12:01:00Z" }, { id: "pending-delete", text: "Sending", pending: true }];
  app.renderMessages();
  app.deleteMessage("keep-other"); app.deleteMessage("pending-delete");
  assert.equal(requests.length, 0); assert.equal(element("#modalRoot").innerHTML, "");
  fail = true; app.deleteMessage("owned-delete");
  assert.match(element("#modalRoot").innerHTML, /Remove &lt;me&gt;/); assert.doesNotMatch(element("#modalRoot").innerHTML, /Remove <me>/);
  const failedForm = element("#deleteMessageForm"); await failedForm.onsubmit({ preventDefault() {}, currentTarget: failedForm });
  assert.equal(requests.length, 1); assert.equal(app.state.messages.global.length, 3);
  assert.match(element("#deleteMessageError").textContent, /no longer here/);
  assert.match(element("#modalRoot").innerHTML, /deleteMessageForm/, "the dialog stays open after a failure");
  fail = false; await failedForm.onsubmit({ preventDefault() {}, currentTarget: failedForm });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(record => record.body.messageId), ["owned-delete", "owned-delete"]);
  assert.equal(requests[1].body.channel, "global"); assert.equal(requests[1].body.guestId, app.state.guest.id);
  assert.deepEqual(app.state.messages.global.map(item => item.id), ["keep-other", "pending-delete"]);
  assert.equal(element("#toast").textContent, "Message deleted."); assert.equal(element("#modalRoot").innerHTML, "");
  assert.doesNotMatch(element("#messageList").innerHTML, /owned-delete/);
});

test("deleting a message clears any reply quote that points at it but keeps the typed text", async () => {
  const own = { id: "reply-target-own", user: "Me", text: "Mine to remove", owned: true, createdAt: "2026-11-19T12:00:00Z" };
  const other = { id: "reply-target-other", user: "Friend", text: "Someone else's line", createdAt: "2026-11-19T12:01:00Z" };
  const elsewhere = { id: "reply-target-music", user: "Friend", text: "A song note", createdAt: "2026-11-19T12:02:00Z" };
  let liveMessages = [own, other];
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages/delete") return { ok: true };
    if (record.url.pathname === "/api/messages") return { messages: liveMessages, features: {} };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.editSupport = true; app.state.view = "chat"; app.state.active = "global";
  app.state.messages.global = [own, other]; app.state.messages.music = [elsewhere]; app.state.members = []; app.renderMessages();
  element("#messageInput").value = "My answer stays";
  app.startReply("reply-target-other");
  assert.equal(app.replyDrafts.global.id, "reply-target-other");
  app.receiveLiveEvent({ type: "message-delete", channel: "global", messageId: "reply-target-other" });
  assert.equal(app.replyDrafts.global, undefined, "a deleted reply target is dropped");
  assert.equal(element("#messageInput").value, "My answer stays", "the typed text is kept");
  assert.match(element("#toast").textContent, /replying to was deleted/);
  assert.equal(element("#replyPreview").classList.contains("hidden"), true);
  app.state.active = "music"; app.startReply("reply-target-music"); app.receiveLiveEvent({ type: "message-delete", channel: "music", messageId: "reply-target-music" });
  assert.equal(app.replyDrafts.music, undefined, "the open room also drops a deleted target");
  app.state.active = "global"; app.startReply("reply-target-own");
  assert.equal(app.replyDrafts.global.id, "reply-target-own");
  app.deleteMessage("reply-target-own");
  const form = element("#deleteMessageForm"); await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.filter(record => record.url.pathname === "/api/messages/delete").length, 1);
  assert.equal(app.replyDrafts.global, undefined, "deleting your own quoted message clears the reply too");
  assert.equal(element("#toast").textContent, "Message deleted.");
});

test("editing a quoted message updates the saved reply preview text but keeps the reply target", async () => {
  const own = { id: "edit-reply-own", user: "Me", text: "First wording", owned: true, createdAt: "2026-11-19T12:00:00Z" };
  const other = { id: "edit-reply-other", user: "Friend", text: "Old wording", createdAt: "2026-11-19T12:01:00Z" };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages/edit") return { message: { ...own, text: record.body.text, editedAt: "2026-11-19T12:10:00Z" } };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.editSupport = true; app.state.view = "chat"; app.state.active = "global";
  app.state.messages.global = [own, other]; app.renderMessages();
  app.startReply("edit-reply-other");
  assert.equal(app.replyDrafts.global.id, "edit-reply-other"); assert.equal(app.replyDrafts.global.user, "Friend"); assert.equal(app.replyDrafts.global.text, "Old wording");
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "edit-reply-unrelated", text: "Another edit" });
  assert.equal(app.replyDrafts.global.text, "Old wording", "another edited message leaves the reply preview alone");
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "edit-reply-other", text: "New wording", editedAt: "2026-11-19T12:05:00Z" });
  assert.equal(app.replyDrafts.global.id, "edit-reply-other"); assert.equal(app.replyDrafts.global.user, "Friend"); assert.equal(app.replyDrafts.global.text, "New wording");
  assert.equal(element("#replyText").textContent, "New wording");
  assert.equal(app.state.messages.global[1].text, "New wording");
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "edit-reply-other", text: "   " });
  assert.equal(app.replyDrafts.global.text, "New wording", "an empty edit event leaves the preview alone");
  app.startReply("edit-reply-own");
  app.editMessage("edit-reply-own");
  const form = element("#editMessageForm"); element("#editMessageText").value = "Second wording";
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.equal(requests.filter(record => record.url.pathname === "/api/messages/edit").length, 1);
  assert.equal(app.replyDrafts.global.id, "edit-reply-own", "your own edit refreshes the quote you have open");
  assert.equal(app.replyDrafts.global.user, "Me"); assert.equal(app.replyDrafts.global.text, "Second wording");
  assert.equal(element("#replyText").textContent, "Second wording");
  assert.equal(element("#toast").textContent, "Message updated.");
});

test("edit and delete controls cannot act on hidden, pending, failed, missing or unsupported messages", async () => {
  const { app, element, requests } = fixture(); app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.editSupport = true;
  app.state.messages.global = [
    { id: "hidden-owned", text: "Earlier owned text", owned: true, createdAt: "2026-10-27T12:00:00Z" },
    { id: "pending-owned", text: "Sending", owned: true, pending: true },
    { id: "failed-owned", text: "Unsent", owned: true, failed: true }
  ];
  app.hideWorldHistory();
  for (const id of ["hidden-owned", "pending-owned", "failed-owned", "missing-owned"]) { app.editMessage(id); app.deleteMessage(id); }
  assert.equal(requests.length, 0); assert.equal(element("#modalRoot").innerHTML, "");
  app.state.editSupport = false; app.state.messages.music = [{ id: "supported-owned", text: "Mine", owned: true }];
  app.state.active = "music"; app.editMessage("supported-owned"); app.deleteMessage("supported-owned");
  assert.equal(requests.length, 0); assert.equal(element("#modalRoot").innerHTML, "");
});

test("mentions of your display name are highlighted and escaped, without matching partial names or links", () => {
  const { app } = fixture(); app.state.profile = { id: "maya", name: "Maya" };
  const html = app.renderMessage({ id: "mention-one", user: "Friend", text: "Hi @Maya, see https://example.com/@Maya and @Mayan or me@Maya.test", createdAt: "2026-11-20T12:00:00Z" });
  assert.match(html, /class="message is-mention"/);
  assert.match(html, /Mentions you/);
  assert.equal(html.match(/<mark class="mention">@Maya<\/mark>/g)?.length, 1);
  assert.match(html, /<a class="message-link" href="https:\/\/example\.com\/@Maya"/);
  assert.match(html, /@Mayan or me@Maya\.test/, "partial names and email addresses are not mentions");
  const plain = app.renderMessage({ id: "mention-two", user: "Friend", text: "No mention here", createdAt: "2026-11-20T12:00:00Z" });
  assert.doesNotMatch(plain, /is-mention|mention-flag|<mark/);
  assert.doesNotMatch(app.renderMessage({ id: "mention-own", user: "Maya", text: "Note to @Maya", owned: true, createdAt: "2026-11-20T12:00:00Z" }), /is-mention|mention-flag|<mark/, "your own message never announces a mention of yourself");
  assert.equal(app.formatMessageText("Hi @Maya", "Maya"), "Hi <mark class=\"mention\">@Maya</mark>");
  assert.equal(app.formatMessageText("@Maya<b>", "<i>"), "@Maya&lt;b&gt;", "a mention name never adds markup");
  app.state.guest.name = "Guest 123"; app.state.profile = null;
  assert.match(app.renderMessage({ id: "mention-spaced", user: "Friend", text: "Welcome @guest 123!", createdAt: "2026-11-20T12:00:01Z" }), /<mark class="mention">@guest 123<\/mark>/);
});

test("unread mentions get a room badge that clears when the room is read", async () => {
  const { app, element } = fixture(); app.chooseDrafts(null);
  app.state.profile = { id: "maya", name: "Maya" }; app.state.loading = false; app.state.view = "chat"; app.state.active = "global";
  app.addMessage("music", { id: "mention-a", user: "Friend", text: "Your turn, @Maya", createdAt: "2026-11-20T12:00:00Z" });
  app.addMessage("music", { id: "mention-b", user: "Friend", text: "Another song", createdAt: "2026-11-20T12:00:01Z" });
  app.addMessage("music", { id: "mention-c", user: "Friend", text: "Not @Mayan either", createdAt: "2026-11-20T12:00:02Z" });
  app.addMessage("music", { id: "mention-own", userId: "maya", user: "Maya", text: "Note to @Maya", createdAt: "2026-11-20T12:00:03Z" });
  assert.equal(app.state.unread.music, 3); assert.equal(app.state.mentions.music, 1, "own messages and partial names do not count as mentions");
  assert.match(element("#spaceList").innerHTML, /class="mention-badge"[^>]*>@1</);
  app.addMessage("music", { id: "mention-a", user: "Friend", text: "Your turn, @Maya", createdAt: "2026-11-20T12:00:00Z" }, true);
  assert.equal(app.state.mentions.music, 1, "a repeated live event must not count twice");
  await app.selectChannel("music");
  assert.equal(app.state.unread.music || 0, 0); assert.equal(app.state.mentions.music || 0, 0);
  assert.doesNotMatch(element("#spaceList").innerHTML, /mention-badge/);
});

test("the room directory can filter rooms with unread mentions", () => {
  const { app, element } = fixture(); app.chooseDrafts(null);
  app.state.profile = { id: "maya", name: "Maya" }; app.state.loading = false; app.state.view = "chat";
  app.addMessage("music", { id: "music-mention", user: "Friend", text: "Your turn, @Maya", createdAt: "2026-11-20T12:00:00Z" });
  app.addMessage("travel", { id: "travel-plain", user: "Friend", text: "A plain postcard", createdAt: "2026-11-20T12:00:01Z" });
  app.openRoomDirectory();
  const results = element("#roomDirectoryResults");
  const filter = value => element("#roomDirectoryFilters").onclick({ target: { closest: selector => selector === "[data-directory-filter]" ? { dataset: { directoryFilter: value } } : null } });
  filter("mentions");
  assert.match(results.innerHTML, /data-directory-room="music"/);
  assert.match(results.innerHTML, /class="mention-badge"[^>]*>@1</);
  assert.doesNotMatch(results.innerHTML, /data-directory-room="travel"/);
  app.state.mentions = {}; filter("all"); filter("mentions");
  assert.match(results.innerHTML, /No unread mentions/);
  assert.doesNotMatch(results.innerHTML, /data-directory-room=/);
});

test("polling history resync applies missed edits and drops missed deletions while keeping unsent retries", async () => {
  let messages = [
    { id: "sync-edit", user: "Friend", text: "First draft", createdAt: "2026-11-19T12:00:00Z" },
    { id: "sync-delete", user: "Friend", text: "Gone later", createdAt: "2026-11-19T12:01:00Z" }
  ];
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "GET") return { messages };
  } });
  app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.active = "global";
  app.state.messages.global = [...messages.map(item => ({ ...item })), { id: "pending-keep", pending: true, text: "Sending", createdAt: "2026-11-19T12:02:00Z" }];
  app.renderMessages();
  messages = [{ id: "sync-edit", user: "Friend", text: "Edited quietly", editedAt: "2026-11-19T12:05:00Z", createdAt: "2026-11-19T12:00:00Z" }];
  await app.pollUpdates();
  assert.deepEqual(Array.from(app.state.messages.global, item => item.id), ["sync-edit", "pending-keep"]);
  assert.equal(app.state.messages.global[0].text, "Edited quietly");
  assert.match(element("#messageList").innerHTML, /Edited quietly/);
  assert.match(element("#messageList").innerHTML, /\(edited\)/);
  assert.doesNotMatch(element("#messageList").innerHTML, /sync-delete/);
});

test("typing @ offers matching online members and the arrow keys pick one without sending", () => {
  const { app, element, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  app.state.members = [
    { id: `guest-${app.state.guest.id}`, name: app.state.guest.name, emoji: "✦" },
    { id: "guest-a", name: "Maya Lin", emoji: "🌻" },
    { id: "guest-b", name: "Mayan", emoji: "🌙" },
    { id: "guest-c", name: "Theo", emoji: "🦊" }
  ];
  const input = element("#messageInput"), menu = element("#mentionMenu");
  const type = value => { input.value = value; input.setSelectionRange(value.length, value.length); input.oninput({ currentTarget: input }); };
  const key = name => input.onkeydown({ key: name, shiftKey: false, isComposing: false, keyCode: name === "Enter" ? 13 : 0, preventDefault() {}, stopPropagation() {} });
  type("Hi @ma");
  assert.equal(menu.classList.contains("hidden"), false);
  assert.match(menu.innerHTML, /@Maya Lin/); assert.match(menu.innerHTML, /@Mayan/);
  assert.doesNotMatch(menu.innerHTML, /@Theo|@Guest/, "only matching names other than your own appear");
  key("ArrowDown");
  assert.match(menu.innerHTML, /data-mention-choice="1"[^>]*aria-selected="true"/);
  key("Enter");
  assert.equal(input.value, "Hi @Mayan "); assert.equal(input.selectionStart, 10);
  assert.equal(menu.classList.contains("hidden"), true); assert.equal(menu.innerHTML, "");
  assert.equal(requests.some(record => record.method === "POST"), false, "Enter picks the mention instead of sending");
  assert.equal(app.drafts.global, "Hi @Mayan ", "the picked mention is saved as a draft");
});

test("mention suggestions close on Escape or outside the @ token and insert only through the menu", () => {
  const { app, element, listeners, requests } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  app.state.members = [{ id: "guest-a", name: "Maya Lin", emoji: "🌻" }, { id: "guest-b", name: "Theo", emoji: "🦊" }];
  const input = element("#messageInput"), menu = element("#mentionMenu");
  const type = value => { input.value = value; input.setSelectionRange(value.length, value.length); input.oninput({ currentTarget: input }); };
  type("Hey @");
  assert.equal(menu.classList.contains("hidden"), false);
  assert.match(menu.innerHTML, /@Maya Lin/); assert.match(menu.innerHTML, /@Theo/);
  type("mail me at name@th");
  assert.equal(menu.classList.contains("hidden"), true, "an @ inside a word is not a mention");
  type("@zzz nobody");
  assert.equal(menu.classList.contains("hidden"), true, "no matching member closes the list");
  type("Hello @the");
  assert.match(menu.innerHTML, /@Theo/); assert.doesNotMatch(menu.innerHTML, /@Maya/);
  let stopped = false, prevented = false;
  input.onkeydown({ key: "Escape", preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(prevented, true); assert.equal(stopped, true);
  assert.equal(menu.classList.contains("hidden"), true); assert.equal(input.value, "Hello @the", "Escape keeps the typed text");
  type("Hello @the");
  listeners.get("click")({ target: { closest: selector => selector === "[data-mention-choice]" ? { dataset: { mentionChoice: "0" } } : null } });
  assert.equal(input.value, "Hello @Theo ");
  assert.equal(element("#sendButton").disabled, false);
  assert.equal(requests.length, 0);
  input.value = "x".repeat(696) + " @T"; input.setSelectionRange(input.value.length, input.value.length); input.oninput({ currentTarget: input });
  assert.equal(menu.classList.contains("hidden"), false);
  listeners.get("click")({ target: { closest: selector => selector === "[data-mention-choice]" ? { dataset: { mentionChoice: "0" } } : null } });
  assert.equal(input.value, "x".repeat(696) + " @T", "a mention that would pass 700 characters is refused");
  assert.match(element("#toast").textContent, /700 characters/);
});

test("a reconnected live stream refreshes the open room and presence without reloading on first connect", async () => {
  const streams = [];
  class FakeEventSource { constructor(url) { this.url = url; streams.push(this); } close() {} addEventListener() {} }
  const { app, requests } = fixture({ eventSource: FakeEventSource, localHost: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "GET") return { messages: [{ id: "stream-caught-up", user: "Friend", text: "While the stream was down", createdAt: "2026-11-20T12:00:00Z" }] };
  } });
  app.state.loading = false;
  app.connectLive();
  const stream = streams.at(-1);
  assert.ok(stream && stream.url.includes("/api/events"));
  stream.onopen();
  for (let tick = 0; tick < 5; tick++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0, "the first connection does not reload anything");
  stream.onerror();
  assert.equal(app.state.connected, false);
  stream.onopen();
  for (let tick = 0; tick < 5; tick++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "global"));
  assert.ok(requests.some(record => record.url.pathname === "/api/presence" && record.method === "POST"));
  assert.equal(app.state.connected, true);
  assert.equal(app.state.messages.global[0].id, "stream-caught-up");
});

test("localhost live streams do not also poll for updates when the tab becomes visible", async () => {
  class FakeEventSource { constructor(url) { this.url = url; } close() {} addEventListener() {} }
  const { app, requests } = fixture({ eventSource: FakeEventSource, localHost: true });
  app.state.connected = true;
  await app.pollUpdates();
  assert.equal(requests.length, 0, "an SSE page must not fetch /api/updates or replay the event ring");
  assert.equal(app.state.connected, true);
});

test("voice audio decodes packets from peer IDs of any byte length", () => {
  const { app } = fixture();
  const packet = (from, samples, rate = 24000) => {
    const id = new TextEncoder().encode(from), buffer = new ArrayBuffer(2 + id.length + 4 + samples.length * 2), view = new DataView(buffer);
    view.setUint16(0, id.length, false); new Uint8Array(buffer, 2, id.length).set(id); view.setUint32(2 + id.length, rate, true);
    samples.forEach((value, index) => view.setInt16(6 + id.length + index * 2, value, true));
    return buffer;
  };
  for (const [from, samples] of [["abc", [100, -200, 300]], ["peer-abc", [-1, 1]], ["peer-even-id", [1234]]]) {
    const decoded = app.decodeVoicePacket(packet(from, samples));
    assert.equal(decoded.from, from);
    assert.equal(decoded.rate, 24000);
    assert.deepEqual([...decoded.samples], samples, `samples from ${from} must decode at any ID length`);
  }
  assert.equal(app.decodeVoicePacket(packet("abc", [])), null, "an empty audio payload is ignored");
  assert.equal(app.decodeVoicePacket(packet("abc", [1], 0)), null, "a missing sample rate is ignored");
  assert.equal(app.decodeVoicePacket(new ArrayBuffer(4)), null, "a short packet is ignored");
});

test("Jump to latest counts new messages while you read older history", async () => {
  const { app, element, flushFrames } = fixture();
  app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.connected = true;
  app.state.profile = { id: "me", name: "Me" };
  app.state.messages.global = [{ id: "earlier", user: "Friend", text: "Earlier text", createdAt: "2026-11-20T12:00:00Z" }];
  const feed = element("#messages"), button = element("#jumpLatest");
  feed.scrollHeight = 6000; feed.clientHeight = 600;
  app.renderMessages(); flushFrames();
  feed.dispatchEvent({ type: "wheel", deltaY: -200 }); feed.scrollTop = 300; feed.dispatchEvent({ type: "scroll" });
  assert.equal(button.classList.contains("hidden"), false);
  assert.equal(button.textContent, "Jump to latest ↓");
  app.addMessage("global", { id: "new-one", user: "Friend", text: "One new line", createdAt: "2026-11-20T12:01:00Z" });
  assert.equal(button.textContent, "1 new message ↓");
  app.addMessage("global", { id: "new-two", user: "Friend", text: "Two new lines", createdAt: "2026-11-20T12:02:00Z" });
  assert.equal(button.textContent, "2 new messages ↓");
  app.addMessage("global", { id: "new-two", user: "Friend", text: "Two new lines", createdAt: "2026-11-20T12:02:00Z" });
  assert.equal(button.textContent, "2 new messages ↓", "a repeated event is not counted twice");
  app.addMessage("music", { id: "other-room", user: "Friend", text: "Elsewhere", createdAt: "2026-11-20T12:03:00Z" });
  assert.equal(button.textContent, "2 new messages ↓", "messages in other rooms do not count");
  app.addMessage("global", { id: "own-line", userId: "me", user: "Me", text: "Own message", createdAt: "2026-11-20T12:04:00Z" });
  assert.equal(button.textContent, "2 new messages ↓", "your own message does not count");
  button.onclick(); flushFrames();
  assert.equal(button.classList.contains("hidden"), true);
  assert.equal(button.textContent, "Jump to latest ↓");
  assert.equal(app.messageFollow.unseen, 0);
  feed.scrollTop = 300; feed.dispatchEvent({ type: "scroll" });
  app.addMessage("global", { id: "new-three", user: "Friend", text: "Three", createdAt: "2026-11-20T12:05:00Z" });
  assert.equal(button.textContent, "1 new message ↓");
  await app.selectChannel("music"); flushFrames();
  assert.equal(app.messageFollow.unseen, 0, "opening another room clears the old count");
  assert.equal(button.textContent, "Jump to latest ↓");
});

test("the mention list reports its active option, closes on outside clicks and follows presence", () => {
  const { app, element, listeners } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  app.state.members = [{ id: "guest-a", name: "Maya Lin", emoji: "🌻" }, { id: "guest-b", name: "Mayan", emoji: "🌙" }];
  const input = element("#messageInput"), menu = element("#mentionMenu");
  const type = value => { input.value = value; input.setSelectionRange(value.length, value.length); input.oninput({ currentTarget: input }); };
  const click = target => listeners.get("click")({ target });
  const arrowDown = () => input.onkeydown({ key: "ArrowDown", shiftKey: false, isComposing: false, keyCode: 0, preventDefault() {}, stopPropagation() {} });
  type("Hi @ma");
  assert.equal(menu.classList.contains("hidden"), false);
  assert.equal(input.getAttribute("aria-expanded"), undefined, "textareas expose the active suggestion through aria-activedescendant");
  assert.equal(input.getAttribute("aria-controls"), "mentionMenu");
  assert.equal(input.getAttribute("aria-activedescendant"), "mentionOption0");
  arrowDown();
  assert.equal(input.getAttribute("aria-activedescendant"), "mentionOption1");
  click({ closest: selector => selector.includes("#messageInput") ? {} : null });
  assert.equal(menu.classList.contains("hidden"), false, "clicking the composer keeps the list open");
  click({ closest: () => null });
  assert.equal(menu.classList.contains("hidden"), true, "clicking elsewhere closes the list");
  assert.equal(input.getAttribute("aria-controls"), undefined);
  assert.equal(input.getAttribute("aria-activedescendant"), undefined);
  type("Hi @ma");
  arrowDown();
  assert.equal(input.getAttribute("aria-activedescendant"), "mentionOption1");
  app.receiveLiveEvent({ type: "presence", members: [{ id: "guest-b", name: "Mayan", emoji: "🌙" }, { id: "guest-c", name: "Theo", emoji: "🦊" }], registeredCount: 1430 });
  assert.equal(menu.classList.contains("hidden"), false);
  assert.equal(input.getAttribute("aria-activedescendant"), "mentionOption0", "a member leaving moves the highlight to a valid option");
  assert.match(menu.innerHTML, /@Mayan/);
  app.receiveLiveEvent({ type: "presence", members: [{ id: "guest-c", name: "Theo", emoji: "🦊" }], registeredCount: 1430 });
  assert.equal(menu.classList.contains("hidden"), true, "a list with no matches closes");
});

test("the room directory marks every unread room and mention as read", () => {
  const { app, element } = fixture(); app.chooseDrafts(null);
  app.state.profile = { id: "maya", name: "Maya" }; app.state.loading = false; app.state.view = "chat";
  app.addMessage("music", { id: "read-all-music", user: "Friend", text: "Your turn, @Maya", createdAt: "2026-11-20T12:00:00Z" });
  app.addMessage("travel", { id: "read-all-travel", user: "Friend", text: "A postcard", createdAt: "2026-11-20T12:00:01Z" });
  app.openRoomDirectory();
  const readAll = element("#directoryReadAll"), results = element("#roomDirectoryResults");
  const filter = value => element("#roomDirectoryFilters").onclick({ target: { closest: selector => selector === "[data-directory-filter]" ? { dataset: { directoryFilter: value } } : null } });
  assert.equal(readAll.disabled, false);
  assert.match(results.innerHTML, /mention-badge/); assert.match(results.innerHTML, /unread-badge/);
  filter("mentions");
  assert.match(results.innerHTML, /data-directory-room="music"/);
  readAll.onclick();
  assert.deepEqual(Object.keys(app.state.unread), []); assert.deepEqual(Object.keys(app.state.mentions), []);
  assert.equal(readAll.disabled, true);
  assert.doesNotMatch(results.innerHTML, /data-directory-room=/, "the Mentions filter is empty after clearing");
  assert.equal(element("#roomsButton").getAttribute("aria-label"), "Rooms");
  assert.doesNotMatch(element("#spaceList").innerHTML, /unread-badge|mention-badge/);
  assert.match(element("#spaceList").innerHTML, /data-channel="music"/);
  filter("all");
  app.state.unread = { music: 3 }; readAll.onclick();
  assert.deepEqual(Object.keys(app.state.unread), []);
  readAll.onclick();
  assert.deepEqual(Object.keys(app.state.unread), [], "clicking again with nothing unread changes nothing");
});

test("the search shortcut keeps an open dialog intact", () => {
  const { app, element, listeners } = fixture();
  app.chooseDrafts(null); app.bind();
  let prevented = 0;
  const press = () => listeners.get("keydown")({ key: "k", ctrlKey: true, preventDefault() { prevented++; } });
  app.authModal("login");
  assert.match(element("#modalRoot").innerHTML, /authForm/);
  press();
  assert.equal(prevented, 1, "the browser shortcut stays suppressed");
  assert.match(element("#modalRoot").innerHTML, /authForm/, "an open dialog is not replaced by search");
  assert.doesNotMatch(element("#modalRoot").innerHTML, /searchInput/);
  app.closeModal();
  press();
  assert.equal(prevented, 2);
  assert.match(element("#modalRoot").innerHTML, /searchInput/, "with no dialog open, the shortcut opens search");
  element("#searchInput").value = "kept query";
  press();
  assert.match(element("#modalRoot").innerHTML, /searchInput/, "pressing the shortcut again keeps the open search");
  assert.equal(element("#searchInput").value, "kept query", "the open search prompt is not reset");
});

test("a late history snapshot cannot undo an edit already applied live", () => {
  const { app } = fixture();
  app.chooseDrafts(null); app.state.loading = false; app.state.active = "global"; app.state.view = "chat";
  const original = { id: "edit-race", user: "Friend", text: "Old wording", createdAt: "2026-12-20T10:00:00Z" };
  app.addMessage("global", original);
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "edit-race", text: "New wording", editedAt: "2026-12-20T10:01:00Z" });
  app.addMessage("global", original);
  const item = app.state.messages.global.find(message => message.id === "edit-race");
  assert.equal(item.text, "New wording", "the stale snapshot keeps the newer wording");
  assert.equal(item.editedAt, "2026-12-20T10:01:00Z");
  app.receiveLiveEvent({ type: "message-edit", channel: "global", messageId: "edit-race", text: "Newest wording", editedAt: "2026-12-20T10:02:00Z" });
  app.addMessage("global", original);
  assert.equal(app.state.messages.global.find(message => message.id === "edit-race").text, "Newest wording", "a newer edit still wins over an older one");
  app.addMessage("global", { ...original, text: "Edited elsewhere", editedAt: "2026-12-20T10:03:00Z" });
  assert.equal(app.state.messages.global.find(message => message.id === "edit-race").text, "Edited elsewhere", "an incoming newer edit is applied");
});

test("unread and mention badges survive a reload per identity", async () => {
  const storage = new Map();
  const first = fixture({ storage });
  const account = { id: "maya", name: "Maya", emoji: "🌙" };
  first.app.state.profile = account; first.app.chooseDrafts(account);
  first.app.state.loading = false; first.app.state.view = "chat"; first.app.state.active = "global";
  first.app.addMessage("music", { id: "persist-music", user: "Friend", text: "Your turn, @Maya", createdAt: "2026-12-20T10:00:00Z" });
  assert.equal(first.app.state.unread.music, 1); assert.equal(first.app.state.mentions.music, 1);
  const stored = JSON.parse(storage.get("orbit.chat.v3"));
  assert.equal(stored.unreadByIdentity["user-maya"].unread.music, 1);
  assert.equal(stored.unreadByIdentity["user-maya"].mentions.music, 1);
  const reload = fixture({ storage });
  assert.equal(reload.app.state.unread.music, 1, "saved badges load with the page");
  assert.equal(reload.app.state.mentions.music, 1);
  reload.app.chooseDrafts(account);
  reload.app.state.loading = false; reload.app.renderRoomList();
  assert.match(reload.element("#spaceList").innerHTML, /unread-badge/);
  assert.match(reload.element("#spaceList").innerHTML, /mention-badge/);
  assert.equal(String(reload.element("#phoneRoomBadge").textContent), "1");
  reload.app.chooseDrafts(null);
  assert.equal(reload.app.state.unread.music, undefined, "a guest does not inherit the account's badges");
  reload.app.chooseDrafts(account);
  assert.equal(reload.app.state.unread.music, 1, "switching back restores the account's badges");
  await reload.app.selectChannel("music");
  assert.equal(reload.app.state.unread.music || 0, 0, "opening the room clears its badge");
  assert.equal(JSON.parse(storage.get("orbit.chat.v3")).unreadByIdentity["user-maya"].unread.music || 0, 0, "the cleared badge is saved");
  const again = fixture({ storage });
  again.app.chooseDrafts(account);
  assert.equal(again.app.state.unread.music || 0, 0, "a cleared badge stays cleared after another reload");
});

test("sidebar focus stays on the same room when live unread badges re-render the list", () => {
  const { app, element } = fixture();
  app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.active = "global";
  app.renderRoomList();
  const music = element("#spaceList").querySelectorAll("button").find(button => button.dataset.channel === "music");
  music.focus();
  app.addMessage("music", { id: "focus-music", user: "Friend", text: "A new message", createdAt: "2026-12-20T10:00:00Z" });
  const replacement = element("#spaceList").querySelectorAll("button").find(button => button.dataset.channel === "music");
  assert.notEqual(replacement, music, "the row was rebuilt with its new badge");
  assert.equal(replacement.focused, true, "focus returns to the matching room button");
  assert.equal(replacement.focusOptions?.preventScroll, true);
  assert.match(element("#spaceList").innerHTML, /data-channel="global" aria-current="true"/, "the open room is marked for assistive tech");
});

test("a voice join conflict refreshes the peer ID and retries once", async () => {
  let joins = 0;
  const { app, requests } = fixture({ request(record) {
    if (record.url.pathname !== "/api/voice/join") return undefined;
    joins++;
    return joins === 1 ? mockHttp({ error: "That voice connection is already in use." }, { status: 409 }) : mockHttp({ participants: [] });
  } });
  const details = { room: "global", peerId: "taken-peer-slot", guestId: app.state.guest.id };
  const result = await app.requestVoiceJoin(details);
  assert.deepEqual(result.participants, []);
  assert.equal(joins, 2, "one conflict retries once with a fresh ID");
  assert.notEqual(details.peerId, "taken-peer-slot");
  assert.equal(app.state.peerId, details.peerId, "the live call uses the replacement peer ID");
  const bodies = requests.filter(record => record.url.pathname === "/api/voice/join").map(record => record.body.peerId);
  assert.deepEqual(bodies, ["taken-peer-slot", details.peerId]);
});

test("server you flags drive membership markers, mention exclusions, reactions and typing", () => {
  const { app, element } = fixture(); app.bind(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true; app.state.view = "chat"; app.state.active = "global";
  app.state.profile = { id: "maya", name: "Maya", emoji: "🌙" };
  const members = [{ id: "opaque-self", name: "Maya", emoji: "🌙", you: true }, { id: "opaque-friend", name: "Mayan", emoji: "🦊", you: false }];
  app.receiveLiveEvent({ type: "presence", members, registeredCount: 1500 });
  assert.match(element("#memberList").innerHTML, /Maya <small>\(you\)<\/small>/);
  assert.doesNotMatch(element("#memberList").innerHTML, /Mayan <small>\(you\)<\/small>/);
  const input = element("#messageInput"), menu = element("#mentionMenu");
  input.value = "Hi @ma"; input.setSelectionRange(input.value.length, input.value.length); input.oninput({ currentTarget: input });
  assert.equal(menu.classList.contains("hidden"), false);
  assert.match(menu.innerHTML, /@Mayan/);
  assert.doesNotMatch(menu.innerHTML, /@Maya</, "an entry marked you is never offered as a mention");
  const item = { id: "server-reaction", text: "Hello", reactions: { "💜": [{ id: "opaque-friend", name: "Mayan", you: false }, { id: "opaque-self", name: "Maya", you: true }] } };
  const html = app.renderMessage(item);
  assert.match(html, /class="reaction is-mine"/); assert.match(html, /aria-pressed="true"/); assert.match(html, /title="Mayan, You"/);
  app.receiveLiveEvent({ type: "typing", channel: "global", id: "opaque-self", you: true, name: "Maya" });
  assert.equal(element("#typingIndicator").textContent, "", "your own echoed typing event is ignored");
  app.receiveLiveEvent({ type: "typing", channel: "global", id: "opaque-friend", you: false, name: "Mayan" });
  assert.match(element("#typingIndicator").textContent, /Mayan is typing/);
  app.receiveLiveEvent({ type: "typing-stop", channel: "global", id: "opaque-friend", you: false });
  assert.equal(element("#typingIndicator").textContent, ""); assert.equal(app.typingPeers.size, 0);
  const optimistic = app.renderMessage({ id: "pending-optimistic", user: "Maya", text: "Hello @Maya", optimistic: true, pending: true });
  assert.doesNotMatch(optimistic, /Mentions you|is-mention|class="mention"/, "your own pending message does not highlight your own name");
});

test("member search shows a no-match state while the People page keeps everyone online", () => {
  const { app, element } = fixture(); app.chooseDrafts(null); app.state.loading = false; app.state.connected = true;
  const members = [
    { id: "opaque-maya", name: "Maya", emoji: "🌙", registered: true, you: true },
    { id: "opaque-mayan", name: "Mayan", emoji: "🦊", registered: false, you: false }
  ];
  element("#memberSearch").value = "zzz";
  app.receiveLiveEvent({ type: "presence", members, registeredCount: 1502 });
  assert.match(element("#memberList").innerHTML, /No one online matches/);
  assert.doesNotMatch(element("#memberList").innerHTML, /You're here first/, "a search miss is not an empty room");
  assert.equal(element("#activeMemberCount").textContent, 0); assert.equal(element("#onlineCount").textContent, 2);
  assert.match(element("#peopleList").innerHTML, /Maya/); assert.match(element("#peopleList").innerHTML, /Mayan/, "the People page ignores the member search box");
  element("#memberSearch").value = "";
  app.receiveLiveEvent({ type: "presence", members: [], registeredCount: 1502 });
  assert.match(element("#memberList").innerHTML, /You're here first/);
  assert.match(element("#peopleList").innerHTML, /No one is online right now/);
});

test("a message confirmed while the poll snapshot is in flight survives the older snapshot", async () => {
  const snapshot = deferred(), started = deferred();
  let confirmed;
  const { app } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/updates") return { events: [], members: [], nextSeq: 5 };
    if (record.url.pathname === "/api/messages" && record.method === "POST") { confirmed = { id: "sent-during-sync", text: record.body.text, clientMessageId: record.body.clientMessageId, owned: true, registered: false, createdAt: "2026-12-20T11:00:00Z", reactions: {} }; return { message: confirmed }; }
    if (record.url.pathname === "/api/messages" && record.method === "GET") { started.resolve(); return snapshot.promise; }
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.view = "chat"; app.state.active = "global";
  const older = { id: "older-existing", text: "Earlier", createdAt: "2026-12-20T10:00:00Z", reactions: {} };
  app.addMessage("global", older, false);
  const polling = app.pollUpdates(); await started.promise;
  await app.sendMessage("Fresh message");
  assert.ok(app.state.messages.global.some(item => item.id === confirmed.id));
  snapshot.resolve({ messages: [older] }); await polling;
  assert.ok(app.state.messages.global.some(item => item.id === confirmed.id), "the newer confirmed message is not removed by the older snapshot");
  assert.ok(app.state.messages.global.some(item => item.id === older.id));
});

test("signing in clears a saved unread badge for the room already open and keeps other rooms", async () => {
  const storage = new Map(), account = { id: "maya", name: "Maya", emoji: "🌙" };
  const seed = fixture({ storage });
  seed.app.state.profile = account; seed.app.chooseDrafts(account); seed.app.state.loading = false; seed.app.state.view = "chat"; seed.app.state.active = "music";
  seed.app.addMessage("global", { id: "unread-world", user: "Friend", text: "Hello @Maya", createdAt: "2026-12-20T10:00:00Z" });
  seed.app.addMessage("travel", { id: "unread-travel", user: "Friend", text: "Postcard", createdAt: "2026-12-20T10:00:01Z" });
  assert.equal(seed.app.state.unread.global, 1); assert.equal(seed.app.state.mentions.global, 1); assert.equal(seed.app.state.unread.travel, 1);
  const opened = fixture({ storage });
  await opened.app.refreshIdentity(account, true);
  assert.equal(opened.app.state.view, "chat"); assert.equal(opened.app.state.active, "global");
  assert.equal(opened.app.state.unread.global || 0, 0, "the open room has no unread badge after sign-in");
  assert.equal(opened.app.state.mentions.global || 0, 0);
  assert.equal(opened.app.state.unread.travel, 1, "other rooms keep their unread badge");
  const stored = JSON.parse(storage.get("orbit.chat.v3")).unreadByIdentity["user-maya"];
  assert.equal(stored.unread.global || 0, 0); assert.equal(stored.unread.travel, 1);
});

test("an ended cookie session can be cleared from the sign-in dialog", async () => {
  const pending = deferred(), started = deferred();
  const { app, element, requests } = fixture({ deliverySupport: true, request(record) {
    if (record.url.pathname === "/api/messages" && record.method === "POST") { started.resolve(); return pending.promise; }
    if (record.url.pathname === "/api/logout") return {};
    if (record.url.pathname === "/api/me") return { user: null };
  } });
  app.chooseDrafts(null); app.state.connected = true; app.state.view = "chat";
  const sending = app.sendMessage("Old session text"); await started.promise;
  pending.resolve(mockHttp({ error: "Your sign-in has ended. Sign in again, or sign out to continue as a guest." }, { status: 401 }));
  await sending;
  assert.equal(app.state.sessionExpired, true); assert.equal(app.state.profile, null);
  app.authModal();
  assert.match(element("#modalRoot").innerHTML, /id="logout"[^>]*>Sign out of the ended session</);
  await element("#logout").onclick();
  assert.equal(requests.some(record => record.method === "POST" && record.url.pathname === "/api/logout"), true, "signing out clears the stale cookie");
  assert.equal(app.state.sessionExpired, false);
  assert.equal(element("#modalRoot").innerHTML, "");
});

test("a stale session reported at startup is cleared so guest browsing works at once", async () => {
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return { user: null, sessionEnded: true };
    if (record.url.pathname === "/api/logout") return {};
  } });
  await app.start();
  assert.equal(app.state.sessionExpired, false);
  assert.equal(app.state.profile, null);
  assert.deepEqual(requests.filter(record => record.method === "POST" && record.url.pathname === "/api/logout").map(record => record.body), [{}], "the dead cookie is cleared before guest writes");
  assert.ok(requests.some(record => record.url.pathname === "/api/bootstrap"), "guest data still loads");
  assert.match(element("#toast").textContent, /previous sign-in ended/);
});

test("a stale session that cannot be cleared at startup still offers sign-out in the dialog", async () => {
  let logouts = 0;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return { user: null, sessionEnded: true };
    if (record.url.pathname === "/api/logout") { logouts++; return logouts === 1 ? mockHttp({ error: "The chat service could not complete this request." }, { status: 503 }) : {}; }
  } });
  await app.start();
  assert.equal(app.state.sessionExpired, true, "a failed clear keeps the ended-session marker");
  assert.equal(app.state.profile, null);
  app.authModal();
  assert.match(element("#modalRoot").innerHTML, /Sign out of the ended session/);
  await element("#logout").onclick();
  assert.equal(requests.filter(record => record.method === "POST" && record.url.pathname === "/api/logout").length, 2);
  assert.equal(app.state.sessionExpired, false);
});

test("bootstrap drops saved badges and followed rooms the identity can no longer open", async () => {
  const { app } = fixture({ request(record) {
    if (record.url.pathname === "/api/bootstrap") return { messages: [], rooms: [], parties: [], servers: [] };
  } });
  app.chooseDrafts(null); app.state.unread = { music: 2, "party-gone": 5, "channel-gone": 3 }; app.state.mentions = { "party-gone": 1, music: 1 };
  app.state.followingRooms = ["music", "party-gone", "channel-gone"];
  await app.bootstrap();
  assert.equal(app.state.unread.music, 2, "an accessible room keeps its badge"); assert.equal(app.state.mentions.music, 1);
  assert.equal(app.state.unread["party-gone"], undefined); assert.equal(app.state.mentions["party-gone"], undefined);
  assert.equal(app.state.unread["channel-gone"], undefined);
  assert.deepEqual(app.state.followingRooms, ["music"], "unavailable rooms are also dropped from Following");
});

test("following rooms stay with each guest or account identity", () => {
  const { app, storage } = fixture();
  app.chooseDrafts(null);
  app.toggleFollow("music");
  app.chooseDrafts({ id: "first-follow", name: "First" });
  assert.deepEqual([...app.state.followingRooms], [], "an account starts with its own Following list");
  app.toggleFollow("travel"); app.toggleFollow("music");
  app.chooseDrafts(null);
  assert.deepEqual([...app.state.followingRooms], ["music"]);
  app.chooseDrafts({ id: "second-follow", name: "Second" });
  assert.deepEqual([...app.state.followingRooms], []);
  app.chooseDrafts({ id: "first-follow", name: "First" });
  assert.deepEqual([...app.state.followingRooms], ["travel", "music"]);
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.deepEqual(saved.followingBooks["user-first-follow"], ["travel", "music"]);
  assert.deepEqual(saved.followingBooks[`guest-${app.state.guest.id}`], ["music"]);
  assert.deepEqual(saved.followingBooks["user-second-follow"], []);
  assert.equal(saved.followingRooms, undefined);
  const reload = fixture({ storage });
  reload.app.chooseDrafts({ id: "first-follow", name: "First" });
  assert.deepEqual([...reload.app.state.followingRooms], ["travel", "music"]);
  reload.app.chooseDrafts(null);
  assert.deepEqual([...reload.app.state.followingRooms], ["music"]);
});

test("legacy saved following lists stay with the saved identity and invalid entries are dropped", () => {
  const guest = { id: "legacy-follow-guest", name: "Guest" };
  const storage = new Map([["orbit.chat.v3", JSON.stringify({ guest, draftIdentity: "user-legacy-owner", followingRooms: ["music", "party-old", "__proto__", "music", 42] })]]);
  const { app } = fixture({ storage });
  app.chooseDrafts(null);
  assert.deepEqual([...app.state.followingRooms], [], "legacy follows do not leak to the resolved guest");
  app.chooseDrafts({ id: "legacy-owner", name: "Owner" });
  assert.deepEqual([...app.state.followingRooms], ["music", "party-old"]);
  app.chooseDrafts({ id: "someone-else", name: "Other" });
  assert.deepEqual([...app.state.followingRooms], []);
  app.chooseDrafts(null);
  assert.deepEqual([...app.state.followingRooms], []);
  const saved = JSON.parse(storage.get("orbit.chat.v3"));
  assert.deepEqual(saved.followingBooks["user-legacy-owner"], ["music", "party-old"]);

  const plainStorage = new Map([["orbit.chat.v3", JSON.stringify({ guest: { id: "plain-follow-guest", name: "Guest" }, followingRooms: ["music"] })]]);
  const plain = fixture({ storage: plainStorage });
  plain.app.chooseDrafts(null);
  assert.deepEqual([...plain.app.state.followingRooms], ["music"], "an unowned legacy list binds to the first resolved guest");
  plain.app.chooseDrafts({ id: "plain-account", name: "Account" });
  assert.deepEqual([...plain.app.state.followingRooms], []);
  plain.app.chooseDrafts(null);
  assert.deepEqual([...plain.app.state.followingRooms], ["music"]);
});

test("a server owned:false flag overrides same-name pending fallbacks", () => {
  const { app } = fixture();
  app.chooseDrafts(null);
  app.state.active = "global"; app.state.view = "discover";
  app.state.messages.global = [{ id: "pending-mine", user: app.state.guest.name, owned: true, text: "Same hello", pending: true, optimistic: true, clientMessageId: "pending-id" }];
  app.addMessage("global", { id: "other-copy", user: app.state.guest.name, owned: false, text: "Same hello", createdAt: new Date().toISOString() });
  assert.equal(app.state.unread.global, 1, "another person's identical text is still unread");

  const legacy = fixture();
  legacy.app.chooseDrafts(null); legacy.app.state.active = "global"; legacy.app.state.view = "discover";
  legacy.app.state.messages.global = [{ id: "pending-old", user: legacy.app.state.guest.name, text: "Old hello", pending: true, optimistic: true }];
  legacy.app.addMessage("global", { id: "old-other", user: legacy.app.state.guest.name, text: "Old hello" });
  assert.equal(legacy.app.state.unread.global || 0, 0, "legacy payloads without owned keep the pending-text fallback");
});

test("guest mode in the sign-in dialog clears a dead cookie too", async () => {
  let logouts = 0;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return { user: null, sessionEnded: true };
    if (record.url.pathname === "/api/logout") { logouts++; return logouts === 1 ? mockHttp({ error: "The chat service could not complete this request." }, { status: 503 }) : {}; }
  } });
  await app.start();
  assert.equal(app.state.sessionExpired, true);
  app.authModal();
  await element("#guestMode").onclick();
  assert.equal(requests.filter(record => record.method === "POST" && record.url.pathname === "/api/logout").length, 2, "guest mode retries clearing the ended session");
  assert.equal(app.state.sessionExpired, false);
  assert.equal(element("#modalRoot").innerHTML, "");
});

test("a live room-delete event clears only the removed party and switches to World", () => {
  const { app, element, storage } = fixture();
  app.chooseDrafts(null); app.state.loading = false; app.state.view = "chat"; app.state.active = "party-gone";
  app.state.parties = [{ id: "party-gone", type: "party", name: "Gone party", owned: true }, { id: "party-kept", type: "party", name: "Kept party", owned: true }];
  app.state.messages = { "party-gone": [{ id: "gone-message", text: "Remove this" }], "party-kept": [{ id: "kept-message", text: "Keep this history" }] };
  app.state.unread = { "party-gone": 2, "party-kept": 1 }; app.state.mentions = { "party-gone": 1 };
  app.state.followingRooms = ["party-gone", "music"];
  app.state.channelErrors["party-gone"] = "Old error";
  app.receiveLiveEvent({ type: "room-delete", roomId: "party-gone" });
  assert.deepEqual(app.state.parties.map(item => item.id), ["party-kept"]);
  assert.equal(app.state.active, "global");
  assert.equal(app.state.messages["party-gone"], undefined); assert.equal(app.state.messages["party-kept"][0].text, "Keep this history");
  assert.equal(app.state.unread["party-gone"], undefined); assert.equal(app.state.mentions["party-gone"], undefined);
  assert.equal(app.state.channelErrors["party-gone"], undefined);
  assert.deepEqual([...app.state.followingRooms], ["music"]);
  assert.equal(app.state.unread["party-kept"], 1);
  assert.match(element("#toast").textContent, /private party was removed/);
  assert.deepEqual(JSON.parse(storage.get("orbit.chat.v3")).followingBooks[`guest-${app.state.guest.id}`], ["music"]);
});

const settle = async (rounds = 8) => { for (let index = 0; index < rounds; index++) await new Promise(resolve => setImmediate(resolve)); };

test("server templates fill creation defaults and open the first text channel", async () => {
  const server = { id: "templated-server", name: "Game Night", emoji: "🎮", owned: true, categories: [{ id: "cat-a", name: "Lobby" }], channels: [{ id: "ann-1", name: "announcements", type: "announcement", categoryId: "cat-a", readOnly: false }, { id: "txt-1", name: "general-chat", type: "text", categoryId: "cat-a" }], members: [] };
  const { app, element, listeners, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return new Promise(() => {});
    if (record.url.pathname === "/api/servers") return { server, inviteCode: "template-code" };
  } });
  app.chooseDrafts(null); app.bind(); app.state.view = "discover"; app.state.servers = [];
  app.createServerModal();
  const card = { dataset: { serverTemplate: "gaming" }, closest: () => null };
  listeners.get("click")({ target: { closest: selector => selector === "[data-server-template]" ? card : null } });
  assert.equal(element("#serverTemplate").value, "gaming");
  assert.equal(element("#serverEmoji").value, "🎮");
  assert.match(element("#serverDescription").value, /Find a squad/);
  assert.match(element("#serverTemplateHint").textContent, /Includes 6 channels in 3 categories/);
  element("#serverName").value = "Game Night";
  const form = element("#serverForm");
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  const created = requests.find(record => record.url.pathname === "/api/servers");
  assert.equal(created.body.template, "gaming");
  assert.equal(created.body.emoji, "🎮");
  assert.equal(app.state.active, "txt-1", "creation opens the first text channel, not the announcement channel");
  assert.equal(app.state.view, "chat");
  assert.equal(app.state.servers[0].id, "templated-server");
  assert.match(element("#modalRoot").innerHTML, /Invite someone to Game Night/);
});

test("server settings and category editors save every field and preserve renamed category ids", async () => {
  const server = { id: "s-1", name: "Old Hall", emoji: "✳", description: "Old", banner: "", welcome: "Old welcome", discoverable: false, discoveryCategory: "communities", tags: [], membersCanInvite: true, owned: true, categories: [{ id: "cat-1", name: "Lobby" }, { id: "cat-2", name: "Squads" }], channels: [{ id: "c-1", name: "general", type: "text", categoryId: "cat-1" }], members: [{ id: "owner-id", name: "Owner", emoji: "✦", you: true, owner: true }] };
  let next = server;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return new Promise(() => {});
    if (record.url.pathname === "/api/servers/settings") {
      next = { ...next, name: record.body.name, description: record.body.description, emoji: record.body.emoji, banner: record.body.banner, welcome: record.body.welcome, discoverable: record.body.discoverable, discoveryCategory: record.body.discoveryCategory, tags: record.body.tags, membersCanInvite: record.body.membersCanInvite };
      return { server: next };
    }
    if (record.url.pathname === "/api/servers/categories") {
      next = { ...next, categories: record.body.categories.map((category, index) => ({ id: category.id || `cat-new-${index}`, name: category.name })) };
      return { server: next };
    }
  } });
  app.chooseDrafts(null); app.state.loading = false; app.state.servers = [server]; app.state.active = "global";
  app.serverSettingsModal("s-1");
  assert.match(element("#modalRoot").innerHTML, /Server settings/);
  assert.match(element("#modalRoot").innerHTML, /data-edit-channel="c-1"/);
  element("#serverSettingsName").value = "New Hall";
  element("#serverSettingsEmoji").value = "🪐";
  element("#serverSettingsDescription").value = "A place for game nights.";
  element("#serverSettingsBanner").value = "https://example.com/banner.png";
  element("#serverSettingsWelcome").value = "Welcome home.";
  element("#serverSettingsDiscoverable").checked = true;
  element("#serverSettingsMembersInvite").checked = false;
  element("#serverSettingsCategory").value = "gaming";
  element("#serverSettingsTags").value = "gaming, squad";
  const form = element("#serverSettingsForm");
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  const settingsRequest = requests.find(record => record.url.pathname === "/api/servers/settings");
  assert.deepEqual(settingsRequest.body, { serverId: "s-1", guestId: app.state.guest.id, name: "New Hall", emoji: "🪐", description: "A place for game nights.", banner: "https://example.com/banner.png", welcome: "Welcome home.", discoverable: true, discoveryCategory: "gaming", tags: ["gaming", "squad"], membersCanInvite: false });
  assert.equal(app.state.servers[0].name, "New Hall");
  assert.equal(app.state.servers[0].discoverable, true);
  assert.equal(element("#serverSettingsStatus").textContent, "Server settings saved.");
  element("#serverCategoriesInput").value = "Main Hall\nSquads\nStaff";
  const categoriesForm = element("#serverCategoriesForm");
  await categoriesForm.onsubmit({ preventDefault() {}, currentTarget: categoriesForm });
  const categoryRequest = requests.find(record => record.url.pathname === "/api/servers/categories");
  assert.deepEqual(categoryRequest.body.categories, [{ id: "cat-1", name: "Main Hall" }, { id: "cat-2", name: "Squads" }, { id: "", name: "Staff" }], "renaming in place keeps the category id");
  assert.equal(app.state.servers[0].categories.length, 3);
  assert.equal(element("#serverCategoriesInput").value, "Main Hall\nSquads\nStaff");
  assert.equal(element("#serverCategoriesStatus").textContent, "Categories saved.");
  assert.match(element("#serverList").innerHTML, /Main Hall/);
});

test("server management dialogs stay closed for members who do not own the server", () => {
  const { app, element } = fixture();
  app.state.servers = [{ id: "s-1", name: "Not mine", owned: false, categories: [], channels: [{ id: "c-1", name: "general", type: "text", readOnly: false }], members: [] }];
  app.serverSettingsModal("s-1");
  assert.equal(element("#modalRoot").innerHTML, "");
  app.channelSettingsModal("s-1", "c-1");
  assert.equal(element("#modalRoot").innerHTML, "");
});

test("channel editor saves type, topic, category, privacy and members, and deletes after confirmation", async () => {
  const base = { id: "s-1", name: "Hall", owned: true, categories: [{ id: "cat-1", name: "Lobby" }], channels: [{ id: "channel-1", name: "general", type: "text", topic: "", categoryId: "cat-1", private: false, readOnly: false }, { id: "channel-2", name: "second", type: "text", topic: "", categoryId: "", private: false, readOnly: false }], members: [{ id: "owner-id", name: "Owner", emoji: "✦", you: true, owner: true }, { id: "member-pub", name: "Member", emoji: "🌙", you: false, owner: false }] };
  let server = base;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return new Promise(() => {});
    if (record.url.pathname === "/api/servers/channels/update") {
      const channel = { id: "channel-1", name: record.body.name, type: record.body.type, topic: record.body.topic, categoryId: record.body.categoryId, private: record.body.private, ...(record.body.private ? { memberIds: record.body.memberIds } : {}), ...(record.body.type === "announcement" ? { readOnly: false } : {}) };
      server = { ...server, channels: server.channels.map(item => item.id === channel.id ? channel : item) };
      return { channel, server };
    }
    if (record.url.pathname === "/api/servers/channels/delete") {
      server = { ...server, channels: server.channels.filter(item => item.id !== record.body.channelId) };
      return { ok: true, channelId: record.body.channelId, server };
    }
  } });
  app.chooseDrafts(null); app.state.loading = false; app.state.servers = [server]; app.state.view = "chat"; app.state.active = "global";
  app.channelSettingsModal("s-1", "channel-1");
  assert.match(element("#modalRoot").innerHTML, /serverChannelEditForm/);
  assert.match(element("#modalRoot").innerHTML, /id="editChannelMember-member-pub"/);
  element("#editChannelName").value = "secret-news";
  element("#editChannelType").value = "announcement";
  element("#editChannelTopic").value = "Owner news";
  element("#editChannelCategory").value = "cat-1";
  element("#editChannelPrivate").checked = true;
  element("#editChannelMember-member-pub").checked = true;
  const form = element("#serverChannelEditForm");
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  const updateRequest = requests.find(record => record.url.pathname === "/api/servers/channels/update");
  assert.deepEqual(updateRequest.body, { serverId: "s-1", channelId: "channel-1", name: "secret-news", type: "announcement", topic: "Owner news", categoryId: "cat-1", private: true, memberIds: ["member-pub"], guestId: app.state.guest.id });
  assert.equal(app.state.servers[0].channels.find(channel => channel.id === "channel-1").name, "secret-news");
  assert.equal(element("#modalRoot").innerHTML, "");
  app.state.active = "channel-1";
  app.channelSettingsModal("s-1", "channel-1");
  const deleteButton = element("#deleteChannelButton");
  await deleteButton.onclick();
  assert.equal(requests.some(record => record.url.pathname === "/api/servers/channels/delete"), false);
  assert.equal(deleteButton.textContent, "Click again to delete");
  await deleteButton.onclick();
  const deleteRequest = requests.find(record => record.url.pathname === "/api/servers/channels/delete");
  assert.equal(deleteRequest.body.channelId, "channel-1");
  assert.equal(app.state.servers[0].channels.some(channel => channel.id === "channel-1"), false);
  assert.equal(app.state.active, "channel-2", "deleting the active channel opens another channel");
  assert.match(element("#toast").textContent, /Channel deleted/);
});

test("channel organization helpers reorder, regroup, and respect ownership", async () => {
  const base = { id: "s-1", name: "Hall", owned: true, categories: [{ id: "cat-1", name: "Lobby" }, { id: "cat-2", name: "Rooms" }], channels: [{ id: "c-1", name: "general", type: "text", categoryId: "cat-1" }, { id: "c-2", name: "chat", type: "text", categoryId: "cat-1" }, { id: "c-3", name: "voice", type: "voice", categoryId: "cat-2" }], members: [] };
  let server = base;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return new Promise(() => {});
    if (record.url.pathname === "/api/servers/channels/reorder") {
      const byId = new Map(server.channels.map(channel => [channel.id, channel]));
      server = { ...server, channels: record.body.channels.map(entry => ({ ...byId.get(entry.id), categoryId: entry.categoryId })) };
      return { server };
    }
  } });
  const reorderCount = () => requests.filter(record => record.url.pathname === "/api/servers/channels/reorder").length;
  app.chooseDrafts(null); app.state.loading = false; app.state.servers = [server];
  app.renderRoomList();
  assert.match(element("#serverList").innerHTML, /data-move-channel="c-2"/);
  assert.match(element("#serverList").innerHTML, /data-edit-channel="c-1"/);
  assert.match(element("#serverList").innerHTML, /data-server-settings="s-1"/);
  assert.match(element("#serverList").innerHTML, /draggable="true"/);
  assert.match(element("#serverList").innerHTML, /data-drop-category="cat-1"/);
  assert.equal(await app.moveChannel("s-1", "c-1", "up"), false, "the first channel in a category cannot move up");
  assert.equal(reorderCount(), 0);
  assert.equal(await app.moveChannel("s-1", "c-2", "up"), true);
  let reorderRequest = requests.find(record => record.url.pathname === "/api/servers/channels/reorder");
  assert.deepEqual(reorderRequest.body.channels, [{ id: "c-2", categoryId: "cat-1" }, { id: "c-1", categoryId: "cat-1" }, { id: "c-3", categoryId: "cat-2" }]);
  assert.deepEqual(app.state.servers[0].channels.map(channel => channel.id), ["c-2", "c-1", "c-3"]);
  assert.equal(await app.dropChannel("s-1", { channelId: "c-1", targetCategoryId: "cat-2", targetChannelId: "c-3", after: true }), true);
  reorderRequest = requests.filter(record => record.url.pathname === "/api/servers/channels/reorder").at(-1);
  assert.deepEqual(reorderRequest.body.channels, [{ id: "c-2", categoryId: "cat-1" }, { id: "c-3", categoryId: "cat-2" }, { id: "c-1", categoryId: "cat-2" }]);
  assert.equal(app.state.servers[0].channels.find(channel => channel.id === "c-1").categoryId, "cat-2");
  app.state.servers[0] = { ...app.state.servers[0], owned: false };
  const count = reorderCount();
  assert.equal(await app.moveChannel("s-1", "c-3", "down"), false);
  assert.equal(await app.dropChannel("s-1", { channelId: "c-3", targetCategoryId: "cat-1" }), false);
  assert.equal(reorderCount(), count);
});

test("announcement channels are read-only for members and live server updates drop lost access", async () => {
  const shared = { id: "s-1", name: "Hall", owned: false, categories: [], channels: [{ id: "c-ann", name: "announcements", type: "announcement", readOnly: true }, { id: "c-secret", name: "secret", type: "text", private: true, readOnly: false }], members: [] };
  const { app, element, requests } = fixture({ request(record) { if (record.url.pathname === "/api/me") return new Promise(() => {}); } });
  app.chooseDrafts(null); app.state.connected = true; app.state.loading = false; app.state.view = "chat"; app.state.servers = [shared]; app.state.active = "c-ann"; app.state.messages["c-ann"] = [];
  app.restoreDraft();
  assert.equal(element("#readOnlyNotice").classList.contains("hidden"), false);
  assert.equal(element("#messageInput").readOnly, true);
  assert.equal(element("#sendButton").disabled, true);
  await app.sendMessage("Members cannot announce");
  assert.equal(requests.some(record => record.method === "POST" && record.url.pathname === "/api/messages" && record.body?.channel === "c-ann"), false);
  assert.match(element("#toast").textContent, /Only the server owner can post/);
  app.state.servers[0] = { ...shared, owned: true, channels: [{ id: "c-general", name: "general", type: "text", readOnly: false }, { id: "c-secret", name: "secret", type: "text", private: true, readOnly: false }] };
  app.state.active = "c-general"; app.restoreDraft();
  assert.equal(element("#readOnlyNotice").classList.contains("hidden"), true);
  app.receiveLiveEvent({ type: "server", server: { ...app.state.servers[0], owned: false, channels: [{ id: "c-general", name: "general", type: "announcement", readOnly: true }, { id: "c-secret", name: "secret", type: "text", private: true, readOnly: false }] } });
  assert.equal(app.state.active, "c-general");
  assert.equal(element("#messageInput").readOnly, true);
  assert.equal(element("#readOnlyNotice").classList.contains("hidden"), false);
  app.state.servers[0] = { ...shared, channels: [{ id: "c-general", name: "general", type: "text", readOnly: false }, { id: "c-secret", name: "secret", type: "text", private: true, readOnly: false }] };
  app.state.active = "c-secret"; app.restoreDraft();
  app.receiveLiveEvent({ type: "server", server: { ...app.state.servers[0], channels: [{ id: "c-general", name: "general", type: "text", readOnly: false }] } });
  assert.equal(app.state.active, "global");
  assert.equal(app.state.view, "chat");
  assert.match(element("#toast").textContent, /no longer available/);
  assert.doesNotMatch(element("#serverList").innerHTML, /c-secret/);
  assert.equal(element("#messageInput").readOnly, false);
});

test("discovery modal lists and filters public servers, then joins and opens one", async () => {
  const discovered = { id: "pub-1", name: "Public Gaming", emoji: "🎮", description: "Fun place", welcome: "Hi", discoveryCategory: "gaming", tags: ["gaming"], memberCount: 3, joined: false, owned: false };
  const joinedServer = { id: "pub-1", name: "Public Gaming", emoji: "🎮", owned: false, categories: [], channels: [{ id: "pub-chat", name: "general", type: "text", readOnly: false }] };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/me") return new Promise(() => {});
    if (record.url.pathname === "/api/servers/discover") return { servers: [discovered], categories: ["gaming", "studying", "music", "friendships", "communities", "other"], templates: [] };
    if (record.url.pathname === "/api/servers/discover/join") return { server: joinedServer };
  } });
  app.chooseDrafts(null); app.state.servers = []; app.state.view = "discover";
  app.discoveryModal();
  await settle();
  let discoveryRequests = requests.filter(record => record.url.pathname === "/api/servers/discover");
  assert.equal(discoveryRequests.length, 1);
  assert.equal(discoveryRequests[0].url.searchParams.get("guestId"), app.state.guest.id);
  assert.match(element("#serverDiscoveryStatus").textContent, /1 public server found/);
  assert.match(element("#serverDiscoveryResults").innerHTML, /Public Gaming/);
  assert.match(element("#serverDiscoveryResults").innerHTML, /data-join-discovered-server="pub-1"/);
  element("#serverDiscoverySearch").value = "music";
  element("#serverDiscoverySearch").oninput();
  await settle();
  discoveryRequests = requests.filter(record => record.url.pathname === "/api/servers/discover");
  assert.equal(discoveryRequests.at(-1).url.searchParams.get("q"), "music");
  element("#serverDiscoveryCategories").onclick({ target: { closest: selector => selector === "[data-discovery-category]" ? { dataset: { discoveryCategory: "music" } } : null } });
  await settle();
  discoveryRequests = requests.filter(record => record.url.pathname === "/api/servers/discover");
  assert.equal(discoveryRequests.at(-1).url.searchParams.get("category"), "music");
  await app.joinDiscoveredServer("pub-1");
  const joinRequest = requests.find(record => record.url.pathname === "/api/servers/discover/join");
  assert.deepEqual(joinRequest.body, { id: "pub-1", guestId: app.state.guest.id, guestName: app.state.guest.name });
  assert.ok(app.state.servers.some(server => server.id === "pub-1"));
  assert.equal(app.state.active, "pub-chat");
  assert.equal(app.state.view, "chat");
  assert.equal(element("#modalRoot").innerHTML, "");
  assert.ok(requests.some(record => record.url.pathname === "/api/messages" && record.url.searchParams.get("channel") === "pub-chat"));
  assert.match(element("#toast").textContent, /You joined Public Gaming/);
});

test("direct messages view renders friends, requests, blocked accounts, and private conversations", async () => {
  const now = new Date().toISOString();
  const baseConv = { id: "dm-1", type: "dm", name: "Briar <b>", emoji: "🌙", owned: false, members: [{ id: "apub", name: "Alice", emoji: "✦", you: true, online: true, status: "online" }, { id: "bpub", name: "Briar <b>", emoji: "🌙", you: false, online: true, status: "online" }], readReceipts: false, readReceiptMembers: [], unread: 2, lastMessage: { id: "m1", text: "Hello <there>", user: "Briar <b>", createdAt: now, owned: false }, blocked: false, blockedByYou: false, createdAt: now };
  const social = { signedIn: true, friendCode: "TC-ABCD1234", friends: [{ id: "bpub", name: "Briar <b>", emoji: "🌙", about: "Hi", online: true, status: "online", mutualServers: [{ id: "s1", name: "Study Hub", emoji: "📚" }], conversationId: "dm-1" }], incomingRequests: [{ id: "r1", from: { id: "cpub", name: "Casey", emoji: "🦊" }, createdAt: now }], outgoingRequests: [{ id: "r2", to: { id: "dpub", name: "Drew", emoji: "🐸" }, createdAt: now }], blocked: [{ id: "epub", name: "Emery", emoji: "🌊", blockedAt: now }], conversations: [baseConv] };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/social") return mockHttp(social);
    if (record.url.pathname === "/api/messages") return mockHttp({ messages: [{ id: "m1", user: "Briar <b>", emoji: "🌙", text: "Hello <there>", owned: false, createdAt: now }] });
    if (record.url.pathname === "/api/conversations/read") return mockHttp({ read: { messageId: "m1", at: now }, social: { ...social, conversations: [{ ...baseConv, unread: 0 }] } });
    return undefined;
  } });
  const profile = { id: "alice", name: "Alice", emoji: "✦" };
  app.state.profile = profile; app.chooseDrafts(profile);
  app.applySocial(social);
  const sidebar = element("#dmSidebarBody").innerHTML;
  assert.match(sidebar, /Briar &lt;b&gt;/);
  assert.match(sidebar, /Hello &lt;there&gt;/);
  assert.match(sidebar, /TC-ABCD1234/);
  assert.match(sidebar, /Shared servers: Study Hub/);
  assert.match(sidebar, /data-accept-request="r1"/);
  assert.match(sidebar, /data-cancel-request="r2"/);
  assert.match(sidebar, /data-unblock-user="epub"/);
  assert.match(sidebar, /data-dm-friend="bpub"/);
  assert.match(sidebar, /data-remove-friend="bpub"/);
  assert.match(sidebar, /data-block-user="bpub"/);
  assert.equal(element("#dmRailBadge").textContent, "2");
  assert.equal(element("#dmRailBadge").classList.contains("hidden"), false);
  assert.equal(element("#dmPhoneBadge").textContent, "2");

  app.setView("dms");
  assert.equal(element(".app-shell").classList.contains("dm-mode"), true);
  assert.equal(element("#chatView").classList.contains("hidden"), false);
  assert.equal(app.state.active, "dm-1", "opening Direct messages selects the first conversation");
  assert.equal(element("#channelTitle").textContent, "Briar <b>");
  assert.equal(element("#channelSubtitle").textContent, "Online now");
  assert.equal(element("#conversationSettingsButton").classList.contains("hidden"), false);
  assert.equal(element("#followButton").classList.contains("hidden"), true);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests.some(record => record.url.pathname === "/api/conversations/read" && record.body.conversationId === "dm-1" && record.body.messageId === "m1"), "opening Direct messages marks loaded messages read");

  await app.selectChannel("dm-1");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element(".app-shell").classList.contains("dm-list-open"), false, "choosing a conversation closes the phone list overlay");
  assert.ok(requests.some(record => record.url.pathname === "/api/conversations/read" && record.body.conversationId === "dm-1" && record.body.messageId === "m1"), "reading the open conversation marks it read");
  assert.equal(app.state.unread["dm-1"] || 0, 0);
  assert.equal(element("#dmRailBadge").classList.contains("hidden"), true);
  assert.match(element("#messageList").innerHTML, /Hello &lt;there&gt;/);

  app.setView("chat");
  assert.equal(element(".app-shell").classList.contains("dm-mode"), false);
  assert.equal(app.state.active, "global", "leaving Direct messages returns to World chat");
});

test("direct message events update badges, previews, read receipts, and blocked composers", async () => {
  const now = new Date().toISOString();
  const dm = { id: "dm-1", type: "dm", name: "Briar", emoji: "🌙", owned: false, members: [{ id: "apub", name: "Alice", emoji: "✦", you: true, online: true, status: "online" }, { id: "bpub", name: "Briar", emoji: "🌙", you: false, online: true, status: "online" }], readReceipts: true, readReceiptMembers: ["apub", "bpub"], unread: 0, lastMessage: null, blocked: false, blockedByYou: false, createdAt: now };
  const group = { id: "group-1", type: "group", name: "Study Squad", emoji: "👥", owned: true, owner: "apub", members: [{ id: "apub", name: "Alice", emoji: "✦", you: true, online: true, status: "online" }, { id: "cpub", name: "Casey", emoji: "🦊", you: false, online: true, status: "online" }], readReceipts: false, readReceiptMembers: [], unread: 0, lastMessage: null, blocked: false, blockedByYou: false, createdAt: now };
  const baseSocial = { signedIn: true, friendCode: "TC-ABCD1234", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [dm, group] };
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/social") return mockHttp(baseSocial);
    if (record.url.pathname === "/api/messages") return mockHttp({ messages: [] });
    if (record.url.pathname === "/api/conversations/read") return mockHttp({ read: { messageId: record.body?.messageId || "", at: now }, social: baseSocial });
    return undefined;
  } });
  const profile = { id: "alice", name: "Alice", emoji: "✦" };
  app.state.profile = profile; app.chooseDrafts(profile); app.state.connected = true;
  app.applySocial(baseSocial);
  app.setView("dms");
  app.state.messages["dm-1"] = [{ id: "m1", user: "Alice", emoji: "✦", text: "Mine", owned: true, createdAt: now, readBy: [] }];
  app.renderMessages();
  requests.length = 0;

  app.receiveLiveEvent({ type: "conversation-read", channel: "dm-1", readerId: "bpub", messageId: "m1" });
  assert.deepEqual([...app.state.messages["dm-1"][0].readBy], ["bpub"]);
  assert.match(element("#messageList").innerHTML, /Read by Briar/);

  app.receiveLiveEvent({ type: "message", channel: "group-1", message: { id: "g1", user: "Casey", emoji: "🦊", text: "Group hi", owned: false, createdAt: now } });
  assert.equal(app.conversationUnreadFor(app.conversation("group-1")), 1);
  assert.equal(element("#dmRailBadge").textContent, "1");
  assert.match(element("#dmSidebarBody").innerHTML, /Group hi/);
  assert.match(element("#dmSidebarBody").innerHTML, /data-conversation="group-1"/);

  app.receiveLiveEvent({ type: "message", channel: "dm-1", message: { id: "m2", user: "Briar", emoji: "🌙", text: "Reply from Briar", owned: false, createdAt: now } });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests.some(record => record.url.pathname === "/api/conversations/read" && record.body.conversationId === "dm-1" && record.body.messageId === "m2"), "an incoming message in the open conversation is marked read");
  assert.equal(app.state.unread["dm-1"] || 0, 0);
  assert.match(element("#dmSidebarBody").innerHTML, /Reply from Briar/);

  const blockedConv = { ...dm, blocked: true, blockedByYou: true, readReceipts: false, readReceiptMembers: [] };
  app.applySocial({ ...baseSocial, conversations: [blockedConv] });
  assert.equal(app.composerReadOnly(), true);
  assert.match(app.readOnlyNoticeText(), /blocked this person/i);
  assert.equal(element("#messageInput").readOnly, true);
  assert.equal(element("#readOnlyNotice").classList.contains("hidden"), false);
  await app.sendMessage("Blocked text");
  assert.ok(!requests.some(record => record.url.pathname === "/api/messages" && record.method === "POST"), "a blocked direct message never posts");
  assert.match(element("#toast").textContent, /blocked this person/i);
});

test("direct message read receipts cover earlier messages live and disappear when sharing stops", async () => {
  const now = new Date().toISOString();
  const dm = { id: "dm-1", type: "dm", name: "Briar", emoji: "🌙", owned: false, members: [{ id: "apub", name: "Alice", emoji: "✦", you: true, online: true, status: "online" }, { id: "bpub", name: "Briar", emoji: "🌙", you: false, online: true, status: "online" }], readReceipts: false, readReceiptMembers: [], unread: 0, lastMessage: null, blocked: false, blockedByYou: false, createdAt: now };
  const social = { signedIn: true, friendCode: "TC-ABCD1234", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [dm] };
  const { app, element } = fixture({ request(record) {
    if (record.url.pathname === "/api/social") return mockHttp(social);
    if (record.url.pathname === "/api/messages") return mockHttp({ messages: [] });
    if (record.url.pathname === "/api/conversations/read") return mockHttp({ read: { messageId: "", at: now }, social });
    return undefined;
  } });
  const profile = { id: "alice", name: "Alice", emoji: "✦" };
  app.state.profile = profile; app.chooseDrafts(profile);
  app.applySocial(social);
  app.setView("dms");
  app.state.messages["dm-1"] = [
    { id: "m1", user: "Alice", emoji: "✦", text: "First own", owned: true, createdAt: now, readBy: [] },
    { id: "m2", user: "Briar", emoji: "🌙", text: "Briar line", owned: false, createdAt: now, readBy: [] },
    { id: "m3", user: "Alice", emoji: "✦", text: "Second own", owned: true, createdAt: now, readBy: [] }
  ];
  app.renderMessages();
  // The live event can arrive before the social refresh adds Briar to readReceiptMembers.
  app.receiveLiveEvent({ type: "conversation-read", channel: "dm-1", readerId: "bpub", messageId: "m3" });
  assert.deepEqual([...app.state.messages["dm-1"][0].readBy], ["bpub"], "an earlier own message gets the receipt too");
  assert.deepEqual([...app.state.messages["dm-1"][1].readBy], [], "other people's messages do not gain a marker");
  assert.deepEqual([...app.state.messages["dm-1"][2].readBy], ["bpub"]);
  assert.equal((element("#messageList").innerHTML.match(/✓ Read by Briar/g) || []).length, 2);

  app.applySocial({ ...social, conversations: [{ ...dm, readReceiptMembers: ["bpub"] }] });
  assert.deepEqual([...app.state.messages["dm-1"][0].readBy], ["bpub"], "a matching refresh keeps live receipts");
  app.applySocial({ ...social, conversations: [{ ...dm, readReceiptMembers: [] }] });
  for (const item of app.state.messages["dm-1"]) assert.deepEqual([...item.readBy], [], "turning sharing off retracts receipts on open clients");
  assert.equal(/Read by Briar/.test(element("#messageList").innerHTML), false);

  app.receiveLiveEvent({ type: "conversation-read", channel: "dm-1", readerId: "bpub", messageId: "m3" });
  assert.deepEqual([...app.state.messages["dm-1"][2].readBy], ["bpub"]);
  app.applySocial({ ...social, conversations: [{ ...dm, readReceiptMembers: ["bpub"] }] });
  assert.deepEqual([...app.state.messages["dm-1"][2].readBy], ["bpub"], "sharing again keeps later receipts");
  app.receiveLiveEvent({ type: "message", channel: "dm-1", message: { id: "m3", user: "Alice", emoji: "✦", text: "Second own", owned: true, createdAt: now, readBy: [] } });
  assert.deepEqual([...app.state.messages["dm-1"][2].readBy], ["bpub"], "a late send confirmation does not wipe a receipt already seen live");
});

test("friend request, accept, message, and block actions call their endpoints and refresh social state", async () => {
  const now = new Date().toISOString();
  const empty = { signedIn: true, friendCode: "TC-ABCD1234", friends: [], incomingRequests: [], outgoingRequests: [], blocked: [], conversations: [] };
  const dm = { id: "dm-1", type: "dm", name: "Briar", emoji: "🌙", owned: false, members: [{ id: "apub", name: "Alice", emoji: "✦", you: true, online: true, status: "online" }, { id: "bpub", name: "Briar", emoji: "🌙", you: false, online: true, status: "online" }], readReceipts: false, readReceiptMembers: [], unread: 0, lastMessage: null, blocked: false, blockedByYou: false, createdAt: now };
  const friend = { id: "bpub", name: "Briar", emoji: "🌙", about: "", online: true, status: "online", mutualServers: [], conversationId: "" };
  let currentSocial = empty;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/social") return mockHttp(currentSocial);
    if (record.url.pathname === "/api/friends/request") { currentSocial = { ...empty, outgoingRequests: [{ id: "req-1", to: { id: "bpub", name: "Briar", emoji: "🌙" }, createdAt: now }] }; return mockHttp({ accepted: false, social: currentSocial }); }
    if (record.url.pathname === "/api/friends/accept") { currentSocial = { ...empty, friends: [friend] }; return mockHttp({ social: currentSocial }); }
    if (record.url.pathname === "/api/conversations/dm") { currentSocial = { ...empty, friends: [friend], conversations: [dm] }; return mockHttp({ conversation: dm, social: currentSocial }); }
    if (record.url.pathname === "/api/friends/block") { currentSocial = { ...empty, blocked: [{ id: "bpub", name: "Briar", emoji: "🌙", blockedAt: now }] }; return mockHttp({ social: currentSocial }); }
    if (record.url.pathname === "/api/messages") return mockHttp({ messages: [] });
    if (record.url.pathname === "/api/conversations/read") return mockHttp({ read: { messageId: "", at: now }, social: currentSocial });
    return undefined;
  } });
  const profile = { id: "alice", name: "Alice", emoji: "✦" };
  app.state.profile = profile; app.chooseDrafts(profile);
  app.applySocial(empty);
  element("#addFriendQuery").value = "briar@example.com";
  await app.submitAddFriend();
  const friendRequest = requests.find(record => record.url.pathname === "/api/friends/request");
  assert.deepEqual(friendRequest.body, { query: "briar@example.com" });
  assert.match(element("#toast").textContent, /Friend request sent/);
  assert.match(element("#dmSidebarBody").innerHTML, /data-cancel-request="req-1"/);

  await app.respondFriendRequest("accept", "req-1");
  const accept = requests.find(record => record.url.pathname === "/api/friends/accept");
  assert.deepEqual(accept.body, { requestId: "req-1" });
  assert.match(element("#toast").textContent, /Friend request accepted/);
  assert.match(element("#dmSidebarBody").innerHTML, /data-dm-friend="bpub"/);

  await app.startDirectMessage("bpub");
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const dmRequest = requests.find(record => record.url.pathname === "/api/conversations/dm");
  assert.deepEqual(dmRequest.body, { userId: "bpub" });
  assert.equal(app.state.active, "dm-1");
  assert.equal(app.state.view, "dms");
  assert.equal(element(".app-shell").classList.contains("dm-mode"), true);
  assert.equal(element("#conversationSettingsButton").classList.contains("hidden"), false);

  await app.blockUserAction("bpub");
  const block = requests.find(record => record.url.pathname === "/api/friends/block");
  assert.deepEqual(block.body, { userId: "bpub" });
  assert.match(element("#toast").textContent, /Blocked Briar/);
  assert.match(element("#dmSidebarBody").innerHTML, /data-unblock-user="bpub"/);
  assert.equal(app.state.active, "global", "a blocked conversation that disappears falls back safely");
});

test("Explore opens five real rooms and swiping previews the right voice destination without joining", () => {
  const { app, element, requests } = fixture();
  app.bind(); app.chooseDrafts(null);
  const rooms = [...element("#homeRooms").innerHTML.matchAll(/data-channel="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(rooms, ["global", "music", "travel", "makers", "lounge"]);
  assert.match(element("#showcaseCards").innerHTML, /assets\/orbit-home\.webp/);
  const stage = element("#roomShowcase"), swipe = (x, y, button = false) => {
    stage.onpointerdown({ pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 180, clientY: 60, target: { closest: () => button } });
    stage.onpointerup({ pointerId: 1, clientX: 180 + x, clientY: 60 + y });
  };
  swipe(-60, 100); swipe(-110, 0, true);
  assert.equal(element("#showcaseOpen").dataset.channel, "global");
  swipe(-85, 4);
  assert.equal(element("#showcaseOpen").dataset.channel, "music");
  assert.equal(element("#showcaseVoice").dataset.voiceRoom, "music");
  assert.equal(element("#showcaseVoice").getAttribute("aria-label"), "Voice chat in Now Playing");
  assert.equal(app.state.active, "global");
  assert.equal(requests.length, 0);
  app.renderRoomList();
  assert.match(element("#serverList").innerHTML, /data-create-server/);
  assert.match(element("#serverList").innerHTML, /data-browse-servers/);
  assert.doesNotMatch(element("#spaceList").innerHTML, /aria-current/);
  app.setView("chat"); app.renderRoomList();
  assert.match(element("#spaceList").innerHTML, /data-channel="global" aria-current="true"/);
});

test("the conversation finder offers destinations immediately and handles keyboard navigation", () => {
  const { app, element, requests } = fixture();
  app.bind(); app.state.active = "travel"; element("#searchOpen").onclick();
  const input = element("#searchInput"), results = element("#searchResults");
  assert.equal(results.innerHTML.match(/data-search-room="([^"]+)"/)?.[1], "travel");
  assert.match(results.innerHTML, /The Slow Lounge/);
  input.value = "music"; input.oninput();
  assert.match(results.innerHTML, /data-search-room="music"/);
  const room = element("#result"), clicks = [];
  room.click = () => clicks.push("music");
  results.querySelectorAll = () => [room];
  input.onkeydown({ target: input, key: "ArrowDown", preventDefault() {} });
  assert.equal(room.focused, true);
  results.onkeydown({ target: room, key: "ArrowUp", preventDefault() {} });
  assert.equal(input.focused, true);
  input.onkeydown({ key: "Enter", target: input, isComposing: true });
  assert.equal(clicks.length, 0);
  input.onkeydown({ key: "Enter", target: input, preventDefault() {} });
  assert.deepEqual(clicks, ["music"]);
  assert.equal(requests.length, 0, "room suggestions are local");
});

test("room badges and Mark all read leave the private inbox untouched", () => {
  const { app, element } = fixture();
  app.state.profile = { id: "river", name: "River" }; app.chooseDrafts(app.state.profile);
  app.state.social.conversations = [{ id: "dm-a", type: "dm", name: "Aria", unread: 7 }];
  app.state.unread = { makers: 2, "dm-a": 7 }; app.state.mentions = { makers: 1, "dm-a": 1 };
  app.renderRoomList(); app.openRoomDirectory();
  assert.equal(element("#phoneRoomBadge").textContent, "2");
  assert.equal(element("#dmPhoneBadge").textContent, "7");
  element("#directoryReadAll").onclick();
  assert.equal(element("#directoryReadAll").disabled, true);
  assert.equal(element("#roomsButton").getAttribute("aria-label"), "Rooms");
  assert.equal(app.state.unread["dm-a"], 7);
  assert.equal(app.state.mentions["dm-a"], 1);
  assert.equal(element("#dmRailBadge").textContent, "7");
});

test("phone inbox previews do not mark DMs read until the conversation is actually visible", async () => {
  const social = { signedIn: true, conversations: [{ id: "dm-a", name: "Aria", type: "dm", members: [], unread: 1 }] };
  const { app, requests } = fixture({ compact: true, request(record) {
    if (record.url.pathname === "/api/social") return social;
    if (record.url.pathname === "/api/messages") return { messages: [{ id: "one", channel: "dm-a", text: "Hi!", user: "Aria" }] };
  } });
  app.state.profile = { id: "river", name: "River" }; app.chooseDrafts(app.state.profile);
  app.state.loading = false; app.applySocial(social); app.setView("dms");
  await new Promise(resolve => setImmediate(resolve));
  const reads = () => requests.filter(r => r.url.pathname === "/api/conversations/read");
  assert.equal(reads().length, 0);
  await app.selectChannel("dm-a"); await new Promise(resolve => setImmediate(resolve));
  assert.ok(reads().some(r => r.body.messageId === "one"));
  const initial = reads().length;
  app.showDMList(true);
  app.addMessage("dm-a", { id: "two", channel: "dm-a", text: "Still there?", user: "Aria", owned: false });
  assert.equal(app.state.unread["dm-a"], 1);
  assert.equal(reads().length, initial);
  app.showDMList(false);
  assert.equal(reads().at(-1).body.messageId, "two");
});

test("browser history restores independent public and DM drafts and rejects stale destinations", async () => {
  const entries = [], history = {
    state: null,
    replaceState(data, ...args) { this.state = data; entries[entries.length ? entries.length - 1 : 0] = data; assert.equal(args.length, 1); },
    pushState(data, ...args) { this.state = data; entries.push(data); assert.equal(args.length, 1); }
  };
  const social = { signedIn: true, conversations: [{ id: "dm-a", name: "Aria", type: "dm", members: [] }] };
  const { app, element, windowEvent } = fixture({ history, request: record => record.url.pathname === "/api/social" ? social : undefined });
  app.bind(); app.state.profile = { id: "river", name: "River" }; app.chooseDrafts(app.state.profile);
  app.state.loading = false; app.applySocial(social);
  app.setView("discover"); await app.selectChannel("makers");
  element("#messageInput").value = "My poster"; app.saveDraft();
  app.setView("dms");
  element("#messageInput").value = "Private plans"; app.saveDraft();
  app.setView("chat");
  assert.equal(app.state.active, "makers"); assert.equal(element("#messageInput").value, "My poster");
  assert.deepEqual(entries.map(e => e.turboChat.view), ["discover", "chat", "dms", "chat"]);
  assert.doesNotMatch(JSON.stringify(entries), /Private plans|My poster|river/i);
  history.state = entries[2]; windowEvent("popstate", { state: history.state });
  assert.equal(app.state.active, "dm-a");
  assert.equal(element("#messageInput").value, "Private plans");
  assert.equal(entries.length, 4);
  history.state = entries[1]; windowEvent("popstate", { state: history.state });
  assert.equal(app.state.active, "makers");
  app.chooseDrafts(null);
  windowEvent("popstate", { state: entries[2] });
  assert.equal(app.state.view, "discover");
  assert.notEqual(app.state.active, "dm-a");
});

test("music library changes preserve the active player and in-progress song form", () => {
  const { app, element } = fixture();
  app.bind(); app.state.active = "music"; app.state.view = "chat";
  app.updateMusic({ title: "Midnight Arcade", url: "https://orbit.test/media/midnight-arcade.wav" });
  const player = element("#musicPlayer"), markup = player.innerHTML;
  assert.match(markup, /midnight-arcade\.wav/);
  Object.defineProperty(player, "innerHTML", { get: () => markup, set() { assert.fail("the player was remounted"); } });
  const toggle = element("#musicToggle");
  toggle.onclick(); assert.equal(toggle.getAttribute("aria-expanded"), "true");
  element("#musicTitle").value = "My next song";
  toggle.onclick(); assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(element("#musicLibrary").classList.contains("hidden"), true);
  assert.equal(element("#musicTitle").value, "My next song");
  app.setView("dms");
  assert.equal(element("#musicPanel").classList.contains("hidden"), true);
  assert.equal(element("#chatView").classList.contains("dm-empty"), true);
});

test("reports only send retained message references once and never dismiss a newer dialog", async () => {
  const pending = deferred();
  const { app, element, requests } = fixture({ request: r => r.url.pathname === "/api/reports" ? pending.promise : undefined });
  const incoming = { id: "m-1", channel: "music", text: "<script>untrusted</script>", owned: false };
  app.bind(); app.state.active = "music"; app.state.messages.music = [incoming, { ...incoming, id: "mine", owned: true }];
  app.reportDialog("message", "m-1");
  assert.equal(element("#modalRoot").innerHTML, "");
  app.state.profile = { id: "river" };
  app.reportDialog("message", "mine"); app.reportDialog("message", "missing");
  assert.equal(element("#modalRoot").innerHTML, "");
  app.reportDialog("message", "m-1");
  assert.match(element("#modalRoot").innerHTML, /&lt;script&gt;untrusted/);
  element("#reportCancel").onclick(); assert.equal(requests.length, 0);
  app.reportDialog("message", "m-1");
  element("#reportCategory").value = "spam"; element("#reportDetails").value = "  Repeated  ";
  const event = { preventDefault() {} }, done = element("#reportForm").onsubmit(event);
  await element("#reportForm").onsubmit(event);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].body, { targetType: "message", targetId: "m-1", category: "spam", channel: "music", details: "Repeated" });
  element("#reportCancel").onclick(); app.openRoomDirectory();
  pending.resolve({ ok: true }); await done;
  assert.match(element("#modalRoot").innerHTML, /roomDirectoryResults/);
});

test("hosted localhost uses polling while a same-origin Node preview uses the live stream", async () => {
  const streams = [];
  class Stream { constructor(url) { streams.push(url); } addEventListener() {} close() {} }
  for (const localHost of [true, false]) {
    const { app, requests } = fixture({ localHost, eventSource: Stream, request(record) {
      if (record.url.pathname === "/api/bootstrap") return { features: { transport: localHost ? "poll" : "sse" } };
    } });
    await app.bootstrap(); app.connectLive(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.some(r => r.url.pathname === "/api/updates"), localHost);
    assert.equal(requests.every(r => r.url.origin === (localHost ? "http://localhost:3000" : "https://orbit.test")), true);
  }
  assert.equal(streams.length, 1);
  assert.match(streams[0], /^\/api\/events\?/);
});

test("a voice track without a network route offers retry and removes the warning after recovery", () => {
  const { app, element } = fixture();
  app.bind(); app.chooseDrafts(null);
  Object.assign(app.state, { connected: true, view: "voice", voiceRoom: "global", peerId: "peer-you",
    voiceMembers: [{ peerId: "peer-you", name: "A" }, { peerId: "peer-other", name: "B" }] });
  const pc = { signalingState: "stable", connectionState: "new", iceGatheringState: "gathering", localDescription: { sdp: "v=0\r\n" } };
  app.voicePeers.set("peer-other", pc);
  app.renderVoice();
  assert.match(element("#voiceTabStatus").textContent, /Connecting/);
  assert.equal(element(".voice-wave").classList.contains("is-active"), false);
  assert.equal(element("#voiceTabRetry").classList.contains("hidden"), true);
  pc.iceGatheringState = "complete"; app.renderVoice();
  assert.match(element("#voiceTabStatus").textContent, /No voice connection/);
  assert.equal(element("#voiceTabRetry").classList.contains("hidden"), false);
  assert.equal(element("#voiceDock").classList.contains("voice-warning"), true);
  pc.connectionState = "connected"; app.renderVoice();
  assert.match(element("#voiceTabStatus").textContent, /Voice connected/);
  assert.equal(element("#voiceTabRetry").classList.contains("hidden"), true);
  assert.equal(element(".voice-wave").classList.contains("is-active"), true);
  pc.connectionState = "failed"; pc.localDescription.sdp += "a=candidate:1\r\n"; app.renderVoice();
  assert.match(element("#voiceTabStatus").textContent, /reconnecting/);
  app.voicePeers.clear(); app.state.voiceMembers = []; app.renderVoice();
  assert.match(element("#voiceTabStatus").textContent, /Waiting/);
  assert.equal(element("#voiceTabRetry").classList.contains("hidden"), true);
});

test("guest DMs show one sign-in invitation and leave the public navigation accessible", () => {
  for (const compact of [false, true]) {
    const { app, element } = fixture({ compact });
    app.bind(); app.chooseDrafts(null); app.state.loading = false;
    app.setView("dms");
    assert.equal(element(".app-shell").classList.contains("dm-mode"), false);
    assert.equal(element(".app-shell").classList.contains("dm-list-open"), false);
    assert.equal(element("#dmSidebarBody").innerHTML, "");
    assert.equal((element("#messageList").innerHTML.match(/data-open-auth/g) || []).length, 1);
    assert.match(element("#messageList").innerHTML, /Explore public rooms/);
  }
});

test("Explore shows real unread counts, mentions, drafts and shared songs without replacing room cards", () => {
  const { app, element } = fixture();
  app.bind(); app.chooseDrafts(null); app.state.loading = false;
  app.setView("discover");
  const cards = element("#homeRooms").innerHTML;
  app.state.unread.music = 5; app.state.mentions.music = 2;
  app.drafts.music = "Listening now";
  app.renderRoomList();
  assert.match(element("#spaceList").innerHTML, /<small class="space-indicators">.*?draft-mark.*?mention-badge.*?unread-badge.*?<\/small>/,
    "the sidebar keeps multiple badges together below the full room name");
  const badges = element("#homeBadges-music");
  assert.match(badges.innerHTML, /Draft saved/);
  assert.match(badges.innerHTML, /2 unread mentions/);
  assert.match(badges.innerHTML, /5 unread messages/);
  assert.equal(element("#homeBadges-global").innerHTML, "");
  app.updateMusic({ title: "<Midnight Arcade>", url: "https://orbit.test/media/midnight-arcade.wav" });
  assert.equal(element("#homeNote-music").textContent, "♫ <Midnight Arcade>");
  assert.equal(element("#homeRooms").innerHTML, cards);
  app.updateMusic(null);
  assert.equal(element("#homeNote-music").textContent, "Share your soundtrack");
  app.state.unread = {}; app.state.mentions = {}; delete app.drafts.music;
  app.renderRoomList();
  assert.equal(badges.innerHTML, "");
});

test("an open popup follows remote friend acceptance and does not revive a profile after a privacy change", async () => {
  const prior = deferred();
  const data = { profile: { id: "friend", name: "Mira", bio: "My garden", online: true }, friendship: "outgoing" };
  let reply = data;
  const { app, element, requests } = fixture({ request(record) {
    if (record.url.pathname === "/api/profile") return reply;
  } });
  app.bind(); app.state.profile = { id: "me", name: "Sam" };
  // The simple DOM fixture does not parse modal markup.
  const root = element("#profilePopupRoot"); root.dataset.popupRequest = "1";
  await app.openProfilePopup("friend");
  assert.match(element("#modalRoot").innerHTML, /Cancel request/);
  assert.match(element("#modalRoot").innerHTML, /My garden/);
  reply = { ...data, friendship: "friends" };
  app.receiveLiveEvent({ type: "social" });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(element("#modalRoot").innerHTML, /profilePopupMessage/);
  assert.doesNotMatch(element("#modalRoot").innerHTML, /Cancel request/);
  const before = requests.length;
  app.receiveLiveEvent({ type: "profile", profileId: "other" });
  assert.equal(requests.length, before, "unrelated profile edits leave the open popup alone");
  reply = prior.promise;
  const stale = app.refreshProfilePopup("friend");
  await new Promise(resolve => setImmediate(resolve));
  reply = mockHttp({ error: "This profile is private." }, { status: 403 });
  app.receiveLiveEvent({ type: "profile", profileId: "friend" });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.innerHTML, /This profile is private/);
  assert.doesNotMatch(root.innerHTML, /My garden|profilePopupMessage/);
  assert.equal(element("#modalTitle").textContent, "Profile");
  prior.resolve(data);
  await stale;
  assert.match(root.innerHTML, /This profile is private/);
  assert.doesNotMatch(element("#modalRoot").innerHTML, /Cancel request/, "an older request must not reopen the popup");
});

test("the empty inbox offers People and friend codes until there is a friend to invite", () => {
  const { app, element } = fixture({ compact: true });
  app.bind(); app.chooseDrafts(null); app.state.loading = false;
  app.state.profile = { id: "me", name: "Kai" };
  const social = { signedIn: true, friendCode: "TC-12345678", friends: [], conversations: [] };
  app.applySocial(social); app.setView("dms");
  const inbox = element("#dmSidebarBody");
  assert.match(inbox.innerHTML, /data-find-people/);
  assert.match(inbox.innerHTML, /TC-12345678/);
  assert.doesNotMatch(inbox.innerHTML, /data-new-group/);
  app.applySocial({ ...social, friends: [{ id: "friend", name: "Mira" }] });
  assert.match(inbox.innerHTML, /data-new-group/);
  assert.match(inbox.innerHTML, /data-dm-friend="friend"/);
  assert.doesNotMatch(inbox.innerHTML, /dm-intro/);
});
