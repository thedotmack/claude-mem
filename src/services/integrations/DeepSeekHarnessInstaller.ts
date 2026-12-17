import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MARKETPLACE_ROOT, DATA_DIR, USER_SETTINGS_PATH, expandHome } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { writeJsonFileAtomic, readJsonFileWithBom } from '../../shared/atomic-json.js';
import { LIBRARY_GROUPS } from '../wire-gateway/library/agent-library-targets.js';
import { readLibraryRecords, recordedItemsOf } from '../wire-gateway/library/library-record.js';
import { applyLibraryForInstaller, defaultLibraryContext, removeLibraryForInstaller } from '../wire-gateway/library/library-runtime.js';
import type { JsonFileStyle, LibraryConfigEdit, LibraryItem, LibraryMigration, LibraryValue } from '../wire-gateway/library/types.js';
import { buildSpawnSyncInvocation, lookupWindowsCommand, spawnHidden } from '../../shared/spawn.js';
import type { TranscriptSchema, TranscriptWatchConfig, WatchTarget } from '../transcripts/types.js';

const PACKAGE_NAME = '@claude-mem/dsh';
const WATCH_NAME = 'dsh';
const PROFILE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
function markerPath(): string { return join(DATA_DIR, 'integrations', 'dsh.json'); }
function readInstallState(): { profiles: string[] } {
  if (!existsSync(markerPath())) return { profiles: [] };
  const state = readJsonFileWithBom<{ profiles: string[] }>(markerPath());
  if (!Array.isArray(state.profiles) || !state.profiles.every(profile => typeof profile === 'string' && PROFILE_NAME.test(profile))) {
    throw new Error('Invalid managed DSH profile state: ' + markerPath());
  }
  return state;
}
export function dshWatchConfigPath(): string {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  return expandHome(settings.CLAUDE_MEM_TRANSCRIPTS_CONFIG_PATH);
}
export function findDshPackage(): string | null {
  const roots = [MARKETPLACE_ROOT];
  if (process.env.CLAUDE_MEM_DEV_HOOK_SOURCE === '1') roots.push(process.cwd());
  for (const root of roots) {
    const dir = join(root, 'dsh');
    if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'lib', 'index.js'))) return dir;
  }
  return null;
}

function readWatchConfig(): TranscriptWatchConfig {
  const file = dshWatchConfigPath();
  if (!existsSync(file)) return { version: 1, schemas: {}, watches: [], stateFile: join(DATA_DIR, 'transcript-watch-state.json') };
  const config = readJsonFileWithBom<TranscriptWatchConfig>(file);
  if (config.version !== 1 || !Array.isArray(config.watches) || (config.schemas !== undefined && (!config.schemas || typeof config.schemas !== 'object' || Array.isArray(config.schemas)))) {
    throw new Error('Invalid transcript-watch config; repair ' + file + ' and retry.');
  }
  return config;
}
/**
 * `schema` is null for a remove (or when the schema is the user's to keep).
 * `refreshSchema`: claude-mem's own watch is the only dsh watch, so the schema
 * is brought up to the package's current one even when an install from before
 * the record wrote it; otherwise it is set only when absent. `managedWatch`:
 * claude-mem's watch as it is in the file, whose settings a reinstall keeps.
 */
function dshWatchItems(schema: TranscriptSchema | null, refreshSchema = false, managedWatch?: WatchTarget): LibraryItem[] {
  const file = dshWatchConfigPath();
  const sessions = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions');
  const items: LibraryItem[] = [];
  if (schema) {
    items.push({
      kind: 'setting', id: 'setting:schema', group: LIBRARY_GROUPS.settings, place: 'member', file, format: 'json',
      // Kept on uninstall, as the pre-Library uninstall kept it: a user-managed watch may name the dsh schema.
      keyPath: ['schemas', 'dsh'], value: schema as unknown as LibraryValue, keepOnRemove: true,
      ...(refreshSchema ? { whenUnrecorded: 'adopt' as const } : { whenUnrecorded: 'leave' as const, onlyWhenAbsent: true }),
    });
  }
  items.push({
    kind: 'setting', id: 'setting:watch', group: LIBRARY_GROUPS.settings, place: 'json-array-entry', file, arrayKeyPath: ['watches'],
    // claude-mem's own watch keeps every setting it has; only its home follows DSH_HOME.
    entry: (managedWatch ? { ...managedWatch, path: sessions } : { name: WATCH_NAME, path: sessions, schema: 'dsh', startAtEnd: true, managedBy: 'claude-mem' }) as unknown as LibraryValue,
    isPreLibraryEntry: (watch) => (watch as { name?: unknown; managedBy?: unknown } | null)?.name === WATCH_NAME && (watch as { managedBy?: unknown }).managedBy === 'claude-mem',
  });
  return items;
}

