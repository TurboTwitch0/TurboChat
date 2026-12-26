import { createServer } from "node:http";
import { once } from "node:events";

// A tiny local stand-in for the Upstash Redis REST API. It implements only the
// commands used by lib/redis-store.mjs so tests and local Vercel runs need no account.
export async function createFakeUpstash({ token = "test-upstash-token", port = 0 } = {}) {
  const records = new Map(), counts = new Map();
  let now = Date.now();
  const live = key => {
    const entry = records.get(key);
    if (entry && entry.expiresAt <= now) { records.delete(key); return null; }
    return entry || null;
  };
  const globToRegExp = pattern => {
    let source = "^";
    for (let index = 0; index < pattern.length; index++) {
      const char = pattern[index];
      if (char === "\\") { index++; if (index < pattern.length) source += pattern[index].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
      else if (char === "*") source += ".*";
      else if (char === "?") source += ".";
      else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(source + "$");
  };
  const execute = command => {
    const [name, ...args] = command;
    counts.set(name, (counts.get(name) || 0) + 1);
    if (name === "MGET") return args.map(key => live(key)?.value ?? null);
    if (name === "GET") return live(args[0])?.value ?? null;
    if (name === "SET") {
      if (args.includes("NX") && live(args[0])) return null;
      const pxIndex = args.indexOf("PX");
      const ttl = pxIndex >= 0 ? Number(args[pxIndex + 1]) : NaN;
      records.set(args[0], { value: String(args[1]), expiresAt: Number.isFinite(ttl) && ttl > 0 ? now + ttl : Infinity });
      return "OK";
    }
    if (name === "DEL") return live(args[0]) ? (records.delete(args[0]) ? 1 : 0) : 0;
    if (name === "SCAN") {
      const matchIndex = args.indexOf("MATCH");
      const matcher = globToRegExp(matchIndex >= 0 ? args[matchIndex + 1] : "*");
      const keys = [...records.keys()].filter(key => live(key) && matcher.test(key)).sort();
      return ["0", keys];
    }
    if (name === "EVAL") {
      const script = String(args[0] || "");
      const key = args[2];
      if (script.includes("SET") && args[1] === 2) {
        if (live(key)?.value !== args[4]) return 0;
        records.set(args[3], { value: args[5], expiresAt: Infinity });
        return 1;
      }
      if (script.includes("DEL")) {
        // Compare-and-delete script used to release a lock.
        const entry = live(key);
        if (entry && entry.value === String(args[3])) { records.delete(key); return 1; }
        return 0;
      }
      // The rate-limit script increments one key and starts its millisecond window.
      const windowMs = Number(args[3]);
      const entry = live(key);
      const count = (entry ? Number(entry.value) : 0) + 1;
      const expiresAt = entry ? entry.expiresAt : now + windowMs;
      records.set(key, { value: String(count), expiresAt });
      return [count, expiresAt - now];
    }
    throw new Error(`ERR unknown command '${name}'`);
  };
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401, { "content-type": "application/json" }); response.end(JSON.stringify({ error: "unauthorized" })); return;
    }
    let raw = "";
    try { for await (const chunk of request) raw += chunk; const command = JSON.parse(raw); if (!Array.isArray(command)) throw new Error("command must be an array"); }
    catch { response.writeHead(400, { "content-type": "application/json" }); response.end(JSON.stringify({ error: "bad command" })); return; }
    try {
      const result = execute(JSON.parse(raw));
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ result }));
    } catch (error) {
      response.writeHead(400, { "content-type": "application/json" }); response.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(port, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, token, records, counts,
    advance(ms) { now += ms; },
    close: () => new Promise(resolve => server.close(resolve))
  };
}
