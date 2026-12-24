#!/usr/bin/env node
'use strict';

/**
 * Hybrid runtime discovery and bootstrap helper for the CMEM Antigravity plugin.
 *
 * Runtime strategy (Hybrid):
 *   1. Local-first: auto-attach to an existing shared local worker (~/.claude-mem)
 *      or locate/bootstrap a local runtime into ${PLUGIN_DATA}/runtime.
 *   2. Cloud Sync opt-in: when CMEM_API_KEY / CLAUDE_MEM_API_KEY / CLAUDE_MEM_SERVER_URL
 *      is configured (env or settings.json), expose remote headers/URL for sync/fallback.
 *
 * Pure Node 18+ stdlib only — zero external dependencies, zero hardcoded paths.
 */

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_WORKER_HOST = '127.0.0.1';
const DEFAULT_WORKER_PORT = 37701;
const DEFAULT_CLOUD_URL = 'https://api.cmem.ai';
const DEFAULT_API_TIMEOUT_MS = 30000;
const MIN_API_TIMEOUT_MS = 500;
const MAX_API_TIMEOUT_MS = 300000;
const BOOTSTRAP_COOLDOWN_MS = 10 * 60 * 1000;

function stripBom(text) {
  return typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
}

function readJsonFileSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = stripBom(fs.readFileSync(filePath, 'utf8')).trim();
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function resolveHomeDir(env = process.env) {
  const fromEnv = (typeof env.HOME === 'string' && env.HOME.trim()) ||
    (typeof env.USERPROFILE === 'string' && env.USERPROFILE.trim()) ||
    '';
  return fromEnv || os.homedir();
}

function resolveDataDir(env = process.env) {
  const override = typeof env.CLAUDE_MEM_DATA_DIR === 'string' && env.CLAUDE_MEM_DATA_DIR.trim();
  if (override) return path.resolve(override);
  return path.join(resolveHomeDir(env), '.claude-mem');
}

function resolvePluginDataDir(env = process.env) {
  const candidates = [env.CMEM_PLUGIN_DATA, env.PLUGIN_DATA, env.ANTIGRAVITY_PLUGIN_DATA];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() && !candidate.includes('${')) {
      return path.resolve(candidate.trim());
    }
  }
  return path.join(resolveDataDir(env), 'antigravity-plugin-data');
}

function loadUserSettings(dataDir = resolveDataDir()) {
  const settingsPath = path.join(dataDir, 'settings.json');
  const parsed = readJsonFileSafe(settingsPath);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function parsePort(value, fallback = DEFAULT_WORKER_PORT) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : fallback;
}

function parseApiTimeoutMs(value, fallback = DEFAULT_API_TIMEOUT_MS) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(MAX_API_TIMEOUT_MS, Math.max(MIN_API_TIMEOUT_MS, Math.floor(n)));
}

