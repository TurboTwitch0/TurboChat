(() => {
  "use strict";
  // Clear old dashboard credentials once. Access now follows the signed-in account.
  try { sessionStorage.removeItem("turbochat_admin_token"); } catch { /* Storage may be disabled. */ }
  const filters = { userQuery: "", userStatus: "", badgeQuery: "", reportStatus: "", reportCategory: "" };
  let currentUser = null;
  let currentSection = "overview";
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]));
  function toast(message, ok = true) {
    const el = $("adminToast");
    el.textContent = message;
    el.className = "toast show " + (ok ? "admin-success" : "admin-error");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 3200);
  }
  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    const response = await fetch(path, { ...options, credentials: "same-origin", headers, cache: "no-store" });
    let data = {};
    try { data = await response.json(); } catch {}
    if ([401, 403].includes(response.status) && !options.method && currentUser) denyAccess();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  function denyAccess() {
    currentUser = null;
    $("adminDialog").close();
    document.querySelector(".admin-nav").hidden = true;
    $("adminPage").hidden = true;
    $("adminSignOut").hidden = true;
    $("adminTitle").textContent = "Administration";
    $("adminStatus").textContent = "";
    $("adminContent").innerHTML = `<div class="admin-card"><h2>Administrator access required</h2>
      <p>Sign in to TurboChat with an administrator account to open this dashboard.</p>
      <a class="admin-button" href="./">Return to TurboChat</a></div>`;
  }
  async function checkAccess() {
    try {
      const me = await api("/api/me");
      if (!me.isAdmin || !me.user) { denyAccess(); return false; }
      currentUser = me.user;
      document.querySelector(".admin-nav").hidden = false;
      $("adminPage").hidden = false;
      $("adminSignOut").hidden = false;
      $("adminStatus").textContent = `Signed in as ${currentUser.name}`;
      return true;
    } catch (error) {
      $("adminStatus").textContent = "Access check failed.";
      $("adminContent").innerHTML = `<div class="admin-card admin-error">${esc(error.message)}</div>`;
      return false;
    }
  }

  function confirmChange({ title, subject, submit, fields = "", endpoint, values, success }) {
    const dialog = $("adminDialog");
    dialog.innerHTML = `<form class="admin-modal-card">
      <h2 id="actionTitle">${esc(title)}</h2><p>${esc(subject)}</p>${fields}
      <div role="alert" class="admin-error"></div>
      <div class="admin-toolbar"><button class="admin-button secondary" type="button" autofocus>Cancel</button>
        <button class="admin-button" type="submit">${esc(submit)}</button></div>
      </form>`;
    const form = dialog.querySelector("form"), cancel = form.querySelector('[type="button"]'), save = form.querySelector('[type="submit"]');
    cancel.onclick = () => dialog.close();
    dialog.oncancel = e => { if (save.disabled) e.preventDefault(); };
    dialog.onclick = e => { if (e.target === dialog && !save.disabled) dialog.close(); };
    form.onsubmit = async e => {
      e.preventDefault();
      if (!dialog.open || save.disabled) return;
      const alert = form.querySelector('[role="alert"]');
      alert.textContent = "";
      save.disabled = cancel.disabled = true;
      try {
        const body = values(Object.fromEntries(new FormData(form)));
        await api("/api/admin/" + endpoint, { method: "POST", body: JSON.stringify(body) });
        dialog.close();
        toast(success);
        renderSection();
      } catch (error) {
        save.disabled = cancel.disabled = false;
        alert.textContent = error.message;
      }
    };
    dialog.showModal();
  }
  function setSection(section) {
    if (!currentUser) return;
    currentSection = section;
    $("adminPage").value = section;
    document.querySelectorAll(".admin-nav-item").forEach(btn => btn.classList.toggle("active", btn.dataset.section === section));
    const titles = { overview: "Dashboard overview", users: "User management", badges: "Trusted badge management", servers: "Server overview", reports: "Moderation reports", health: "System health", storage: "Storage statistics", audit: "Administrative audit logs", settings: "Administrative settings" };
    $("adminTitle").textContent = titles[section] || "Administration";
    renderSection();
  }
  function skeleton() { return `<div class="admin-card">${Array.from({ length: 4 }).map(() => `<div class="admin-skeleton" style="margin:8px 0"></div>`).join("")}</div>`; }
  async function renderSection() {
    if (!currentUser) return;
    // Each fetch owns its container. A late result cannot replace a newer section.
    const content = document.createElement("div");
    content.className = "admin-content";
    content.innerHTML = skeleton();
    $("adminContent").replaceChildren(content);
    try {
      if (currentSection === "overview") await renderOverview(content);
      else if (currentSection === "users") await renderUsers(content);
      else if (currentSection === "badges") await renderBadges(content);
      else if (currentSection === "servers") await renderServers(content);
      else if (currentSection === "reports") await renderReports(content);
      else if (currentSection === "health") await renderHealth(content);
      else if (currentSection === "storage") await renderStorage(content);
      else if (currentSection === "audit") await renderAudit(content);
      else if (currentSection === "settings") await renderSettings(content);
      for (const table of content.querySelectorAll("table")) {
        const labels = [...table.querySelectorAll("th")].map(th => th.textContent);
        table.querySelectorAll("tbody td:not([colspan])").forEach(cell => {
          cell.dataset.label = labels[cell.cellIndex];
        });
      }
    } catch (error) {
      content.innerHTML = `<div class="admin-card admin-error">${esc(error.message)}</div>`;
    }
  }
  async function renderOverview(content) {
    const data = await api("/api/admin/overview");
    const counts = data.counts || {};
    content.innerHTML = `
      <div class="admin-grid">
        ${Object.entries(counts).map(([key, value]) => `<div class="admin-stat"><div class="label">${esc(String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase()))}</div><div class="value">${esc(value)}</div></div>`).join("")}
      </div>
      <div class="admin-card">
        <h3>Service</h3>
        <p>${esc(data.service)} ${esc(data.release)} — ${esc(data.timestamp)}</p>
      </div>`;
  }
  async function renderUsers(content) {
    const q = new URLSearchParams();
    const query = filters.userQuery;
    const status = filters.userStatus;
    if (query) q.set("q", query);
    if (status) q.set("status", status);
    const data = await api(`/api/admin/users?${q.toString()}`);
    if (!content.isConnected) return;
    const usersCache = data.users || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <input aria-label="Search users" type="search" id="userQuery" class="admin-input" placeholder="Search name, username, email, or ID" value="${esc(query)}">
          <select aria-label="Account status" id="userStatus" class="admin-select">
            <option value="">All statuses</option>
            <option value="active" ${status === "active" ? "selected" : ""}>Active</option>
            <option value="suspended" ${status === "suspended" ? "selected" : ""}>Suspended</option>
          </select>
          <button class="admin-button" id="userSearchBtn">Search</button>
        </div>
      </div>
      <div class="admin-card admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>User</th><th>Status</th><th>Warnings</th><th>Trusted badges</th><th>Reports</th><th>Actions</th></tr></thead>
          <tbody>
            ${usersCache.map(user => `
              <tr>
                <td><strong>${esc(user.name)}</strong><br><small>${esc(user.username)} · ${esc(user.email)}</small><br><small>${esc(user.id)}</small></td>
                <td>${esc(user.accountStatus)}${user.suspension ? `<br><small>until ${esc(user.suspension.until)}</small>` : ""}</td>
                <td>${esc(user.warningCount)}</td>
                <td>${(user.trustedBadges || []).map(b => `<span class="admin-badge trusted">${esc(b)}</span>`).join(" ") || "—"}</td>
                <td>${esc(user.reportsAgainst)}</td>
                <td>
                  <button class="admin-button secondary" data-user-action="warn" data-user-id="${esc(user.id)}">Warn</button>
                  ${user.accountStatus === "suspended"
                    ? `<button class="admin-button secondary" data-user-action="unsuspend" data-user-id="${esc(user.id)}">Lift</button>`
                    : `<button class="admin-button danger" data-user-action="suspend" data-user-id="${esc(user.id)}">Suspend</button>`}
                </td>
              </tr>`).join("") || `<tr><td colspan="6" class="admin-empty">No users found.</td></tr>`}
          </tbody>
        </table>
      </div>`;
    bindFilter("userSearchBtn", "userQuery", "userStatus");
    content.querySelectorAll("[data-user-action]").forEach(btn => {
      btn.onclick = () => userAction(btn.dataset.userId, btn.dataset.userAction, btn.closest("tr").querySelector("strong").textContent);
    });
  }
  function bindFilter(button, ...ids) {
    const apply = () => {
      ids.forEach(id => { filters[id] = $(id).value.trim(); });
      renderSection();
    };
    $(button).onclick = apply;
    ids.forEach(id => $(id).onkeydown = event => { if (event.key === "Enter" && !event.isComposing) apply(); });
  }
  function userAction(userId, action, name) {
    const submit = { suspend: "Suspend account", unsuspend: "Lift suspension", warn: "Record warning" }[action];
    const fields = `<label>Reason (optional)<textarea name="reason" maxlength="300"></textarea></label>` +
      (action === "suspend" ? `<label>Suspend until<input class="admin-input" type="datetime-local" name="until"></label><p>Leave blank for 24 hours. Times are local.</p>` : "");
    confirmChange({
      title: submit, subject: name + " · " + userId, submit, fields, endpoint: "user-action",
      values({ reason, until }) {
        const body = { userId, action, reason };
        if (until) {
          if (!(Date.parse(until) > Date.now())) throw new Error("Choose a future suspension end date.");
          body.until = new Date(until).toISOString();
        }
        return body;
      },
      success: "Moderation action recorded."
    });
  }
  async function renderBadges(content) {
    const query = filters.badgeQuery;
    const data = await api("/api/admin/review?q=" + encodeURIComponent(query));
    if (!content.isConnected) return;
    const users = data.users || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <input type="search" id="badgeQuery" class="admin-input" aria-label="Search badges by user" placeholder="Search users" value="${esc(query)}">
          <button class="admin-button" id="badgeSearchBtn">Search</button>
        </div>
      </div>
      <div class="admin-card admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>User</th><th>Trusted badges</th><th>Reviewed claims</th><th>Grant / revoke</th></tr></thead>
          <tbody>
            ${users.map(user => `
              <tr>
                <td><strong>${esc(user.name)}</strong><br><small>${esc(user.username)}</small><br><small>${esc(user.id)}</small></td>
                <td>${(user.trustedBadges || []).map(b => `<span class="admin-badge trusted">${esc(b)}</span>`).join(" ") || "—"}</td>
                <td>${(user.reviewedTrustedBadges || []).map(b => `<span class="admin-badge">${esc(b)}</span>`).join(" ") || "—"}</td>
                <td>
                  <select aria-label="Badge for ${esc(user.name)}" class="admin-select" data-badge-user="${esc(user.id)}">
                    ${["verified","founder","administrator","developer","moderator"].map(b => `<option value="${b}">${b}</option>`).join("")}
                  </select>
                  <button class="admin-button" data-grant="${esc(user.id)}">Grant</button>
                  <button class="admin-button secondary" data-revoke="${esc(user.id)}">Revoke</button>
                </td>
              </tr>`).join("") || `<tr><td colspan="4" class="admin-empty">No users found.</td></tr>`}
          </tbody>
        </table>
      </div>`;
    bindFilter("badgeSearchBtn", "badgeQuery");
    content.querySelectorAll("[data-grant], [data-revoke]").forEach(btn => {
      btn.onclick = () => {
        const enabled = !!btn.dataset.grant, userId = btn.dataset.grant || btn.dataset.revoke;
        const row = btn.closest("tr"), badge = row.querySelector("select").value;
        const submit = enabled ? "Grant badge" : "Revoke badge";
        confirmChange({
          title: submit, submit, endpoint: "trusted-badge",
          subject: `${row.querySelector("strong").textContent} · ${badge}${badge === "administrator" ? ". This changes dashboard access." : ""}`,
          values: () => ({ userId, badge, enabled }), success: enabled ? "Trusted badge granted." : "Trusted badge revoked."
        });
      };
    });
  }
  async function renderServers(content) {
    const data = await api("/api/admin/servers");
    const servers = data.servers || [];
    content.innerHTML = `
      <div class="admin-card admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Server</th><th>Members</th><th>Channels</th><th>Owner</th><th>Created</th></tr></thead>
          <tbody>
            ${servers.map(s => `<tr>
              <td>${esc(s.emoji)} ${esc(s.name)}<br><small>${esc(s.id)}</small></td>
              <td>${esc(s.memberCount)}</td>
              <td>${esc(s.channelCount)}</td>
              <td>${esc(s.owner)}</td>
              <td>${esc(s.createdAt || "—")}</td>
            </tr>`).join("") || `<tr><td colspan="5" class="admin-empty">No servers.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }
  async function renderReports(content) {
    const status = filters.reportStatus;
    const category = filters.reportCategory;
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (category) q.set("category", category);
    const data = await api(`/api/admin/reports?${q.toString()}`);
    if (!content.isConnected) return;
    const reports = data.reports || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <select aria-label="Report status" id="reportStatus" class="admin-select">
            <option value="">All statuses</option>
            <option value="open" ${status === "open" ? "selected" : ""}>Open</option>
            <option value="resolved" ${status === "resolved" ? "selected" : ""}>Resolved</option>
            <option value="dismissed" ${status === "dismissed" ? "selected" : ""}>Dismissed</option>
          </select>
          <select aria-label="Report category" id="reportCategory" class="admin-select">
            <option value="">All categories</option>
            ${["spam","harassment","impersonation","inappropriate","scam","abuse","other"].map(c => `<option value="${c}" ${category === c ? "selected" : ""}>${c}</option>`).join("")}
          </select>
          <button class="admin-button" id="reportFilterBtn">Filter</button>
        </div>
      </div>
      <div class="admin-card admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Report</th><th>Target</th><th>Category</th><th>Evidence</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${reports.map(r => `
              <tr>
                <td><strong>${esc(r.id)}</strong><br><small>${esc(r.createdAt)}</small></td>
                <td>${esc(r.targetType)}<br><small>${esc(r.targetId)}</small></td>
                <td>${esc(r.category)}</td>
                <td>${esc(r.evidence || "—")}${r.details ? `<p>${esc(r.details)}</p>` : ""}
                ${(r.notes || []).map(n => `<p><small>Note · ${esc(n.text)}</small></p>`).join("")}</td>
                <td>${esc(r.status)}${r.decision ? `<br><small>${esc(r.decision)}</small>` : ""}</td>
                <td>
                  <button class="admin-button secondary" data-report-action="note" data-report-id="${esc(r.id)}">Note</button>
                  <button class="admin-button" data-report-action="resolve" data-report-id="${esc(r.id)}">Resolve</button>
                  <button class="admin-button secondary" data-report-action="dismiss" data-report-id="${esc(r.id)}">Dismiss</button>
                </td>
              </tr>`).join("") || `<tr><td colspan="6" class="admin-empty">No reports.</td></tr>`}
          </tbody>
        </table>
      </div>`;
    bindFilter("reportFilterBtn", "reportStatus", "reportCategory");
    content.querySelectorAll("[data-report-action]").forEach(btn => {
      btn.onclick = () => {
        const { reportId, reportAction: action } = btn.dataset;
        const submit = { resolve: "Resolve report", dismiss: "Dismiss report", note: "Add note" }[action];
        const report = reports.find(item => item.id === reportId);
        confirmChange({
          title: submit, submit, endpoint: "reports/decision",
          subject: report.category + " · " + report.evidence,
          fields: `<label>${action === "note" ? "Internal note" : "Decision notes (optional)"}<textarea name="notes" maxlength="500" ${action === "note" ? "required" : ""}></textarea></label>`,
          values: ({ notes }) => ({ reportId, action, notes }), success: "Report updated."
        });
      };
    });
  }
  function stats(title, values) {
    const pairs = Object.entries(values || {});
    const rows = pairs.map(([key, value]) => {
      const label = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase());
      if (typeof value === "object" && value) return stats(label, value);
      const display = typeof value === "boolean" ? (value ? "Yes" : "No") : value;
      return `<div><dt>${esc(label)}</dt><dd>${esc(display)}</dd></div>`;
    });
    return `<div class="admin-card"><h3>${esc(title)}</h3>${rows.length ? `<dl class="admin-stats">${rows.join("")}</dl>` : "<p>No entries.</p>"}</div>`;
  }
  async function renderHealth(content) {
    const data = await api("/api/admin/health");
    content.innerHTML = stats("Measured", data.measured) + stats("Estimates", data.estimates) +
      stats("Counts", data.counts) + stats("Recent errors", data.recentErrors);
  }
  async function renderStorage(content) {
    content.innerHTML = stats("Storage", await api("/api/admin/storage"));
  }
  async function renderAudit(content) {
    const data = await api("/api/admin/audit?limit=100");
    const entries = data.entries || [];
    content.innerHTML = `
      <div class="admin-card admin-table-wrap">
        <table class="admin-table">
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
          <tbody>
            ${entries.map(e => `<tr>
              <td>${esc(e.createdAt)}</td>
              <td>${esc(e.actorName || e.actorId)}</td>
              <td>${esc(e.action)}</td>
              <td>${esc(e.targetType)} ${esc(e.targetId)}</td>
              <td>${esc(e.details)}</td>
            </tr>`).join("") || `<tr><td colspan="5" class="admin-empty">No audit entries.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }
  async function renderSettings(content) {
    const data = await api("/api/admin/settings");
    content.innerHTML = stats("Configuration", data);
  }
  document.querySelectorAll(".admin-nav-item").forEach(btn => {
    $("adminPage").add(new Option(btn.textContent, btn.dataset.section));
    btn.addEventListener("click", () => setSection(btn.dataset.section));
  });
  $("adminPage").onchange = event => setSection(event.target.value);
  $("adminSignOut").onclick = async () => {
    try {
      await api("/api/logout", { method: "POST", body: "{}" });
      window.location.replace("./");
    } catch (error) { toast(error.message, false); }
  };
  (async () => {
    const ok = await checkAccess();
    if (ok) setSection("overview");
  })();
})();