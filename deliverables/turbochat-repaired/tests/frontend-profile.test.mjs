import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import vm from "node:vm";

const source = await readFile(new URL("../app.js", import.meta.url), "utf8");
const entry = "bind(); renderMessages(); updateIdentity(); start();";
assert.ok(source.includes(entry), "The profile test harness replaces only the startup call.");
const exported = "safeAvatarUrl, avatarHtml, profileAvatarHtml, profileBadgeChipsHtml, profileBadgeLabel, accountDateHtml, safeAccentColor, profilePopupBody, friendshipControlsHtml, applyProfileLiveEvent, prepareProfileImage, typingPeers, renderTyping";
const testSource = source.replace(entry, `globalThis.app = { state, social: state.social, ${exported} };`);

function makeHarness() {
  const nodes = new Map();
  let activeElement = null;
  class FakeFileReader {
    readAsDataURL(file) { this.result = file.result; queueMicrotask(() => this.onload?.()); }
  }
  class FakeImage {
    set src(value) {
      this._src = value;
      queueMicrotask(() => {
        if (this._fail) this.onerror?.();
        else { this.naturalWidth = this._width ?? 800; this.naturalHeight = this._height ?? 600; this.onload?.(); }
      });
    }
    get src() { return this._src; }
  }
  const makeNode = selector => {
    const classes = new Set();
    const node = {
      selector, value: "", textContent: "", innerHTML: "", style: { setProperty() {} }, dataset: {}, disabled: false, checked: false, isConnected: true,
      classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name), toggle(name, enabled) { if (enabled ?? !classes.has(name)) classes.add(name); else classes.delete(name); } },
      setAttribute() {}, getAttribute() { return ""; }, removeAttribute() {}, addEventListener() {}, focus() { activeElement = node; },
      querySelector: child => nodes.get(child) || null, querySelectorAll: () => []
    };
    return node;
  };
  const context = vm.createContext({
    location: { hostname: "orbit.test", protocol: "https:", port: "", origin: "https://orbit.test", pathname: "/", search: "" },
    history: { replaceState() {} },
    localStorage: { getItem: () => null, setItem() {} },
    crypto: { randomUUID }, URL, URLSearchParams, console, Event, AbortController, btoa, atob, TextDecoder, TextEncoder, Intl,
    FileReader: FakeFileReader, Image: FakeImage,
    document: {
      get activeElement() { return activeElement; },
      createElement(tag) { return { tagName: String(tag).toUpperCase() }; },
      querySelector: selector => { if (!nodes.has(selector)) nodes.set(selector, makeNode(selector)); return nodes.get(selector); },
      querySelectorAll: () => [], addEventListener() {}
    },
    window: { addEventListener() {} }, navigator: {},
    setTimeout: (callback, delay) => { void callback; void delay; return 1; }, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, fetch: async () => ({ ok: true, status: 200, json: async () => ({}) })
  });
  vm.runInContext(testSource, context, { filename: "app.js" });
  return { app: context.app, node: selector => context.document.querySelector(selector) };
}

test("avatar URLs are restricted to safe managed, data, and web URLs", () => {
  const { app } = makeHarness();
  assert.equal(app.safeAvatarUrl("/api/profile-image/0123456789abcdef"), "/api/profile-image/0123456789abcdef");
  assert.equal(app.safeAvatarUrl("https://cdn.example/avatar.png"), "https://cdn.example/avatar.png");
  assert.equal(app.safeAvatarUrl("http://cdn.example/avatar.png"), "http://cdn.example/avatar.png");
  assert.equal(app.safeAvatarUrl("data:image/png;base64,iVBORw0KGgo="), "data:image/png;base64,iVBORw0KGgo=");
  for (const unsafe of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "vbscript:msgbox(1)", "/api/profile-image/../../secret", "/api/profile-image/not-hex", "/relative/avatar.png", "//evil.test/avatar.png", "not a url"]) {
    assert.equal(app.safeAvatarUrl(unsafe), "", `unsafe avatar URL rejected: ${unsafe}`);
  }
});

