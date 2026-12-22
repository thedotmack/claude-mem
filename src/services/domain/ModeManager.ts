
import { existsSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import type { ModeConfig, ObservationType } from './types.js';
import { logger } from '../../utils/logger.js';
import { readJsonFileWithBom } from '../../shared/atomic-json.js';
import { getPackageRoot, paths } from '../../shared/paths.js';
import { validateMode, isValidModeId } from './mode-validation.js';
import { conversationObservationType } from '../../shared/conversation-observation-types.js';

// One mode file's id: a parent, or a parent--override pair. A full mode id can
// chain several overrides (code--chill--ko); isValidModeId checks those.
const MODE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-z0-9]+(?:-[a-z0-9]+)*)?$/;

class InvalidModeError extends Error {}

/** Where a listed mode comes from: shipped with Claude-Mem, or installed by the user. */
export const MODE_SOURCES = ['bundled', 'user'] as const;
export type ModeSource = typeof MODE_SOURCES[number];

/** One mode in `GET /api/modes`. */
export interface ModeListing {
  id: string;
  name: string;
  description: string;
  source: ModeSource;
}

export class ModeManager {
  private static instance: ModeManager | null = null;
  private activeMode: ModeConfig | null = null;
  private activeModeId: string | null = null;
  /** In the context reader: the worker's global mode, while a render uses its own snapshot. */
  private globalModeForSnapshot: ModeConfig | null = null;
  private bundledModeDirs: string[];
  private userModesDir: string;
  private overrideModesDir: string | undefined;
  /** Session modes built so far; null marks one that failed, so it is not re-read on every use. */
  private resolvedModes = new Map<string, ModeConfig | null>();
  private warnedModeIds = new Set<string>();

  private constructor() {
    const packageRoot = getPackageRoot();
    
    this.overrideModesDir = process.env.CLAUDE_MEM_MODES_DIR;
    this.userModesDir = join(paths.dataDir(), 'modes');
    this.bundledModeDirs = [...new Set([
      join(packageRoot, 'modes'),           // Production (plugin/modes)
      join(packageRoot, '..', 'plugin', 'modes'), // Development (src/../plugin/modes)
    ])];
  }

  static getInstance(): ModeManager {
    if (!ModeManager.instance) {
      ModeManager.instance = new ModeManager();
    }
    return ModeManager.instance;
  }

  /**
   * Split a mode ID into its parent and the override files layered on it, in
   * order. Each `--` segment names one `parent--segment` file, so
   * `code--chill--ko` loads code.json, then code--chill.json, then
   * code--ko.json. Overrides never stack on each other's IDs: every file ID
   * this returns is a single `parent--override` pair.
   */
  private parseInheritance(modeId: string): {
    parentId: string;
    overrideIds: string[];
  } {
    const [parentId, ...segments] = modeId.split('--');
    return {
      parentId,
      overrideIds: segments.map(segment => `${parentId}--${segment}`),
    };
  }

