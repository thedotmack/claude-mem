
import express, { Request, Response } from 'express';
import { z } from 'zod';
import path from 'path';
import { existsSync, renameSync } from 'fs';
import { getPackageRoot, paths, expandTilde } from '../../../../shared/paths.js';
import { logger } from '../../../../utils/logger.js';
import { ModeManager } from '../../../domain/ModeManager.js';
import { SettingsManager } from '../../SettingsManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { coercePersistedSettingValue, SettingsDefaultsManager, type SettingsDefaults } from '../../../../shared/SettingsDefaultsManager.js';
import { clearPortCache } from '../../../../shared/worker-utils.js';
import { snapshotDependencyHealth } from '../../../../shared/dependency-health.js';
import { ensureSettingsDocument, updateSettingsDocument } from '../../../../shared/settings-document.js';
import { SETTINGS_SCHEMA, SETTING_KEYS, isSettingKey, type SettingIssue, type SettingsMetadata } from '../../../../shared/settings-schema.js';
import { emitContextInvalidation, noteUserSettingsSaved } from '../../../../shared/context-invalidation.js';
import { isCmemGatewayUrl } from '../../../../shared/cmem-gateway.js';
import { isGeminiAvailable } from '../../GeminiProvider.js';
import { resolveOpenAICompatConfig } from '../../OpenAICompatProvider.js';
import { resolveOpenRouterConfigFromSettings } from '../../OpenRouterProvider.js';
import { restartSettingValue, validateSettings, LEGACY_WRITABLE_SETTINGS } from './settings-validation.js';

const toggleMcpSchema = z.object({
  enabled: z.boolean(),
}).passthrough();

const updateSettingsSchema = z.object({}).passthrough();

// GET /api/settings has no auth. Secrets are masked via SECRET_SETTING_KEYS,
// derived from the schema flags and the file-only set below (see its
// definition for why derivation beats a hand list). A bare
// /API_KEY|_TOKEN|SECRET/i regex over ALL keys would also match
// CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS / SHOW_WORK_TOKENS (boolean display
// prefs) and corrupt them on every GET (#3680 / #3861).

function maskSecretString(value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length);
  return `${'*'.repeat(value.length - 4)}${value.slice(-4)}`;
}

/**
 * A secret as GET may show it, in every shape settings.json can hold: a string
 * (a single key, or a comma/newline list, masked as a whole), an array (a key
 * pool written as JSON: each entry masked), or anything else (hidden whole).
 * Empty values stay as they are, so the viewer can tell "unset" apart.
 */
function maskSecretValue(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return value;
  if (typeof value === 'string') return maskSecretString(value);
  if (Array.isArray(value)) return value.map(entry => (typeof entry === 'string' ? maskSecretString(entry) : '****'));
  return '****';
}

// Viewer save posts the GET body back unchanged. Treat a secret as untouched
// only when the submitted value equals the mask of the currently stored
// secret — not "any string starting with *", which would silently drop a
// legitimate replacement key that happens to begin with '*'. Arrays compare
// entry by entry, so a pool written as JSON survives a save too.
function isUnchangedMaskedSecret(incoming: unknown, stored: unknown): boolean {
  if (incoming === undefined || incoming === null || incoming === '') return false;
  return JSON.stringify(incoming) === JSON.stringify(maskSecretValue(stored));
}

function redactSecretSettings<T extends object>(settings: T): T {
  const redacted: Record<string, unknown> = { ...(settings as Record<string, unknown>) };
  for (const key of SECRET_SETTING_KEYS) {
    if (key in redacted) {
      redacted[key] = maskSecretValue(redacted[key]);
    }
  }
  return redacted as T;
}

