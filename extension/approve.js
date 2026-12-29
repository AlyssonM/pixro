// Pixro - per-origin connection approval popup (en-US).
(() => {
  const $ = (id) => document.getElementById(id);
  const id = new URLSearchParams(location.search).get("id") || "";
  const send = (m) => new Promise((resolve) => chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; resolve(r); }));
  let decided = false;


  function fail(text) {
    $("status").hidden = false;
    $("status").textContent = text;
    $("approve").disabled = true;
  }

  async function load() {
    const r = await send({ type: "GET_PENDING_APPROVAL", id });
    if (!r || !r.ok) {
      $("origin").textContent = "—";
      fail((r && r.error) || "Could not load the request.");
      return;
    }
    // textContent only: the origin is never interpreted as HTML.
    $("origin").textContent = r.origin;
    $("origin").title = r.origin;
    if (r.mainnet) $("mainnetWarn").hidden = false;
    $("approve").disabled = false;
    $("reject").focus();
  }

  async function decide(approved) {
    if (decided) return;
    decided = true;
    $("approve").disabled = true;
    $("reject").disabled = true;
    await send({ type: "RESOLVE_APPROVAL", id, approved });
    window.close();
  }

  $("approve").addEventListener("click", () => decide(true));
  $("reject").addEventListener("click", () => decide(false));
  load();
})();
