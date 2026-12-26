"use strict";

const { randomUUID } = require("node:crypto");
const categories = new Set(["spam", "harassment", "impersonation", "inappropriate", "scam", "abuse", "other"]);
const text = (value, length) => typeof value === "string" ? value.trim().slice(0, length) : "";

function suspensionEnd(until, now = Date.now()) {
  if (until === undefined || until === "") return new Date(now + 86400000).toISOString();
  const end = typeof until === "string" ? Date.parse(until) : NaN;
  return end > now ? new Date(end).toISOString() : null;
}

// Only take evidence from objects the reporter could actually see. Never trust
// client-provided evidence, raw account IDs, or guessed private channel IDs.
async function createReport(db, data, { who, publicId, validId, canRead, readHistory }) {
  const targetType = text(data.targetType, 20);
  const targetId = validId(data.targetId);
  const category = text(data.category, 32).toLowerCase();
  if (!targetId || !["message", "account", "server"].includes(targetType)) return { status: 400, error: "Choose a valid report target." };
  if (!categories.has(category)) return { status: 400, error: "Choose a valid report category." };
  const report = {
    id: randomUUID(), targetType, targetId, category, details: text(data.details, 500),
    createdAt: new Date().toISOString(), status: "open", reporterKey: who, notes: []
  };
  if (targetType === "message") {
    const channel = data.channel === undefined
      ? Object.keys(db.messages).find(key => canRead(key) && db.messages[key]?.some(m => m.id === targetId))
      : validId(data.channel);
    if (channel && canRead(channel)) {
      const history = await readHistory(channel);
      const message = history.find(item => item.id === targetId && !item.deleted);
      if (message) {
        report.evidence = text(message.text, 500);
        report.channel = channel;
      }
    }
  } else if (targetType === "account") {
    const user = db.users.find(item => publicId("user-" + item.id) === targetId);
    if (user) report.evidence = user.name;
  } else {
    const server = db.servers.find(item => item.id === targetId);
    if (server && (server.discoverable || server.memberKeys?.includes(who))) report.evidence = server.name;
  }
  if (!report.evidence) return { status: 404, error: "This item is no longer available to report." };
  db.reports = [report, ...(db.reports || [])].slice(0, 1000);
  return { report: { id: report.id, status: report.status } };
}

function reviewReport(report, data, actor, audit) {
  const action = text(data.action || data.decision, 20).toLowerCase();
  const notes = text(data.notes, 500);
  if (!["resolve", "dismiss", "note"].includes(action)) return "Choose a valid report action.";
  if (action === "note" && !notes) return "Write a note first.";
  const by = actor?.id || "token", createdAt = new Date().toISOString();
  if (notes) report.notes = [...(report.notes || []), { text: notes, by, createdAt }].slice(-50);
  if (action !== "note") {
    report.status = action === "resolve" ? "resolved" : "dismissed";
    report.decision = text(data.decision, 120) || action;
    report.reviewer = by;
    report.resolvedAt = createdAt;
  }
  const event = action === "note" ? "report-note" : "report-" + report.status;
  audit(actor, event, "report", report.id, action === "note" ? "Note added" : report.decision);
  return "";
}

module.exports = { createReport, reviewReport, suspensionEnd };