// Spawn-binary paths and filesystem/listen redirects: file/env only. Even if
// a key is accidentally re-added to the HTTP write list below, this set keeps
// it from being persisted via POST. CLAUDE_MEM_DATA_DIR is where memories and
// every secret live — an HTTP-writable redirect hands them to any caller that
// reaches the API. CLAUDE_MEM_WORKER_HOST decides the bind interface; changing
// it remotely could re-expose the worker on a non-loopback address without
// the local API token ever being written. The auto-update pair
// decides what the installer runs on this machine:
// CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL names the file that picks the
// version `npx claude-mem@<version> update` installs (the updater reads it
// from the file alone, never the environment: auto-update-check.ts
// readAutoUpdateSettings), and CLAUDE_MEM_AUTO_UPDATE decides whether that
// runs at all. Provider endpoints also choose where stored credentials and
// prompt content go; the compatible preset supplies that destination when
// its explicit base URL is empty, so it has the same boundary.
// CLAUDE_MEM_LOCAL_API_TOKEN is the credential the local-api-token mode checks; a
// caller that could rewrite or clear it over HTTP would hold the key to the
// door it is meant to guard.
export const FILE_ONLY_SETTING_KEYS = new Set<string>([
  ...SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].fileOnly),
  'CLAUDE_MEM_WORKER_INGEST_TOKEN',
  'CLAUDE_MEM_WORKER_HOST',
  'CLAUDE_MEM_AUTO_UPDATE',
  'CLAUDE_MEM_AUTO_UPDATE_PROMOTED_RELEASE_URL',
  // The per-session endpoint map and named profile registry/selectors choose
  // where requests and pool keys go: the viewer and POST /api/settings may not
  // repoint endpoints or profile roles over HTTP. File/env only.
  'CLAUDE_MEM_OPENAI_COMPAT_SESSION_ENDPOINTS',
  'CLAUDE_MEM_OPENAI_COMPAT_PROFILES',
  'CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE',
  'CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY',
  'CLAUDE_MEM_OPENROUTER_EXTRA_BODY',
  'CLAUDE_MEM_API_AGENT_EXTRA_BODY',
  'CLAUDE_MEM_LOCAL_API_TOKEN',
  // It decides which host receives that token, so it is part of the same boundary:
  // a caller that could point it at its own host over HTTP would only have to wait
  // for the next hook to hand it the token (#6390).
  'CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST',
  // These two name the Claude credential profile: the directory the OAuth
  // token is read from and the one the SDK child inherits as
  // CLAUDE_CONFIG_DIR. On Linux and Windows that directory holds the
  // credential file itself (src/shared/oauth-token.ts readStoredClaudeCredential);
  // on macOS the keychain lookup is derived from the path and falls back to the
  // same file. A caller that could rewrite either over HTTP could point the
  // credential store at a directory it controls and have the worker inject
  // that directory's token into every SDK child it spawns, or read a
  // .credentials.json from any path it names. File/env only, like the token
  // above.
  'CLAUDE_MEM_CLAUDE_CONFIG_DIR',
  'CLAUDE_MEM_OBSERVER_CLAUDE_CONFIG_DIR',
  // The folder that holds files about the owner's life. A caller that could
  // point it elsewhere over HTTP would choose where those are written and what
  // the page reads back.
  'CLAUDE_MEM_PERSONAL_AI_DIR',
  // Where memory text and a key go for decision scoring and reranking.
  'CLAUDE_MEM_DECISION_PROVIDER',
  'CLAUDE_MEM_DECISION_API_KEY',
  'CLAUDE_MEM_DECISION_MODEL',
  'CLAUDE_MEM_DECISION_BASE_URL',
  'CLAUDE_MEM_SEARCH_RERANK_ENABLED',
  // Read-only remote MCP bearer token delivered by the installer; never writable or readable in cleartext over HTTP.
  'CLAUDE_MEM_CLOUD_SYNC_MCP_TOKEN',
]);

