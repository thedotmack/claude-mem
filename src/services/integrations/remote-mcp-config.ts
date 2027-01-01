/**
 * Safe, non-destructive auto-configuration of the remote CMEM Cloud MCP server
 * (`https://cmem.ai/api/mcp`) across detected local coding agents (Wave 2B).
 *
 * Design & safety invariants:
 * 1. Always writes under server key `"cmem"`, NEVER `"claude-mem"` — local
 *    `mcp-server.cjs` entries and all sibling MCP servers remain untouched.
 * 2. Authenticates using the user's read-only `mcp_token` (`cm_pro_...`),
 *    NEVER `setup_token`, so agents receive read-only recall without triggering
 *    unexpected background OAuth 401 popups on IDE startup.
 * 3. TeamBrain seat-only accounts intentionally have no static `mcp_token` and
 *    connect strictly via OAuth — never write an unauthenticated remote URL for
 *    seats (returns `'needs_oauth'`).
 * 4. Preserves any custom `"cmem"` entry pointing to a different URL
 *    (`'preserved_custom'`), skips JSONC files with comments/trailing commas
 *    rather than stripping comments (`'skipped_jsonc'`), creates a one-time
 *    `.bak.cmem` backup (mode `0600`), and writes atomically with `mode: 0o600`
 *    plus Windows `EBUSY`/`EPERM`/`EACCES` retry via `writeJsonFileAtomic` /
 *    `writeTextFileAtomic`.
 */

import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  parseJsonc,
  stripUtf8Bom,
  writeJsonFileAtomic,
  writeTextFileAtomic,
} from '../../shared/atomic-json.js';

export const DEFAULT_REMOTE_MCP_URL = 'https://cmem.ai/api/mcp';
export const REMOTE_MCP_SERVER_KEY = 'cmem';

export const REMOTE_AGENT_IDS = [
  'claude-code',
  'cursor',
  'codex',
  'antigravity',
  'windsurf',
  'vscode',
  'opencode',
  'gemini-cli',
] as const;

export type RemoteAgentId = (typeof REMOTE_AGENT_IDS)[number];

const AGENT_ID_ALIASES: Record<string, RemoteAgentId> = {
  'claude-code': 'claude-code',
  cursor: 'cursor',
  codex: 'codex',
  'codex-cli': 'codex',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  windsurf: 'windsurf',
  vscode: 'vscode',
  'copilot-vscode': 'vscode',
  opencode: 'opencode',
  'gemini-cli': 'gemini-cli',
};

export function normalizeRemoteAgentId(rawId: string): RemoteAgentId | null {
  return AGENT_ID_ALIASES[rawId.trim().toLowerCase()] ?? null;
}

export type RemoteAgentConnectStatus =
  | 'connected'
  | 'updated'
  | 'preserved_custom'
  | 'needs_oauth'
  | 'skipped_jsonc'
  | 'unsupported'
  | 'failed';

export interface RemoteAgentConnectReceipt {
  id: string;
  normalizedId: RemoteAgentId | null;
  status: RemoteAgentConnectStatus;
  path?: string;
  fallbackCommand?: string;
  reason?: string;
}

