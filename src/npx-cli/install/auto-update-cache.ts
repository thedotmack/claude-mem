import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { noteInstallerFailure } from '../../services/auto-update/installer-step.js';
import type { InstallerStep } from '../../shared/auto-update-install-run.js';
import { ORPHANED_MARKER_FILENAME } from '../../services/auto-update/auto-update-install-shape.js';
import { parseJsonWithBom, renameWithWindowsRetry, resolveSymlinkWriteTarget, writeTextFileAtomic } from '../../shared/atomic-json.js';
import { findMissingPluginDependencies } from '../../shared/plugin-dependency-closure.js';
import { resolvePluginRoot } from '../../shared/worker-utils.js';
import { installedPluginsPath, knownMarketplacesPath, marketplaceDirectory, npmPackagePluginDirectory, pluginCacheDirectory } from '../utils/paths.js';
import { isVersionDirectoryName } from '../utils/prune-cache.js';
import type { InstallSummary } from './error-reporter.js';
import { ensureBun, installPluginDependencies, writeInstallMarker } from './setup-runtime.js';

function directoryId(path: string) {
  const stat = lstatSync(path, { bigint: true });
  // These paths start at a canonical parent. Check both the entry and
  // its destination, including Windows junctions and moved ancestors.
  if (stat.isSymbolicLink() || !stat.isDirectory() || relative(path, realpathSync(path)) !== '') {
    throw new Error('Expected an installation directory at ' + path);
  }
  return [stat.dev, stat.ino];
}

function registration(path: string) {
  const target = resolveSymlinkWriteTarget(path);
  if (!existsSync(target)) return { target, text: null, own: undefined };
  const text = readFileSync(target, 'utf8');
  // The manual installer rejects invalid JSON when it writes. Check now,
  // before stopping a working version. A JSON array silently drops named
  // properties on serialization, so parsing alone is insufficient.
  const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  let input: unknown;
  try {
    input = parseJsonWithBom(text);
  } catch {
    throw new Error('Invalid registration JSON at ' + path);
  }
  if (!isObject(input)) throw new Error('Invalid registration object at ' + path);
  if (path === installedPluginsPath()) {
    const plugins = input.plugins;
    if (plugins !== undefined && (!isObject(plugins)
      || ('claude-mem@thedotmack' in plugins && !Array.isArray(plugins['claude-mem@thedotmack'])))) {
      throw new Error('Invalid registration for installed plugins at ' + path);
    }
  } else if ('thedotmack' in input && !isObject(input.thedotmack)) {
    throw new Error('Invalid registration for the marketplace at ' + path);
  }
  // Claude Code rewrites both files whenever it refreshes any plugin, and a
  // Mac that sleeps here gives it hours to. Only our own entry decides whether
  // someone else changed this install, and never when it was last refreshed.
  if (path === installedPluginsPath()) {
    return { target, text, own: (input.plugins as Record<string, unknown> | undefined)?.['claude-mem@thedotmack'] };
  }
  const { lastUpdated: _refreshedAt, ...own } = (input.thedotmack ?? {}) as Record<string, unknown>;
  return { target, text, own: 'thedotmack' in input ? own : undefined };
}

type Registration = ReturnType<typeof registration>;

function sameRegistration(before: Registration, now: Registration): boolean {
  return before.target === now.target && (before.text === null) === (now.text === null) && isDeepStrictEqual(before.own, now.own);
}

// A manual install or Claude Code may change the install while Bun runs.
// Include the destination itself, even a cache the resolver skips.
function snapshot(target: string, marketplace: string) {
  const files = [target, marketplace,
    join(marketplace, 'package.json'), join(marketplace, 'plugin', '.claude-plugin', 'plugin.json'),
    join(marketplace, 'plugin', 'scripts', 'worker-service.cjs')];
  return {
    resolved: resolvePluginRoot()?.version,
    known: registration(knownMarketplacesPath()),
    installed: registration(installedPluginsPath()),
    files: files.map(file => {
      const stat = lstatSync(file, { throwIfNoEntry: false, bigint: true });
      if (!stat) return null;
      if ((file === target || file === marketplace) && !stat.isDirectory()) {
        throw new Error('Expected an installation directory at ' + file);
      }
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs];
    }),
  };
}

function unchanged(before: ReturnType<typeof snapshot>, now: ReturnType<typeof snapshot>): boolean {
  return before.resolved === now.resolved && sameRegistration(before.known, now.known)
    && sameRegistration(before.installed, now.installed) && isDeepStrictEqual(before.files, now.files);
}

