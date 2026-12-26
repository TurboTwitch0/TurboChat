# TurboChat UI and reliability update

The [application source](../../) matches commit `8e52438` in [TurboChat PR #3](https://github.com/TurboTwitch0/TurboChat/pull/3). The [binary patch](TurboChat-25ed7f4.patch) applies to its parent `25ed7f42211eb47b0ee10ef3645c96ed7a44c4cc`. Both the patch and the [source ZIP](TurboChat-source.zip) exclude archived material in `deliverables/`.

## See it

[Desktop](TurboChat-desktop.png) · [Phone](TurboChat-phone.png) · [Chat](TurboChat-chat.png) · [Offline gallery](TurboChat-screens.html)

Download the gallery and open it locally in a browser. Select **Compare** for the previous and updated Explore designs. Choose **Phone** or **Desktop** on any screen. The gallery works offline and uses local test accounts. The app ships without those accounts or their chat history.

## Run it

Extract `TurboChat-source.zip` in a clean directory. With Node.js 20 or newer, run these commands from the directory containing `package.json`.

```sh
npm ci
npm test
npm run build
npm start
```

Open http://localhost:3001 on the same computer. The app uses local storage on disk and needs no cloud account for this mode. Open a private window to try a second identity. The source ZIP omits the Git history, old Freebuff handoff files, credentials, user data, installed dependencies and build output.

Alternatively, use `TurboChat-25ed7f4.patch` with a clean checkout at the base commit `25ed7f4`. Run the following commands from that checkout with the patch saved one level above it.

```sh
git apply --check ../TurboChat-25ed7f4.patch
git apply ../TurboChat-25ed7f4.patch
```

The patch includes the illustrations and fonts. Use either the ZIP or the patch. The ZIP already includes every change in the patch.

## What to try

- Start on Explore. Swipe through the room covers, open a room in one tap or preview a voice room before joining. Press Ctrl+K or ⌘K to find a conversation.
- Send a message from a second window. Check live room indicators and the actual online count. A new visitor can read recent public history. Existing choices to hide earlier messages stay in effect.
- Type a room draft, switch to a DM, then use Back. The two composers keep separate drafts. A covered chat on mobile stays unread.
- Try People, a profile, a friend request and a DM. Profile visibility updates when relationships or privacy settings change.
- In Now Playing, start and seek through a song. Try the smaller player while chatting. For voice, use two independent sessions and allow microphone access only when ready.
- The admin dashboard uses administrator sessions. See the [administration instructions](../../README.md#reports-and-administration) before enabling administration. Never place an admin token in a browser bundle.

## Verification

- A fresh ZIP extraction passed `npm ci`, all **271** tests and the build on Node.js 24. Syntax checks and Git whitespace checks passed. The two builds were identical. Applying the binary patch to the clean source yielded the same application files as the ZIP.
- Browser checks covered 147 combinations of screen and viewport width from 320 through 1920 px. A separate check covered long room names with draft, mention and unread indicators at six desktop widths. Automated accessibility checks found no violations of the tested rules across 14 views. Further manual accessibility testing is worthwhile.
- Independent local sessions exercised guest and account navigation, DMs and groups, reports, friendship and privacy changes, keyboard operation, admin permissions, suspension cancellation, filtering, audit history and music playback.
- Two simulated microphone streams exchanged audio through the local relay. The hosted test completed signaling but the managed browser had no usable direct WebRTC route. The failure message, retry with the microphone muted, deafen and leave were checked. Real microphones, physical mobile devices and hosted audio across real networks remain unverified.
- A local Vercel CLI run used the production function with a loopback REST adapter backed by Redis 7. Static assets, headers, routing, audio byte ranges, sign-up, session, message delivery and logout passed. Concurrent request tests preserved eight message events and six presence updates. A conflicting delivery retry was rejected.

## Before production

Use [the Vercel setup guide](../../VERCEL_SETUP.md) for the preview environment and separate Upstash credentials. Verify health, sign-in, cross-browser messaging and voice on the preview before releasing. No live Vercel, Upstash or optional Netlify deployment was tested. Hosted polling still consumes Redis commands, and shared-state writes are serialized on Redis. Heavy traffic needs monitoring. Netlify’s optional lock remains limited to one warm instance. Voice between remote peers depends on their network paths.
