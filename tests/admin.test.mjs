import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createApiHandler } from "../lib/hosted-api.mjs";

function memoryStore() {
  const records = new Map();
  const db = { users: [], messages: {}, rooms: [], parties: [], servers: [], music: null, events: [], presence: {}, voicePeers: {}, adminAudit: [], reports: [] };
  const store = {
    records,
    async get(key, options = {}) { const value = records.get(key); if (value === undefined) { if (key === "state") return JSON.parse(JSON.stringify(db)); return null; } return options.type === "json" ? JSON.parse(value) : String(value); },
    async set(key, value) { records.set(key, String(value)); return { modified: true }; },
    async setJSON(key, value) { if (key === "state") Object.assign(db, JSON.parse(JSON.stringify(value))); else records.set(key, JSON.stringify(value)); return { modified: true }; },
    async delete(key) { records.delete(key); },
    async list({ prefix = "" } = {}) { return { blobs: [...records.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }; },
    async increment() { return { count: 1, resetAt: Date.now() + 1000 }; }
  };
  return store;
}

function backend() {
  const store = memoryStore();
  const handler = createApiHandler(() => store);
  return { handler, store };
}

async function register(handler, name) {
  const response = await handler(new Request("https://orbit.test/api/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.10" },
    body: JSON.stringify({ name, email: `${name.toLowerCase().replace(/\s+/g, "")}-${randomUUID()}@example.invalid`, password: "isolated-profile-password" })
  }));
  assert.equal(response.status, 201);
  const data = await response.json();
  return { cookie: response.headers.get("set-cookie").split(";")[0], user: data.user };
}

describe("admin backend", () => {
  it("requires auth and supports overview, users, reports, health, storage, audit, settings", async () => {
    const previousToken = process.env.TURBOCHAT_ADMIN_TOKEN;
    process.env.TURBOCHAT_ADMIN_TOKEN = "admin-test-token";
    const { handler } = backend();
    try {
      const admin = await register(handler, "Admin Tester");
      const target = await register(handler, "Target Tester");
      const targetProfile = await handler(new Request("https://orbit.test/api/profile", { headers: { cookie: target.cookie, "x-real-ip": "203.0.113.11" } }));
      const targetId = (await targetProfile.json()).profile.id;

      const denied = await handler(new Request("https://orbit.test/api/admin/overview", { headers: { cookie: admin.cookie, "x-real-ip": "203.0.113.12" } }));
      assert.equal(denied.status, 403);

      const headers = { cookie: admin.cookie, "x-real-ip": "203.0.113.13", "x-admin-token": "admin-test-token" };
      const overview = await handler(new Request("https://orbit.test/api/admin/overview", { headers }));
      assert.equal(overview.status, 200);
      assert.ok((await overview.json()).counts.registeredAccounts >= 2);

      const users = await handler(new Request("https://orbit.test/api/admin/users?q=Target", { headers }));
      assert.equal(users.status, 200);
      assert.ok((await users.json()).users.some(item => item.id === targetId));

      const reportResponse = await handler(new Request("https://orbit.test/api/reports", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: target.cookie, "x-real-ip": "203.0.113.14" },
        body: JSON.stringify({ targetType: "account", targetId, category: "spam", details: "test report" })
      }));
      assert.equal(reportResponse.status, 201);
      const reportId = (await reportResponse.json()).report.id;

      const reports = await handler(new Request("https://orbit.test/api/admin/reports?status=open", { headers }));
      assert.equal(reports.status, 200);
      assert.ok((await reports.json()).reports.some(item => item.id === reportId));

      const decision = await handler(new Request("https://orbit.test/api/admin/reports/decision", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ reportId, action: "resolve", decision: "Resolved", notes: "done" })
      }));
      assert.equal(decision.status, 200);
      assert.equal((await decision.json()).report.status, "resolved");

      const health = await handler(new Request("https://orbit.test/api/admin/health", { headers }));
      assert.equal(health.status, 200);
      const healthData = await health.json();
      assert.equal(healthData.measured.api, "available");

      const storage = await handler(new Request("https://orbit.test/api/admin/storage", { headers }));
      assert.equal(storage.status, 200);

      const audit = await handler(new Request("https://orbit.test/api/admin/audit?limit=10", { headers }));
      assert.equal(audit.status, 200);
      assert.ok(Array.isArray((await audit.json()).entries));

      const settings = await handler(new Request("https://orbit.test/api/admin/settings", { headers }));
      assert.equal(settings.status, 200);
      assert.equal((await settings.json()).adminTokenConfigured, true);

      const servers = await handler(new Request("https://orbit.test/api/admin/servers", { headers }));
      assert.equal(servers.status, 200);
    } finally {
      if (previousToken === undefined) delete process.env.TURBOCHAT_ADMIN_TOKEN; else process.env.TURBOCHAT_ADMIN_TOKEN = previousToken;
    }
  });

  it("prevents self badge grants and supports warn and suspend", async () => {
    const previousToken = process.env.TURBOCHAT_ADMIN_TOKEN;
    process.env.TURBOCHAT_ADMIN_TOKEN = "admin-test-token";
    const { handler } = backend();
    try {
      const admin = await register(handler, "Admin Tester");
      const adminProfile = await handler(new Request("https://orbit.test/api/profile", { headers: { cookie: admin.cookie, "x-real-ip": "203.0.113.15" } }));
      const adminId = (await adminProfile.json()).profile.id;
      const headers = { cookie: admin.cookie, "x-real-ip": "203.0.113.16", "x-admin-token": "admin-test-token" };
      const selfGrant = await handler(new Request("https://orbit.test/api/admin/trusted-badge", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ userId: adminId, badge: "administrator", enabled: true })
      }));
      assert.equal(selfGrant.status, 403);

      const target = await register(handler, "Target Tester");
      const targetProfile = await handler(new Request("https://orbit.test/api/profile", { headers: { cookie: target.cookie, "x-real-ip": "203.0.113.17" } }));
      const targetId = (await targetProfile.json()).profile.id;
      const warn = await handler(new Request("https://orbit.test/api/admin/user-action", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ userId: targetId, action: "warn", reason: "test warning" })
      }));
      assert.equal(warn.status, 200);
      const suspend = await handler(new Request("https://orbit.test/api/admin/user-action", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ userId: targetId, action: "suspend", reason: "test suspension", until: new Date(Date.now() + 60000).toISOString() })
      }));
      assert.equal(suspend.status, 200);
      assert.equal((await suspend.json()).user.accountStatus, "suspended");
    } finally {
      if (previousToken === undefined) delete process.env.TURBOCHAT_ADMIN_TOKEN; else process.env.TURBOCHAT_ADMIN_TOKEN = previousToken;
    }
  });
});