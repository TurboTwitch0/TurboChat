// Small storage adapter for Upstash Redis over its REST API. It gives the hosted
// API the get/set/delete/list operations it uses, plus one atomic counter for
// rate limits shared by every Vercel function instance.

const defaultPrefix = "turbochat:v1:";

export function redisConfig(env = process.env) {
  const url = String(env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || "").trim().replace(/\/+$/, "");
  const token = String(env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || "").trim();
  if (!url || !token || !/^https?:\/\//.test(url)) return null;
  const prefix = String(env.TURBOCHAT_REDIS_PREFIX || defaultPrefix);
  return { url, token, prefix: /^[\w:.-]{1,40}$/.test(prefix) ? prefix : defaultPrefix };
}

const globEscape = value => value.replace(/[\\*?[\]]/g, "\\$&");

export function createRedisStore({ url, token, prefix = defaultPrefix, fetchImpl = globalThis.fetch } = {}) {
  if (!url || !token || typeof fetchImpl !== "function") throw new Error("Upstash Redis REST URL and token are required.");
  const base = url.replace(/\/+$/, "");
  const keyOf = key => `${prefix}${key}`;
  const command = async (...args) => {
    let response;
    try {
      response = await fetchImpl(base, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args)
      });
    } catch (error) {
      throw new Error(`The Redis store could not be reached: ${error.message}`);
    }
    if (!response.ok) throw new Error(`The Redis store returned status ${response.status}.`);
    const payload = await response.json();
    if (payload?.error) throw new Error(`The Redis store refused the command: ${payload.error}`);
    return payload?.result ?? null;
  };
  const deleteIfValue = async (key, value) => {
    const script = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
    const result = await command("EVAL", script, 1, keyOf(key), String(value));
    return Number(result) > 0;
  };
  return {
    async get(key, options = {}) {
      const value = await command("GET", keyOf(key));
      if (value === null) return null;
      return options.type === "json" ? JSON.parse(value) : String(value);
    },
    async getMany(keys, options = {}) {
      const values = [];
      // One poll used to make one round trip per account and history record.
      // Keep each REST request bounded, preserving order and missing keys.
      for (let start = 0; start < keys.length; start += 256) {
        const batch = keys.slice(start, start + 256);
        const result = await command("MGET", ...batch.map(keyOf));
        if (!Array.isArray(result) || result.length !== batch.length) throw new Error("The Redis store returned an unexpected multi-key response.");
        for (const entry of result) values.push(entry === null ? null : options.type === "json" ? JSON.parse(entry) : String(entry));
      }
      return values;
    },
    async set(key, value) {
      await command("SET", keyOf(key), String(value));
      return { modified: true };
    },
    async setJSON(key, value) {
      await command("SET", keyOf(key), JSON.stringify(value));
      return { modified: true };
    },
    async setIfAbsent(key, value) {
      const result = await command("SET", keyOf(key), String(value), "NX");
      return result === "OK";
    },
    async deleteIfValue(key, value) {
      return deleteIfValue(key, value);
    },
    async acquireLock(name, ttlMs = 10000) {
      const token = `${Date.now()}-${Math.random().toString(36).slice(2)}-${globalThis.crypto?.randomUUID?.() || ""}`;
      const key = `locks/${name}`;
      const result = await command("SET", keyOf(key), token, "NX", "PX", String(Math.max(1000, Number(ttlMs) || 10000)));
      return result === "OK" ? { key, token } : null;
    },
    async setJSONIfLocked(lock, key, value) {
      // Check ownership at commit time, in the same Redis command as the write.
      // An expired function must not put its older snapshot back into state.
      const script = "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[2], ARGV[2]) return 1";
      const result = await command("EVAL", script, 2, keyOf(lock.key), keyOf(key), lock.token, JSON.stringify(value));
      if (result !== 1) throw Object.assign(new Error("The write timed out. Please retry."), { status: 503 });
      return { modified: true };
    },
    async releaseLock(lock) {
      if (!lock?.key || !lock?.token) return false;
      return deleteIfValue(lock.key, lock.token);
    },
    async delete(key) {
      await command("DEL", keyOf(key));
    },
    async list({ prefix: requested = "" } = {}) {
      const start = keyOf(requested);
      const found = new Set();
      let cursor = "0";
      do {
        const result = await command("SCAN", cursor, "MATCH", `${globEscape(start)}*`, "COUNT", 1000);
        if (!Array.isArray(result) || !Array.isArray(result[1])) throw new Error("The Redis store returned an unexpected list response.");
        cursor = String(result[0]);
        for (const key of result[1]) if (typeof key === "string" && key.startsWith(start)) found.add(key.slice(prefix.length));
      } while (cursor !== "0");
      return { blobs: [...found].map(key => ({ key })) };
    },
    async increment(key, windowMs) {
      // The counter and its expiry are set in one atomic script, so two function
      // instances cannot both start a fresh window or miss each other's count.
      const script = "local count = redis.call('INCR', KEYS[1]) if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end local ttl = redis.call('PTTL', KEYS[1]) if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) ttl = tonumber(ARGV[1]) end return {count, ttl}";
      const result = await command("EVAL", script, 1, keyOf(key), String(windowMs));
      const count = Number(result?.[0]), ttl = Number(result?.[1]);
      if (!Number.isFinite(count) || !Number.isFinite(ttl)) throw new Error("The Redis store returned an unexpected counter response.");
      return { count, resetAt: Date.now() + Math.max(1, ttl) };
    }
  };
}
