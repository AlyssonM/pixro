import {readFile, stat} from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';

const HEX_64 = /^[0-9a-fA-F]{64}$/;

/**
 * Resolve a secret from (in order):
 * 1. Explicit file path via <NAME>_FILE or options.fileEnv
 * 2. Docker-style /run/secrets/<name> defaults
 * 3. Direct environment variable value
 *
 * Never logs or returns the secret through thrown messages beyond generic errors.
 * On non-Windows, prefers file-backed secrets; Windows DPAPI launchers still inject env vars.
 */
export async function loadSecret(envName, options = {}) {
  const env = options.env ?? process.env;
  const fileEnv = options.fileEnv ?? (envName + '_FILE');
  const defaultFiles = options.defaultFiles ?? [];
  const required = options.required === true;
  const pattern = options.pattern;

  const candidates = [];
  const filePath = env[fileEnv];
  if (typeof filePath === 'string' && filePath.trim()) candidates.push(filePath.trim());
  for (const p of defaultFiles) {
    if (typeof p === 'string' && p) candidates.push(p);
  }

  for (const path of candidates) {
    try {
      // Docker secrets under /run/secrets are typically mode 0444; skip the owner-only check there.
      const underRunSecrets = path === '/run/secrets' || path.startsWith('/run/secrets/');
      const checkMode = options.checkMode !== false && process.platform !== 'win32' && !underRunSecrets;
      const value = await readSecretFile(path, {checkMode});
      if (pattern && !pattern.test(value)) throw new Error(envName + ' has an invalid format');
      return value;
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;
      throw e;
    }
  }

  const raw = env[envName];
  if (typeof raw === 'string' && raw.length) {
    const value = raw.trim();
    if (pattern && !pattern.test(value)) throw new Error(envName + ' has an invalid format');
    return value;
  }

  if (required) throw new Error(envName + ' is required (set the env var, ' + fileEnv + ', or a Docker secret file)');
  return undefined;
}

export async function readSecretFile(path, options = {}) {
  if (options.checkMode !== false && process.platform !== 'win32') {
    try {
      const st = await stat(path);
      // Refuse world/group-readable secret files (mode must be 0600 or stricter owner-only).
      if ((st.mode & (fsConstants.S_IRWXG | fsConstants.S_IRWXO)) !== 0) {
        throw new Error('Secret file permissions are too open (expected mode 600)');
      }
    } catch (e) {
      if (e && e.code === 'ENOENT') throw e;
      if (e && /permissions are too open/.test(e.message)) throw e;
      // Some filesystems omit mode bits; continue to read.
    }
  }
  const buf = await readFile(path);
  let text = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
  // Clear the buffer when possible (Node Buffer fill).
  if (typeof buf.fill === 'function') buf.fill(0);
  if (!text) throw new Error('Secret file is empty');
  return text;
}

export async function loadSerialPsk(env = process.env) {
  return loadSecret('WALLET_SERIAL_PSK_HEX', {
    env,
    fileEnv: 'WALLET_SERIAL_PSK_FILE',
    defaultFiles: [
      '/run/secrets/wallet_serial_psk',
      '/run/secrets/WALLET_SERIAL_PSK_HEX'
    ],
    required: true,
    pattern: HEX_64
  });
}

export async function loadAgentToken(env = process.env) {
  // Prefer PIXRO_AGENT_TOKEN; keep BOTWALLET_AGENT_TOKEN as a documented fallback.
  const primary = await loadSecret('PIXRO_AGENT_TOKEN', {
    env,
    fileEnv: 'PIXRO_AGENT_TOKEN_FILE',
    defaultFiles: ['/run/secrets/pixro_agent_token', '/run/secrets/PIXRO_AGENT_TOKEN'],
    required: false,
    pattern: /^[0-9a-f]{64}$/
  });
  if (primary) return primary;
  return loadSecret('BOTWALLET_AGENT_TOKEN', {
    env,
    fileEnv: 'BOTWALLET_AGENT_TOKEN_FILE',
    defaultFiles: ['/run/secrets/botwallet_agent_token'],
    required: false,
    pattern: /^[0-9a-f]{64}$/
  });
}

export async function loadBridgeToken(env = process.env) {
  return loadSecret('PIXRO_BRIDGE_TOKEN', {
    env,
    fileEnv: 'PIXRO_BRIDGE_TOKEN_FILE',
    defaultFiles: ['/run/secrets/pixro_bridge_token', '/run/secrets/PIXRO_BRIDGE_TOKEN'],
    required: false,
    pattern: /^[0-9a-f]{64}$/
  });
}

export async function loadRelayToken(env = process.env) {
  return loadSecret('PIXRO_RELAY_TOKEN', {
    env,
    fileEnv: 'PIXRO_RELAY_TOKEN_FILE',
    defaultFiles: ['/run/secrets/pixro_relay_token', '/run/secrets/PIXRO_RELAY_TOKEN'],
    required: false,
    pattern: /^[0-9a-fA-F]{32,128}$/
  });
}

export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}
