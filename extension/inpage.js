// Pixro - MAIN-world inpage provider (EIP-1193 + EIP-6963).
(() => {
  if (window.__pixroInjected) return;
  Object.defineProperty(window, "__pixroInjected", { value: true });

  const REQ = "pixro:request";
  const RES = "pixro:response";
  const EVT = "pixro:event";
  const ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAABLklEQVR4nO3RsQ3CQBBFQYeEDghcCAnt0DPNENECloXO5zfSi1erP8u6bRrYMvyDeAAAtAMAoB0AAO0AAGgHAEA7AADaAQDQDgCAdgAAtJsG4PV572r4wwDG/wxgggAAADBFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwMGxZgkAAAAAAAAAAAAAAAAAAAAAAKAGMHyFkwcAQDsAAH7rdl93dbb7AAAAAAAAAAAAAAAAAAAAwLkGAgAAAAAAAAAAAAAAAAAAAM4FcNUAAGgH4OoAZaR/bAUAwDwBAAAAAAAAAAAAAAAAAAAAAjB5AAC0AwCgHQAA7QAAaAcAQDsAANoBANAOAIB2AAC0AwCgHQAA7QAAaAcAQLtDANvjqYMBANAOwMwAOh4AAO0ADO4La15VMvEs70kAAAAASUVORK5CYII=";

  const listeners = new Map();
  const pending = new Map();
  let seq = 0;
  let connected = false;
  let chainId = null;
  const accounts = [];

  function emit(event, ...args) {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) { try { fn(...args); } catch (e) { setTimeout(() => { throw e; }, 0); } }
  }
  function providerError(code, message, data) {
    const e = new Error(message);
    e.code = code;
    if (data !== undefined) e.data = data;
    return e;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.target === RES && pending.has(msg.id)) {
      const { resolve, reject, method } = pending.get(msg.id);
      pending.delete(msg.id);
      const r = msg.response || {};
      if (r.error) { reject(providerError(r.error.code ?? -32603, r.error.message || "Unknown error", r.error.data)); return; }
      handleResult(method, r.result);
      resolve(r.result);
    } else if (msg.target === EVT) {
      if (msg.event === "chainChanged" && typeof msg.data === "string" && msg.data !== chainId) {
        chainId = msg.data;
        emit("chainChanged", chainId);
      } else if (msg.event === "accountsChanged" && Array.isArray(msg.data)) {
        accounts.splice(0, accounts.length, ...msg.data);
        emit("accountsChanged", [...accounts]);
      }
    }
  });

  function handleResult(method, result) {
    if ((method === "eth_requestAccounts" || method === "eth_accounts") && Array.isArray(result)) {
      const changed = result.join(",").toLowerCase() !== accounts.join(",").toLowerCase();
      accounts.splice(0, accounts.length, ...result);
      if (method === "eth_requestAccounts" && result.length && !connected) {
        connected = true;
        emit("connect", { chainId });
      }
      if (changed && method === "eth_requestAccounts") emit("accountsChanged", [...accounts]);
    } else if (method === "eth_chainId" && typeof result === "string") {
      if (chainId && chainId !== result) emit("chainChanged", result);
      chainId = result;
    }
  }

  function send(method, params) {
    return new Promise((resolve, reject) => {
      const id = "pixro-" + (++seq) + "-" + Math.random().toString(36).slice(2);
      pending.set(id, { resolve, reject, method });
      window.postMessage({ target: REQ, id, payload: { id: seq, method, params: Array.isArray(params) ? params : [] } }, "*");
    });
  }

  const provider = {
    isPixro: true,
    async request(args) {
      if (!args || typeof args !== "object" || typeof args.method !== "string") throw providerError(-32600, "request() requires { method, params? }");
      const params = args.params === undefined ? [] : args.params;
      if (args.method === "wallet_switchEthereumChain") {
        const result = await send(args.method, params);
        try { await send("eth_chainId", []); } catch {}
        return result;
      }
      return send(args.method, params);
    },
    on(event, listener) {
      if (typeof listener !== "function") return provider;
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(listener);
      return provider;
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
    addListener(event, listener) { return provider.on(event, listener); },
    off(event, listener) { return provider.removeListener(event, listener); },
    // Legacy helpers some libraries still probe
    async enable() { return provider.request({ method: "eth_requestAccounts" }); },
    get selectedAddress() { return accounts[0] ?? null; },
    get chainId() { return chainId; }
  };
  Object.freeze(provider);

  // Never clobber an existing wallet (e.g. MetaMask); always announce via EIP-6963.
  if (typeof window.ethereum === "undefined") {
    try { Object.defineProperty(window, "ethereum", { value: provider, writable: true, configurable: true }); }
    catch { window.ethereum = provider; }
  }

  const info = Object.freeze({
    uuid: (crypto.randomUUID ? crypto.randomUUID() : "pixro-" + Math.random().toString(36).slice(2) + Date.now().toString(36)),
    name: "Pixro",
    icon: ICON,
    rdns: "local.pixro.wallet"
  });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
