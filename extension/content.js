// Pixro - isolated-world content script.
// Relays window.postMessage requests from inpage.js (MAIN world) to the
// service worker, returns responses, and forwards provider events.
(() => {
  const REQ = "pixro:request";
  const RES = "pixro:response";
  const EVT = "pixro:event";

  // Replies go only to this page's own origin (never "*"), except for opaque
  // origins (e.g. sandboxed frames), where postMessage cannot target "null".
  const pageOrigin = window.location.origin;
  const TARGET_ORIGIN = pageOrigin && pageOrigin !== "null" ? pageOrigin : "*";
  const post = (message) => window.postMessage(message, TARGET_ORIGIN);

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.origin && event.origin !== "null" && pageOrigin !== "null" && event.origin !== pageOrigin) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.target !== REQ) return;
    const id = msg.id;
    if (typeof id !== "string" && typeof id !== "number") return;
    const payload = msg.payload;
    if (!payload || typeof payload !== "object" || typeof payload.method !== "string") {
      post({ target: RES, id, response: { error: { code: -32600, message: "Invalid request" } } });
      return;
    }
    const reply = (response) => post({ target: RES, id, response });
    try {
      chrome.runtime.sendMessage({ type: "RPC_REQUEST", payload: { id: payload.id ?? null, method: payload.method, params: payload.params } }, (response) => {
        const err = chrome.runtime.lastError;
        if (err) { reply({ error: { code: 4900, message: "Pixro extension unavailable: " + err.message } }); return; }
        reply(response || { error: { code: -32603, message: "No response from extension" } });
      });
    } catch (e) {
      reply({ error: { code: 4900, message: "Pixro extension unavailable: " + (e && e.message) } });
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "PROVIDER_EVENT") return;
    post({ target: EVT, event: msg.event, data: msg.data });
  });
})();
