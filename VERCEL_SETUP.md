# Vercel deployment

Vercel hosts the static page and the whole chat API. You do not need Netlify. The API runs in one Vercel Function (`api/index.mjs`) that delegates to the host-neutral handler in `lib/hosted-api.mjs` and keeps its data in Upstash Redis through the Redis REST API. Neither the Vercel function nor the shared handler imports a Netlify package; `@netlify/blobs` is used only by the optional Netlify function.

1. Import this repository in Vercel. `vercel.json` sets the build command to `npm run build`, the output directory to `dist`, the security headers, the `/api/*` function rewrite, and the page fallback.
2. Open the Vercel project, then **Marketplace** (or **Storage**) and add **Upstash for Redis**. Connect a Redis database to this project for Production and Preview.
3. Vercel adds the Redis URL and token to the project as environment variables. The code reads either `KV_REST_API_URL` + `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`. Do not put these values in the repository.
4. Redeploy the project. Environment variables apply only to new deployments.
5. Check that `https://<your-domain>/api/health` returns JSON with `"ok":true`, `"service":"orbit-hosted"`, and `"release":"turbochat-21"`. Then check that `/api/me` returns JSON and that `/api/servers/discover` returns a `servers` list. A 503 answer with "Chat storage is not connected" means the Redis variables are missing from that deployment.

## What is stored

The Redis database holds one `state` record (accounts, rooms, parties, servers, presence, latest events, friendships, friend requests, blocks, and conversations), ordered message records under `messages/<channel>/` (including each direct-message and group conversation ID), delivery records, sessions, email indexes, deletion markers, and separate `profile-images/<id>` records for uploaded avatars and banners. Image records carry an owner ID and kind, never sit inside `state`, and are deleted when replaced or when the account is deleted. Username claims use `usernames/<username>` keys, and registration and profile writes take a short-lived `locks/state-write` lock so concurrent writes serialize across function instances. Server settings, templates, categories, channel order, private channel members, and discovery flags live in each server record in `state`. Deleting a server channel also removes its `messages/<channel>/` records. All keys use the prefix `turbochat:v1:`. Set `TURBOCHAT_REDIS_PREFIX` if this database is shared with another app.

Profiles, privacy, usernames, badges, and image validation have the same rules on Vercel and the local Node server because both import `lib/profile.cjs`. Friend requests, privacy projection, and profile popups work through opaque public profile IDs; hidden fields are removed before responses and live events are built. Friends and private messages have the same rules because both servers import `lib/social.cjs`. Friends, direct messages, private groups, read receipts, and blocks persist in Redis across function instances and devices. Server management has the same rules on both servers because both import `lib/server-manage.cjs`. Owner-only writes return 403 to other members. The backend limits settings, category, channel edit, delete, and reorder writes to 180 per 10 minutes per client address. Uploaded banners are served from `/api/profile-image/<id>` and follow the owner's visibility, friendship, and block rules; uploaded avatars are public identity images and return no profile fields. External banner links load over `https` or `http`; the Content-Security-Policy in `vercel.json` allows those image sources and `data:` previews.

Uploaded images stay outside `state`. The avatar and banner endpoints send `Cache-Control: no-store`. Avatars are public, while each banner request checks the viewer’s access. External image links have the third-party host’s own privacy and caching behavior.

An active hosted page polls about once per second. The adapter batches deletion and history lookups with `MGET` in groups of up to 256 keys. Even two commands per poll can reach about 7,200 commands per active hour, before authentication, heartbeats, voice or writes. Check your actual plan and usage in Upstash. An allowance of 500,000 commands per month can go quickly.

The administrator dashboard uses account sessions. For initial setup only, follow the [server-side token instructions](README.md#reports-and-administration). Keep preview and production data separate by using different databases or disjoint `TURBOCHAT_REDIS_PREFIX` values.

## Limits

- **Rate limits** use atomic Redis counters, so all Vercel function instances share the same limits. A successful sign-in resets only that address's failed sign-in counter. Server management writes share a limit of 180 per 10 minutes. Social writes (friend requests, blocks, groups, conversation settings) share 180 per 10 minutes, and conversation read markers allow 600 per 10 minutes.
- **Voice** uses browser WebRTC with public STUN servers and signaling through `/api/voice/*`. No TURN server is configured, so restrictive networks may block voice. Microphone access requires HTTPS.
- **Updates** use `/api/updates`. Hosted bootstrap selects polling even on localhost. The standalone Node server selects Server-Sent Events and its WebSocket relay.
- **Requests and uploads** keep the ordinary 64 KB JSON limit for chat and most routes. `POST /api/profile` allows up to 1.6 MB, profile saves allow 30 attempts per 10 minutes per client address, decoded avatars allow 384 KB, and decoded banners allow 600 KB. Only PNG, JPEG, WebP, and GIF are accepted, checked by file signature on the server.
- **Shared state** uses one record. The hosted Redis handler takes a 15-second lease before reading for a write. A Lua check rejects snapshot writes if another caller now owns that lease. Contending instances back off for up to five seconds before returning a busy response. Username claims use atomic conditional creation. The lease protects overlapping updates and conflicting first sends under normal operation. The snapshot still limits throughput. Message history, delivery, profile images and auth records are separate operations. An interruption can leave partial data. Use a stable delivery ID when retrying a message.

## Test the Vercel runtime locally

```sh
npx vercel dev --local
```

`--local` needs no Vercel login. To use a real Redis database, put the Redis variables in an untracked `.env.local` file or pass them in the shell. Without them, `/api/*` answers 503 with a storage message; the static page still loads.