function dshJsonStyles(): Record<string, JsonFileStyle> {
  return {
    [dshWatchConfigPath()]: {
      finalNewline: true,
      initialDocument: { version: 1, schemas: {}, watches: [], stateFile: join(DATA_DIR, 'transcript-watch-state.json') },
    },
  };
}

/**
 * A managed watch an install from before the Library record wrote has its
 * home moved where it is: the Library would otherwise take it out and append
 * a new one, losing its place among the user's watches. Only while the record
 * holds nothing in the file; a recorded watch is replaced in place by the
 * engine (and moving it here first would read as the user's edit).
 */
function preLibraryManagedWatchHomeMigration(): LibraryMigration[] {
  const file = dshWatchConfigPath();
  const record = readLibraryRecords(defaultLibraryContext().libraryDirectory).dsh;
  if (record && recordedItemsOf(record).some((item) => item.path === file)) return [];
  const sessions = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions');
  return [{
    file,
    format: 'json',
    compute(document): LibraryConfigEdit[] {
      const watches = (document as { watches?: unknown } | null)?.watches;
      if (!Array.isArray(watches)) return [];
      const index = watches.findIndex((watch) => (watch as { name?: unknown } | null)?.name === WATCH_NAME
        && (watch as { schema?: unknown }).schema === 'dsh' && (watch as { managedBy?: unknown }).managedBy === 'claude-mem');
      if (index === -1 || (watches[index] as { path?: unknown }).path === sessions) return [];
      // A migration edits by key path only (no array element), so the list is set whole with that one path changed.
      const moved = watches.map((watch, at) => (at === index ? { ...(watch as Record<string, LibraryValue>), path: sessions } : watch));
      return [{ op: 'set', keyPath: ['watches'], value: moved as unknown as LibraryValue }];
    },
  }];
}

export function installDshTranscriptWatch(packageDir: string): void {
  const config = readWatchConfig();
  const schema = readJsonFileWithBom<TranscriptSchema>(join(packageDir, 'transcript-schema.json'));
  const managedWatch = config.watches.find(watch => watch.name === WATCH_NAME && watch.schema === 'dsh'
    && (watch as typeof watch & { managedBy?: string }).managedBy === 'claude-mem');
  const otherDshWatch = config.watches.some(watch => watch.schema === 'dsh' && watch !== managedWatch);
  // Reinstallation follows the selected host home (DSH_HOME) only for our own
  // watch: the Library replaces it with one at the current sessions path.
  // User-managed watches remain authoritative; never add a second writer.
  if (!managedWatch && otherDshWatch) return;
  if (!managedWatch && config.watches.some(watch => watch.name === WATCH_NAME)) throw new Error('A different watch already uses the name dsh.');
  // With a user's dsh watch beside ours the schema is theirs too: it is not refreshed (nor written).
  const items = managedWatch && otherDshWatch
    ? dshWatchItems(null, false, managedWatch)
    : dshWatchItems(schema, Boolean(managedWatch), managedWatch);
  applyLibraryForInstaller({
    agentId: 'dsh',
    items,
    ownedGroups: [LIBRARY_GROUPS.settings],
    jsonStyles: dshJsonStyles(),
    migrations: managedWatch ? preLibraryManagedWatchHomeMigration() : [],
  });
}
export function uninstallDshTranscriptWatch(): void {
  if (!existsSync(dshWatchConfigPath())) return;
  readWatchConfig();
  // A schema may be used by a user-managed watch; it is harmless to keep it.
  removeLibraryForInstaller({ agentId: 'dsh', items: dshWatchItems(null), jsonStyles: dshJsonStyles() });
}