test("the reusable avatar component renders images, emoji fallbacks, presence, and escaped labels", () => {
  const { app } = makeHarness();
  const fallback = app.avatarHtml({ name: "Maya", emoji: "🌙" }, { className: "avatar", profileId: "p1" });
  assert.match(fallback, /class="avatar-wrap avatar"/);
  assert.match(fallback, /data-profile-id="p1"/);
  assert.match(fallback, /role="button" tabindex="0"/);
  assert.match(fallback, /aria-label="Open Maya's profile"/);
  assert.match(fallback, /class="avatar-fallback" aria-hidden="true">🌙</);
  assert.equal(fallback.includes("<img"), false, "emoji fallback has no image when no avatar exists");
  const image = app.avatarHtml({ name: "Maya", emoji: "🌙", avatarUrl: "/api/profile-image/0123456789abcdef" }, { className: "avatar", size: "md", presence: '<i class="dm-presence online"></i>' });
  assert.match(image, /class="avatar-wrap avatar has-avatar avatar-md"/);
  assert.match(image, /<img class="avatar-img" src="\/api\/profile-image\/0123456789abcdef" alt="" loading="lazy" decoding="async" data-avatar-image>/);
  assert.match(image, /class="avatar-fallback" aria-hidden="true">🌙</, "the emoji fallback is always ready behind the image");
  assert.match(image, /<i class="dm-presence online"><\/i>/);
  assert.equal(image.includes("data-profile-id"), false, "non-interactive contexts do not add button roles");
  const unsafe = app.avatarHtml({ name: '<b>"Maya"</b>', emoji: "<", avatarUrl: "javascript:alert(1)" }, { className: "avatar", profileId: '" onclick="x' });
  assert.equal(unsafe.includes("javascript:"), false);
  assert.equal(unsafe.includes("<b>"), false);
  assert.match(unsafe, /aria-label="Open &lt;b&gt;&quot;Maya&quot;&lt;\/b&gt;'s profile"/);
  const profilePicture = app.profileAvatarHtml({ name: "Maya", emoji: "✦", avatarUrl: "/api/profile-image/0123456789abcdef" }, "xl");
  assert.match(profilePicture, /class="avatar-wrap profile-picture xl has-avatar"/);
});

test("badge chips separate cosmetic and trusted badges and include accessible descriptions", () => {
  const { app } = makeHarness();
  assert.equal(app.profileBadgeLabel("night-owl"), "Night owl");
  assert.equal(app.profileBadgeLabel("unknown-badge"), "unknown-badge");
  const html = app.profileBadgeChipsHtml(["supporter", "verified", "supporter", "<badge>"]);
  assert.equal((html.match(/cosmetic-badge/g) || []).length, 1, "duplicate cosmetic badges collapse to one");
  assert.match(html, /class="profile-badge cosmetic-badge"[^>]*title="Shows support for TurboChat with a cosmetic badge\."[^>]*aria-label="Supporter: Shows support for TurboChat with a cosmetic badge\."/);
  assert.match(html, /class="profile-badge trusted-badge"[^>]*title="Identity confirmed by TurboChat staff\."[^>]*aria-label="Verified: Identity confirmed by TurboChat staff\."/);
  assert.match(html, /tabindex="0"/);
  assert.match(html, /&lt;badge&gt;/);
  assert.equal(html.includes("<badge>"), false);
});

test("account dates show real dates, privacy labels, and unknown-date fallbacks", () => {
  const { app } = makeHarness();
  assert.match(app.accountDateHtml({ createdAt: "2020-05-06T12:00:00.000Z" }, true), /2020/);
  assert.match(app.accountDateHtml({ createdAt: "", accountAgeHidden: true }, false), /Private/);
  assert.match(app.accountDateHtml({ createdAt: "" }, true), /Date unavailable/);
  assert.match(app.accountDateHtml({ createdAt: "" }, false), /Not available/);
  assert.equal(app.accountDateHtml({ createdAt: "not-a-date" }, true).includes("Invalid Date"), false);
  assert.equal(app.safeAccentColor("#12ab34"), "#12ab34");
  assert.equal(app.safeAccentColor("red;background:url(x)"), "#8f80ff");
});

