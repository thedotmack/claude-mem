import type { Database } from 'bun:sqlite';
import type { CloudSync } from '../sync/CloudSync.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { mcpAppFromServer, mcpAppFromTool } from '../../shared/mcp-app.js';
import { registeredServers, desktopConnectorNames } from './connected-apps.js';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const email = (value: unknown): value is string => typeof value === 'string'
  && value.length <= 254 && /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(value);

/** Count platforms, not processes or devices. Remote observation-only stubs
 * default to Claude until a prompt supplies the actual platform. Skip them. */
export function recentSyncedAgents(db: Database, user: string, now: number) {
  if (!user || !db.query("SELECT 1 FROM sync_state WHERE k='account_user_id' AND v=?").get(user)) return null;
  const platforms = new Map<string, number>();
  for (const [kind, table, join] of [
    ['observation', 'observations', 't.memory_session_id = s.memory_session_id'],
    ['summary', 'session_summaries', 't.memory_session_id = s.memory_session_id'],
    ['prompt', 'user_prompts', 't.session_db_id = s.id'],
  ]) {
    // The launch and account-change migrations can set synced_at without an acknowledgement.
    const excluded = ['sync_launch_exclusions', 'sync_account_exclusions'].map(ledger => `
      NOT EXISTS (SELECT 1 FROM ${ledger} e WHERE e.kind = '${kind}'
        AND e.origin_local_id = CAST(t.id AS TEXT)
        AND (length(e.through_rev) > length(CAST(t.sync_rev AS TEXT)) OR
          (length(e.through_rev) = length(CAST(t.sync_rev AS TEXT)) AND e.through_rev >= CAST(t.sync_rev AS TEXT))))`).join(' AND ');
    const rows = db.query(`SELECT s.platform_source AS platform, max(t.created_at_epoch) AS at
      FROM ${table} t JOIN sdk_sessions s ON ${join}
      WHERE t.created_at_epoch BETWEEN ? AND ? AND t.synced_at > 0
        AND ((t.origin_device_id IS NULL AND ${excluded})
          OR (t.origin_device_id IS NOT NULL AND s.content_session_id IS NOT s.memory_session_id))
      GROUP BY s.platform_source`).all(now - DAY, now) as Array<{ platform: string; at: number }>;
    for (const row of rows) {
      if (!row.platform || !/^[\w.-]{1,64}$/.test(row.platform)) continue;
      const name = normalizePlatformSource(row.platform);
      platforms.set(name, Math.max(row.at, platforms.get(name) ?? 0));
    }
  }
  return [...platforms].sort(([a], [b]) => a.localeCompare(b)).map(([platform, at]) => ({ platform, lastActivity: iso(at) }));
}

interface Integration {
  name: string;
  localConfig: boolean;
  registered: boolean;
  claudeAccounts?: string[];
  lastCall?: string;
  lastSuccess?: string;
  lastFailure?: string;
  lastVerifiedProviderAccount?: string;
  identityCheckedAt?: string;
}

/** No command, URL, config value, prompt or response body is returned.
 * A tool invocation by itself is not evidence of a working connection. */
export function integrationEvidence(db: Database, now: number, includeAccounts: boolean,
  registered = registeredServers(), connectors = desktopConnectorNames()) {
  const apps = new Map<string, Integration>();
  const names = { connectors, servers: registered.map(r => connectors.get(r.name) ?? r.name) };
  function entry(app: ReturnType<typeof mcpAppFromServer>) {
    if (!app || !/^[\p{L}\p{N} ._()+-]{1,80}$/u.test(app.label)) return;
    const item: Integration = apps.get(app.key) ?? { name: app.label, localConfig: false, registered: false };
    apps.set(app.key, item);
    return item;
  }
  for (const server of registered) {
    const item = entry(mcpAppFromServer(server.name, connectors));
    if (!item) continue;
    item.registered = true;
    item.localConfig ||= server.local;
    if (includeAccounts && email(server.account)) {
      const accounts = item.claudeAccounts ??= [];
      if (!accounts.includes(server.account)) accounts.push(server.account);
    }
  }
  // Only explicit MCP results count. Restrict identity extraction to direct
  // profile tools with a structured current-user response. Never scan free text.
  const rows = db.query(`SELECT coalesce(mcp_tool_name,tool_name) AS tool, platform_source AS platform,
    created_at_epoch AS at,
    CASE WHEN json_valid(tool_response) THEN json_type(tool_response, '$.isError') END AS errorFlag,
    CASE WHEN ? AND json_valid(tool_response) AND
      (coalesce(mcp_tool_name,tool_name) GLOB '*__whoami' OR coalesce(mcp_tool_name,tool_name) GLOB '*__get_me'
       OR coalesce(mcp_tool_name,tool_name) GLOB '*__get_current_user')
      THEN json_extract(tool_response, '$.structuredContent.email') END AS account
    FROM tool_uses WHERE id > (SELECT coalesce(max(id),0) FROM tool_uses) - 10000
      AND created_at_epoch BETWEEN ? AND ?
      AND (tool_name GLOB 'mcp_*' OR mcp_tool_name IS NOT NULL OR platform_source = 'opencode')
    ORDER BY created_at_epoch DESC, id DESC`).all(Number(includeAccounts), now - DAY, now) as
    Array<{ tool: string; platform: string; at: number; errorFlag: string | null; account: unknown }>;
  for (const row of rows) {
    const item = entry(mcpAppFromTool(row.tool, names, row.platform));
    if (!item) continue;
    item.lastCall ??= iso(row.at);
    if (row.errorFlag === 'true') item.lastFailure ??= iso(row.at);
    if (row.errorFlag !== 'false') continue;
    item.lastSuccess ??= iso(row.at);
    if (includeAccounts && email(row.account) && !item.identityCheckedAt) {
      item.lastVerifiedProviderAccount = row.account;
      item.identityCheckedAt = iso(row.at);
    }
  }
  return [...apps.values()].sort((a, b) => (b.lastCall ?? '').localeCompare(a.lastCall ?? '') || a.name.localeCompare(b.name));
}

export async function connectionReport(db: Database, sync: CloudSync | null, user: string, includeAccounts: boolean) {
  const status = sync?.belongsToAccount(user) ? await sync.statusWithHubProbe() : null;
  const now = Date.now();
  const reached = status?.hub.reachable === true && !!status.hub.checkedAt && Math.abs(now - status.hub.checkedAt) < 60_000;
  const agents = reached ? recentSyncedAgents(db, user, now) : null;
  return {
    asOf: iso(now), windowHours: 24,
    cloudSync: {
      configured: status?.configured ?? false, verified: reached,
      health: status?.health.state ?? null, pendingObservations: status?.pending.observations ?? null,
      syncedAgentCount: agents?.length ?? null, agents,
    },
    integrations: integrationEvidence(db, now, includeAccounts),
    scope: 'Synced agents count distinct platforms with acknowledged activity visible here in 24 hours. Online sessions are unknown. Integrations reflect this computer and its latest 10,000 calls. Claude accounts identify registrations, not provider identities. Check timestamps and verify live access before relying on it.',
  };
}