export interface RemoteMcpConnectOptions {
  agents: string[];
  mcpToken?: string | null;
  accountKind?: 'cloud_sync' | 'pro' | 'trial' | 'teambrain_seat';
  mcpUrl?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeUrlForCompare(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed || null;
}

function backupOnce(filePath: string): void {
  if (!existsSync(filePath)) return;
  const backupPath = `${filePath}.bak.cmem`;
  if (existsSync(backupPath)) return;
  copyFileSync(filePath, backupPath);
  try {
    chmodSync(backupPath, 0o600);
  } catch {
    // Windows ACLs ignore POSIX chmod; best effort.
  }
}

function fallbackCommandFor(id: RemoteAgentId, mcpUrl: string): string {
  switch (id) {
    case 'claude-code':
      return `claude mcp add --transport http --scope user cmem ${mcpUrl}`;
    case 'codex':
      return `codex mcp add cmem --url ${mcpUrl}`;
    case 'gemini-cli':
      return `gemini mcp add --transport http --scope user cmem ${mcpUrl}`;
    default:
      return `Add ${mcpUrl} as "cmem" in ${id} MCP settings (https://cmem.ai/connect)`;
  }
}

function resolveOpenCodeConfigPath(homeDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.join(xdg, 'opencode', 'opencode.json');
  if (platform === 'win32' && env.APPDATA?.trim()) {
    return path.win32.join(env.APPDATA.trim(), 'opencode', 'opencode.json');
  }
  return path.join(homeDir, '.config', 'opencode', 'opencode.json');
}

function resolveVsCodeMcpPath(homeDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || path.win32.join(homeDir, 'AppData', 'Roaming');
    return path.win32.join(appData, 'Code', 'User', 'mcp.json');
  }
  const xdg = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, '.config');
  return path.join(xdg, 'Code', 'User', 'mcp.json');
}

function resolveAntigravityPaths(homeDir: string): string[] {
  const primary = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
  const secondary = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
  const existingDirs = [primary, secondary].filter((p) => existsSync(path.dirname(p)));
  return existingDirs.length > 0 ? existingDirs : [primary];
}

function resolveGeminiSettingsPath(homeDir: string, env: NodeJS.ProcessEnv): string {
  const configuredHome = env.GEMINI_CLI_HOME?.trim();
  return path.join(configuredHome ? path.resolve(configuredHome) : homeDir, '.gemini', 'settings.json');
}

function resolveClaudeJsonPath(homeDir: string, env: NodeJS.ProcessEnv): string {
  const configuredDir = env.CLAUDE_CONFIG_DIR?.trim();
  return path.join(configuredDir ? path.resolve(configuredDir) : homeDir, '.claude.json');
}

function readStrictJsonObject(
  filePath: string,
): { ok: true; data: Record<string, unknown>; existed: boolean }
  | { ok: false; kind: 'jsonc' | 'corrupt'; reason: string } {
  if (!existsSync(filePath)) {
    return { ok: true, data: {}, existed: false };
  }
  const raw = stripUtf8Bom(readFileSync(filePath, 'utf8'));
  if (!raw.trim()) {
    return { ok: true, data: {}, existed: true };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return { ok: false, kind: 'corrupt', reason: 'Config root is not a JSON object.' };
    }
    return { ok: true, data: parsed, existed: true };
  } catch (jsonErr) {
    // Distinguish JSONC (comments or trailing commas) from truly corrupt files so
    // we never silently strip user comments.
    try {
      const parsedJsonc = parseJsonc<unknown>(raw);
      if (isPlainObject(parsedJsonc)) {
        return {
          ok: false,
          kind: 'jsonc',
          reason: 'Config contains JSONC comments or trailing commas; skipped to preserve formatting.',
        };
      }
    } catch {
      // Truly corrupt JSON.
    }
    return {
      ok: false,
      kind: 'corrupt',
      reason: `Could not parse JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`,
    };
  }
}