test("profile popup markup hides private fields and never renders unsafe image URLs", () => {
  const { app } = makeHarness();
  app.state.profile = { id: "viewer", name: "Viewer" };
  const data = {
    profile: {
      displayName: "Alice <script>alert(1)</script>", username: "alice", pronouns: "she/her", emoji: "🌙",
      avatarUrl: "/api/profile-image/0123456789abcdef", bannerUrl: "javascript:alert(1)", accentColor: "red;background:url(javascript:x)",
      bio: "Line one\nLine two <b>bold</b>", badges: ["supporter", "verified"], onlineHidden: true, mutualServersHidden: true,
      accountAgeHidden: true, createdAt: "", privacy: { allowFriendRequests: false, profileVisibility: "public" }
    },
    friendship: "none", online: false, mutualServers: [], mutualServersHidden: true, requestId: ""
  };
  const html = app.profilePopupBody("p1", data, "token-1");
  assert.equal(html.includes("<script>"), false);
  assert.match(html, /Alice &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(html.includes("javascript:"), false, "unsafe banner URLs are not rendered");
  assert.match(html, /--profile-accent:#8f80ff/, "unsafe accent colors fall back to the default");
  assert.match(html, /data-profile-id="p1" data-popup-request="token-1"/);
  assert.match(html, /<img class="avatar-img" src="\/api\/profile-image\/0123456789abcdef"/);
  assert.match(html, /Status hidden/);
  assert.match(html, /<dt>Status<\/dt><dd class="privacy-muted">Hidden<\/dd>/);
  assert.match(html, /<dt>Member since<\/dt><dd class="privacy-muted">Private<\/dd>/);
  assert.match(html, /Shared servers are private\./);
  assert.match(html, /This account is not accepting friend requests\./);
  assert.equal(html.includes('data-profile-action="request"'), false, "the Add friend button is hidden when requests are off");
  assert.match(html, /data-profile-action="block"/);
  assert.match(html, /profile-badge cosmetics?/);
  assert.match(html, /profile-badge trusted-badge/);
  assert.match(html, /Line one\nLine two &lt;b&gt;bold&lt;\/b&gt;/);
  assert.equal(html.includes("Mutual servers</h4>"), true);
  assert.equal(html.includes("Profile Test Space"), false);
  const noHiddenBlock = app.profilePopupBody("p1", { ...data, mutualServersHidden: false, profile: { ...data.profile, onlineHidden: false, badges: [] } }, "token-2");
  assert.equal(noHiddenBlock.includes("Mutual servers</h4>"), false, "empty mutual server sections stay hidden");
});

test("friendship controls map every state to the right actions and opaque IDs", () => {
  const { app } = makeHarness();
  app.state.profile = { id: "viewer", name: "Viewer" };
  app.state.social = { outgoingRequests: [{ id: "req-out-1", to: { id: "p1" } }], incomingRequests: [{ id: "req-in-1", from: { id: "p1" } }] };
  const request = app.friendshipControlsHtml("none", "p1", { privacy: {} });
  assert.match(request, /data-profile-action="request"[^>]*>Add friend</);
  assert.match(request, /data-profile-action="block"/);
  assert.match(app.friendshipControlsHtml("none", "p1", { privacy: { allowFriendRequests: false } }), /not accepting friend requests/);
  const outgoing = app.friendshipControlsHtml("outgoing", "p1", {});
  assert.match(outgoing, /data-profile-action="cancel" data-request-id="req-out-1"/);
  assert.match(outgoing, /data-profile-action="block"/, "outgoing requests can still be blocked");
  const incoming = app.friendshipControlsHtml("incoming", "p1", {});
  assert.match(incoming, /data-profile-action="accept" data-request-id="req-in-1"/);
  assert.match(incoming, /data-profile-action="decline" data-request-id="req-in-1"/);
  assert.match(incoming, /data-profile-action="block"/, "incoming requests can be blocked from the popup");
  const friends = app.friendshipControlsHtml("friends", "p1", {});
  assert.match(friends, /data-profile-action="remove"/);
  assert.match(friends, /data-profile-action="block"/);
  assert.match(app.friendshipControlsHtml("blocked-by-you", "p1", {}), /data-profile-action="unblock"/);
  assert.match(app.friendshipControlsHtml("blocked", "p1", {}), /not available/);
  const popup = app.profilePopupBody("p1", { profile: { displayName: "Briar", onlineHidden: false }, friendship: "friends", online: true, mutualServers: [{ name: "Shared <Space>", emoji: "✳" }], mutualServersHidden: false }, "tok");
  assert.match(popup, /id="profilePopupMessage"/, "friends get a message control");
  assert.match(popup, /Shared &lt;Space&gt;/);
  assert.match(popup, /data-profile-action="remove"/);
  assert.equal(popup.includes("not accepting friend requests"), false);
});

test("live profile events update cached messages, friends, DMs, members, and servers without a reload", () => {
  const { app } = makeHarness();
  app.state.profile = { id: "viewer", name: "Viewer" };
  app.state.view = "discover";
  app.state.social = { signedIn: true, friends: [{ id: "p1", name: "Old", emoji: "✦", avatarUrl: "" }], blocked: [], incomingRequests: [], outgoingRequests: [], conversations: [{ id: "dm-1", type: "dm", name: "Old", emoji: "✦", avatarUrl: "", members: [{ id: "p1", name: "Old", emoji: "✦", avatarUrl: "" }, { id: "viewer", name: "Viewer", you: true, emoji: "✦", avatarUrl: "" }] }] };
  app.state.messages = { global: [{ id: "m1", profileId: "p1", user: "Old", emoji: "✦", avatarUrl: "", text: "Hi" }] };
  app.state.members = [{ id: "p1", name: "Old", emoji: "✦", avatarUrl: "", registered: true }];
  app.state.servers = [{ id: "s1", members: [{ id: "p1", name: "Old", emoji: "✦", avatarUrl: "" }] }];
  app.applyProfileLiveEvent({ type: "profile", profileId: "p1", name: "New Name", emoji: "🌙", avatarUrl: "/api/profile-image/abcdef0123456789" });
  assert.equal(app.state.messages.global[0].user, "New Name");
  assert.equal(app.state.messages.global[0].avatarUrl, "/api/profile-image/abcdef0123456789");
  assert.equal(app.state.social.friends[0].name, "New Name");
  assert.equal(app.state.social.friends[0].avatarUrl, "/api/profile-image/abcdef0123456789");
  assert.equal(app.state.social.conversations[0].name, "New Name");
  assert.equal(app.state.social.conversations[0].avatarUrl, "/api/profile-image/abcdef0123456789");
  assert.equal(app.state.social.conversations[0].members[0].emoji, "🌙");
  assert.equal(app.state.members[0].name, "New Name");
  assert.equal(app.state.servers[0].members[0].avatarUrl, "/api/profile-image/abcdef0123456789");
});

test("typing indicators render peer avatars with the existing text", () => {
  const { app, node } = makeHarness();
  app.typingPeers.set("u1", { name: "Mayan", emoji: "🌙", avatarUrl: "/api/profile-image/0123456789abcdef", profileId: "p1" });
  app.renderTyping();
  const indicator = node("#typingIndicator");
  assert.match(indicator.innerHTML, /typing-avatars/);
  assert.match(indicator.innerHTML, /data-avatar-image/);
  assert.match(indicator.innerHTML, /Mayan is typing…/);
  assert.match(indicator.textContent, /Mayan is typing/);
  app.typingPeers.set("u2", { name: "Briar", emoji: "✦", avatarUrl: "" });
  app.renderTyping();
  assert.match(indicator.innerHTML, /Mayan, Briar are typing…/);
  app.typingPeers.clear();
  app.renderTyping();
  assert.equal(indicator.textContent, "");
});

test("client image preparation accepts supported formats and rejects invalid or oversized files", async () => {
  const { app } = makeHarness();
  await assert.rejects(() => app.prepareProfileImage({ type: "image/svg+xml", name: "vector.svg", size: 120 }, "avatar"), /PNG, JPEG, WebP, or GIF/);
  await assert.rejects(() => app.prepareProfileImage({ type: "image/png", name: "huge.png", size: 13 * 1024 * 1024 }, "avatar"), /under 12 MB/);
  await assert.rejects(() => app.prepareProfileImage({ type: "image/gif", name: "animation.gif", size: 500 * 1024, result: `data:image/gif;base64,${Buffer.alloc(400 * 1024, 1).toString("base64")}` }, "avatar"), /larger than 384 KB/);
  const png = `data:image/png;base64,${Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64").toString("base64")}`;
  const prepared = await app.prepareProfileImage({ type: "image/png", name: "tiny.png", size: 68, result: png }, "avatar");
  assert.equal(prepared.dataUrl, png, "without canvas support a small valid image passes through");
  assert.equal(prepared.type, "image/png");
  assert.ok(prepared.size <= 384 * 1024);
  await assert.rejects(() => app.prepareProfileImage({ type: "image/png", name: "large.png", size: 400 * 1024, result: `data:image/png;base64,${Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64"), Buffer.alloc(400 * 1024, 1)]).toString("base64")}` }, "avatar"), /cannot resize|too large/i);
});