// The GET mask set, derived: schema-flagged secrets (incl. the rotation
// pools), every credential-shaped file-only key above, and the contact
// details the viewer never shows. The file-only scope is what makes the
// shape test safe - display prefs like CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS
// are not file-only, so they are never masked. Adding a secret to the schema
// (secret: true) or the file-only set masks it by construction;
// settings-mask-derivation.test.ts pins the derivation.
const CREDENTIAL_SHAPED_KEY = /TOKEN|SECRET|API_KEY|_KEYS$|PASSWORD|PROFILE/;
export const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set<string>([
  ...SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].secret),
  ...[...FILE_ONLY_SETTING_KEYS].filter(key => CREDENTIAL_SHAPED_KEY.test(key)),
  // Credentials that live in neither registry above (not schema-flagged, not
  // file-only) but must never leave via this unauthenticated GET. Keep this
  // list short: prefer schema/file-only membership for new secrets.
  // The rotation pools hold credentials exactly like the singular keys;
  // leaving them out would mask the primary key and hand back every rotation
  // key in cleartext from an unauthenticated GET.
  'CLAUDE_MEM_GEMINI_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_OPENAI_COMPAT_API_KEYS',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY',
  'CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS',
  'CLAUDE_MEM_CLOUD_SYNC_TOKEN',
  'CLAUDE_MEM_TELEGRAM_BOT_TOKEN',
  'CLAUDE_MEM_TELEGRAM_WRAPUP_ROUTES',
  'CLAUDE_MEM_SERVER_API_KEY',
  'CLAUDE_MEM_SERVER_BETA_API_KEY',
  'CLAUDE_MEM_PRO_MEMORY_KEY',
  'CLAUDE_MEM_REDIS_URL',
  'CLAUDE_MEM_GROK_BOT_WEBHOOK_SECRET',
  'CLAUDE_MEM_GROK_BOT_WEBHOOK_URL',
  'CLAUDE_MEM_NOTION_TOKEN',
  'CLAUDE_MEM_HINDSIGHT_API_KEY',
  // Contact details, not credentials, but this GET answers any localhost page.
  // The viewer never shows them, and HTTP cannot write them.
  'CLAUDE_MEM_ONLINE_SIGNUP_EMAIL',
  'CLAUDE_MEM_ONLINE_SIGNUP_NOTE',
  'CLAUDE_MEM_PRO_TRIAL_EMAIL',
]);

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function splitHostHeader(hostHeader: string): { hostname: string; port: string } {
  if (hostHeader.startsWith('[')) {
    const match = hostHeader.match(/^\[([^\]]+)\](?::(\d+))?$/);
    return { hostname: match?.[1] ?? hostHeader, port: match?.[2] ?? '80' };
  }
  const colon = hostHeader.lastIndexOf(':');
  if (colon === -1) return { hostname: hostHeader, port: '80' };
  return { hostname: hostHeader.slice(0, colon), port: hostHeader.slice(colon + 1) };
}

/**
 * True when a browser Origin is present and is not the same loopback host:port
 * as this request. Used to reject settings writes from other localhost pages
 * without adding a new auth scheme. Exported for unit tests.
 */
export function isForeignLoopbackBrowserWrite(req: Pick<Request, 'headers'>): boolean {
  const rawOrigin = req.headers?.origin;
  if (Array.isArray(rawOrigin)) return true;
  const origin = rawOrigin;
  if (typeof origin !== 'string' || origin.length === 0) return false;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return true;
  }
  if (originUrl.protocol !== 'http:') return true;
  if (!LOOPBACK_HOSTNAMES.has(originUrl.hostname)) return true;

  const rawHost = req.headers?.host;
  if (Array.isArray(rawHost)) return true;
  const hostHeader = rawHost;
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) return true;

  const { hostname, port } = splitHostHeader(hostHeader);
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return true;

  const originPort = originUrl.port || '80';
  return originPort !== port;
}

/**
 * True when a GET comes from a browser page other than the worker's own. A
 * read that runs something for the caller (resolving a project from `cwd` runs
 * `git` there) needs more than the write guard: a `no-cors` fetch or an
 * `<img src>` sends no Origin, so this also refuses a foreign Referer and a
 * `same-site`/`cross-site` fetch with neither header (another localhost port is
 * same-site). Requests with no Origin, Referer or Sec-Fetch-Site (hooks, the
 * CLI, the MCP server) and `same-origin`/`none` fetches pass. Exported for tests.
 */
export function isForeignBrowserRead(req: Pick<Request, 'headers'>, isOwnOrigin?: (origin: string) => boolean): boolean {
  const rawOrigin = req.headers?.origin;
  if (isForeignLoopbackBrowserWrite(req) && !(typeof rawOrigin === 'string' && isOwnOrigin?.(rawOrigin))) return true;
  const rawReferer = req.headers?.referer;
  if (Array.isArray(rawReferer)) return true;
  const hasReferer = typeof rawReferer === 'string' && rawReferer.length > 0;
  if (hasReferer) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(rawReferer).origin;
    } catch {
      return true;
    }
    if (isForeignLoopbackBrowserWrite({ headers: { origin: refererOrigin, host: req.headers.host } }) && !isOwnOrigin?.(refererOrigin)) return true;
  }
  const site = req.headers?.['sec-fetch-site'];
  if (site === 'same-site' || site === 'cross-site') {
    const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.length > 0;
    if (!hasOrigin && !hasReferer) return true;
  }
  return false;
}

