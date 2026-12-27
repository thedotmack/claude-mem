/**
 * How claude-mem's mods read claude-mem's settings: the environment variable,
 * then settings.json, then the default, as SettingsDefaultsManager does, but
 * with no Node imports: a Claude Code hooks module has no `fs`, `os` or `path`.
 */
import { isSettingsRecord, settingsTarget, type SettingsDocument } from '../shared/settings-document-shape.js';

/** The raw values: each environment variable as the process has it, and settings.json once parsed. */
export interface SettingsSources<Key extends string> {
  env: { [key in Key]?: string };
  document: SettingsDocument | null;
}

/** One key: the environment wins, then the document (flat or nested), then undefined. */
export function settingValue<Key extends string>(sources: SettingsSources<Key>, key: Key): string | undefined {
  const fromEnv = sources.env[key];
  if (fromEnv !== undefined) return fromEnv;
  return sources.document ? documentValue(sources.document, key) : undefined;
}

/** One key of settings.json as text, or undefined when it has none. */
export function documentValue(document: SettingsDocument, key: string): string | undefined {
  const value = settingsTarget(document)[key];
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
}

/** settings.json text to a document, or null when it is not a JSON object. A leading BOM is dropped, as readJsonFileWithBom does. */
export function parseSettingsJson(text: string): SettingsDocument | null {
  try {
    const parsed: unknown = JSON.parse(text.replace(/^﻿/, ''));
    return isSettingsRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `~` and `~/…` against the home directory; on Windows `~\…` too. Other paths are returned as they are. */
export function expandHomePath(path: string, home: string | undefined): string {
  if (!home) return path;
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) return joinPath(home, path.slice(2));
  return path;
}

export function joinPath(directory: string, name: string): string {
  return `${directory.replace(/[\\/]+$/, '')}/${name}`;
}

/** The data directory before settings.json is read: CLAUDE_MEM_DATA_DIR when set, else ~/.claude-mem. Null with neither. */
export function defaultDataDir(envDataDir: string | undefined, home: string | undefined): string | null {
  if (envDataDir) return expandHomePath(envDataDir, home);
  return home ? joinPath(home, '.claude-mem') : null;
}

/**
 * Where the settings live after the home settings.json is read: a data
 * directory that file names (CLAUDE_MEM_DATA_DIR inside it) moves them, as
 * resolveDataDir in shared/paths.ts does. An environment variable already won
 * in defaultDataDir, so the file is not consulted then.
 */
export function redirectedDataDir(
  homeDocument: SettingsDocument | null,
  envDataDir: string | undefined,
  home: string | undefined,
): string | null {
  if (envDataDir || !homeDocument) return null;
  const configured = settingsTarget(homeDocument).CLAUDE_MEM_DATA_DIR;
  if (typeof configured !== 'string' || configured.trim() === '') return null;
  const expanded = expandHomePath(configured.trim(), home);
  const fallback = defaultDataDir(undefined, home);
  return fallback !== null && expanded.replace(/[\\/]+$/, '') === fallback ? null : expanded;
}
