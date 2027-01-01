"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const themes = {bw:"#050505",kaoruko:"#24151e",naruto:"#030303",purple:"#0d0913"};
  function syncTheme() {
    let theme = "purple";
    try { const value = localStorage.getItem("rlTheme"); if (Object.hasOwn(themes,value)) theme = value; } catch {}
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",themes[theme]);
  }
  syncTheme(); window.addEventListener("storage", event => { if (event.key === "rlTheme") syncTheme(); });
  const human = value => value == null || value === "" ? "Unknown" : String(value).replaceAll("_", " ");
  const stamp = value => {
    if (!value || String(value).startsWith("0001-")) return "—";
    const d = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
  };
  const text = (id, value) => { const el = $(id); if (el) el.textContent = value; };
  const raw = (id, value) => text(id, JSON.stringify(value, null, 2));
  const notice = (id, message = "", tone = "") => {
    const el = $(id); if (!el) return;
    el.textContent = message; el.className = "notice" + (tone ? " " + tone : "");
    if (id === "page-status") el.hidden = !message;
  };
  const fields = (id, items) => {
    const container = $(id); container.replaceChildren();
    for (const [label, value] of items) {
      const row = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = label; dd.textContent = value; row.append(dt, dd); container.append(row);
    }
  };
  async function request(path, method = "GET", body) {
    const headers = {"X-RL-Admin":"1"};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(path, {method, headers, credentials:"same-origin", cache:"no-store", signal:AbortSignal.timeout(20000), ...(body === undefined ? {} : {body:JSON.stringify(body)})});
    let result;
    try { result = await response.json(); } catch { result = {}; }
    if (!response.ok) {
      if (response.status === 401 && (!$("owner-result") || $("owner-result").hidden) && !["/admin/login","/admin/reset-password","/admin/change-password","/admin/recovery-code"].includes(path)) location.reload();
      throw new Error(typeof result.error === "string" ? result.error : "Request failed (" + response.status + ")");
    }
    return result;
  }
  async function busy(button, action, status = "page-status") {
    if (button.disabled) return;
    button.disabled = true; notice(status);
    try { await action(); }
    catch (error) { notice(status, error.message || "Request failed", "error"); }
    finally { button.disabled = false; }
  }
  if ($("login")) {
    $("login").addEventListener("submit", event => {
      event.preventDefault(); const button = $("login").querySelector("button");
      busy(button, async () => {
        const password = $("password").value; $("password").value = "";
        await request("/admin/login", "POST", {password}); location.replace("/admin" + location.hash);
      }, "login-status");
    });
    $("reset-password")?.addEventListener("submit", event => {
      event.preventDefault(); busy(event.currentTarget.querySelector("button"), async () => {
        const recoveryCode=$("recovery-code").value,newPassword=$("reset-new-password").value;
        $("recovery-code").value=""; $("reset-new-password").value="";
        const result=await request("/admin/reset-password","POST",{recoveryCode,newPassword});
        text("reset-code",result.recovery_code); $("reset-result").hidden=false;
        notice("reset-status","Password reset. You can now sign in.","good");
      },"reset-status");
    });
    return;
  }
  const ownerForm=$("owner-password");
  const ownerAction=(button,change)=>busy(button,async()=>{
    const currentPassword=$("owner-current").value,newPassword=$("owner-new").value;
    if(!currentPassword || (change&&newPassword.length<12))throw new Error("Enter your current password and a new password of at least 12 characters.");
    $("owner-current").value=""; $("owner-new").value="";
    const result=await request(change?"/admin/change-password":"/admin/recovery-code","POST",{currentPassword,newPassword});
    text("owner-code",result.recovery_code); $("owner-result").hidden=false;
    notice("owner-status",change?"Password changed. Save the recovery code before returning to sign in.":"New recovery code generated.","good");
    if(change){ownerForm.querySelectorAll("input,button").forEach(el=>el.disabled=true);}
  },"owner-status");
  ownerForm?.addEventListener("submit",event=>{event.preventDefault();ownerAction(ownerForm.querySelector('[type="submit"]'),true);});
  $("owner-recovery")?.addEventListener("click",()=>ownerAction($("owner-recovery"),false));
  const panels = [...document.querySelectorAll("[data-panel]")];
  const tabs = [...document.querySelectorAll("[data-tab]")];
  let current = "", generation = 0, authBusy = false, pendingCode = false, authState = null;
  const updateAuthButtons = () => {
    $("auth-start").disabled = authBusy || ["starting","processing"].includes(authState?.status);
    $("auth-complete").disabled = authBusy || !(pendingCode || authState?.device_authorization === "awaiting_authorization");
    $("auth-status").disabled = authBusy;
  };
  const badge = (id, value, tone) => {
    const el = $(id); el.textContent = value; el.classList.remove("good","bad","warn"); if (tone) el.classList.add(tone);
  };
  function renderAuth(data) {
    authState = data;
    if (data.device_authorization !== "awaiting_authorization" && (data.connected || ["authorized","account_mismatch","expired","start_failed"].includes(data.device_authorization))) {
      pendingCode = false; $("verification").hidden = true; text("verification-code", ""); $("verification-link").removeAttribute("href");
    }
    const connected = data.connected === true;
    const tone = connected ? "good" : (data.manual_required ? "bad" : "warn");
    badge("overview-epic", connected ? "Connected" : human(data.status), tone);
    badge("auth-badge", connected ? "Connected" : human(data.status), tone);
    text("overview-bridge", "Credential bridge: " + human(data.bridge));
    text("overview-recovery", data.token_save_pending ? "Credential save pending. Do not restart the server." : data.manual_required ? "Manual authorization is required." : connected ? "Epic and PsyNet are connected. Continue monitoring automatic refresh." : "Session is not connected. Check recovery status.");
    fields("auth-fields", [["Epic",human(data.epic)],["PsyNet",human(data.psynet)],["Credential bridge",human(data.bridge)],["Device authorization",human(data.device_authorization)],["Token expiry",stamp(data.expires_at)],["Retry time",stamp(data.retry_at)],["Manual recovery",data.manual_required ? "Required" : "Not required"],["Pending credential save",data.token_save_pending ? "Yes" : "No"]]);
    raw("auth-raw", data); updateAuthButtons();
  }
  async function authStatus() { const data = await request("/auth/status"); renderAuth(data); return data; }
  async function authAction(action) {
    if (authBusy) return;
    authBusy = true; updateAuthButtons(); notice("auth-notice");
    try { await action(); } catch (error) { notice("auth-notice", error.message, "error"); }
    finally { authBusy = false; updateAuthButtons(); }
  }
  $("auth-start").addEventListener("click", () => authAction(async () => {
    pendingCode = false; $("verification").hidden = true; $("verification-link").removeAttribute("href");
    const data = await request("/auth/start");
    const link = new URL(data.verification_url);
    if (link.protocol !== "https:" || !(link.hostname === "epicgames.com" || link.hostname.endsWith(".epicgames.com")) || link.username || link.password) throw Error("Unexpected Epic verification URL.");
    text("verification-code", String(data.user_code)); text("verification-expiry", "Expires in " + String(data.expires_in) + " seconds");
    $("verification-link").href = link.href; $("verification").hidden = false; pendingCode = true;
    notice("auth-notice", "Approve the code using the original Epic account, then tap Complete authorization.");
  }));
  $("auth-complete").addEventListener("click", () => authAction(async () => {
    const data = await request("/auth/complete", "POST");
    pendingCode = false; $("verification").hidden = true; text("verification-code",""); $("verification-link").removeAttribute("href");
    raw("auth-raw", data); notice("auth-notice", "Authorization submitted. Check status while recovery completes.");
    await authStatus();
  }));
  $("auth-status").addEventListener("click", () => authAction(authStatus));
  const num = value => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString() : "—";
  function renderPerf(data) {
    const seconds = data.uptime_seconds;
    text("overview-uptime", Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds / 3600) + "h " + Math.floor(seconds % 3600 / 60) + "m" : "—");
    text("overview-memory", typeof data.runtime_sys_bytes === "number" && Number.isFinite(data.runtime_sys_bytes) && data.runtime_sys_bytes >= 0 ? (data.runtime_sys_bytes / 1048576).toFixed(1) + " MiB" : "—");
    text("overview-requests", num(data.requests)); text("overview-errors", "Server errors: " + num(data.server_errors));
    raw("diagnostic-raw", data);
  }
  async function perf() { renderPerf(await request("/debug/performance")); }
  function collectorRow(collector) {
    const card = document.createElement("div"); card.className = "collector";
    const name = document.createElement("strong"), state = document.createElement("span"), time = document.createElement("span");
    name.textContent = String(collector.name || "Collector");
    state.textContent = human(collector.status) + " · Consecutive failures: " + num(collector.consecutive_failures);
    time.textContent = "Last successful collection: " + stamp(collector.last_success); time.className = "muted";
    card.append(name,state,time); return card;
  }
  async function collectors() {
    const data = await request("/debug/collector-health"); raw("collector-raw", data);
    const list = $("collector-list"); list.replaceChildren();
    if (!Array.isArray(data.collectors) || !data.collectors.length) { const p = document.createElement("p"); p.textContent = "No collector observations returned."; list.append(p); return; }
    for (const collector of data.collectors) list.append(collectorRow(collector));
  }
  $("collector-refresh").addEventListener("click", () => busy($("collector-refresh"), collectors));
  $("integrity-scan").addEventListener("click", () => busy($("integrity-scan"), async () => {
    const data = await request("/debug/history-integrity");
    const s = data.summary || {};
    fields("integrity-fields", [["Total rows",num(s.total)],["Invalid rows",num(s.invalid_rows)],["Invalid confirmations",num(s.invalid_confirmations)],["Duplicate timestamps",num(data.duplicate_timestamp_rows)],["Oldest",stamp(s.oldest)],["Newest",stamp(s.newest)]]);
    raw("integrity-raw", data); $("integrity-raw").hidden = false;
  }));
  $("diagnostics-refresh").addEventListener("click", () => busy($("diagnostics-refresh"), perf));
  $("theme-reset").addEventListener("click", () => {
    const theme = $("theme").value;
    if (!confirm("Revoke theme unlocks for " + theme + "? Affected visitors must rediscover the theme.")) return;
    busy($("theme-reset"), async () => {
      await request("/debug/theme-resets", "POST", {theme});
      notice("theme-status", "Theme unlocks revoked.", "good");
    }, "theme-status");
  });
  async function nightbotCapabilities() {
    const button = $("load-nightbot");
    button.disabled = true;
    try {
      const capability = await request("/admin/capabilities");
      const ready = capability.nightbot_available === true;
      text("nightbot-state", ready ? "Configured. Load controls to check the dedicated Epic session and service switches." : "Not configured on this installation.");
      button.disabled = !ready || !!$("nightbot-container").querySelector("iframe");
    } catch (error) { text("nightbot-state", "Configuration unavailable: " + error.message); }
  }
  $("load-nightbot").addEventListener("click", () => {
    if ($("nightbot-container").querySelector("iframe")) return;
    const frame = document.createElement("iframe"); frame.title = "Nightbot account and service controls"; frame.src = "/admin/nightbot";
    $("nightbot-container").append(frame); $("load-nightbot").disabled = true;
  });
  $("logout").addEventListener("click", () => busy($("logout"), async () => {
    await request("/admin/logout", "POST"); location.replace("/admin");
  }));
  async function refreshTab(tab, force = false) {
    const token = ++generation; notice("page-status");
    let tasks = [];
    if (tab === "overview") tasks = [authStatus(), perf()];
    else if (tab === "authentication") tasks = [authStatus()];
    else if (tab === "storage") tasks = [collectors()];
    else if (tab === "settings") tasks = [perf()];
    else if (tab === "nightbot") {
      const frame = $("nightbot-container").querySelector("iframe");
      if (!frame) await nightbotCapabilities();
      else if (force) frame.src = "/admin/nightbot";
      return;
    }
    const results = await Promise.allSettled(tasks);
    if (token !== generation) return;
    const failures = results.filter(r => r.status === "rejected");
    if (failures.length) notice("page-status", failures.map(r => r.reason.message).join(" · "), "error");
  }
  function navigate() {
    const key = location.hash.slice(1);
    const tab = tabs.some(el => el.dataset.tab === key) ? key : "overview";
    if (current === tab) return;
    current = tab; for (const panel of panels) panel.hidden = panel.id !== tab;
    for (const el of tabs) if (el.dataset.tab === tab) {el.setAttribute("aria-current","page"); text("page-title",el.textContent);} else el.removeAttribute("aria-current");
    refreshTab(tab);
  }
  $("refresh").addEventListener("click", () => busy($("refresh"), () => refreshTab(current, true)));
  window.addEventListener("hashchange", navigate);
  navigate();
})();
