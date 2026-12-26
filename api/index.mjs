import { createApiHandler } from "../lib/hosted-api.mjs";
import { createRedisStore, redisConfig } from "../lib/redis-store.mjs";

// One Vercel Function serves every /api/* route. Storage lives in Upstash Redis
// through its REST API, so no warm instance holds the only copy of the chat.
let cached = null;
let cachedHandler = null;

function handlerFor(config) {
  if (!cachedHandler || cached.url !== config.url || cached.token !== config.token || cached.prefix !== config.prefix) {
    cached = { url: config.url, token: config.token, prefix: config.prefix };
    cachedHandler = createApiHandler(() => createRedisStore(config));
  }
  return cachedHandler;
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

export async function fetch(request) {
  const config = redisConfig();
  if (!config) {
    return json(503, {
      ok: false,
      service: "orbit-vercel",
      release: "turbochat-21",
      error: "Chat storage is not connected. Add Upstash Redis to this Vercel project, then redeploy."
    });
  }
  return handlerFor(config)(request);
}

export default { fetch };
