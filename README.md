# TurboChat

[TurboChat](https://turbo-chat-five.vercel.app/) is a community chat with public rooms, private parties, servers, voice chat and shared music. Vercel serves the interface and forwards API requests to the existing Netlify service.

## Finding your way around

- **Explore** shows five illustrated public rooms. Select a card to open the room. Use **Chat** to return to your last conversation and **People** to see who is online.
- **Rooms** lets you filter by unread conversations, drafts or rooms you follow. Type a room, topic or server name and use the arrow keys and Enter to open a result. **Mark all read** clears unread badges and leaves drafts intact.
- **Drafts** includes unsent text and unfinished replies for your current account or guest on this device. Previews use only visible messages already loaded from the five featured public rooms. Draft text, private conversations and hidden World history stay out of previews.
- **Find a conversation** opens with ⌘K on Mac or Ctrl+K on Windows and Linux. On a phone, tap the search icon. If you're reading earlier messages, the jump button counts new arrivals and brings you back to the latest message.
- **Now Playing** lets you start a built-in track or direct audio link from Explore. A compact player keeps the same audio playing across views. Use the track title to return to the full player. Desktop controls also support seeking when the source allows it. YouTube and SoundCloud use their own players inside Now Playing.

## Conversation behavior

The create-space menu works on phones and offers community servers, public rooms and private parties. Dismissing a pending creation keeps the accepted space available in your room list without changing your conversation or replacing a newer dialog. A late invitation also respects newer view or channel navigation. During the same visit, open a newly created private party and select Invite to party to recover its invitation; its invite code stays in memory and clears when the account changes. Late results from a previous sign-in session cannot enter the current session. Profile privacy controls can remove an unused account only after password confirmation. A new private party can be removed only by its registered owner when it has no other members or their messages; legacy and shared spaces are protected. Account deletion is refused while messages or server/private-party memberships remain. Local deletion markers are kept in `data/deletions.json`, so retain the whole data directory when backing up the app.

Conversation search refreshes recent history even for rooms with cached live messages. It keeps available matches visible during loading, reports unavailable history, and retries only failed history requests. Search covers recent retained messages, rather than a complete archive; hidden World history remains hidden. Closing search stops further history batches.

Message tools include a searchable emoji picker on desktop and phones, reactions with a visible selected state, and copy-text controls with a manual fallback when clipboard access is blocked. Emoji insert at the cursor without sending or replacing the rest of your draft. Reaction counts update from the server response; failed or unconfirmed requests keep the last known count and show an error. Explicit HTTP/HTTPS links open in a separate tab; message HTML stays escaped and other URL schemes remain plain text.

Message delivery uses an optional `clientMessageId` when bootstrap advertises `features.messageDeliveryIds`. The client reuses it on retry, and the APIs scope its deterministic message ID to the sender and channel. A replay returns the saved message without posting another event; reusing the ID for different normalized text or reply context returns 409. Live events and history refreshes reconcile the optimistic/failed copy. Older APIs and clients continue ordinary messaging without this capability, with the existing unconfirmed-delivery warning.

Hosted delivery records and their ordered history records stay under the existing `messages/<channel>/` prefix, so private-party cleanup still removes both. History reads fetch at most 300 timestamp-key records and return up to 250 distinct messages in creation order, with message IDs breaking equal-time ties. Cleanup removes at most 100 old history records per write after the 300-record threshold, removing corresponding delivery records when no history copy remains. Retries keep the original timestamp and do not move messages to the end. Event cursors remain numeric sequences, independent of message IDs; after the 500-event retention window, polling still refreshes the active room's latest history. No history pagination cursor is added.

The hosted per-delivery queue serializes requests within one function instance. Across instances, stable logical IDs allow history reconciliation, but the installed Blobs SDK has no conditional create: simultaneous first attempts that maliciously reuse an ID with different payloads cannot guarantee which payload wins. This is not a global exactly-once guarantee, and replay protection lasts only while delivery/history records are retained. A message write carrying an invalid, expired or revoked session returns 401 instead of becoming a guest post. That response does not clear cookies or switch client identity, so a late request cannot erase a newer account's session or draft. Users can sign in again or sign out to continue as a guest.

The static build writes content-hashed CSS/JavaScript filenames into its HTML and records their SHA-256 values in `asset-manifest.json`. This keeps the page and assets matched on ordinary loads without clearing browser data. Unhashed script/style URLs and empty legacy `brand.css`/`showcase.css` compatibility files remain available for older pages. No service worker is installed by the app.

## Run

Use Node.js 20 or newer. From this folder, run:

```sh
npm run start:cloud
```

Then open `http://localhost:3001`. The command starts the page, API, events, and voice relay together, and confirms the health endpoint is ready. For a foreground server, use `npm start`.

Run `npm ci`, `npm test`, and `npm run build` before publishing. Tests use isolated local data and in-memory hosted storage, and never create production accounts or send production messages. They cover sign-in errors, session persistence, expiry and logout revocation, private room access, room-switching races, drafts, failed sends, and IME input. Sessions last up to 30 days and local sessions survive server restarts; passwords are stored as salted hashes.

The standalone Node server uses built-in modules. The hosted Netlify API uses `@netlify/blobs`. Local chat creates `data/orbit.json`. Keep that folder on persistent storage to retain accounts, rooms, parties, messages and shared music. The header's online count comes from live presence. The local static server serves only the web app, assets and media, with HTTP byte ranges for seeking in the bundled audio.

The Now Playing room has four computer-generated originals: retro pop, synthwave, dream pop, and ambient pop. Run `npm run music:generate` to recreate the bundled tracks. Share an original or a YouTube, SoundCloud, or direct audio link, then press Play to listen. A repeated confirmation for the same source keeps your current playback. A successful share clears the form if you haven't edited it while waiting.

Voice needs microphone permission and a secure context (HTTPS or localhost). The local Node server uses a room-scoped WebSocket audio relay. The hosted Netlify/Vercel app uses browser WebRTC with STUN and serverless signaling; restrictive networks may require a TURN relay. For public use, run it behind HTTPS as a long-lived Node service with persistent storage. Static hosting alone cannot run the chat API or voice relay.

## Deploy the website on Vercel

Import `https://github.com/TurboTwitch0/TurboChat` in Vercel. The included `vercel.json` builds the static site into `dist` and forwards `/api/*` requests to the existing Orbit service on Netlify. No extra Vercel environment variables are required for this setup.

The frontend can be hosted on Vercel this way, while chat storage and voice signaling continue to run through the Netlify deployment. To move the backend completely to Vercel, the server API and persistent storage need a Vercel-compatible backend deployment.
