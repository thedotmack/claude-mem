import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, WebSocket } from 'undici';

// Only talk to the existing local owner. Starting a new app-server can return
// success without refreshing a single desktop chat. Never attach/resume a thread.
function controlSocket(): { home: string; path: string } | undefined {
  const uid = process.getuid?.();
  const root = process.env.CODEX_HOME || join(homedir(), '.codex');
  if (uid === undefined || !isAbsolute(root)) return;
  try {
    const home = realpathSync(root);
    const dir = join(home, 'app-server-control');
    const path = realpathSync(join(dir, 'app-server-control.sock'));
    // On macOS Codex can shorten long socket paths with a per-user symlink.
    if (dirname(path) !== dir && dirname(path) !== '/private/tmp/codex-daemon-' + uid
      && dirname(path) !== '/tmp/codex-daemon-' + uid) return;
    for (const parent of new Set([home, dir, dirname(path)])) {
      const s = statSync(parent);
      if (!s.isDirectory() || s.uid !== uid || (s.mode & 0o022)) return;
    }
    const sock = statSync(path);
    if (sock.uid === uid && sock.isSocket()) return { home, path };
  } catch { /* No local control socket in stdio-only hosts. */ }
}

type Request = (method: string, params?: object) => Promise<unknown>;

// Use Codex's local WebSocket transport, never a port or URL from a browser.
async function withOwner<T>(socket: { home: string; path: string }, run: (request: Request) => Promise<T>): Promise<T> {
  const dispatcher = new Agent({ socketPath: socket.path });
  const ws = new WebSocket('ws://localhost/', { dispatcher });
  let id = 0;
  let failed = false;
  let pending: { resolve: (value: unknown) => void; reject: () => void } | undefined;
  function fail() {
    failed = true;
    pending?.reject();
  }
  const timer = setTimeout(fail, 8_000);
  try {
    ws.addEventListener('error', fail);
    ws.addEventListener('close', fail);
    ws.addEventListener('message', event => {
      try {
        const message = JSON.parse(String(event.data));
        if (message.method || message.id !== id) return;
        if (message.error) fail();
        else pending?.resolve(message.result);
      } catch { fail(); }
    });
    await new Promise<void>((resolve, reject) => {
      pending = { resolve: () => resolve(), reject };
      ws.addEventListener('open', () => resolve(), { once: true });
    });
    // One request at a time. Do not print configuration, chat IDs or RPC errors.
    const request: Request = (method, params) => new Promise((resolve, reject) => {
      if (failed) return reject();
      pending = { resolve, reject };
      ws.send(JSON.stringify({ method, params, id: ++id }));
    });
    const init = await request('initialize', {
      clientInfo: { name: 'teambrain_setup', version: '1' }, capabilities: { experimentalApi: true },
    }) as { codexHome: string };
    if (realpathSync(init.codexHome) !== socket.home) throw Error('Different Codex profile');
    ws.send(JSON.stringify({ method: 'initialized' }));
    return await run(request);
  } finally {
    clearTimeout(timer);
    ws.close();
    await dispatcher.destroy();
  }
}

const teamIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const tool = 'teambrain_status';
const unsupported = 'No live refresh connection to this Codex session. Access in existing chats is unconfirmed. You can check in a new chat with this workspace’s connection.';
const unavailable = 'Codex could not refresh the connection. Your TeamBrain membership is unchanged.';
const missing = 'No matching Codex connection was found in this profile. A TeamBrain project connection stays in that folder.';
const conflict = 'The workspace connection is disabled, restricted or ambiguous. Kept your existing Codex settings.';
const queued = 'Codex accepted the refresh for open chats. Send the read-only check in the chat you want to verify.';
const ready = 'This chat now lists teambrain_status. Send the read-only check to verify workspace access.';
const originOnly = 'This chat now lists teambrain_status. Codex reports only the host, so the workspace is unverified. Send the read-only check for the intended workspace in this chat.';

type Server = { url?: string; enabled?: boolean; enabled_tools?: string[]; disabled_tools?: string[] };
type Profile = { config: { mcp_servers?: Record<string, Server> }; layers?: Array<{
  name: { type: string; profile?: string | null }; version: string; config: { mcp_servers?: Record<string, Server> };
}> };
type Status = {
  name: string; httpUrl?: string | null; httpOrigin?: string | null; runtimeStatus: string | null;
  environmentId?: string | null; pluginId?: string | null; tools: object; toolsError?: string | null;
};

function allowsStatus(server: Server) {
  return server.enabled !== false && !server.disabled_tools?.includes(tool)
    && (!server.enabled_tools || server.enabled_tools.includes(tool));
}

