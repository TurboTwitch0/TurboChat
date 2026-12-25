(() => {
  const API_BASE = "";
  let adminToken = sessionStorage.getItem("turbochat_admin_token") || "";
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
    if (adminToken) headers["X-Admin-Token"] = adminToken;
    const response = await fetch(`${API_BASE}${path}`, { ...options, credentials: "include", headers });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  function modal(html) {
    const root = $("adminModalRoot");
    root.innerHTML = `<div class="admin-modal" role="dialog" aria-modal="true"><div class="admin-modal-card">${html}</div></div>`;
    root.querySelector(".admin-modal").addEventListener("click", event => {
      if (event.target.classList.contains("admin-modal")) root.innerHTML = "";
    });
  }
  function closeModal() { $("adminModalRoot").innerHTML = ""; }
  async function checkAccess() {
    try {
      const me = await api("/api/me");
      currentUser = me.user;
      if (!me.isAdmin) {
        $("adminStatus").textContent = "Access denied.";
        $("adminContent").innerHTML = `
          <div class="admin-card">
            <h3>Administrator access required</h3>
            <p>Enter an admin token to continue.</p>
            <div class="admin-toolbar">
              <input id="adminTokenInput" class="admin-input" type="password" placeholder="Admin token">
              <button class="admin-button" id="adminTokenSave">Use token</button>
            </div>
          </div>`;
        const save = $("adminTokenSave");
        if (save) save.onclick = () => {
          const value = $("adminTokenInput").value.trim();
          if (!value) return;
          sessionStorage.setItem("turbochat_admin_token", value);
          window.location.reload();
        };
        return false;
      }
      $("adminStatus").textContent = currentUser ? `Signed in as ${currentUser.name}${adminToken ? " (token mode)" : ""}` : "Administrator token accepted.";
      return true;
    } catch (error) {
      $("adminStatus").textContent = "Access check failed.";
      $("adminContent").innerHTML = `<div class="admin-card admin-error">${esc(error.message)}</div>`;
      return false;
    }
  }
  function setSection(section) {
    currentSection = section;
    document.querySelectorAll(".admin-nav-item").forEach(btn => btn.classList.toggle("active", btn.dataset.section === section));
    const titles = { overview: "Dashboard overview", users: "User management", badges: "Trusted badge management", servers: "Server overview", reports: "Moderation reports", health: "System health", storage: "Storage statistics", audit: "Administrative audit logs", settings: "Administrative settings" };
    $("adminTitle").textContent = titles[section] || "Administration";
    renderSection();
  }
  function skeleton() { return `<div class="admin-card">${Array.from({ length: 4 }).map(() => `<div class="admin-skeleton" style="margin:8px 0"></div>`).join("")}</div>`; }
  async function renderSection() {
    const content = $("adminContent");
    content.innerHTML = skeleton();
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
  let usersCache = [];
  async function renderUsers(content) {
    const q = new URLSearchParams();
    const query = $("userQuery")?.value || "";
    const status = $("userStatus")?.value || "";
    if (query) q.set("q", query);
    if (status) q.set("status", status);
    const data = await api(`/api/admin/users?${q.toString()}`);
    usersCache = data.users || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <input id="userQuery" class="admin-input" placeholder="Search name, username, email, or ID" value="${esc(query)}">
          <select id="userStatus" class="admin-select">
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
    $("userSearchBtn").onclick = () => renderUsers(content);
    content.querySelectorAll("[data-user-action]").forEach(btn => {
      btn.onclick = () => userAction(btn.dataset.userId, btn.dataset.userAction);
    });
  }
  async function userAction(userId, action) {
    const reason = window.prompt(`Reason for ${action}:`) || "";
    let until = "";
    if (action === "suspend") until = window.prompt("Suspend until (ISO date/time, blank = 24h):") || "";
    const body = { userId, action, reason };
    if (until) body.until = until;
    try {
      await api("/api/admin/user-action", { method: "POST", body: JSON.stringify(body) });
      toast("Moderation action recorded.");
      renderSection();
    } catch (error) { toast(error.message, false); }
  }
  async function renderBadges(content) {
    const data = await api("/api/admin/review");
    const users = data.users || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <input id="badgeQuery" class="admin-input" placeholder="Search users">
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
                  <select class="admin-select" data-badge-user="${esc(user.id)}">
                    ${["verified","founder","administrator","developer","moderator"].map(b => `<option value="${b}">${b}</option>`).join("")}
                  </select>
                  <button class="admin-button" data-grant="${esc(user.id)}">Grant</button>
                  <button class="admin-button secondary" data-revoke="${esc(user.id)}">Revoke</button>
                </td>
              </tr>`).join("") || `<tr><td colspan="4" class="admin-empty">No users found.</td></tr>`}
          </tbody>
        </table>
      </div>`;
    async function load() {
      const q = $("badgeQuery").value.trim();
      const review = await api(`/api/admin/review${q ? `?q=${encodeURIComponent(q)}` : ""}`);
      const body = $("adminContent");
      // rerender table only
      const tbody = body.querySelector("tbody");
      // simple: re-run full section
      renderBadges(body.parentElement ? $("adminContent") : content);
    }
    $("badgeSearchBtn").onclick = () => renderBadges(content);
    content.querySelectorAll("[data-grant]").forEach(btn => {
      btn.onclick = async () => {
        const userId = btn.dataset.grant;
        const select = content.querySelector(`select[data-badge-user="${userId}"]`);
        try {
          await api("/api/admin/trusted-badge", { method: "POST", body: JSON.stringify({ userId, badge: select.value, enabled: true }) });
          toast("Trusted badge granted.");
          renderSection();
        } catch (error) { toast(error.message, false); }
      };
    });
    content.querySelectorAll("[data-revoke]").forEach(btn => {
      btn.onclick = async () => {
        const userId = btn.dataset.revoke;
        const select = content.querySelector(`select[data-badge-user="${userId}"]`);
        try {
          await api("/api/admin/trusted-badge", { method: "POST", body: JSON.stringify({ userId, badge: select.value, enabled: false }) });
          toast("Trusted badge revoked.");
          renderSection();
        } catch (error) { toast(error.message, false); }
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
    const status = $("reportStatus")?.value || "";
    const category = $("reportCategory")?.value || "";
    const q = new URLSearchParams();
    if (status) q.set("status", status);
    if (category) q.set("category", category);
    const data = await api(`/api/admin/reports?${q.toString()}`);
    const reports = data.reports || [];
    content.innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <select id="reportStatus" class="admin-select">
            <option value="">All statuses</option>
            <option value="open" ${status === "open" ? "selected" : ""}>Open</option>
            <option value="resolved" ${status === "resolved" ? "selected" : ""}>Resolved</option>
            <option value="dismissed" ${status === "dismissed" ? "selected" : ""}>Dismissed</option>
          </select>
          <select id="reportCategory" class="admin-select">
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
                <td>${esc(r.evidence || r.details || "—")}</td>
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
    $("reportFilterBtn").onclick = () => renderReports(content);
    content.querySelectorAll("[data-report-action]").forEach(btn => {
      btn.onclick = async () => {
        const reportId = btn.dataset.reportId;
        const action = btn.dataset.reportAction;
        const notes = action === "note" ? (window.prompt("Internal note:") || "") : (window.prompt("Decision notes (optional):") || "");
        const decision = action === "resolve" ? "Resolved by administrator" : action === "dismiss" ? "Dismissed by administrator" : "Note added";
        try {
          await api("/api/admin/reports/decision", { method: "POST", body: JSON.stringify({ reportId, action, decision, notes }) });
          toast("Report updated.");
          renderSection();
        } catch (error) { toast(error.message, false); }
      };
    });
  }
  async function renderHealth(content) {
    const data = await api("/api/admin/health");
    content.innerHTML = `
      <div class="admin-card">
        <h3>Measured</h3>
        <pre>${esc(JSON.stringify(data.measured, null, 2))}</pre>
      </div>
      <div class="admin-card">
        <h3>Estimates</h3>
        <pre>${esc(JSON.stringify(data.estimates, null, 2))}</pre>
      </div>
      <div class="admin-card">
        <h3>Counts</h3>
        <pre>${esc(JSON.stringify(data.counts, null, 2))}</pre>
      </div>
      <div class="admin-card">
        <h3>Recent errors</h3>
        <pre>${esc(JSON.stringify(data.recentErrors || [], null, 2))}</pre>
      </div>`;
  }
  async function renderStorage(content) {
    const data = await api("/api/admin/storage");
    content.innerHTML = `<div class="admin-card"><pre>${esc(JSON.stringify(data, null, 2))}</pre></div>`;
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
    content.innerHTML = `<div class="admin-card"><pre>${esc(JSON.stringify(data, null, 2))}</pre></div>`;
  }
  document.querySelectorAll(".admin-nav-item").forEach(btn => {
    btn.addEventListener("click", () => setSection(btn.dataset.section));
  });
  $("adminSignOut").onclick = async () => {
    try { await api("/api/logout", { method: "POST", body: "{}" }); } catch {}
    sessionStorage.removeItem("turbochat_admin_token");
    window.location.href = "index.html";
  };
  (async () => {
    const ok = await checkAccess();
    if (ok) setSection("overview");
  })();
})();