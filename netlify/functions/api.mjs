import { getStore } from "@netlify/blobs";
import { createApiHandler } from "../../lib/hosted-api.mjs";

// Optional Netlify adapter. All host-neutral API logic lives in lib/hosted-api.mjs;
// only this thin wrapper imports @netlify/blobs.
export { createApiHandler };

// Netlify Blobs has no conditional-create or cross-instance lock primitive. This
// wrapper adds best-effort, warm-instance-only equivalents so the shared handler
// can use the same code paths as Redis. Cross-instance races remain possible; use
// Vercel with Upstash Redis for atomic username claims and write locks.
function wrapStore(netlifyStore) {
  const locks = new Map();
  const token = () => `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return {
    get: (key, options) => netlifyStore.get(key, options),
    set: (key, value) => netlifyStore.set(key, value),
    setJSON: (key, value) => netlifyStore.setJSON(key, value),
    delete: key => netlifyStore.delete(key),
    list: options => netlifyStore.list(options),
    async setIfAbsent(key, value) {
      const existing = await netlifyStore.get(key);
      if (existing !== null && existing !== undefined) return false;
      await netlifyStore.set(key, String(value));
      return true;
    },
    async deleteIfValue(key, value) {
      const existing = await netlifyStore.get(key);
      if (String(existing) !== String(value)) return false;
      await netlifyStore.delete(key);
      return true;
    },
    async acquireLock(name, ttlMs = 10000) {
      const now = Date.now();
      const existing = locks.get(name);
      if (existing && existing.expiresAt > now) return null;
      const lock = { key: `locks/${name}`, token: token(), expiresAt: now + Math.max(1000, Number(ttlMs) || 10000) };
      locks.set(name, lock);
      return { key: lock.key, token: lock.token };
    },
    async releaseLock(lock) {
      for (const [name, existing] of locks) {
        if (existing.token === lock?.token) {
          locks.delete(name);
          return true;
        }
      }
      return false;
    }
  };
}

const hostedHandler = createApiHandler(options => wrapStore(getStore(options)));
// Netlify can call the function under its /.netlify/functions/api prefix. Rewrite
// only that host-specific prefix here so the shared handler stays host-neutral.
export default function netlifyHandler(request) {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/.netlify/functions/api")) {
    const rewritten = new URL(request.url);
    rewritten.pathname = url.pathname.replace(/^\/.netlify\/functions\/api/, "/api") || "/api";
    return hostedHandler(new Request(rewritten.href, request));
  }
  return hostedHandler(request);
}