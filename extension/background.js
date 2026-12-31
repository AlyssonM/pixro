// Pixro - MV3 service worker.
// Relays EIP-1193 requests from content scripts to the local bridge at
// http://127.0.0.1:<port>/rpc and pushes chainChanged events to tabs.
//
// Per-origin permissions (MetaMask/Rabby style):
//  - The requesting origin is derived ONLY from the browser-provided sender
//    (sender.origin / sender.url / sender.tab.url), never from page data.
//  - Approved origins are persisted in chrome.storage.local "allowedOrigins"
//    (map origin -> approval timestamp).
//  - Read-only methods are allowed before connecting; eth_accounts returns []
//    for unapproved origins; connect requests open an approval popup;
//    privileged methods from unapproved origins are rejected with 4100 and
//    never reach the bridge.
const DEFAULT_PORT = 8788;
const DEFAULT_HOST = "127.0.0.1";
const POLL_MS = 4000;
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
const ORIGINS_KEY = "allowedOrigins";
const PENDING_KEY = "pendingApprovals";
const TAB_ORIGINS_KEY = "tabOrigins";
const watchedTabs = new Set();
let lastChainHex = null;

const PUBLIC_READ_METHODS = new Set([
  "eth_chainId", "net_version", "web3_clientVersion", "eth_blockNumber", "eth_call", "eth_estimateGas",
  "eth_gasPrice", "eth_feeHistory", "eth_maxPriorityFeePerGas", "eth_getBalance", "eth_getCode",
  "eth_getLogs", "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionCount",
  "eth_getTransactionReceipt", "eth_getTransactionByHash", "wallet_getCapabilities"
]);
const CONNECT_METHODS = new Set(["eth_requestAccounts", "wallet_requestPermissions"]);
const MAINNET_HEXES = new Set(["0x2105", "0xa4b1", "0x38", "0x89", "0x1237"]);
const EXTENSION_ONLY_TYPES = new Set([
  "GET_HEALTH", "SWITCH_CHAIN", "SET_PORT", "SET_BRIDGE", "GET_ORIGINS", "REVOKE_ORIGIN", "REVOKE_ALL_ORIGINS",
  "GET_PENDING_APPROVAL", "RESOLVE_APPROVAL"
]);

const UNAUTHORIZED = { code: 4100, message: "Unauthorized: origin not connected. Call eth_requestAccounts first." };
const USER_REJECTED = { code: 4001, message: "User rejected the request" };

// ---------- storage helpers ----------
function area(name) {
  try { return chrome.storage[name] || chrome.storage.local; } catch { return chrome.storage.local; }
}
async function sget(name, key) {
  try { const o = await area(name).get(key); return o ? o[key] : undefined; } catch { return undefined; }
}
async function sset(name, obj) {
  try { await area(name).set(obj); } catch {}
}

// Serialize read-modify-write updates of the permission state.
let stateChain = Promise.resolve();
function withStateLock(fn) {
  const run = stateChain.then(fn, fn);
  stateChain = run.then(() => {}, () => {});
  return run;
}

function normalizeStoredOrigins(v) {
  const out = {};
  if (Array.isArray(v)) { for (const o of v) { const n = normalizeOrigin(o); if (n) out[n] = 0; } }
  else if (v && typeof v === "object") { for (const [o, t] of Object.entries(v)) { const n = normalizeOrigin(o); if (n) out[n] = Number(t) || 0; } }
  return out;
}
async function getAllowedOrigins() {
  return normalizeStoredOrigins(await sget("local", ORIGINS_KEY));
}
async function isOriginAllowed(origin) {
  if (!origin) return false;
  const all = await getAllowedOrigins();
  return Object.prototype.hasOwnProperty.call(all, origin);
}
function addAllowedOrigin(origin) {
  return withStateLock(async () => {
    const all = await getAllowedOrigins();
    if (!Object.prototype.hasOwnProperty.call(all, origin)) all[origin] = Date.now();
    await sset("local", { [ORIGINS_KEY]: all });
    return all;
  });
}
function removeAllowedOrigins(origins) {
  return withStateLock(async () => {
    const all = await getAllowedOrigins();
    const removed = [];
    for (const o of origins) if (Object.prototype.hasOwnProperty.call(all, o)) { delete all[o]; removed.push(o); }
    await sset("local", { [ORIGINS_KEY]: all });
    return { all, removed };
  });
}

