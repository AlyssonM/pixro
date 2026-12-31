// Pixro - popup (en-US status).
(() => {
  const $ = (id) => document.getElementById(id);
  const NAMES = {
    "0xaa36a7": "Ethereum Sepolia (testnet)", "0x14a34": "Base Sepolia (testnet)", "0x61": "BNB Smart Chain Testnet",
    "0x2105": "Base MAINNET", "0xa4b1": "Arbitrum One MAINNET", "0x38": "BNB Smart Chain MAINNET", "0x89": "Polygon PoS MAINNET", "0x1237": "Robinhood Chain MAINNET"
  };
  const MAINNETS = new Set(["0x2105", "0xa4b1", "0x38", "0x89", "0x1237"]);
  const netButtons = () => Array.from(document.querySelectorAll("button[data-chain]"));
  const DEFAULT_PORT = 8788;

  // Testnet / Mainnet switch. It only changes which networks are listed; the active chain
  // changes only when the user clicks a network button. On open (and whenever the active
  // chain changes, e.g. from a dApp) the switch follows the active chain from /health.
  let view = "testnet";
  let lastActiveHex = null;
  let activeIsMainnet = false;
  let allowMainnetAuto = false;
  let online = false;


  function setBadge(el, text, cls) { el.textContent = text; el.className = "badge" + (cls ? " " + cls : ""); }
  function short(a) { return a && a.length === 42 ? a.slice(0, 6) + "…" + a.slice(-4) : (a || "—"); }
  function msg(text, bad) { $("msg").textContent = text || ""; $("msg").className = "msg" + (bad ? " bad" : ""); }
  const send = (m) => new Promise((resolve) => chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; resolve(r); }));

  function renderView() {
    const main = view === "mainnet";
    $("tabTestnet").setAttribute("aria-pressed", String(!main));
    $("tabMainnet").setAttribute("aria-pressed", String(main));
    $("netsTestnet").hidden = main;
    $("netsMainnet").hidden = !main;
    const note = $("netNote");
    note.className = "netnote";
    if (!online) { note.textContent = ""; return; }
    if (activeIsMainnet) {
      note.classList.add("warn");
      note.textContent = lastActiveHex === "0x1237" ? "Robinhood Chain uses real funds. Confirm every transaction on your device." : (allowMainnetAuto
        ? "Mainnet automation enabled. Requires an active device policy. Real funds at risk."
        : "Mainnet active. Confirm transactions and signatures on your device.")
        + (main ? "" : " The active network is a mainnet.");
    } else if (main) {
      note.classList.add("warn");
      note.textContent = "Mainnets use real funds. Select a network below to switch.";
    } else {
      note.textContent = "";
    }
  }

  function setView(next) { view = next === "mainnet" ? "mainnet" : "testnet"; renderView(); }

  let bridgeDirty = false;
  for (const id of ["host", "port", "token"]) { const el = document.getElementById(id); if (el) el.addEventListener("input", () => { bridgeDirty = true; }); }
  async function refresh() {
    const h = await send({ type: "GET_HEALTH" });
    online = !!(h && h.online);
    if (!bridgeDirty) {
      $("port").value = h && h.port ? h.port : DEFAULT_PORT;
      if (h && h.host) $("host").value = h.host;
    }
    if (!online) {
      setBadge($("status"), "offline", "bad");
      $("address").title = ""; $("address").textContent = "—"; $("network").textContent = "—";
      $("network").style.color = "";
      setBadge($("mode"), "—");
      $("envBadge").hidden = true;
      document.body.classList.remove("mainnet-active");
      activeIsMainnet = false;
      for (const b of netButtons()) { b.disabled = true; b.classList.remove("active"); b.removeAttribute("aria-pressed"); }
      renderView();
      const where = (h && h.host ? h.host : "127.0.0.1") + ":" + ((h && h.port) || DEFAULT_PORT);
      msg("Bridge offline at " + where + ". Start the gateway/relay or check host/token.", true);
      return;
    }
    const s = h.health;
    setBadge($("status"), "online", "ok");
    $("address").textContent = short(s.address);
    $("address").title = s.address || "";
    const hex = String(s.chainIdHex || "").toLowerCase();
    activeIsMainnet = MAINNETS.has(hex) || s.activeChainIsMainnet === true;
    allowMainnetAuto = s.allowMainnetAutonomous === true;
    if (hex !== lastActiveHex) {
      lastActiveHex = hex;
      view = activeIsMainnet ? "mainnet" : "testnet";
    }
    $("network").textContent = NAMES[hex] || ("chain " + s.chainId);
    $("network").style.color = activeIsMainnet ? "var(--warn)" : "";
    document.body.classList.toggle("mainnet-active", activeIsMainnet);
    $("envBadge").hidden = false;
    setBadge($("envBadge"), activeIsMainnet ? "MAINNET" : "Testnet", activeIsMainnet ? "warn" : "");
    if (s.dryRun) setBadge($("mode"), "Dry-run", "warn");
    else if (s.autonomous) setBadge($("mode"), "Autonomous", "warn");
    else setBadge($("mode"), "Device approval", "");
    for (const b of netButtons()) {
      b.disabled = false;
      b.classList.toggle("active", b.dataset.chain === hex);
      b.setAttribute("aria-pressed", String(b.dataset.chain === hex));
    }
    renderView();
    msg(s.dryRun ? "Dry run. Transactions are decoded without signing or broadcasting." : "");
  }

  async function switchChain(hex) {
    msg("Switching network…");
    const r = await send({ type: "RPC_REQUEST", payload: { id: Date.now(), method: "wallet_switchEthereumChain", params: [{ chainId: hex }] } });
    if (r && r.error) msg("Network switch failed: " + r.error.message, true);
    await refresh();
  }

  for (const b of netButtons()) b.addEventListener("click", () => switchChain(b.dataset.chain));
  $("tabTestnet").addEventListener("click", () => setView("testnet"));
  $("tabMainnet").addEventListener("click", () => setView("mainnet"));
  $("savePort").addEventListener("click", async () => {
    const p = Number($("port").value);
    const host = ($("host").value || "127.0.0.1").trim();
    const token = $("token").value || "";
    // Save first: the permission prompt may close the popup before the request resolves.
    const r = await send({ type: "SET_BRIDGE", port: p, host, token });
    if (!r || (r.ok === false && r.error)) { msg((r && r.error) || "Could not save bridge settings", true); return; }
    if (host !== "127.0.0.1" && host !== "localhost") {
      try {
        const origins = ["http://" + host + "/*"];
        const has = await chrome.permissions.contains({ origins });
        if (!has && !(await chrome.permissions.request({ origins }))) { msg("Saved, but host permission denied for " + host, true); return; }
      } catch (e) { msg("Saved, but could not request host permission: " + (e && e.message || e), true); return; }
    }
    bridgeDirty = false;
    await refresh();
  });
  $("port").addEventListener("keydown", (e) => { if (e.key === "Enter") $("savePort").click(); });
  $("host").addEventListener("keydown", (e) => { if (e.key === "Enter") $("savePort").click(); });
  $("token").addEventListener("keydown", (e) => { if (e.key === "Enter") $("savePort").click(); });
  // Restore token from storage for editing (not returned by GET_HEALTH).
  chrome.storage.local.get(["bridgeHost", "bridgeToken", "bridgePort"], (o) => {
    if (o && o.bridgeHost) $("host").value = o.bridgeHost;
    if (o && o.bridgeToken) $("token").value = o.bridgeToken;
    if (o && o.bridgePort) $("port").value = o.bridgePort;
  });

  // Connected sites (per-origin permissions). Revoking notifies the site's tabs
  // with accountsChanged: [] from the service worker.
  let originsSig = null;
  function renderOrigins(list) {
    const sig = JSON.stringify(list);
    if (sig === originsSig) return;
    originsSig = sig;
    const box = $("origins");
    box.textContent = "";
    if (!list.length) {
      const e = document.createElement("span");
      e.className = "empty";
      e.textContent = "No connected sites.";
      box.appendChild(e);
    }
    for (const item of list) {
      const origin = typeof item === "string" ? item : item.origin;
      const row = document.createElement("div");
      row.className = "origin-row";
      const o = document.createElement("span");
      o.className = "o";
      o.textContent = origin;
      o.title = item && item.approvedAt ? origin + " · connected on " + new Date(item.approvedAt).toLocaleString("en-US") : origin;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Revoke";
      b.dataset.origin = origin;
      b.addEventListener("click", async () => {
        b.disabled = true;
        const r = await send({ type: "REVOKE_ORIGIN", origin });
        msg(r && r.ok ? "Access revoked: " + origin : "Revocation failed: " + ((r && r.error) || "no response"), !(r && r.ok));
        originsSig = null;
        await refreshOrigins();
      });
      row.appendChild(o);
      row.appendChild(b);
      box.appendChild(row);
    }
    $("revokeAll").hidden = list.length < 2;
  }

  async function refreshOrigins() {
    const r = await send({ type: "GET_ORIGINS" });
    renderOrigins(r && r.ok && Array.isArray(r.origins) ? r.origins : []);
  }

  $("revokeAll").addEventListener("click", async () => {
    const r = await send({ type: "REVOKE_ALL_ORIGINS" });
    msg(r && r.ok ? "All sites disconnected." : "Revocation failed: " + ((r && r.error) || "no response"), !(r && r.ok));
    originsSig = null;
    await refreshOrigins();
  });

  renderView();
  refresh();
  refreshOrigins();
  setInterval(refresh, 3000);
  setInterval(refreshOrigins, 3000);
})();