function mergeJsonRemoteServer(input: {
  filePath: string;
  agentId: RemoteAgentId;
  mcpUrl: string;
  entry: Record<string, unknown>;
  urlField: 'url' | 'serverUrl' | 'httpUrl';
  containerPath: string[];
}): Omit<RemoteAgentConnectReceipt, 'id' | 'normalizedId'> {
  const { filePath, agentId, mcpUrl, entry, urlField, containerPath } = input;
  const loaded = readStrictJsonObject(filePath);
  if (!loaded.ok) {
    return {
      status: loaded.kind === 'jsonc' ? 'skipped_jsonc' : 'failed',
      path: filePath,
      reason: loaded.reason,
      fallbackCommand: fallbackCommandFor(agentId, mcpUrl),
    };
  }

  const root = loaded.data;
  let container: Record<string, unknown> = root;
  for (const key of containerPath) {
    const next = container[key];
    if (next === undefined) {
      const created: Record<string, unknown> = {};
      container[key] = created;
      container = created;
    } else if (isPlainObject(next)) {
      container = next;
    } else {
      return {
        status: 'failed',
        path: filePath,
        reason: `Expected "${containerPath.join('.')}" to be an object.`,
        fallbackCommand: fallbackCommandFor(agentId, mcpUrl),
      };
    }
  }

  const expectedUrl = normalizeUrlForCompare(mcpUrl);
  const existing = container[REMOTE_MCP_SERVER_KEY];
  let status: 'connected' | 'updated' = 'connected';
  if (existing !== undefined) {
    if (!isPlainObject(existing)) {
      return {
        status: 'preserved_custom',
        path: filePath,
        reason: `Existing "${REMOTE_MCP_SERVER_KEY}" entry has an unexpected shape; kept untouched.`,
      };
    }
    const existingUrl =
      normalizeUrlForCompare(existing[urlField])
      ?? normalizeUrlForCompare(existing.url)
      ?? normalizeUrlForCompare(existing.serverUrl)
      ?? normalizeUrlForCompare(existing.httpUrl);
    if (existingUrl !== expectedUrl) {
      return {
        status: 'preserved_custom',
        path: filePath,
        reason: `Existing "${REMOTE_MCP_SERVER_KEY}" entry points to a different endpoint; kept untouched.`,
      };
    }
    status = 'updated';
  }

  mkdirSync(path.dirname(filePath), { recursive: true });
  if (loaded.existed) backupOnce(filePath);
  container[REMOTE_MCP_SERVER_KEY] = existing && isPlainObject(existing)
    ? { ...existing, ...entry }
    : entry;
  writeJsonFileAtomic(filePath, root, { mode: 0o600 });
  return { status, path: filePath };
}

function escapeTomlBasicString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Non-destructive TOML section merge for `~/.codex/config.toml` (`[mcp_servers.cmem]`).
 * Preserves all sibling tables, comments, and unrelated settings. If an existing
 * `[mcp_servers.cmem]` table points to a different URL, leaves the file untouched.
 */
function mergeCodexTomlConfig(
  filePath: string,
  mcpUrl: string,
  mcpToken: string,
): Omit<RemoteAgentConnectReceipt, 'id' | 'normalizedId'> {
  const existed = existsSync(filePath);
  const raw = existed ? stripUtf8Bom(readFileSync(filePath, 'utf8')) : '';
  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = existed && raw.length > 0 ? raw.split(/\r?\n/) : [];

  const headerRe = /^\s*\[mcp_servers\.cmem\]\s*(?:#.*)?$/;
  const anyTableRe = /^\s*\[[^\]]+\]\s*(?:#.*)?$/;
  const urlLineRe = /^\s*url\s*=\s*"([^"]*)"\s*(?:#.*)?$/;

  const sectionBlock = [
    '[mcp_servers.cmem]',
    `url = "${escapeTomlBasicString(mcpUrl)}"`,
    `http_headers = { "Authorization" = "Bearer ${escapeTomlBasicString(mcpToken)}" }`,
  ];

  const startIdx = lines.findIndex((line) => headerRe.test(line));
  let status: 'connected' | 'updated' = 'connected';
  let nextLines: string[];

  if (startIdx !== -1) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !anyTableRe.test(lines[endIdx])) {
      endIdx += 1;
    }
    const existingBody = lines.slice(startIdx + 1, endIdx);
    const urlMatch = existingBody.map((line) => line.match(urlLineRe)).find(Boolean);
    const existingUrl = urlMatch ? normalizeUrlForCompare(urlMatch[1]) : null;
    if (existingUrl !== normalizeUrlForCompare(mcpUrl)) {
      return {
        status: 'preserved_custom',
        path: filePath,
        reason: 'Existing [mcp_servers.cmem] points to a different endpoint; kept untouched.',
      };
    }
    // Check for child tables like [mcp_servers.cmem.http_headers] right after.
    let trailingChildEnd = endIdx;
    while (
      trailingChildEnd < lines.length
      && /^\s*\[mcp_servers\.cmem\.[^\]]+\]\s*(?:#.*)?$/.test(lines[trailingChildEnd])
    ) {
      trailingChildEnd += 1;
      while (trailingChildEnd < lines.length && !anyTableRe.test(lines[trailingChildEnd])) {
        trailingChildEnd += 1;
      }
    }
    status = 'updated';
    const before = lines.slice(0, startIdx);
    const after = lines.slice(trailingChildEnd);
    nextLines = [...before, ...sectionBlock, ...(after.length && after[0].trim() !== '' ? [''] : []), ...after];
  } else {
    const trimmedEnd = [...lines];
    while (trimmedEnd.length > 0 && trimmedEnd[trimmedEnd.length - 1].trim() === '') {
      trimmedEnd.pop();
    }
    nextLines = trimmedEnd.length > 0 ? [...trimmedEnd, '', ...sectionBlock] : [...sectionBlock];
  }

  mkdirSync(path.dirname(filePath), { recursive: true });
  if (existed) backupOnce(filePath);
  writeTextFileAtomic(filePath, nextLines.join(lineEnding) + lineEnding, { mode: 0o600 });
  return { status, path: filePath };
}