// Stage beside each destination, even when the cache and marketplace are
// on different volumes. A nonnumeric name is invisible to resolver and prune.
function stageBeside(destination: string) {
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const canonical = realpathSync(parent);
  const scratch = mkdtempSync(join(canonical, '.cm-'));
  const staged = join(scratch, 'new');
  const backup = join(scratch, 'old');
  const directories = new Map<string, bigint[] | null>();
  const watch = (path: string) => directories.set(path, directoryId(path));
  watch(scratch);
  mkdirSync(staged);
  watch(staged);
  // Parents precede their children. Do not inspect a child through a
  // replaced parent, even if a dependency failed before the next check.
  const matches = (path: string) => {
    const id = directories.get(path);
    if (id === null) return !lstatSync(path, { throwIfNoEntry: false });
    return isDeepStrictEqual(id, directoryId(path));
  };
  const current = () => realpathSync(parent) === canonical && [...directories.keys()].every(matches);
  const containers: string[] = [];
  const previous = new Map<string, bigint[]>();
  let published = false;
  return {
    scratch, staged, backup, watch, current,
    live: join(canonical, basename(destination)),
    makeBackupDirectory(path: string) {
      mkdirSync(path);
      watch(path);
      containers.push(path);
    },
    rememberBackup(path: string, source: string) {
      const { dev, ino } = lstatSync(source, { bigint: true });
      previous.set(path, [dev, ino]);
    },
    committed(moved: string) {
      // A successful publish moved this directory out of the scratch
      // tree. Anything that appears in its place belongs to someone else.
      directories.set(moved, null);
      published = true;
    },
    dispose() {
      if (!current()) throw new Error('The temporary folder changed');
      // Only discard entries we moved from the live installation after
      // a successful switch. Leave unknown siblings and recovery files.
      if (published) {
        for (const [path, id] of previous) {
          // A moved parent can become a junction back to the very same files.
          if (!matches(dirname(path))) throw new Error('A backup directory changed');
          const { dev, ino } = lstatSync(path, { bigint: true });
          if (!isDeepStrictEqual(id, [dev, ino])) throw new Error('A backup changed');
          rmSync(path, { recursive: true, maxRetries: 3 });
        }
        // Removing an old dependency tree can take time.
        if (!current()) throw new Error('The temporary folder changed');
      }
      if (directories.get(staged)) rmSync(staged, { recursive: true, maxRetries: 3 });
      for (const dir of containers.reverse()) rmdirSync(dir);
      rmdirSync(scratch);
    },
  };
}

/**
 * Older supervisors restore by running the old CLI, which deletes its own
 * working cache before retrying the same dependency install. Keep all their
 * version readings unchanged until the new plugin and its dependencies are
 * ready. No worker shutdown or change to live files during preparation.
 */
