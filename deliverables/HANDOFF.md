# TurboChat handoff

Use the [repository root](../) for development. The [latest verification notes](latest/CHECKS.md) cover the illustrated interface, navigation and reliability update.

[Source ZIP](latest/TurboChat-source.zip) · [Patch for 25ed7f4](latest/TurboChat-25ed7f4.patch) · [Checksums](latest/SHA256SUMS.txt) · [Desktop](latest/TurboChat-desktop.png) · [Phone](latest/TurboChat-phone.png) · [Gallery](latest/TurboChat-screens.html)

## Archived profile repair

The following notes preserve the earlier Freebuff handoff. Its workspace paths, extracted copy, screenshots and test counts refer to that earlier version.

## Repaired project for future development

Use this persistent directory:

`/workspace/chats/426d6fc6ea304db86d432d11/deliverables/turbochat-repaired`

It is an extracted copy of the verified source ZIP (no `node_modules`, no build output, no test data). Before development, run:

```bash
cd /workspace/chats/426d6fc6ea304db86d432d11/deliverables/turbochat-repaired
npm ci
npm test
npm run build
```

The live working repair copy in this VM is `/tmp/turbochat-repair` (git repo, baseline commit `c3d5317`, all repair changes uncommitted). `/tmp` is temporary; the directory above and the ZIP are the durable handoff.

The original working tree at `/workspace/chats/426d6fc6ea304db86d432d11` was not modified. Only the new `deliverables/` folder and the updated gitignored `dist/turbochat-profile-repair.patch` were added.

## Deliverables

| File | Purpose |
| --- | --- |
| `turbochat-repaired-source.zip` | Complete repaired source (43 files, includes all prior TurboChat improvements; excludes `node_modules`, `.git`, `.vercel`, `dist`, data, secrets, temp files) |
| `turbochat-repaired-source.zip.sha256` | ZIP checksum |
| `turbochat-profile-repair.patch` | Final verified patch against baseline commit `c3d5317` (18 files) |
| `turbochat-profile-repair.patch.sha256` | Final patch checksum |
| `preserved/turbochat-profile-repair.patch` | The earlier patch preserved before this pass (SHA-256 `880136fd70e4c7272d9163dfdd424403987be733d7c61682c93fc8ca0110e1fa`) |
| `turbochat-repaired/` | Extracted persistent copy of the verified source ZIP |
| `browser-evidence/` | Real-browser screenshots from this verification pass |
| `HANDOFF.md` | This file |

Checksums:

- Final patch: `e37c9f0c0ecf7500d28b063e2d25967d17ae26dcc25e7fc1fdb7a760161acf32`
- Final ZIP: `c6a45978ef20de9e95ae7616a601a834534345feb29138228324f80a5f4579c1`

## Fixes added in this pass

1. Profile image responses now use `Cache-Control: no-store` in both `server.js` and `lib/hosted-api.mjs`. A browser can no longer show a cached private banner after a block, a privacy change, or sign-out. Previously the header was `private, max-age=3600`.
2. Local static file serving in `server.js` now supports HTTP Range requests (`Accept-Ranges: bytes`, `206 Partial Content`, content ranges, suffix ranges, `416` for invalid ranges). This fixes missing audio duration and a non-working seek bar in the Now Playing player.

## Automated verification (fresh ZIP extraction)

| Check | Result |
| --- | --- |
| Extract `turbochat-repaired-source.zip` into a fresh directory | OK |
| `npm ci` | OK (1 package) |
| `npm test` | 249 tests, 249 pass, 0 fail (~18.4 s) |
| `npm run build` | OK (`Static site built in dist/.`) |
| `node --check` on all JS/MJS/CJS files | OK |
| `git apply --check` and `git apply` of final patch on baseline `c3d5317` | OK |
| Diff of patched baseline vs. extracted ZIP tree | Identical (no differences) |
| `git diff --check` in repair copy | Clean |
| `package.json` / `package-lock.json` change | None |

Existing test count is preserved: 233 previous tests plus 16 added tests = 249. No existing assertion was weakened.

## Real-browser verification results