function connectSingleAgent(
  rawId: string,
  normalizedId: RemoteAgentId,
  mcpUrl: string,
  mcpToken: string,
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): RemoteAgentConnectReceipt {
  const authHeaders = { Authorization: `Bearer ${mcpToken}` };

  try {
    switch (normalizedId) {
      case 'claude-code': {
        const res = mergeJsonRemoteServer({
          filePath: resolveClaudeJsonPath(homeDir, env),
          agentId: normalizedId,
          mcpUrl,
          urlField: 'url',
          containerPath: ['mcpServers'],
          entry: { type: 'http', url: mcpUrl, headers: authHeaders },
        });
        return { id: rawId, normalizedId, ...res };
      }

      case 'cursor': {
        const res = mergeJsonRemoteServer({
          filePath: path.join(homeDir, '.cursor', 'mcp.json'),
          agentId: normalizedId,
          mcpUrl,
          urlField: 'url',
          containerPath: ['mcpServers'],
          entry: { url: mcpUrl, headers: authHeaders },
        });
        return { id: rawId, normalizedId, ...res };
      }

      case 'codex': {
        const codexHome = env.CODEX_HOME?.trim() || path.join(homeDir, '.codex');
        const res = mergeCodexTomlConfig(path.join(codexHome, 'config.toml'), mcpUrl, mcpToken);
        return { id: rawId, normalizedId, ...res };
      }

      case 'antigravity': {
        const paths = resolveAntigravityPaths(homeDir);
        const results = paths.map((filePath) =>
          mergeJsonRemoteServer({
            filePath,
            agentId: normalizedId,
            mcpUrl,
            urlField: 'serverUrl',
            containerPath: ['mcpServers'],
            entry: { serverUrl: mcpUrl, headers: authHeaders },
          }),
        );
        const failure = results.find((r) => r.status === 'failed' || r.status === 'skipped_jsonc');
        if (failure) return { id: rawId, normalizedId, ...failure };
        const preserved = results.find((r) => r.status === 'preserved_custom');
        if (preserved && results.every((r) => r.status === 'preserved_custom')) {
          return { id: rawId, normalizedId, ...preserved };
        }
        const primary = results[0];
        return { id: rawId, normalizedId, ...primary };
      }

      case 'windsurf': {
        const res = mergeJsonRemoteServer({
          filePath: path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json'),
          agentId: normalizedId,
          mcpUrl,
          urlField: 'serverUrl',
          containerPath: ['mcpServers'],
          entry: { serverUrl: mcpUrl, headers: authHeaders },
        });
        return { id: rawId, normalizedId, ...res };
      }

      case 'vscode': {
        const res = mergeJsonRemoteServer({
          filePath: resolveVsCodeMcpPath(homeDir, env, platform),
          agentId: normalizedId,
          mcpUrl,
          urlField: 'url',
          containerPath: ['servers'],
          entry: { type: 'http', url: mcpUrl, headers: authHeaders },
        });
        return { id: rawId, normalizedId, ...res };
      }

      case 'opencode': {
        const filePath = resolveOpenCodeConfigPath(homeDir, env, platform);
        const loaded = readStrictJsonObject(filePath);
        if (!loaded.ok) {
          return {
            id: rawId,
            normalizedId,
            status: loaded.kind === 'jsonc' ? 'skipped_jsonc' : 'failed',
            path: filePath,
            reason: loaded.reason,
            fallbackCommand: fallbackCommandFor(normalizedId, mcpUrl),
          };
        }
        // Detect OpenCode V2 (`mcp.servers`) vs V1 (`mcp`).
        const useV2 = isPlainObject(loaded.data.mcp) && isPlainObject((loaded.data.mcp as Record<string, unknown>).servers);
        const res = mergeJsonRemoteServer({
          filePath,
          agentId: normalizedId,
          mcpUrl,
          urlField: 'url',
          containerPath: useV2 ? ['mcp', 'servers'] : ['mcp'],
          entry: { type: 'remote', url: mcpUrl, headers: authHeaders, enabled: true },
        });
        return { id: rawId, normalizedId, ...res };
      }

      case 'gemini-cli': {
        const res = mergeJsonRemoteServer({
          filePath: resolveGeminiSettingsPath(homeDir, env),
          agentId: normalizedId,
          mcpUrl,
          urlField: 'httpUrl',
          containerPath: ['mcpServers'],
          entry: { httpUrl: mcpUrl, headers: authHeaders },
        });
        return { id: rawId, normalizedId, ...res };
      }
    }
  } catch (error) {
    return {
      id: rawId,
      normalizedId,
      status: 'failed',
      reason: error instanceof Error ? error.message : String(error),
      fallbackCommand: fallbackCommandFor(normalizedId, mcpUrl),
    };
  }
}