function readWorkerConfig(env = process.env) {
  const dataDir = resolveDataDir(env);
  const pluginDataDir = resolvePluginDataDir(env);
  const settings = loadUserSettings(dataDir);

  const explicitUrl = (env.CLAUDE_MEM_WORKER_URL || settings.CLAUDE_MEM_WORKER_URL || '').trim();
  const host = (env.CLAUDE_MEM_WORKER_HOST || settings.CLAUDE_MEM_WORKER_HOST || DEFAULT_WORKER_HOST).trim() || DEFAULT_WORKER_HOST;
  const port = parsePort(env.CLAUDE_MEM_WORKER_PORT || settings.CLAUDE_MEM_WORKER_PORT, DEFAULT_WORKER_PORT);
  const baseUrl = explicitUrl
    ? explicitUrl.replace(/\/+$/, '')
    : `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;

  const localTokenPath = path.join(dataDir, 'local-api-token');
  let localApiToken = (env.CLAUDE_MEM_LOCAL_API_TOKEN || '').trim() || null;
  if (!localApiToken) {
    try {
      if (fs.existsSync(localTokenPath)) {
        const tokenText = fs.readFileSync(localTokenPath, 'utf8').trim();
        if (tokenText) localApiToken = tokenText;
      }
    } catch {
      // Ignore unreadable token file.
    }
  }

  const cloudApiKey = (
    env.CMEM_API_KEY ||
    env.CLAUDE_MEM_SERVER_API_KEY ||
    env.CLAUDE_MEM_API_KEY ||
    env.CLAUDE_MEM_SERVER_BETA_API_KEY ||
    settings.CMEM_API_KEY ||
    settings.CLAUDE_MEM_SERVER_API_KEY ||
    settings.CLAUDE_MEM_API_KEY ||
    settings.CLAUDE_MEM_SERVER_BETA_API_KEY ||
    ''
  ).trim() || null;

  const cloudBaseUrl = (
    env.CMEM_CLOUD_URL ||
    env.CLAUDE_MEM_SERVER_URL ||
    env.CLAUDE_MEM_SERVER_BETA_URL ||
    settings.CMEM_CLOUD_URL ||
    settings.CLAUDE_MEM_SERVER_URL ||
    settings.CLAUDE_MEM_SERVER_BETA_URL ||
    DEFAULT_CLOUD_URL
  ).trim().replace(/\/+$/, '');

  const cloudProjectId = (
    env.CMEM_PROJECT_ID ||
    env.CLAUDE_MEM_SERVER_PROJECT_ID ||
    env.CLAUDE_MEM_SERVER_BETA_PROJECT_ID ||
    settings.CMEM_PROJECT_ID ||
    settings.CLAUDE_MEM_SERVER_PROJECT_ID ||
    settings.CLAUDE_MEM_SERVER_BETA_PROJECT_ID ||
    ''
  ).trim() || null;

  const cloudOnly = env.CMEM_CLOUD_ONLY === '1' || env.CMEM_CLOUD_ONLY === 'true';
  const cloudSyncEnabled = Boolean(cloudApiKey);
  const apiTimeoutMs = parseApiTimeoutMs(
    env.CLAUDE_MEM_API_TIMEOUT_MS !== undefined ? env.CLAUDE_MEM_API_TIMEOUT_MS : settings.CLAUDE_MEM_API_TIMEOUT_MS,
    DEFAULT_API_TIMEOUT_MS,
  );

  return {
    dataDir,
    pluginDataDir,
    settings,
    host,
    port,
    baseUrl,
    apiTimeoutMs,
    localApiToken,
    cloudApiKey,
    cloudBaseUrl,
    cloudProjectId,
    cloudSyncEnabled,
    cloudOnly,
    mode: cloudOnly && cloudSyncEnabled ? 'cloud-only' : (cloudSyncEnabled ? 'hybrid' : 'local'),
  };
}

function findExecutableOnPath(names, env = process.env) {
  const pathValue = env.PATH || env.Path || '';
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return candidate;
          }
        } catch {
          // Skip inaccessible PATH entries.
        }
      }
    }
  }
  return null;
}

function resolveRuntimeBinary(preferred = 'bun', env = process.env) {
  const home = resolveHomeDir(env);
  const isWin = process.platform === 'win32';
  if (preferred === 'bun') {
    const bunCandidates = [
      env.CLAUDE_MEM_BUN_PATH,
      findExecutableOnPath(['bun'], env),
      path.join(home, '.bun', 'bin', isWin ? 'bun.exe' : 'bun'),
      path.join(home, '.local', 'bin', isWin ? 'bun.exe' : 'bun'),
    ].filter(Boolean);
    for (const candidate of bunCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
  return process.execPath || findExecutableOnPath(['node'], env) || 'node';
}

function candidateRuntimeRoots(pluginRoot, env = process.env) {
  const home = resolveHomeDir(env);
  const dataDir = resolveDataDir(env);
  const pluginDataDir = resolvePluginDataDir(env);
  const cacheBase = path.join(home, '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem');
  const cachedVersionDirs = [];
  try {
    if (fs.existsSync(cacheBase)) {
      const entries = fs.readdirSync(cacheBase, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => e.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const entry of entries) {
        cachedVersionDirs.push(path.join(cacheBase, entry));
      }
    }
  } catch {
    // Ignore unreadable cache directory.
  }

  const roots = [
    pluginRoot,
    path.join(pluginDataDir, 'runtime'),
    path.join(pluginDataDir, 'runtime', 'node_modules', 'claude-mem', 'plugin'),
    env.CLAUDE_PLUGIN_ROOT,
    path.join(dataDir, 'runtime'),
    path.join(home, '.claude', 'plugins', 'marketplaces', 'thedotmack', 'plugin'),
    cacheBase,
    ...cachedVersionDirs,
  ].filter(Boolean);
  return [...new Set(roots.map(r => path.resolve(r)))];
}

function resolveInstalledScript(scriptName, options = {}) {
  const env = options.env || process.env;
  const pluginRoot = options.pluginRoot || path.resolve(__dirname, '..');
  const excludeSelf = options.excludeSelf ? path.resolve(options.excludeSelf) : null;

  for (const root of candidateRuntimeRoots(pluginRoot, env)) {
    const directCandidates = [
      path.join(root, 'scripts', scriptName),
      path.join(root, 'plugin', 'scripts', scriptName),
      path.join(root, scriptName),
    ];
    for (const candidate of directCandidates) {
      const resolved = path.resolve(candidate);
      if (excludeSelf && resolved === excludeSelf) continue;
      if (fs.existsSync(resolved)) return resolved;
    }
  }
  return null;
}

function resolveWorkerLaunchSpec(options = {}) {
  const env = options.env || process.env;
  const pluginRoot = options.pluginRoot || path.resolve(__dirname, '..');

  if (env.CMEM_WORKER_COMMAND && env.CMEM_WORKER_COMMAND.trim()) {
    const args = env.CMEM_WORKER_ARGS
      ? env.CMEM_WORKER_ARGS.split(' ').filter(Boolean)
      : [];
    return {
      command: env.CMEM_WORKER_COMMAND.trim(),
      args,
      source: 'env-override',
    };
  }

  const workerScript = resolveInstalledScript('worker-service.cjs', { env, pluginRoot });
  if (workerScript) {
    const bun = resolveRuntimeBinary('bun', env);
    if (bun) {
      return {
        command: bun,
        args: ['--no-install', workerScript, '--daemon'],
        scriptPath: workerScript,
        source: 'installed-worker',
      };
    }
    const bunRunner = resolveInstalledScript('bun-runner.js', { env, pluginRoot });
    if (bunRunner) {
      return {
        command: resolveRuntimeBinary('node', env),
        args: [bunRunner, workerScript, '--daemon'],
        scriptPath: workerScript,
        source: 'bun-runner',
      };
    }
  }

  const claudeMemBin = findExecutableOnPath(['claude-mem'], env);
  if (claudeMemBin) {
    return {
      command: claudeMemBin,
      args: ['worker', 'start'],
      source: 'cli-binary',
      detachedLauncher: true,
    };
  }

  return null;
}

function buildSanitizedChildEnv(extraEnv = {}, baseEnv = process.env) {
  const env = {};
  const allowPrefixes = [
    'PATH', 'Path', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC',
    'ComSpec', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'XDG_', 'SSL_', 'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
    'CLAUDE_MEM_', 'CMEM_', 'PLUGIN_ROOT', 'PLUGIN_DATA', 'ANTIGRAVITY_',
  ];
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (allowPrefixes.some(prefix => (prefix.endsWith('_') ? key.startsWith(prefix) : key === prefix))) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value !== undefined) env[key] = String(value);
  }
  return env;
}

/**
 * Trigger a non-blocking, rate-limited background bootstrap of `claude-mem`
 * into `${PLUGIN_DATA}/runtime` so clean Marketplace installs self-provision
 * local mode without ever stalling a synchronous hook.
 */
function triggerBackgroundBootstrap(options = {}) {
  const env = options.env || process.env;
  if (env.CMEM_DISABLE_AUTO_BOOTSTRAP === '1' || env.CMEM_DISABLE_AUTO_BOOTSTRAP === 'true') {
    return { started: false, reason: 'disabled' };
  }
  const config = readWorkerConfig(env);
  if (config.cloudOnly) {
    return { started: false, reason: 'cloud-only' };
  }

  const runtimeDir = path.join(config.pluginDataDir, 'runtime');
  const markerPath = path.join(config.pluginDataDir, 'bootstrap-attempt.json');
  const existing = readJsonFileSafe(markerPath);
  if (existing && typeof existing.attemptedAtMs === 'number' && Date.now() - existing.attemptedAtMs < BOOTSTRAP_COOLDOWN_MS) {
    return { started: false, reason: 'cooldown' };
  }

  const npmBin = findExecutableOnPath(['npm'], env);
  if (!npmBin) {
    return { started: false, reason: 'npm-not-found' };
  }

  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify({ attemptedAtMs: Date.now(), pid: process.pid }) + '\n');
    const child = spawn(npmBin, ['install', '--prefix', runtimeDir, '--no-audit', '--no-fund', '--silent', 'claude-mem'], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: buildSanitizedChildEnv({}, env),
    });
    child.unref();
    return { started: true, runtimeDir };
  } catch (error) {
    return { started: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function httpJsonRequest(urlString, options = {}) {
  const method = options.method || 'GET';
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 1500;
  const headers = { ...(options.headers || {}) };
  let bodyBuffer = null;

  if (options.body !== undefined) {
    const serialized = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    bodyBuffer = Buffer.from(serialized, 'utf8');
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
    headers['Content-Length'] = String(bodyBuffer.length);
  }

  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (error) {
      reject(error);
      return;
    }

    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            text,
            json,
          });
        });
      },
    );

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.setTimeout(timeoutMs, () => {
      const timeoutErr = new Error(`HTTP timeout after ${timeoutMs}ms`);
      timeoutErr.code = 'ETIMEDOUT';
      req.destroy(timeoutErr);
    });
    req.on('error', fail);

    if (bodyBuffer) req.write(bodyBuffer);
    req.end();
  });
}

async function probeWorkerHealth(config = readWorkerConfig(), timeoutMs = 400) {
  try {
    const res = await httpJsonRequest(`${config.baseUrl}/api/health`, { method: 'GET', timeoutMs });
    return {
      healthy: res.ok,
      status: res.status,
      data: res.json,
    };
  } catch (error) {
    return {
      healthy: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const SPOOL_KIND_ROUTES = {
  session_init: '/api/sessions/init',
  observation: '/api/sessions/observations',
  summarize: '/api/sessions/summarize',
};

/**
 * Drain offline spooled events from `${pluginDataDir}/spool/` into a healthy
 * local worker in chronological order. Deletes delivered (2xx) or permanently
 * rejected (4xx) entries; retains entries on network failure or 5xx so no
 * events are lost during transient outages.
 */
async function drainPluginSpool(config = readWorkerConfig(), options = {}) {
  const maxBatch = typeof options.maxBatch === 'number' && options.maxBatch > 0 ? options.maxBatch : 50;
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 1500;
  const requestFn = options.httpJsonRequest || httpJsonRequest;
  const spoolDir = path.join(config.pluginDataDir, 'spool');

  let files;
  try {
    if (!fs.existsSync(spoolDir)) return { drained: 0, dropped: 0, remaining: 0 };
    files = fs.readdirSync(spoolDir)
      .filter(name => name.endsWith('.json'))
      .map((name) => {
        const fullPath = path.join(spoolDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(fullPath).mtimeMs;
        } catch {
          // Ignore disappeared file.
        }
        return { name, fullPath, mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  } catch {
    return { drained: 0, dropped: 0, remaining: 0 };
  }

  if (files.length === 0) return { drained: 0, dropped: 0, remaining: 0 };

  const headers = { 'Content-Type': 'application/json' };
  if (config.localApiToken) headers.Authorization = `Bearer ${config.localApiToken}`;

  let drained = 0;
  let dropped = 0;
  const batch = files.slice(0, maxBatch);

  for (const entry of batch) {
    const parsed = readJsonFileSafe(entry.fullPath);
    const route = parsed && typeof parsed.kind === 'string' ? SPOOL_KIND_ROUTES[parsed.kind] : null;
    if (!parsed || !route || !parsed.payload || typeof parsed.payload !== 'object') {
      try { fs.unlinkSync(entry.fullPath); } catch { /* ignore */ }
      dropped += 1;
      continue;
    }

    try {
      const res = await requestFn(`${config.baseUrl}${route}`, {
        method: 'POST',
        headers,
        body: parsed.payload,
        timeoutMs,
      });
      if (res.ok) {
        try { fs.unlinkSync(entry.fullPath); } catch { /* ignore */ }
        drained += 1;
      } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        // Permanent client error: drop so one malformed record cannot wedge the queue.
        try { fs.unlinkSync(entry.fullPath); } catch { /* ignore */ }
        dropped += 1;
      } else {
        // 5xx or 429: stop draining this tick and retry later.
        break;
      }
    } catch {
      // Worker unreachable: stop draining this tick and preserve remaining files.
      break;
    }
  }

  let remaining = 0;
  try {
    remaining = fs.readdirSync(spoolDir).filter(name => name.endsWith('.json')).length;
  } catch {
    remaining = 0;
  }
  return { drained, dropped, remaining };
}

module.exports = {
  DEFAULT_WORKER_HOST,
  DEFAULT_WORKER_PORT,
  DEFAULT_CLOUD_URL,
  DEFAULT_API_TIMEOUT_MS,
  parseApiTimeoutMs,
  stripBom,
  readJsonFileSafe,
  resolveDataDir,
  resolvePluginDataDir,
  loadUserSettings,
  readWorkerConfig,
  findExecutableOnPath,
  resolveRuntimeBinary,
  candidateRuntimeRoots,
  resolveInstalledScript,
  resolveWorkerLaunchSpec,
  buildSanitizedChildEnv,
  triggerBackgroundBootstrap,
  httpJsonRequest,
  probeWorkerHealth,
  drainPluginSpool,
};