// ---------- trusted origin extraction ----------
function normalizeOrigin(value) {
  if (typeof value !== "string" || !value || value === "null") return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.origin || u.origin === "null") return null;
    return u.origin;
  } catch { return null; }
}

// Only browser-supplied sender fields are used. If sender.origin is present it is
// authoritative (an opaque "null" origin is rejected, never replaced by a URL guess).
function originFromSender(sender) {
  if (!sender || typeof sender !== "object") return null;
  if (typeof sender.origin === "string" && sender.origin !== "") return normalizeOrigin(sender.origin);
  const u = sender.url || (sender.tab && sender.tab.url);
  return normalizeOrigin(u);
}

function isExtensionPage(sender) {
  if (!sender || typeof sender !== 'object') return false;
  try { if (sender.id && chrome.runtime.id && sender.id !== chrome.runtime.id) return false; } catch {}
  // approve.html is opened with chrome.windows.create({ type: 'popup' }), which
  // puts the extension page in a tab, so sender.tab IS present. The toolbar
  // action popup has no tab. Identify extension pages by their chrome-extension://
  // URL for this extension id, not by the absence of sender.tab.
  const raw = typeof sender.url === 'string' ? sender.url : '';
  if (raw) {
    try {
      const u = new URL(raw);
      return u.protocol === 'chrome-extension:' && u.hostname === chrome.runtime.id;
    } catch { return false; }
  }
  return !sender.tab;
}

// ---------- bridge ----------
async function getPort() {
  try {
    const { bridgePort } = await chrome.storage.local.get("bridgePort");
    const p = Number(bridgePort);
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
  } catch { return DEFAULT_PORT; }
}

async function getHost() {
  try {
    const { bridgeHost } = await chrome.storage.local.get("bridgeHost");
    if (typeof bridgeHost === "string" && bridgeHost.trim()) return bridgeHost.trim();
  } catch {}
  return DEFAULT_HOST;
}

async function getBridgeToken() {
  try {
    const { bridgeToken } = await chrome.storage.local.get("bridgeToken");
    return typeof bridgeToken === "string" && bridgeToken ? bridgeToken : "";
  } catch { return ""; }
}

async function bridgeBase() {
  const host = await getHost();
  const port = await getPort();
  return { host, port, base: "http://" + host + ":" + port };
}

async function bridgeFetch(path, init = {}, timeoutMs = 15000) {
  const { host, port, base } = await bridgeBase();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { ...(init.headers || {}) };
    const token = await getBridgeToken();
    // Localhost stays backward compatible (no token). Remote bridges require a bearer token.
    if (token && !headers.authorization && !headers.Authorization) headers.authorization = "Bearer " + token;
    const res = await fetch(base + path, { ...init, headers, signal: ctrl.signal, cache: "no-store" });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { ok: res.ok, status: res.status, body, port, host };
  } finally { clearTimeout(timer); }
}

function offlineError(host, port, e) {
  const why = e && e.name === "AbortError" ? "timed out" : (e && e.message) || "no response";
  return { code: 4900, message: "Pixro bridge unavailable at http://" + host + ":" + port + " (" + why + "). Start the bridge or check host/token." };
}

async function getHealth() {
  const { host, port } = await bridgeBase();
  try {
    const token = await getBridgeToken();
    // Prefer the authenticated full health when a token is configured; fall back to liveness.
    const r = await bridgeFetch("/health", { method: "GET" }, 4000);
    if (!r.ok || !r.body || r.body.ok !== true) return { online: false, host, port, error: "HTTP " + r.status };
    // Unauthenticated remote liveness is {ok:true} only — treat as online but incomplete unless token set.
    if (r.body.address === undefined && !token && host !== DEFAULT_HOST && host !== "localhost") {
      return { online: true, host, port, health: r.body, limited: true };
    }
    if (r.body.chainIdHex) lastChainHex = r.body.chainIdHex;
    return { online: true, host, port, health: r.body };
  } catch (e) {
    return { online: false, host, port, error: offlineError(host, port, e).message };
  }
}