/**
 * Safely configures the remote CMEM MCP server across all requested detected
 * coding agents and returns per-agent receipts without throwing.
 */
export function connectDetectedRemoteAgents(
  options: RemoteMcpConnectOptions,
): RemoteAgentConnectReceipt[] {
  const mcpUrl = options.mcpUrl?.trim() || DEFAULT_REMOTE_MCP_URL;
  const homeDir = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const mcpToken = options.mcpToken?.trim() || null;
  const isSeatOnly = options.accountKind === 'teambrain_seat';

  const seenNormalized = new Set<RemoteAgentId>();
  const receipts: RemoteAgentConnectReceipt[] = [];

  for (const rawId of options.agents) {
    const normalizedId = normalizeRemoteAgentId(rawId);
    if (!normalizedId) {
      receipts.push({
        id: rawId,
        normalizedId: null,
        status: 'unsupported',
        reason: `Automatic remote MCP setup is not supported for "${rawId}".`,
      });
      continue;
    }
    if (seenNormalized.has(normalizedId)) continue;
    seenNormalized.add(normalizedId);

    if (isSeatOnly || !mcpToken) {
      receipts.push({
        id: rawId,
        normalizedId,
        status: 'needs_oauth',
        reason: isSeatOnly
          ? 'TeamBrain seats connect via OAuth sign-in (no static token written).'
          : 'No read-only MCP token available; sign in via OAuth to avoid background popups.',
      });
      continue;
    }

    receipts.push(
      connectSingleAgent(rawId, normalizedId, mcpUrl, mcpToken, homeDir, env, platform),
    );
  }

  return receipts;
}
