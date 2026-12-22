import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ArmId } from './types.js';

export const REPO_ROOT = resolve(import.meta.dir, '../..');
export const ANTIGRAVITY_PLUGIN_DIR = join(REPO_ROOT, 'packages', 'antigravity-plugin');
export const WORKER_SCRIPT_PATH = join(REPO_ROOT, 'plugin', 'scripts', 'worker-service.cjs');
export const ANTIGRAVITY_MCP_SERVER_PATH = join(ANTIGRAVITY_PLUGIN_DIR, 'scripts', 'mcp-server.cjs');
export const CLAUDE_PLUGIN_DIR = join(REPO_ROOT, 'plugin');

export const FORBIDDEN_LIVE_PORT = 37701;

export interface IsolatedEnvironment {
  arm: ArmId;
  runKey: string;
  rootDir: string;
  homeDir: string;
  dataDir: string;
  pluginDataDir: string;
  codexHome: string;
  claudeConfigDir: string;
  workspaceDir: string;
  workerPort?: number;
  projectId?: string;
  claudeMcpConfigPath?: string;
  claudeSettingsPath?: string;
  claudeOAuthToken?: string;
  workerProcess?: ReturnType<typeof Bun.spawn>;
  cleanup: () => Promise<void>;
}

export async function allocateEphemeralPort(): Promise<number> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const port = await new Promise<number>((resolvePort, reject) => {
      const server = net.createServer();
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const p = typeof addr === 'object' && addr ? addr.port : 0;
        server.close(() => resolvePort(p));
      });
      server.on('error', reject);
    });
    if (port > 0 && port !== FORBIDDEN_LIVE_PORT) {
      return port;
    }
  }
  throw new Error('Failed to allocate an ephemeral port distinct from 37701');
}

export async function readClaudeOAuthTokenSafe(): Promise<string | undefined> {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) {
    return process.env.CLAUDE_CODE_OAUTH_TOKEN.trim();
  }
  try {
    const mod = await import('../../src/shared/oauth-token.js');
    const res = await mod.readClaudeOAuthToken();
    if (res.kind === 'present' && res.token) {
      return res.token;
    }
  } catch {
    // Ignore when keychain/token unavailable
  }
  return undefined;
}

export function buildBaseCleanEnv(iso: IsolatedEnvironment, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  const passthroughKeys = [
    'PATH',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'SHELL',
    'USER',
    'LOGNAME',
    'SSL_CERT_FILE',
    'SSL_CERT_DIR',
    'NODE_EXTRA_CA_CERTS',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
  ];
  for (const key of passthroughKeys) {
    const val = process.env[key];
    if (val !== undefined) env[key] = val;
  }

  env.HOME = iso.homeDir;
  env.USERPROFILE = iso.homeDir;
  env.CODEX_HOME = iso.codexHome;
  env.CLAUDE_CONFIG_DIR = iso.claudeConfigDir;
  env.CLAUDE_MEM_DATA_DIR = iso.dataDir;
  env.CMEM_PLUGIN_DATA = iso.pluginDataDir;
  env.CMEM_DISABLE_AUTO_BOOTSTRAP = 'true';
  env.CLAUDE_MEM_AUTO_UPDATE = 'false';

  if (iso.workerPort) {
    env.CLAUDE_MEM_WORKER_PORT = String(iso.workerPort);
    env.CLAUDE_MEM_WORKER_HOST = '127.0.0.1';
    env.CLAUDE_MEM_WORKER_URL = `http://127.0.0.1:${iso.workerPort}`;
  }
  if (iso.projectId) {
    env.CMEM_PROJECT_ID = iso.projectId;
    env.CLAUDE_MEM_SERVER_PROJECT_ID = iso.projectId;
  }
  if (iso.arm === 'A') {
    env.CLAUDE_MEM_ENABLED = 'false';
  }
  if (iso.arm === 'D') {
    env.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES = 'true';
  }
  for (const [k, v] of Object.entries(extra)) {
    env[k] = v;
  }
  return env;
}