// Codex 0.174 omits httpUrl. The origin alone cannot distinguish two teams.
// Recheck the alias with project overrides after reload. A per-thread override
// can still differ, so only the status call can verify workspace access.
async function matchesConfiguration(request: Request, entry: Status, threadId: string, url: string) {
  if (entry.httpUrl !== undefined) return entry.httpUrl === url;
  if (entry.httpOrigin !== new URL(url).origin || entry.pluginId ||
      (entry.environmentId && entry.environmentId !== 'local')) return false;
  const { thread } = await request('thread/read', { threadId, includeTurns: false }) as {
    thread: { id: string; cwd: string };
  };
  if (thread?.id !== threadId || !thread.cwd || !isAbsolute(thread.cwd)) return false;
  const { config } = await request('config/read', { cwd: thread.cwd, excludeOrigins: true }) as Profile;
  const matches = Object.entries(config.mcp_servers ?? {}).filter(([, server]) => server.url === url);
  return matches.length === 1 && matches[0][0] === entry.name && allowsStatus(matches[0][1]);
}

async function hasLoadedChat(request: Request, threadId?: string) {
  let cursor: string | null = null;
  do {
    const page = await request('thread/loaded/list', { cursor, limit: 100 }) as { data: string[]; nextCursor?: string };
    if (threadId ? page.data.includes(threadId) : page.data.length > 0) return true;
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return false;
}

// Auto-refresh only existing profile registrations after onboarding. The separate
// explicit --all-projects action may add a status-only entry, never replace one.
export async function refreshLoadedCodex(request: Request, teamId: string, threadId?: string, add = false) {
  if (!teamIdPattern.test(teamId)) return unavailable;
  if (!await hasLoadedChat(request, threadId)) return unsupported;
  const url = 'https://cmem.ai/api/mcp/workspaces/' + teamId + '/codex';
  const profile = await request('config/read', { includeLayers: add, excludeOrigins: true }) as Profile;
  const servers = profile.config.mcp_servers ?? {};
  const matching = Object.entries(servers).filter(([, s]) => s.url === url);
  const name = matching[0]?.[0] ?? 'teambrain-' + teamId;
  if (matching.length) {
    if (matching.length !== 1 || !allowsStatus(matching[0][1])) return conflict;
    await request('config/mcpServer/reload');
  } else {
    if (!add) return missing;
    const user = profile.layers?.find(l => l.name.type === 'user' && !l.name.profile);
    if (!user?.version || Object.hasOwn(servers, name) || profile.layers?.some(l =>
      Object.hasOwn(l.config.mcp_servers ?? {}, name) ||
      Object.values(l.config.mcp_servers ?? {}).some(s => s.url === url))) return conflict;
    // The host owns serialization, conflict detection and the hot reload.
    const result = await request('config/batchWrite', {
      expectedVersion: user.version, reloadUserConfig: true,
      edits: [{ keyPath: 'mcp_servers.' + name, mergeStrategy: 'upsert',
        value: { url, scopes: ['read:memory'], enabled_tools: [tool] } }],
    }) as { status: string };
    if (result.status !== 'ok') return unavailable;
  }
  if (!threadId) return queued;
  for (let i = 0; i < 12; i++) {
    const { data, nextCursor } = await request('mcpServerStatus/list', {
      threadId, serverName: name, detail: 'toolsAndAuthOnly',
    }) as { data: Status[]; nextCursor?: string | null };
    const entry = data[0];
    if (nextCursor || data.length > 1 || (entry && entry.name !== name)) return conflict;
    if (entry?.runtimeStatus === 'authenticationRequired' ||
        (entry?.runtimeStatus === 'connected' && !entry.toolsError && Object.hasOwn(entry.tools, tool))) {
      if (!await matchesConfiguration(request, entry, threadId, url)) return conflict;
      if (entry.runtimeStatus === 'authenticationRequired') {
        return 'Approve read-only access in Codex only if the workspace matches, then check again in this chat.';
      }
      return entry.httpUrl === undefined ? originOnly : ready;
    }
    await delay(200);
  }
  return unavailable;
}

async function refresh(teamId: string, add: boolean) {
  const socket = controlSocket();
  if (!socket) return unsupported;
  try {
    return await withOwner(socket, request => refreshLoadedCodex(request, teamId, process.env.CODEX_THREAD_ID, add));
  } catch { return unavailable; }
}

export async function afterTeamBrainSetup(origin: string, teamId: string) {
  if (origin !== 'https://cmem.ai' || !teamIdPattern.test(teamId) || !controlSocket()) return;
  const result = await refresh(teamId, false);
  if (result !== missing && result !== unsupported) console.log(result);
}

export async function runTeamBrainCodex(args: string[]) {
  const [teamId, flag] = args;
  if (!teamIdPattern.test(teamId) || args.length > 2 || (flag !== undefined && flag !== '--all-projects')) {
    console.error('Usage: claude-mem teambrain codex <workspace-id> [--all-projects]');
    return 1;
  }
  const result = await refresh(teamId, flag === '--all-projects');
  console.log(result);
  return result === ready || result === originOnly || result === queued ? 0 : 1;
}