export async function prepareAutoUpdateCache(
  version: string,
  summary: InstallSummary,
  log: { info(message: string): void; warn(message: string): void },
  copyMarketplace: (directory: string) => void,
  installMarketplace: (directory: string, bunVersion: string, assertStage: () => void) => Promise<void>,
) {
  if (!isVersionDirectoryName(version)) throw new Error('Invalid plugin cache version: ' + version);
  let step: InstallerStep = 'prepare-cache';
  const areas: ReturnType<typeof stageBeside>[] = [];
  let keepBackups = false;
  const dispose = () => {
    if (keepBackups) return;
    for (const area of areas) {
      try {
        area.dispose();
      } catch (error) {
        log.warn(`Could not remove temporary plugin folder ${area.scratch}: ${String(error)}`);
      }
    }
  };
  try {
    const cache = stageBeside(pluginCacheDirectory(version));
    areas.push(cache);
    const market = stageBeside(marketplaceDirectory());
    areas.push(market);
    const before = snapshot(cache.live, market.live);
    log.info('Preparing plugin dependencies before switching versions…');
    cpSync(npmPackagePluginDirectory(), cache.staged, { recursive: true });
    if (!existsSync(join(cache.staged, 'scripts', 'worker-service.cjs'))) throw new Error('The prepared plugin has no worker script.');
    copyMarketplace(market.staged);
    const owned = new Set([...readdirSync(market.staged), '.install-version', 'package-lock.json', 'node_modules']);
    const marketPlugin = join(market.staged, 'plugin');
    market.watch(marketPlugin);
    const assertUnchanged = () => {
      if (areas.some(area => !area.current())
        || !unchanged(before, snapshot(cache.live, market.live))) {
        throw new Error('The plugin installation changed while the automatic update was preparing. Leaving it alone.');
      }
    };
    step = 'runtime';
    const { bunPath, version: bunVersion } = await ensureBun(summary);
    assertUnchanged();
    step = 'plugin-dependencies';
    await installPluginDependencies(cache.staged, bunPath, { staged: true, assertStage: assertUnchanged });
    assertUnchanged();
    log.info('Checking marketplace dependencies with npm…');
    step = 'marketplace-dependencies';
    await installMarketplace(market.staged, bunVersion, assertUnchanged);
    assertUnchanged();
    step = 'verify-staging';
    const entries = readdirSync(market.staged).filter(name => owned.has(name));
    if (entries.includes('node_modules')) market.watch(join(market.staged, 'node_modules'));
    writeInstallMarker(cache.staged, version, bunVersion, 'not-required');
    // Until both registrations have succeeded, even older resolvers must
    // ignore this cache if the installer is interrupted.
    writeFileSync(join(cache.staged, ORPHANED_MARKER_FILENAME), String(Date.now()), { flag: 'wx' });
    market.makeBackupDirectory(market.backup);
    return {
      bunVersion,
      previousVersion: before.resolved,
      assertUnchanged,
      dispose,
      // Under the spawn lock after shutdown. Only replace files we prepared.
      publish(registerMarketplace: () => void, registerPlugin: () => void) {
        const undo: Array<() => void> = [];
        const move = (from: string, to: string) => {
          if (lstatSync(to, { throwIfNoEntry: false })) throw new Error('Unexpected existing installation file: ' + to);
          renameWithWindowsRetry(from, to);
          undo.push(() => {
            if (lstatSync(from, { throwIfNoEntry: false })) throw new Error('Installation file changed: ' + from);
            renameWithWindowsRetry(to, from);
          });
        };
        const keepDirectory = (dir: string) => {
          const current = lstatSync(dir, { throwIfNoEntry: false });
          if (current && !current.isDirectory()) throw new Error('Expected an installation directory at ' + dir);
          if (!current) {
            mkdirSync(dir);
            undo.push(() => rmdirSync(dir));
          }
        };
        const replace = (name: string) => {
          const live = join(market.live, name);
          if (lstatSync(live, { throwIfNoEntry: false })) {
            const backup = join(market.backup, name);
            market.rememberBackup(backup, live);
            move(live, backup);
          }
          move(join(market.staged, name), live);
        };
        // Merge npm's top-level packages, scopes and executable shims. A
        // wholesale node_modules replacement would delete unrelated entries.
        const publishPackages = (dir: string) => {
          directoryId(join(market.staged, dir));
          keepDirectory(join(market.live, dir));
          market.makeBackupDirectory(join(market.backup, dir));
          for (const entry of readdirSync(join(market.staged, dir), { withFileTypes: true })) {
            const name = join(dir, entry.name);
            if (dir === 'node_modules' && entry.isDirectory() && (entry.name.startsWith('@') || entry.name === '.bin')) {
              publishPackages(name);
            } else {
              replace(name);
            }
          }
        };
        // Restore a completed registration only while its bytes are still
        // ours. The two JSON files cannot be replaced in a single rename.
        const register = (path: string, before: Registration, write: () => void) => {
          // Undo restores the text read here, with any newer entries in it.
          const prior = registration(path);
          if (!sameRegistration(before, prior)) throw new Error('Registration changed during the update: ' + path);
          write();
          const written = readFileSync(prior.target, 'utf8');
          undo.push(() => {
            if (readFileSync(prior.target, 'utf8') !== written) return;
            if (prior.text === null) rmSync(prior.target);
            else writeTextFileAtomic(prior.target, prior.text);
          });
        };
        try {
          assertUnchanged();
          step = 'switch-cache';
          if (existsSync(cache.live)) {
            cache.rememberBackup(cache.backup, cache.live);
            move(cache.live, cache.backup);
          }
          move(cache.staged, cache.live);
          // A linked dependency must still resolve after the directory moves.
          const missing = findMissingPluginDependencies(cache.live);
          if (missing.length) throw new Error('Moved plugin is missing dependencies: ' + missing.join(', '));
          step = 'switch-marketplace';
          keepDirectory(market.live);
          for (const name of entries) {
            if (name === 'node_modules') publishPackages(name);
            else replace(name);
          }
          const missingMarket = findMissingPluginDependencies(market.live);
          if (missingMarket.length) throw new Error('Moved marketplace is missing dependencies: ' + missingMarket.join(', '));
          step = 'marketplace-registration';
          register(knownMarketplacesPath(), before.known, registerMarketplace);
          step = 'plugin-registration';
          register(installedPluginsPath(), before.installed, registerPlugin);
          step = 'finalize';
          rmSync(join(cache.live, ORPHANED_MARKER_FILENAME));
          cache.committed(cache.staged);
          market.committed(marketPlugin);
        } catch (error) {
          const failures: unknown[] = [];
          for (const restore of undo.reverse()) {
            try { restore(); } catch (failure) { failures.push(failure); }
          }
          noteInstallerFailure(failures.length ? 'undo' : step);
          if (failures.length) {
            keepBackups = true;
            throw new AggregateError([error, ...failures], 'Could not undo the plugin switch. Recovery files remain at ' +
              areas.map(area => area.scratch).join(', '));
          }
          throw error;
        }
      },
    };
  } catch (error) {
    noteInstallerFailure(step);
    dispose();
    throw error;
  }
}