function ensureIsolatedMacOsKeychain(iso: IsolatedEnvironment): void {
  if (process.platform !== 'darwin') return;
  const keychainsDir = join(iso.homeDir, 'Library', 'Keychains');
  const prefsDir = join(iso.homeDir, 'Library', 'Preferences');
  mkdirSync(keychainsDir, { recursive: true });
  mkdirSync(prefsDir, { recursive: true });

  const loginKeychain = join(keychainsDir, 'login.keychain-db');
  if (existsSync(loginKeychain)) return;

  const isoEnv = buildBaseCleanEnv(iso);
  Bun.spawnSync(['security', 'create-keychain', '-p', 'cmem-bench', loginKeychain], {
    env: isoEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  Bun.spawnSync(['security', 'set-keychain-settings', loginKeychain], {
    env: isoEnv,
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

function stageAuthCredentials(iso: IsolatedEnvironment): void {
  const realHome = process.env.HOME || homedir();

  // 0. On macOS, provision an ephemeral unlocked login.keychain-db inside isolated HOME
  // so macOS Security.framework never pops up "Keychain Not Found" modal dialogs.
  ensureIsolatedMacOsKeychain(iso);

  // 1. Antigravity auth only (never copy plugins, hooks.json, mcp_config.json, or DBs)
  const realAgyCliDir = join(realHome, '.gemini', 'antigravity-cli');
  const isoAgyCliDir = join(iso.homeDir, '.gemini', 'antigravity-cli');
  mkdirSync(isoAgyCliDir, { recursive: true });
  for (const fname of ['antigravity-oauth-token', 'settings.json']) {
    const src = join(realAgyCliDir, fname);
    if (existsSync(src)) {
      copyFileSync(src, join(isoAgyCliDir, fname));
    }
  }

  // 2. Codex auth.json only (never copy user hooks.json, config.toml, or SQLite state)
  const realCodexAuth = join(realHome, '.codex', 'auth.json');
  mkdirSync(iso.codexHome, { recursive: true });
  if (existsSync(realCodexAuth)) {
    copyFileSync(realCodexAuth, join(iso.codexHome, 'auth.json'));
  }

  // 3. Clean Claude config dir (token is passed via CLAUDE_CODE_OAUTH_TOKEN in env)
  mkdirSync(iso.claudeConfigDir, { recursive: true });
}

function initializeWorkspaceRepo(workspaceDir: string, setupFiles: Record<string, string>): void {
  mkdirSync(workspaceDir, { recursive: true });
  for (const [relPath, content] of Object.entries(setupFiles)) {
    const full = join(workspaceDir, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  Bun.spawnSync(['git', 'init', '-q'], { cwd: workspaceDir });
  Bun.spawnSync(['git', 'config', 'user.email', 'bench@cmem.local'], { cwd: workspaceDir });
  Bun.spawnSync(['git', 'config', 'user.name', 'CMEM Benchmark'], { cwd: workspaceDir });
  Bun.spawnSync(['git', 'add', '.'], { cwd: workspaceDir });
  Bun.spawnSync(['git', 'commit', '-q', '-m', 'Initial benchmark snapshot'], { cwd: workspaceDir });
}

async function startIsolatedWorker(iso: IsolatedEnvironment): Promise<ReturnType<typeof Bun.spawn>> {
  if (!iso.workerPort) {
    throw new Error('Cannot start isolated worker without workerPort');
  }
  mkdirSync(iso.dataDir, { recursive: true });
  const settings: Record<string, string> = {
    CLAUDE_MEM_WORKER_PORT: String(iso.workerPort),
    CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
    CLAUDE_MEM_PROVIDER: existsSync(join(iso.codexHome, 'auth.json')) ? 'codex' : 'claude',
    CLAUDE_MEM_CHROMA_ENABLED: 'false',
    CLAUDE_MEM_EMBEDDINGS_ENABLED: 'false',
    CLAUDE_MEM_BACKUP_ENABLED: 'false',
    CLAUDE_MEM_REDACT_ENABLED: 'true',
  };
  if (iso.projectId) {
    settings.CMEM_PROJECT_ID = iso.projectId;
    settings.CLAUDE_MEM_SERVER_PROJECT_ID = iso.projectId;
  }
  writeFileSync(join(iso.dataDir, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8');

  const childEnv = buildBaseCleanEnv(iso);
  if (iso.claudeOAuthToken) {
    childEnv.CLAUDE_CODE_OAUTH_TOKEN = iso.claudeOAuthToken;
  }

  const proc = Bun.spawn(['bun', '--no-install', WORKER_SCRIPT_PATH, '--daemon'], {
    env: childEnv,
    cwd: iso.workspaceDir,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const healthUrl = `http://127.0.0.1:${iso.workerPort}/api/health`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(400) });
      if (res.ok) {
        return proc;
      }
    } catch {
      // Waiting for worker startup
    }
    await Bun.sleep(200);
  }
  try {
    proc.kill('SIGKILL');
  } catch {
    // Ignore
  }
  throw new Error(`Isolated worker failed to become healthy on port ${iso.workerPort}`);
}

function writeAntigravityBaselineConfig(iso: IsolatedEnvironment): void {
  const cfgDir = join(iso.homeDir, '.gemini', 'config');
  mkdirSync(join(cfgDir, 'plugins'), { recursive: true });
  writeFileSync(join(cfgDir, 'config.json'), JSON.stringify({ plugins: {} }, null, 2), 'utf8');
  writeFileSync(join(cfgDir, 'hooks.json'), '{}', 'utf8');
  writeFileSync(join(cfgDir, 'mcp_config.json'), '{}', 'utf8');
}

function writeAntigravityMcpOnlyConfig(iso: IsolatedEnvironment): void {
  const cfgDir = join(iso.homeDir, '.gemini', 'config');
  mkdirSync(join(cfgDir, 'plugins'), { recursive: true });
  writeFileSync(join(cfgDir, 'config.json'), JSON.stringify({ plugins: {} }, null, 2), 'utf8');
  writeFileSync(join(cfgDir, 'hooks.json'), '{}', 'utf8');
  const mcpConfig = {
    mcpServers: {
      cmem: {
        command: 'node',
        args: [ANTIGRAVITY_MCP_SERVER_PATH],
        env: {
          CLAUDE_MEM_PLATFORM_SOURCE: 'antigravity',
          CLAUDE_MEM_DATA_DIR: iso.dataDir,
          CLAUDE_MEM_WORKER_PORT: String(iso.workerPort),
          CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
          CMEM_PLUGIN_DATA: iso.pluginDataDir,
          CMEM_DISABLE_AUTO_BOOTSTRAP: 'true',
        },
        tools: {
          search: { eager: true },
          timeline: { eager: true },
          get_observations: { eager: true },
          save_memory: { eager: true },
        },
      },
    },
  };
  writeFileSync(join(cfgDir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2), 'utf8');
}

function installAntigravityNativePlugin(iso: IsolatedEnvironment): void {
  const cfgDir = join(iso.homeDir, '.gemini', 'config');
  mkdirSync(join(cfgDir, 'plugins'), { recursive: true });
  const res = Bun.spawnSync(['agy', '--no-server', 'plugin', 'install', ANTIGRAVITY_PLUGIN_DIR], {
    env: buildBaseCleanEnv(iso),
    cwd: iso.workspaceDir,
  });
  if (res.exitCode !== 0) {
    // Deterministic fallback copy if agy plugin install is unavailable
    cpSync(ANTIGRAVITY_PLUGIN_DIR, join(cfgDir, 'plugins', 'cmem'), { recursive: true });
  }
}

function configureCrossHarnessRelay(iso: IsolatedEnvironment): void {
  installAntigravityNativePlugin(iso);

  const hookServicePath = join(CLAUDE_PLUGIN_DIR, 'scripts', 'hook-service.cjs');

  // Configure Codex isolated config.toml + hooks.json pointing to isolated relay worker
  const tomlLines = [
    'approval_policy = "never"',
    '',
    '[mcp_servers.cmem]',
    'command = "node"',
    `args = [${JSON.stringify(ANTIGRAVITY_MCP_SERVER_PATH)}]`,
    '',
    '[mcp_servers.cmem.env]',
    'CLAUDE_MEM_PLATFORM_SOURCE = "codex"',
    `CLAUDE_MEM_DATA_DIR = ${JSON.stringify(iso.dataDir)}`,
    `CLAUDE_MEM_WORKER_PORT = ${JSON.stringify(String(iso.workerPort))}`,
    'CLAUDE_MEM_WORKER_HOST = "127.0.0.1"',
    `CMEM_PLUGIN_DATA = ${JSON.stringify(iso.pluginDataDir)}`,
    'CMEM_DISABLE_AUTO_BOOTSTRAP = "true"',
  ];
  if (iso.projectId) {
    tomlLines.push(`CMEM_PROJECT_ID = ${JSON.stringify(iso.projectId)}`);
  }
  writeFileSync(join(iso.codexHome, 'config.toml'), tomlLines.join('\n') + '\n', 'utf8');

  writeFileSync(
    join(iso.codexHome, 'hooks.json'),
    JSON.stringify(
      {
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} codex session-init`,
                  timeout: 5,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: '.*',
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} codex observation`,
                  timeout: 5,
                },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} codex summarize`,
                  timeout: 5,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  // Configure Claude isolated --mcp-config + --settings hooks pointing to isolated relay worker
  const claudeMcpConfigPath = join(iso.rootDir, 'claude-mcp.json');
  writeFileSync(
    claudeMcpConfigPath,
    JSON.stringify(
      {
        mcpServers: {
          cmem: {
            command: 'node',
            args: [ANTIGRAVITY_MCP_SERVER_PATH],
            env: {
              CLAUDE_MEM_PLATFORM_SOURCE: 'claude-code',
              CLAUDE_MEM_DATA_DIR: iso.dataDir,
              CLAUDE_MEM_WORKER_PORT: String(iso.workerPort),
              CLAUDE_MEM_WORKER_HOST: '127.0.0.1',
              CMEM_PLUGIN_DATA: iso.pluginDataDir,
              CMEM_DISABLE_AUTO_BOOTSTRAP: 'true',
              ...(iso.projectId ? { CMEM_PROJECT_ID: iso.projectId } : {}),
            },
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );
  iso.claudeMcpConfigPath = claudeMcpConfigPath;

  const claudeSettingsPath = join(iso.rootDir, 'claude-settings.json');
  writeFileSync(
    claudeSettingsPath,
    JSON.stringify(
      {
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} claude-code session-init`,
                  timeout: 15,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: '*',
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} claude-code observation`,
                  timeout: 15,
                },
              ],
            },
          ],
          Stop: [
            {
              hooks: [
                {
                  type: 'command',
                  command: `bun --no-install ${JSON.stringify(hookServicePath)} claude-code summarize`,
                  timeout: 15,
                },
              ],
            },
          ],
        },
      },
      null,
      2,
    ),
    'utf8',
  );
  iso.claudeSettingsPath = claudeSettingsPath;
}

export async function waitForWorkerIdle(workerPort: number, maxWaitMs = 10_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${workerPort}/api/stats`, {
        signal: AbortSignal.timeout(500),
      });
      if (res.ok) {
        const data = (await res.json()) as { worker?: { activeSessions?: number } };
        if ((data.worker?.activeSessions ?? 0) === 0) {
          return;
        }
      }
    } catch {
      // Ignore transient error
    }
    await Bun.sleep(250);
  }
}

export async function createIsolatedEnvironment(options: {
  arm: ArmId;
  runKey: string;
  taskId?: string;
  setupFiles: Record<string, string>;
  mode: 'mock' | 'live';
  preserveDataDirOnCleanup?: boolean;
}): Promise<IsolatedEnvironment> {
  const rootDir = mkdtempSync(join(tmpdir(), `cmem-bench-${options.arm}-`));
  const homeDir = join(rootDir, 'home');
  const dataDir = join(rootDir, 'claude-mem-data');
  const pluginDataDir = join(rootDir, 'plugin-data');
  const codexHome = join(homeDir, '.codex');
  const claudeConfigDir = join(homeDir, '.claude');
  const workspaceDir = join(rootDir, options.taskId || 'workspace');

  mkdirSync(homeDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(pluginDataDir, { recursive: true });

  initializeWorkspaceRepo(workspaceDir, options.setupFiles);

  const iso: IsolatedEnvironment = {
    arm: options.arm,
    runKey: options.runKey,
    rootDir,
    homeDir,
    dataDir,
    pluginDataDir,
    codexHome,
    claudeConfigDir,
    workspaceDir,
    cleanup: async () => {
      if (iso.workerProcess) {
        try {
          iso.workerProcess.kill('SIGTERM');
          await Promise.race([iso.workerProcess.exited, Bun.sleep(2500)]);
          iso.workerProcess.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }
      if (process.platform === 'darwin') {
        const loginKeychain = join(homeDir, 'Library', 'Keychains', 'login.keychain-db');
        if (existsSync(loginKeychain)) {
          let resolvedPath = loginKeychain;
          try {
            resolvedPath = realpathSync(loginKeychain);
          } catch {
            // Fallback to unresolved path
          }
          try {
            Bun.spawnSync(['security', 'delete-keychain', resolvedPath], {
              env: { ...process.env, HOME: homeDir },
              stdout: 'pipe',
              stderr: 'pipe',
            });
          } catch {
            // Ignore cleanup errors
          }
        }
      }
      // Always delete staged auth files immediately
      try {
        rmSync(homeDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
      if (!options.preserveDataDirOnCleanup) {
        try {
          rmSync(rootDir, { recursive: true, force: true });
        } catch {
          // Ignore
        }
      }
    },
  };

  if (options.mode === 'live') {
    stageAuthCredentials(iso);
    iso.claudeOAuthToken = await readClaudeOAuthTokenSafe();

    if (options.arm === 'A') {
      writeAntigravityBaselineConfig(iso);
    } else {
      iso.workerPort = await allocateEphemeralPort();
      if (options.arm === 'D') {
        iso.projectId = `cmem-bench-relay-${options.runKey}`;
      }
      iso.workerProcess = await startIsolatedWorker(iso);

      if (options.arm === 'B') {
        writeAntigravityMcpOnlyConfig(iso);
      } else if (options.arm === 'C') {
        installAntigravityNativePlugin(iso);
      } else if (options.arm === 'D') {
        configureCrossHarnessRelay(iso);
      }
    }
  } else {
    // Mock mode: create deterministic lightweight isolated dirs without spawning live worker/CLIs
    if (options.arm !== 'A') {
      iso.workerPort = await allocateEphemeralPort();
    }
    if (options.arm === 'D') {
      iso.projectId = `cmem-bench-relay-mock-${options.runKey}`;
    }
  }

  return iso;
}