  private isPlainObject(value: unknown): boolean {
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    );
  }

  private deepMerge<T>(base: T, override: Partial<T>): T {
    const result = { ...base } as T;

    for (const key in override) {
      const overrideValue = override[key];
      const baseValue = base[key];

      if (this.isPlainObject(overrideValue) && this.isPlainObject(baseValue)) {
        result[key] = this.deepMerge(baseValue, overrideValue as any);
      } else {
        result[key] = overrideValue as T[Extract<keyof T, string>];
      }
    }

    return result;
  }

  private loadModeFile(modeId: string, bundledOnly: boolean = false): { mode: ModeConfig; path: string } {
    if (!MODE_ID_PATTERN.test(modeId)) {
      throw new Error(`Invalid mode ID: ${modeId}`);
    }

    const bundledPath = this.bundledModeDirs
      .map(modesDir => join(modesDir, `${modeId}.json`))
      .find(candidate => existsSync(candidate));
    const isBundled = modeId === 'code' || !!bundledPath;
    const userPath = join(this.userModesDir, `${modeId}.json`);
    const explicitlySelectedUserDir = this.overrideModesDir && resolve(this.overrideModesDir) === resolve(this.userModesDir);
    if (isBundled && existsSync(userPath) && (bundledOnly || !explicitlySelectedUserDir)) {
      logger.error('SYSTEM', `Ignoring user mode file ${userPath}: bundled mode '${modeId}' cannot be shadowed. Use a ${modeId.split('--')[0]}--<name> override instead.`);
    }

    const modeDirs = bundledOnly ? this.bundledModeDirs : [
      ...(this.overrideModesDir ? [this.overrideModesDir] : []),
      ...(!isBundled ? [this.userModesDir] : []),
      ...this.bundledModeDirs,
    ];
    const modePath = modeDirs
      .map(modesDir => join(modesDir, `${modeId}.json`))
      .find(candidate => existsSync(candidate));

    if (!modePath) {
      throw new Error(`Mode file not found: ${modeId}.json (searched: ${modeDirs.join(', ')})`);
    }

    try {
      return { mode: readJsonFileWithBom<ModeConfig>(modePath), path: modePath };
    } catch (error) {
      throw new InvalidModeError(`Could not load mode file ${modePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private validateMode(mode: ModeConfig, modePaths: string[]): void {
    const missing = validateMode(mode);
    if (missing.length > 0) {
      throw new InvalidModeError(`Invalid mode (${modePaths.join(', ')}): missing or invalid keys: ${missing.join(', ')}`);
    }
  }

  /** Build a mode from its files, or throw. Never changes the active mode. */
  private buildMode(modeId: string): ModeConfig {
    let mode: ModeConfig;
    const { parentId, overrideIds } = this.parseInheritance(modeId);
    if (overrideIds.length > 0) {
      const parent = this.loadModeFile(parentId);
      const overrides = overrideIds.map(overrideId => this.loadModeFile(overrideId));
      const modePaths = [parent.path, ...overrides.map(override => override.path)];
      if (![parent, ...overrides].every(file => this.isPlainObject(file.mode))) {
        throw new InvalidModeError(`Invalid mode (${modePaths.join(', ')}): parent and override must be JSON objects`);
      }
      mode = overrides.reduce((merged, override) => this.deepMerge(merged, override.mode), parent.mode);
      this.validateMode(mode, modePaths);
    } else {
      const loaded = this.loadModeFile(modeId);
      mode = loaded.mode;
      this.validateMode(mode, [loaded.path]);
    }
    mode.id = modeId;
    return mode;
  }

  /** The standalone MCP server needs the global language without activating a mode. */
  languageForMode(modeId: string): string | undefined {
    if (!isValidModeId(modeId)) return undefined;
    try {
      return this.buildMode(modeId).language;
    } catch {
      // Missing or malformed mode files must not prevent the server from starting.
      return undefined;
    }
  }

  loadMode(modeId: string): ModeConfig {
    let mode: ModeConfig;
    this.resolvedModes.clear();
    this.warnedModeIds.clear();
    try {
      mode = this.buildMode(modeId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof InvalidModeError) {
        logger.error('WORKER', `Failed to load mode '${modeId}': ${reason}`);
        throw error;
      }
      logger.error('WORKER', `Failed to load mode '${modeId}': ${reason}; falling back to bundled 'code'`);
      try {
        const fallback = this.loadModeFile('code', true);
        this.validateMode(fallback.mode, [fallback.path]);
        mode = fallback.mode;
        modeId = 'code';
      } catch (fallbackError) {
        const message = `Critical: could not load bundled 'code' mode: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`;
        logger.error('WORKER', message);
        throw new Error(message);
      }
    }

    mode.id = modeId;
    this.activeMode = mode;
    this.activeModeId = modeId;
    this.globalModeForSnapshot = null;
    logger.debug('SYSTEM', `Loaded mode: ${mode.name} (${modeId})`, undefined, {
      types: mode.observation_types.map(t => t.id),
      concepts: mode.observation_concepts.map(c => c.id)
    });
    return mode;
  }

  /**
   * Render with `mode`. `globalMode` is the worker's own global mode when it
   * differs; the shared Rules + Tools file keeps describing that one.
   */
  useModeSnapshot(mode: ModeConfig, globalMode?: ModeConfig): void {
    this.validateMode(mode, ['context reader snapshot']);
    if (!mode.id) throw new Error('Context mode snapshot requires an id');
    if (globalMode && globalMode !== mode) {
      this.validateMode(globalMode, ['context reader global mode']);
      if (!globalMode.id) throw new Error('Context global mode snapshot requires an id');
    }
    this.activeMode = mode;
    this.activeModeId = mode.id;
    this.globalModeForSnapshot = globalMode ?? null;
  }

  /** The worker's global mode: the active mode, unless a render snapshot named another. */
  getGlobalMode(): ModeConfig {
    return this.globalModeForSnapshot ?? this.getActiveMode();
  }

  /**
   * The mode one session uses, without touching the worker's global mode.
   * An unknown or invalid mode logs once and falls back to the global mode,
   * so a bad `.claude-mem.json` never stops observations.
   */
  resolveMode(modeId: string | undefined | null): ModeConfig {
    const global = this.getActiveMode();
    if (!modeId || modeId === global.id) return global;
    const cached = this.resolvedModes.get(modeId);
    if (cached) return cached;
    if (cached === null) return global;
    if (!isValidModeId(modeId)) {
      this.warnOnce(modeId, `Ignoring invalid mode id '${modeId}'; using '${global.id}'`);
      return global;
    }
    try {
      const mode = this.buildMode(modeId);
      this.resolvedModes.set(modeId, mode);
      return mode;
    } catch (error) {
      this.resolvedModes.set(modeId, null);
      this.warnOnce(modeId, `Could not load mode '${modeId}'; using '${global.id}': ${error instanceof Error ? error.message : String(error)}`);
      return global;
    }
  }

  private warnOnce(modeId: string, message: string): void {
    if (this.warnedModeIds.has(modeId)) return;
    this.warnedModeIds.add(modeId);
    logger.warn('WORKER', message);
  }

  /** Modes a person can pick: bundled, user and override folders, by id. */
  listModes(): ModeListing[] {
    const found = new Map<string, ModeListing>();
    const dirs: Array<{ dir: string; source: ModeSource }> = [
      ...this.bundledModeDirs.map(dir => ({ dir, source: 'bundled' as const })),
      { dir: this.userModesDir, source: 'user' as const },
      ...(this.overrideModesDir ? [{ dir: this.overrideModesDir, source: 'user' as const }] : []),
    ];
    for (const { dir, source } of dirs) {
      if (!existsSync(dir)) continue;
      let files: string[];
      try {
        files = readdirSync(dir).filter(file => file.endsWith('.json'));
      } catch (error) {
        logger.warn('WORKER', `Could not list modes in ${dir}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      for (const file of files) {
        const id = file.slice(0, -'.json'.length);
        if (found.has(id) || !isValidModeId(id)) continue;
        try {
          const raw = readJsonFileWithBom<Partial<ModeConfig> | null>(join(dir, file));
          found.set(id, {
            id,
            name: typeof raw?.name === 'string' ? raw.name : id,
            description: typeof raw?.description === 'string' ? raw.description : '',
            source,
          });
        } catch (error) {
          // A broken file is not a mode a person can pick.
          logger.warn('WORKER', `Leaving ${join(dir, file)} out of the mode list: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  getActiveMode(): ModeConfig {
    if (!this.activeMode) {
      throw new Error('No mode loaded. Call loadMode() first.');
    }
    return this.activeMode;
  }

  getActiveModeId(): string {
    if (!this.activeModeId) {
      throw new Error('No mode loaded. Call loadMode() first.');
    }
    return this.activeModeId;
  }

  getObservationTypes(): ObservationType[] {
    return this.getActiveMode().observation_types;
  }

  getTypeIcon(typeId: string): string {
    const type = this.getObservationTypes().find(t => t.id === typeId) ?? conversationObservationType(typeId);
    return type?.emoji || '📝';
  }

  getWorkEmoji(typeId: string): string {
    const type = this.getObservationTypes().find(t => t.id === typeId) ?? conversationObservationType(typeId);
    return type?.work_emoji || '📝';
  }
}