// The worker's Host middleware runs before routes. A TLS terminator can forward
// over HTTP or change Host, so also recognize the configured public viewer URL.
// Shared by every viewer read that refuses a foreign page (the SSE stream,
// logs): the viewer's own page (loopback, LAN, or the published
// URL) passes, any other page does not.
export function isOwnViewerOrigin(req: Request, origin: string, publicUrl: string): boolean {
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  if (!URL.canParse(origin)) return false;
  const viewer = new URL(origin);
  if (viewer.protocol !== 'http:' && viewer.protocol !== 'https:') return false;
  const host = req.get('host');
  if (host && (site === 'same-origin' || viewer.protocol === `${req.protocol}:`)) {
    const servingUrl = `${viewer.protocol}//${host}`;
    if (URL.canParse(servingUrl) && new URL(servingUrl).origin === viewer.origin) return true;
  }
  return typeof publicUrl === 'string' && URL.canParse(publicUrl) && new URL(publicUrl).origin === viewer.origin;
}

function isDefaultKey(key: string, defaults: SettingsDefaults): key is keyof SettingsDefaults {
  return Object.hasOwn(defaults, key);
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

class SettingsRefusal extends Error {
  constructor(message: string, readonly issues: SettingIssue[]) {
    super(message);
  }
}

export class SettingsRoutes extends BaseRouteHandler {
  constructor(
    private settingsManager: SettingsManager,
    private getBootSettings?: () => Readonly<SettingsDefaults> | undefined,
    private publicViewerUrl = '',
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/settings/metadata', this.handleGetSettingsMetadata.bind(this));
    app.get('/api/settings', this.handleGetSettings.bind(this));
    app.post('/api/settings', validateBody(updateSettingsSchema), this.handleUpdateSettings.bind(this));
    app.get('/api/settings/dependency-health', this.handleGetDependencyHealth.bind(this));

    app.get('/api/modes', this.handleGetModes.bind(this));

    app.get('/api/mcp/status', this.handleGetMcpStatus.bind(this));
    app.post('/api/mcp/toggle', validateBody(toggleMcpSchema), this.handleToggleMcp.bind(this));
  }

  /**
   * Modes a person can pick, globally (CLAUDE_MEM_MODE) or for one project
   * (`.claude-mem.json`): id, name, description, and whether it ships with
   * Claude-Mem or was installed by the user. `active` is the global mode.
   */
  private handleGetModes = this.wrapHandler((req: Request, res: Response): void => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: "Modes are only available to the worker's own viewer" });
      return;
    }
    const modes = ModeManager.getInstance();
    let active: string | null = null;
    try {
      active = modes.getActiveModeId();
    } catch (error) {
      logger.warn('HTTP', `No global mode loaded for /api/modes: ${error instanceof Error ? error.message : String(error)}`);
    }
    res.json({ active, modes: modes.listModes() });
  });

  private handleGetSettings = this.wrapHandler((req: Request, res: Response): void => {
    // Read guard, same rule as /api/settings/metadata: a page other than the
    // viewer's own must not read the settings document, even masked. CORS
    // admits any http://localhost:* page, so without this a co-resident dev
    // server (or an npm postinstall's page) reads the worker's config.
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Settings are only available to the worker\'s own viewer' });
      return;
    }
    const settingsPath = paths.settings();
    ensureSettingsDocument(settingsPath, SettingsDefaultsManager.defaultsForSettingsPath(settingsPath));
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    res.json(redactSecretSettings(settings));
  });

  private handleGetSettingsMetadata = this.wrapHandler((req: Request, res: Response): void => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: "Settings metadata is only available to the worker's own viewer" });
      return;
    }

    const settingsPath = paths.settings();
    const defaults = SettingsDefaultsManager.defaultsForSettingsPath(settingsPath);
    const effective = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
    const persisted = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
    const boot = this.getBootSettings?.();
    const restartRequiredKeys = SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].restart);
    const metadata: SettingsMetadata = {
      defaults: Object.fromEntries(SETTING_KEYS.filter(key => !SETTINGS_SCHEMA[key].secret).map(key => [key, defaults[key]])),
      envOverriddenKeys: SETTING_KEYS.filter(key => SettingsDefaultsManager.environmentOverride(key) !== undefined),
      restartRequiredKeys,
      fileOnlyKeys: SETTING_KEYS.filter(key => FILE_ONLY_SETTING_KEYS.has(key)),
      configuredSecretKeys: [],
      clearableSecretKeys: [],
      remainingSecretKeys: [],
      restartPendingKeys: boot ? restartRequiredKeys.filter(key =>
        !FILE_ONLY_SETTING_KEYS.has(key)
        && restartSettingValue(key, effective[key], defaults[key]) !== restartSettingValue(key, boot[key], defaults[key])
      ) : [],
    };
    const geminiKey = 'CLAUDE_MEM_GEMINI_API_KEY';
    const openRouterKey = 'CLAUDE_MEM_OPENROUTER_API_KEY';
    const drexKey = 'CLAUDE_MEM_DREX_API_KEY';
    const canClear = (key: typeof geminiKey | typeof openRouterKey | typeof drexKey) => {
      const stored = persisted[key];
      return typeof stored === 'string' && stored.trim() !== '' && !metadata.envOverriddenKeys.includes(key);
    };

    if (isGeminiAvailable(effective)) metadata.configuredSecretKeys.push(geminiKey);
    const canClearGemini = canClear(geminiKey);
    if (canClearGemini) metadata.clearableSecretKeys.push(geminiKey);
    if (canClearGemini ? isGeminiAvailable({ ...effective, [geminiKey]: '' }) : metadata.configuredSecretKeys.includes(geminiKey)) {
      metadata.remainingSecretKeys.push(geminiKey);
    }

    const openRouter = resolveOpenRouterConfigFromSettings(persisted, effective);
    if (openRouter.apiKeys.length) metadata.configuredSecretKeys.push(openRouterKey);
    const storedOpenRouterUrl = persisted.CLAUDE_MEM_OPENROUTER_BASE_URL;
    const canClearOpenRouter = canClear(openRouterKey) && !isCmemGatewayUrl(openRouter.apiUrl)
      && !(typeof storedOpenRouterUrl === 'string' && isCmemGatewayUrl(storedOpenRouterUrl));
    if (canClearOpenRouter) metadata.clearableSecretKeys.push(openRouterKey);
    const remainingOpenRouter = canClearOpenRouter
      ? resolveOpenRouterConfigFromSettings({ ...persisted, [openRouterKey]: '' }, { ...effective, [openRouterKey]: '' })
      : openRouter;
    if (remainingOpenRouter.apiKeys.length) metadata.remainingSecretKeys.push(openRouterKey);

    if (resolveOpenAICompatConfig(settingsPath, undefined, undefined, effective).apiKeys.length) metadata.configuredSecretKeys.push('CLAUDE_MEM_OPENAI_COMPAT_API_KEY');

    // Drex has one key, from settings.json or the worker environment, so clearing the stored key leaves none.
    if (typeof effective[drexKey] === 'string' && effective[drexKey].trim()) {
      metadata.configuredSecretKeys.push(drexKey);
      (canClear(drexKey) ? metadata.clearableSecretKeys : metadata.remainingSecretKeys).push(drexKey);
    }
    res.json(metadata);
  });

  private handleGetDependencyHealth = this.wrapHandler((req: Request, res: Response): void => {
    // The snapshot names executable paths and recorded failure messages, so a
    // page other than the worker's own viewer must not read it (worker CORS
    // admits every http://localhost:* page). Origin-less callers keep working.
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Dependency health is only available to the worker\'s own viewer' });
      return;
    }
    res.json(snapshotDependencyHealth());
  });

  private handleUpdateSettings = this.wrapHandler((req: Request, res: Response): void => {
    // Browser POSTs always send Origin. Reject cross-port loopback origins so
    // another http://localhost:* page cannot write settings. Origin-less
    // clients (hooks, CLI, curl) keep the existing loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({
        success: false,
        error: 'Settings writes from a different localhost origin are not allowed'
      });
      return;
    }

    const settingsPath = paths.settings();

    const defaults = SettingsDefaultsManager.defaultsForSettingsPath(settingsPath);
    const shown = redactSecretSettings(SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true }));
    let result;
    let startupContextChanged = false;
    try {
      result = updateSettingsDocument(settingsPath, {}, defaults, target => {
        const overrides: SettingIssue[] = [];
        const changes: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(req.body)) {
          if ((!isSettingKey(key) && !LEGACY_WRITABLE_SETTINGS.has(key)) || FILE_ONLY_SETTING_KEYS.has(key)) continue;
          if (!isDefaultKey(key, defaults)) continue;
          if (SettingsDefaultsManager.environmentOverride(key) !== undefined) {
            if (!sameValue(value, shown[key])) overrides.push({ key, code: 'env-overridden', params: {} });
            continue;
          }
          const stored = Object.hasOwn(target, key) ? target[key] : defaults[key];
          if (sameValue(value, stored) || sameValue(value, coercePersistedSettingValue(stored)) || (SECRET_SETTING_KEYS.has(key) && isUnchangedMaskedSecret(value, stored))) continue;
          changes[key] = value;
        }
        if (overrides.length) {
          throw new SettingsRefusal(`${overrides[0].key} is overridden by the worker environment`, overrides);
        }
        const validation = validateSettings(changes);
        if (!validation.valid) throw new SettingsRefusal(validation.error, validation.issues);
        startupContextChanged = Object.keys(changes).some(key => isSettingKey(key) && SETTINGS_SCHEMA[key].group === 'next-session');
        Object.assign(target, changes);

        // Resolve a legacy file-only path already on disk before spawning Claude.
        if (typeof target.CLAUDE_CODE_PATH === 'string' && target.CLAUDE_CODE_PATH) {
          target.CLAUDE_CODE_PATH = expandTilde(target.CLAUDE_CODE_PATH);
        }
      });
    } catch (error) {
      if (!(error instanceof SettingsRefusal)) throw error;
      res.status(400).json({ success: false, error: error.message, issues: error.issues });
      return;
    }
    if (result.status === 'refused') {
      logger.error('HTTP', 'Failed to persist settings file', { settingsPath }, result.error instanceof Error ? result.error : new Error(String(result.error)));
      res.status(500).json({ success: false, error: `Settings file could not be updated. Repair or restore ${settingsPath}.` });
      return;
    }

    clearPortCache();
    // Drop cached settings snapshots first, so the re-render below reads this save.
    noteUserSettingsSaved();
    // A new session can read a file without contacting the worker. Withdraw
    // the old block and reject late renders before acknowledging a filter change.
    emitContextInvalidation('all', 'settings', startupContextChanged ? 'removal' : 'additive');

    logger.info('WORKER', 'Settings updated');
    res.json({ success: true, message: 'Settings updated successfully' });
  });

  private handleGetMcpStatus = this.wrapHandler((req: Request, res: Response): void => {
    const enabled = this.isMcpEnabled();
    res.json({ enabled });
  });

  private handleToggleMcp = this.wrapHandler((req: Request, res: Response): void => {
    // The MCP toggle renames the plugin's .mcp.json, so it gets the same
    // browser cross-port rejection as POST /api/settings: the viewer's own
    // page keeps working, another localhost origin cannot flip the MCP server.
    // Origin-less clients (hooks, CLI, curl) keep the loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({
        success: false,
        error: 'Settings writes from a different localhost origin are not allowed'
      });
      return;
    }

    const { enabled } = req.body as z.infer<typeof toggleMcpSchema>;

    this.toggleMcp(enabled);
    res.json({ success: true, enabled: this.isMcpEnabled() });
  });

  // Installed plugin: the worker bundle runs from <pluginRoot>/scripts, so the
  // package root is the plugin root and holds .mcp.json. Repo checkout: plugin/.
  // Same layout resolution as ViewerRoutes' UI assets.
  private mcpConfigDir(): string {
    const packageRoot = getPackageRoot();
    const candidates = [packageRoot, path.join(packageRoot, 'plugin')];
    return candidates.find(dir =>
      existsSync(path.join(dir, '.mcp.json')) || existsSync(path.join(dir, '.mcp.json.disabled'))
    ) ?? candidates[0];
  }

  private isMcpEnabled(): boolean {
    return existsSync(path.join(this.mcpConfigDir(), '.mcp.json'));
  }

  private toggleMcp(enabled: boolean): void {
    const mcpDir = this.mcpConfigDir();
    const mcpPath = path.join(mcpDir, '.mcp.json');
    const mcpDisabledPath = path.join(mcpDir, '.mcp.json.disabled');

    if (enabled && existsSync(mcpDisabledPath)) {
      renameSync(mcpDisabledPath, mcpPath);
      logger.info('WORKER', 'MCP search server enabled');
    } else if (!enabled && existsSync(mcpPath)) {
      renameSync(mcpPath, mcpDisabledPath);
      logger.info('WORKER', 'MCP search server disabled');
    } else {
      logger.debug('WORKER', 'MCP toggle no-op (already in desired state)', { enabled });
    }
  }

}