Browser: cloud Chromium via preview, logged-in accounts Avery Quinn, Briar Friend (Avery's friend), and Casey Stranger (not a friend).

- **Remove Avatar / Remove Banner**: clicked both buttons in the profile editor, saved, and reloaded. Both fields became empty, no profile image elements remained, both image records and files were removed from server data, and direct requests to the old image URLs returned 404. The profile button shows the emoji fallback after reload.
- **Uploaded images**: PNG avatar and banner uploads produced WebP files; responses returned `200`, `image/webp`, and `Cache-Control: no-store`.
- **Desktop layouts**: viewed screenshots at 1280×900, 1440×900, and 1920×900. No horizontal overflow; page `scrollWidth` equaled viewport width. Profile editor visible and usable at 1440.
- **Mobile layouts**: viewed screenshots at 320×760, 390×760, and 430×760. No horizontal overflow or off-screen elements. Profile editor renders as a bottom sheet at 390 (388 px content width).
- **Privacy enforcement**:
  - Profile visibility `friends`: stranger API returned `403` ("This profile is private."), banner returned `403`, popup showed "This profile is private" with no banner and no Retry. Friend got `200`, full profile, and loaded banner.
  - Profile visibility `private` plus sign-out: `/api/me` returned no user, banner fetch returned `403`, and the page had no banner image or banner URL in its HTML.
  - `showOnlineStatus` off: account disappeared from the stranger's People list; API returned `online: false`, `onlineHidden: true`.
  - `showMutualServers` off: API returned `mutualServersHidden: true`; popup showed "Shared servers are private."
  - `showAccountAge` off: `createdAt` was empty, popup showed "MEMBER SINCE Private."
  - `allowFriendRequests` off: popup showed "This account is not accepting friend requests." with no Add friend button.
  - Blocking: after Casey blocked Avery through the popup, banner returned `403`, profile returned `403`, no banner images remained in the page, and cache check was a miss. After unblock, banner and profile returned `200`.
- **Image caching privacy**: after a banner loaded once, `fetch(url, {cache: "only-if-cached"})` reported a cache miss. With `no-store`, the banner was never reused from cache across public → friends-only, block/unblock, and public → private + sign-out flows. Every privacy-denied or blocked image request returned `403` with `no-store`.
- **Voice with two browser contexts**: the cloud browser has no audio input device, so real `getUserMedia({audio:true})` returned `NotFoundError: Requested device not found`. I injected a synthetic WebAudio `MediaStream` (different oscillator tone per context) to exercise the full voice pipeline. Results: both clients joined "The World voice", WebRTC `RTCPeerConnection` reached `connected`/ICE `connected`, each received 41–46 inbound RTP audio packets with audio level ≈ 0.05, remote `<audio>` elements had a live track and were playing (`readyState` 4, `paused: false`, `currentTime` advancing). Mute disabled the local audio track and showed the user as muted; deafen muted remote playback for that user only; leaving removed the user from the other participant's list and hid the voice dock.
- **Music playback and player controls**: shared "Neon Postcards" and "Midnight Arcade" from TurboChat Originals. Audio played (`currentTime` advanced), paused correctly, seeked to 10 s / 15 s, volume changed, and switching tracks updated the source. After the Range fix, `duration` was `32.54 s` for Midnight Arcade and `seekable` was `[0, 32.54]`; before the fix duration was `NaN` and seeking was not reliable.

## Remaining limitations

- Real physical microphone capture was not tested because the available cloud browser reports no audio input device. Voice was verified with a synthetic WebAudio stream instead.
- No testing on physical mobile devices; mobile layouts were tested only by resizing the desktop browser viewport.
- Live Vercel/Upstash and live Netlify Blobs deployments were not tested; there are no credentials or deployments for them here.
- The Netlify adapter lacks conditional create and lock primitives that Upstash Redis provides.
- Avatar images are public identity by design; privacy gating applies to banners.
- There is no admin interface for reviewing trusted badges; they are assigned internally only.
- External banner links depend on the third-party host keeping the image available.
- The original `/tmp/turbochat-repair` working copy is uncommitted and lives in `/tmp`; use the persistent `deliverables/turbochat-repaired/` directory or the ZIP for durable development.

## Update — admin review, Netlify locking, image-cache tests

New changes after the original handoff:
- Added admin trusted-badge review endpoints: `GET /api/admin/review` and `POST /api/admin/trusted-badge`. Admin access is granted by an `administrator` trusted badge or by `TURBOCHAT_ADMIN_TOKEN` in the `X-Admin-Token` header. Endpoints list accounts with reviewed trusted badges and grant or revoke trusted badges.
- Added best-effort, warm-instance-only `setIfAbsent`, `deleteIfValue`, `acquireLock`, and `releaseLock` helpers to the Netlify Blobs adapter. Cross-instance races remain possible; Vercel with Upstash Redis is still recommended for atomic claims.
- Added a hosted test that verifies admin authorization, grant, revoke, public visibility, and rejection of cosmetic badges.
- Added `Cache-Control: no-store` assertions for avatar and banner responses in the profile test suite.
- Test total is now 250 passing (was 249). Build passes.

New checksums:
- Patch SHA-256: 22759d4effbf60ff6ac71310d3de6c3f8c406225718630e41e50b79391a60fcc
- ZIP SHA-256: cd1ecb9c8e8158cd9779f6f53b9d50284255080b02cb18f5369e42b3b5a5494b

Remaining limits unchanged: no real microphone or mobile device testing; no live Vercel/Upstash/Netlify deployment test; avatars remain public identity images by design.

## Update — administrative dashboard

New changes:
- Added dedicated admin dashboard (`admin.html`, `admin.js`, `admin.css`) with overview, users, trusted badges, servers, reports, health, storage, audit, settings.
- Added backend admin endpoints: overview, users, user-action, reports, report decision, servers, health, storage, audit, settings, plus user reporting endpoint `/api/reports`.
- Added persistent admin audit logs and reports in local and hosted storage.
- Added moderation fields (warnings, suspensions) and suspension enforcement in login/session handling.
- Added `/api/me` `isAdmin` capability field.
- Added admin navigation link in main app for administrators.
- Added dedicated automated tests in `tests/admin.test.mjs`.
- Test total is now 252 passing (was 250). Build passes.

New checksums:
- Patch SHA-256: 9404d92819895c2618fe195bfc85c27af615c6892ff4461a31b5469b762b04c6
- ZIP SHA-256: e48ab4765489df7b7ef49c4b47acb2fe8c84772d945eb96a09089d8fc2a92407

## Final update

- Admin dashboard browser-tested with token access: overview loaded successfully.
- Mobile layout uses a responsive media query at 760px.
- Tests: 252 passing.
- Build: passed.
- Patch SHA-256: ec5d06c72645b8290831789e304039b2c880cfe9be17e1cb5031d598b70eada0
- ZIP SHA-256: 98353463a4606e77c1e6fdefa25b84b5b340f5ed13c6dfb7cffcd408109fec5f

## Update — Aurora visual polish (Discord-style columns, colorful room art)

New changes:
- Added six hand-authored SVG illustrations in `assets/`: `room-world.svg`, `room-music.svg`, `room-travel.svg`, `room-makers.svg`, `room-lounge.svg`, and `community-art.svg`.
- Discover page: room showcase and the three featured room cards now show illustrated banners; the community card has decorative artwork on the right.
- Chat: flat Discord-style message rows with round avatars, hue-colored usernames, subtle action rows, and a round-avatar member list with presence dots.
- Room welcome screens now use their illustrated room banner (and the community artwork for Direct Messages).
- Sidebar now has a scrollable list plus a Discord-style account panel at the bottom (avatar with presence dot, display name, handle/status, menu dots). It shows the signed-in account or the guest name.
- Server rail uses round icons that morph into rounded squares on hover, with a pill indicator for the active tool.
- Admin dashboard restyled to the same palette: gradient sidebar with active markers, colorful stat cards, readable camelCase-free labels, rounded cards, tables and modal.
- Responsive shell rules were re-asserted at the end of `styles.css` so the new layer does not override the 1100 px, 760 px, 600 px and 380 px breakpoints; the six-tab phone navigation stays on one row.
- Updated theme colors in `manifest.webmanifest` and `index.html`; bumped static asset query versions.
- No server, API, storage, permission, privacy or moderation behavior changed in this pass.

New/updated deliverables:
- `turbochat-repaired-source.zip` — regenerated source archive (61 files).
- `turbochat-aurora-polish.patch` — delta patch that applies on top of the previous repaired tree (the earlier source ZIP); 13 files changed, 1118 insertions, 67 deletions.
- `turbochat-repaired-source.zip.sha256`, `turbochat-aurora-polish.patch.sha256` — updated checksums.
- `turbochat-profile-repair.patch.sha256` — corrected to match the existing unchanged patch file.
- `browser-evidence/aurora-*.png` — screenshots from this visual verification pass.

Checksums:
- ZIP SHA-256: `e8d890265b0f47873654b708df9e5df52d6fcdfef2c5af4fb8bab4cfeb1db231`
- Aurora delta patch SHA-256: `5384fc6972bc9cfe01b9d633bb3c4fa4d53a85068ed6bf7bf28c173b9db322a8`
- Profile patch (file unchanged): `ec5d06c72645b8290831789e304039b2c880cfe9be17e1cb5031d598b70eada0`

Verification:
- SVG XML parse: all 9 SVG files valid.
- `node --check` on `app.js`, `admin.js`, `server.js`: OK.
- `npm run build`: OK (`Static site built in dist/.`).
- `npm test`: 252 tests, 252 pass, 0 fail.
- Delta patch: `git apply --check` and `git apply` on a fresh extraction of the previous repaired tree succeeded; the patched tree is identical to the current repaired directory.
- Browser checks at 1440×900, 390×844 and 320×835: Discover (top, room cards, community band), The World with welcome banner, The World with messages from two guest names, mobile chat, Direct Messages, People, Voice, and Admin overview/users with token access. No horizontal overflow; rail and sidebar hide at mobile widths; API requests returned 200; admin stat labels render as “Registered Accounts”, “Online Members”, etc.

Remaining limitations from this pass:
- The image-generation tool was busy and hit its limit, so the artwork is custom SVG (vector illustration), not raster or AI-generated pictures.
- No live Vercel/Upstash or Netlify deployment was tested; browser checks used the local Node server through the preview URL.
- Test messages were sent only to the local, gitignored `data/` store during browser checks and are not part of the source ZIP.