function healthIsMainnet(h) {
  if (!h || !h.online || !h.health) return false;
  return h.health.activeChainIsMainnet === true || MAINNET_HEXES.has(String(h.health.chainIdHex || "").toLowerCase());
}

async function rpcRequest(payload) {
  const { host, port } = await bridgeBase();
  let r;
  try {
    // Signing may wait for T-Display review + button confirmation on the device: allow up to 4 minutes.
    r = await bridgeFetch("/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }, 240000);
  } catch (e) {
    return { jsonrpc: "2.0", id: payload && payload.id !== undefined ? payload.id : null, error: offlineError(host, port, e) };
  }
  if (r.status === 401) return { jsonrpc: "2.0", id: payload?.id ?? null, error: { code: 4100, message: "Bridge requires a bearer token (set it in the extension popup)" } };
  if (r.status === 403) return { jsonrpc: "2.0", id: payload?.id ?? null, error: { code: 4100, message: "Bridge rejected the extension origin (HTTP 403)" } };
  if (!r.body) return { jsonrpc: "2.0", id: payload?.id ?? null, error: { code: -32603, message: "Invalid bridge response (HTTP " + r.status + ")" } };
  return r.body;
}

async function forwardRpc(payload) {
  const response = await rpcRequest({ jsonrpc: "2.0", id: payload.id ?? null, method: payload.method, params: Array.isArray(payload.params) ? payload.params : [] });
  if ((payload.method === "wallet_switchEthereumChain" || payload.method === "eth_chainId") && response && !response.error) {
    try {
      const h = await bridgeFetch("/health", { method: "GET" }, 4000);
      if (h.ok && h.body) await noteChain(h.body.chainIdHex);
    } catch {}
  }
  return response;
}

// ---------- tab events ----------
async function broadcastToTabs(message) {
  for (const tabId of [...watchedTabs]) {
    try { await chrome.tabs.sendMessage(tabId, message); }
    catch { watchedTabs.delete(tabId); }
  }
}

async function noteChain(chainHex) {
  if (!chainHex) return;
  if (lastChainHex && lastChainHex !== chainHex) await broadcastToTabs({ type: "PROVIDER_EVENT", event: "chainChanged", data: chainHex });
  lastChainHex = chainHex;
}

async function pollChain() {
  if (!watchedTabs.size) return;
  const h = await getHealth();
  if (h.online) await noteChain(h.health.chainIdHex);
}
setInterval(pollChain, POLL_MS);

// tabId -> origin, persisted in session storage so revocations still reach tabs
// after the service worker restarts (tab URLs are not readable without the "tabs" permission).
async function rememberTabOrigin(tabId, origin) {
  if (tabId === undefined || tabId === null || !origin) return;
  await withStateLock(async () => {
    const m = (await sget("session", TAB_ORIGINS_KEY)) || {};
    if (m[String(tabId)] === origin) return;
    m[String(tabId)] = origin;
    await sset("session", { [TAB_ORIGINS_KEY]: m });
  });
}

async function notifyOriginTabs(origin, accounts) {
  const m = (await sget("session", TAB_ORIGINS_KEY)) || {};
  const ids = new Set(Object.keys(m).filter((k) => m[k] === origin).map(Number));
  for (const t of watchedTabs) if (m[String(t)] === origin) ids.add(t);
  const dead = [];
  for (const tabId of ids) {
    try { await chrome.tabs.sendMessage(tabId, { type: "PROVIDER_EVENT", event: "accountsChanged", data: accounts }); }
    catch { dead.push(String(tabId)); watchedTabs.delete(tabId); }
  }
  if (dead.length) {
    await withStateLock(async () => {
      const cur = (await sget("session", TAB_ORIGINS_KEY)) || {};
      for (const d of dead) delete cur[d];
      await sset("session", { [TAB_ORIGINS_KEY]: cur });
    });
  }
}

async function forgetTab(tabId) {
  watchedTabs.delete(tabId);
  await withStateLock(async () => {
    const cur = (await sget("session", TAB_ORIGINS_KEY)) || {};
    if (String(tabId) in cur) { delete cur[String(tabId)]; await sset("session", { [TAB_ORIGINS_KEY]: cur }); }
  });
}

// ---------- approval popups ----------
// origin -> { id, origin, windowId, waiters: [{ resolve }], timer }
const pendingByOrigin = new Map();
const pendingById = new Map();

async function persistPending() {
  const list = [...pendingById.values()].map((p) => ({ id: p.id, origin: p.origin, windowId: p.windowId, createdAt: p.createdAt }));
  await sset("session", { [PENDING_KEY]: list });
}

async function findPendingRecord(id) {
  if (pendingById.has(id)) return pendingById.get(id);
  const list = (await sget("session", PENDING_KEY)) || [];
  return Array.isArray(list) ? list.find((p) => p && p.id === id) || null : null;
}

function newApprovalId() {
  try { return crypto.randomUUID(); } catch { return "ap-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2); }
}

async function windowExists(windowId) {
  if (windowId === null || windowId === undefined) return false;
  try { const w = await chrome.windows.get(windowId); return !!w; } catch { return false; }
}

async function openApprovalWindow(id) {
  const w = await chrome.windows.create({
    url: chrome.runtime.getURL("approve.html?id=" + encodeURIComponent(id)),
    type: "popup", width: 400, height: 520, focused: true
  });
  return w && w.id !== undefined ? w.id : null;
}

// Returns a promise resolving to true (approved) or false (rejected / closed / failed).
function requestApproval(origin) {
  return new Promise((resolve) => {
    (async () => {
      let entry = pendingByOrigin.get(origin);
      if (entry) {
        // Deduplicate: same origin already has an approval popup open.
        entry.waiters.push(resolve);
        if (entry.opening) {
          // The first request is still creating the popup window: just wait for the decision.
        } else if (!(await windowExists(entry.windowId))) {
          entry.opening = true;
          try { entry.windowId = await openApprovalWindow(entry.id); await persistPending(); }
          catch { finishApproval(entry.id, false); }
          finally { entry.opening = false; }
        } else {
          try { await chrome.windows.update(entry.windowId, { focused: true }); } catch {}
        }
        return;
      }
      entry = { id: newApprovalId(), origin, windowId: null, waiters: [resolve], timer: null, createdAt: Date.now(), opening: true };
      pendingByOrigin.set(origin, entry);
      pendingById.set(entry.id, entry);
      entry.timer = setTimeout(() => { finishApproval(entry.id, false); }, APPROVAL_TIMEOUT_MS);
      if (entry.timer && typeof entry.timer.unref === "function") entry.timer.unref();
      await persistPending();
      try { entry.windowId = await openApprovalWindow(entry.id); await persistPending(); }
      catch { finishApproval(entry.id, false); }
      finally { entry.opening = false; }
    })().catch(() => resolve(false));
  });
}

async function finishApproval(id, approved) {
  const entry = pendingById.get(id);
  if (entry) {
    pendingById.delete(id);
    if (pendingByOrigin.get(entry.origin) === entry) pendingByOrigin.delete(entry.origin);
    if (entry.timer) clearTimeout(entry.timer);
    if (approved) await addAllowedOrigin(entry.origin);
    await persistPending();
    for (const w of entry.waiters.splice(0)) { try { w(!!approved); } catch {} }
    if (entry.windowId !== null && entry.windowId !== undefined) {
      try { await chrome.windows.remove(entry.windowId); } catch {}
    }
    return { ok: true, origin: entry.origin, approved: !!approved };
  }
  // Service worker restarted while the popup was open: the original dApp request is
  // gone, but the user's decision can still be recorded for the origin.
  const rec = await findPendingRecord(id);
  if (!rec) return { ok: false, error: "Approval request missing or expired" };
  if (approved && rec.origin) await addAllowedOrigin(rec.origin);
  const list = (await sget("session", PENDING_KEY)) || [];
  await sset("session", { [PENDING_KEY]: (Array.isArray(list) ? list : []).filter((p) => p && p.id !== id) });
  if (rec.windowId !== null && rec.windowId !== undefined) { try { await chrome.windows.remove(rec.windowId); } catch {} }
  return { ok: true, origin: rec.origin, approved: !!approved };
}

chrome.windows.onRemoved.addListener((windowId) => {
  for (const entry of [...pendingById.values()]) {
    if (entry.windowId === windowId) { finishApproval(entry.id, false); return; }
  }
  // After a restart, drop stale records for the closed window.
  (async () => {
    const list = (await sget("session", PENDING_KEY)) || [];
    if (Array.isArray(list) && list.some((p) => p && p.windowId === windowId && !pendingById.has(p.id))) {
      await sset("session", { [PENDING_KEY]: list.filter((p) => !(p && p.windowId === windowId && !pendingById.has(p.id))) });
    }
  })();
});

// ---------- permission-gated RPC from web pages ----------
function rpcErrorResponse(payload, err) {
  return { jsonrpc: "2.0", id: payload && payload.id !== undefined ? payload.id : null, error: { ...err } };
}
function rpcResult(payload, result) {
  return { jsonrpc: "2.0", id: payload && payload.id !== undefined ? payload.id : null, result };
}

async function handlePageRpc(payload, sender) {
  const method = payload.method;
  const origin = originFromSender(sender);
  if (sender.tab && sender.tab.id !== undefined && origin) rememberTabOrigin(sender.tab.id, origin);

  if (PUBLIC_READ_METHODS.has(method)) return forwardRpc(payload);

  if (!origin) {
    // Opaque / file / unparseable origins can never be approved.
    if (method === "eth_accounts" || method === "wallet_getPermissions") return rpcResult(payload, []);
    return rpcErrorResponse(payload, UNAUTHORIZED);
  }

  if (method === "eth_accounts") {
    if (!(await isOriginAllowed(origin))) return rpcResult(payload, []);
    return forwardRpc(payload);
  }
  if (method === "wallet_getPermissions") {
    if (!(await isOriginAllowed(origin))) return rpcResult(payload, []);
    return forwardRpc(payload);
  }
  if (method === "wallet_revokePermissions") {
    if (await isOriginAllowed(origin)) {
      await removeAllowedOrigins([origin]);
      await notifyOriginTabs(origin, []);
    }
    return rpcResult(payload, null);
  }
  if (CONNECT_METHODS.has(method)) {
    if (!(await isOriginAllowed(origin))) {
      const approved = await requestApproval(origin);
      if (!approved) return rpcErrorResponse(payload, USER_REJECTED);
      // Re-check: the origin may have been revoked while the popup was open.
      if (!(await isOriginAllowed(origin))) return rpcErrorResponse(payload, USER_REJECTED);
    }
    const response = await forwardRpc(payload);
    if (response && !response.error && method === "eth_requestAccounts" && Array.isArray(response.result)) {
      notifyOriginTabs(origin, response.result).catch(() => {});
    }
    return response;
  }
  // Privileged / mutating / unknown methods.
  if (!(await isOriginAllowed(origin))) return rpcErrorResponse(payload, UNAUTHORIZED);
  return forwardRpc(payload);
}

// ---------- revocation (extension pages) ----------
async function listOrigins() {
  const all = await getAllowedOrigins();
  return Object.keys(all).sort().map((origin) => ({ origin, approvedAt: all[origin] || null }));
}

async function revokeOrigins(origins) {
  const norm = origins.map(normalizeOrigin).filter(Boolean);
  const { removed } = await removeAllowedOrigins(norm);
  for (const o of removed) await notifyOriginTabs(o, []);
  return { ok: true, revoked: removed, origins: await listOrigins() };
}

// ---------- messages ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (sender && sender.id && chrome.runtime.id && sender.id !== chrome.runtime.id) return false;
  if (sender && sender.tab && sender.tab.id !== undefined && msg.type === "RPC_REQUEST") watchedTabs.add(sender.tab.id);

  if (EXTENSION_ONLY_TYPES.has(msg.type)) {
    if (!isExtensionPage(sender)) {
      sendResponse({ ok: false, error: msg.type === "SET_PORT" ? "Only the extension popup can change the port" : "Only extension pages can use " + msg.type });
      return false;
    }
    (async () => {
      switch (msg.type) {
        case "GET_HEALTH": return getHealth();
        case "SET_PORT": {
          const p = Number(msg.port);
          if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, error: "Invalid port" };
          await chrome.storage.local.set({ bridgePort: p });
          lastChainHex = null;
          return getHealth();
        }
        case "SET_BRIDGE": {
          const patch = {};
          if (msg.port !== undefined) {
            const p = Number(msg.port);
            if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, error: "Invalid port" };
            patch.bridgePort = p;
          }
          if (msg.host !== undefined) {
            const h = String(msg.host || "").trim();
            if (!h || /\s/.test(h)) return { ok: false, error: "Invalid host" };
            patch.bridgeHost = h;
          }
          if (msg.token !== undefined) {
            patch.bridgeToken = String(msg.token || "");
          }
          const host = patch.bridgeHost !== undefined ? patch.bridgeHost : await getHost();
          const port = patch.bridgePort !== undefined ? patch.bridgePort : await getPort();
          if (host !== DEFAULT_HOST && host !== "localhost") {
            try {
              const origin = "http://" + host + (port ? ":" + port : "") + "/";
              const ok = await chrome.permissions.request({ origins: [origin, "http://" + host + "/*"] });
              if (!ok) return { ok: false, error: "Host permission denied for " + host };
            } catch (e) {
              return { ok: false, error: "Could not request host permission: " + (e && e.message || e) };
            }
          }
          if (Object.keys(patch).length) await chrome.storage.local.set(patch);
          lastChainHex = null;
          return getHealth();
        }
        case "SWITCH_CHAIN": {
          const chainId = typeof msg.chainId === "string" ? msg.chainId : null;
          if (!chainId) return { jsonrpc: "2.0", id: null, error: { code: -32602, message: "chainId required" } };
          return forwardRpc({ id: Date.now(), method: "wallet_switchEthereumChain", params: [{ chainId }] });
        }
        case "GET_ORIGINS": return { ok: true, origins: await listOrigins() };
        case "REVOKE_ORIGIN": {
          const o = normalizeOrigin(msg.origin);
          if (!o) return { ok: false, error: "Invalid origin" };
          return revokeOrigins([o]);
        }
        case "REVOKE_ALL_ORIGINS": {
          const all = await getAllowedOrigins();
          return revokeOrigins(Object.keys(all));
        }
        case "GET_PENDING_APPROVAL": {
          const rec = typeof msg.id === "string" ? await findPendingRecord(msg.id) : null;
          if (!rec) return { ok: false, error: "Approval request missing or expired" };
          const h = await getHealth();
          return { ok: true, id: rec.id, origin: rec.origin, mainnet: healthIsMainnet(h), bridgeOnline: !!h.online, chainIdHex: h.online ? h.health.chainIdHex : null };
        }
        case "RESOLVE_APPROVAL": {
          if (typeof msg.id !== "string") return { ok: false, error: "Invalid ID" };
          return finishApproval(msg.id, msg.approved === true);
        }
        default: return { ok: false, error: "Unknown message" };
      }
    })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  if (msg.type === "RPC_REQUEST") {
    const payload = msg.payload;
    if (!payload || typeof payload !== "object" || typeof payload.method !== "string") {
      sendResponse({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
      return false;
    }
    // Extension pages (popup) are trusted and bypass per-origin checks.
    const run = isExtensionPage(sender) ? forwardRpc(payload) : handlePageRpc(payload, sender || {});
    run.then(sendResponse, (e) => sendResponse(rpcErrorResponse(payload, { code: -32603, message: "Internal extension error: " + (e && e.message || e) })));
    return true;
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => { forgetTab(tabId).catch(() => {}); });