async function runDsh(profile: string, operation: 'add' | 'remove', target: string): Promise<number> {
  const command = process.platform === 'win32' ? lookupWindowsCommand('dsh') ?? 'dsh.cmd' : 'dsh';
  const invocation = buildSpawnSyncInvocation(command, ['plugin', '--profile', profile, operation, '--workspace-root', target], {
    encoding: 'utf8', timeout: 120_000,
  });
  return new Promise(resolve => {
    const child = spawnHidden(invocation.command, invocation.args, { ...invocation.options, stdio: 'pipe' });
    let output = '';
    const collect = (chunk: Buffer): void => { output = (output + chunk.toString()).slice(-16_384); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.once('error', error => {
      console.error('DSH could not run: ' + error.message + '. Install dsh and pnpm, then retry.');
      resolve(1);
    });
    child.once('close', code => {
      if (code !== 0 && output) console.error(output);
      resolve(code ?? 1);
    });
  });
}

export async function installDeepSeekHarness(profile = 'web'): Promise<number> {
  if (!PROFILE_NAME.test(profile)) {
    console.error('Invalid DSH profile name.');
    return 1;
  }
  const packageDir = findDshPackage();
  if (!packageDir) {
    console.error('First-party DSH bundle is missing. Restore the package build and re-run install.');
    return 1;
  }
  // Validate user configuration before running DSH or changing its profile.
  let previous: { profiles: string[] };
  try {
    // Required package inputs must be readable before ownership or native profile changes.
    for (const file of ['LICENSE', 'NOTICE', 'THIRD-PARTY-LICENSES.txt', 'package.json', 'lib/index.js']) readFileSync(join(packageDir, file));
    readJsonFileWithBom<TranscriptSchema>(join(packageDir, 'transcript-schema.json'));
    const config = readWatchConfig();
    if (!config.watches.some(watch => watch.schema === 'dsh') && config.watches.some(watch => watch.name === WATCH_NAME)) {
      throw new Error('A different watch already uses the name dsh.');
    }
    previous = readInstallState();
  } catch (error) { console.error(String(error)); return 1; }
  // Persist ownership before external installation. If this directory cannot
  // be written, no plugin is installed that a later uninstall cannot identify.
  try { writeJsonFileAtomic(markerPath(), { profiles: [...new Set([...previous.profiles, profile])] }); }
  catch (error) { console.error('Cannot record DSH installation: ' + String(error)); return 1; }
  if (await runDsh(profile, 'add', packageDir) !== 0) {
    try {
      if (previous.profiles.length) writeJsonFileAtomic(markerPath(), previous);
      else rmSync(markerPath(), { force: true });
    } catch (error) { console.error('Could not restore DSH installation state: ' + String(error)); }
    return 1;
  }
  try {
    installDshTranscriptWatch(packageDir);
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (settings.CLAUDE_MEM_TRANSCRIPTS_ENABLED === 'false') {
      console.error('DSH recall installed, but automatic capture is disabled by CLAUDE_MEM_TRANSCRIPTS_ENABLED=false.');
      return 2;
    }
    console.log('DSH memory installed in profile ' + profile + '. Context and search use the native plugin; the worker captures transcripts once.');
    console.log('Restart DSH to load the plugin. Start or restart the claude-mem worker to pick up the transcript watch.');
    return 0;
  } catch (error) {
    console.error('DSH plugin installed, but transcript setup is incomplete: ' + String(error));
    return 2;
  }
}
export async function uninstallDeepSeekHarness(): Promise<number> {
  if (!existsSync(markerPath())) return 0;
  try {
    const state = readInstallState();
    for (const profile of state.profiles) {
      if (await runDsh(profile, 'remove', PACKAGE_NAME) !== 0) return 1;
    }
    uninstallDshTranscriptWatch();
    rmSync(markerPath(), { force: true });
    return 0;
  } catch (error) { console.error('DSH uninstall failed: ' + String(error)); return 1; }
}
