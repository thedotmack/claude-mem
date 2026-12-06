import { useState, useEffect, useCallback, useRef } from 'react';
import { Settings } from '../types';
import { isSettingKey, SETTINGS_SCHEMA, SETTING_KEYS, type SettingIssue, type SettingKey, type SettingsMetadata } from '../../../shared/settings-schema';
import { API_ENDPOINTS } from '../constants/api';
import { readSettingsSaveFailure } from '../utils/save-error';

/**
 * How the last save ended, as the settings page shows it. One writer: saveSettings() and submitSettings() below,
 * through `setSaveStatus`; the page words it through SAVE_OUTCOME_WORDS (ContextSettingsModal.tsx), a Record over it.
 *
 *   none ──the worker accepts a save──> saved
 *   none ──the worker refuses it, or cannot be reached──> failed
 *   saved | failed ──the next Save starts──> none
 *
 * It was read from a ✓ or ✗ inside the translated status text, so a translation without the glyph would have
 * dropped "Saved at …" and "Could not save settings.".
 */
export const SAVE_OUTCOMES = ['none', 'saved', 'failed'] as const;
export type SaveOutcome = (typeof SAVE_OUTCOMES)[number];

export interface SaveStatus {
  outcome: SaveOutcome;
  /** Why the save failed, as the worker or the network said it (shown under Details); null unless `failed`. */
  reason: string | null;
  issues?: readonly (SettingIssue & { submittedValue?: string })[];
}

export const NO_SAVE_STATUS: SaveStatus = { outcome: 'none', reason: null };

export interface SubmitSettingsDependencies {
  fetchImpl: typeof fetch;
  setSettings: (settings: Settings) => void;
  setSaveStatus: (status: SaveStatus) => void;
  setIsSaving: (isSaving: boolean) => void;
}

/**
 * POST the settings. With `loaded` (what this tab last read or saved), only
 * the keys that differ from it are sent, so a save from a tab opened earlier
 * doesn't put back values changed elsewhere since (#4597).
 */
export async function submitSettings(
  newSettings: Settings,
  deps: SubmitSettingsDependencies,
  loaded?: Settings,
): Promise<void> {
  // CLAUDE_CODE_PATH is file/env only (spawn binary). Never POST it, even
  // when GET echoed it into local state.
  const writableSettings = Object.fromEntries(SETTING_KEYS
    .filter(key => !SETTINGS_SCHEMA[key].fileOnly && newSettings[key] !== undefined)
    .map(key => [key, newSettings[key]]));
  const posted = loaded
    ? Object.fromEntries(Object.entries(writableSettings).filter(
      ([key, value]) => value !== loaded[key as keyof Settings],
    ))
    : writableSettings;
  const response = await deps.fetchImpl(API_ENDPOINTS.SETTINGS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(posted)
  });

  if (!response.ok) {
    const { reason, issues } = await readSettingsSaveFailure(response);
    const reportedIssues = issues.map(issue => Object.hasOwn(posted, issue.key)
      ? { ...issue, submittedValue: posted[issue.key] }
      : issue);
    deps.setSaveStatus({ outcome: 'failed', reason, ...(reportedIssues.length ? { issues: reportedIssues } : {}) });
    deps.setIsSaving(false);
    return;
  }

  const result = await response.json();

  if (result.success) {
    deps.setSettings(withoutSecretFields(newSettings));
    deps.setSaveStatus({ outcome: 'saved', reason: null });
  } else {
    deps.setSaveStatus({ outcome: 'failed', reason: `✗ Error: ${result.error}` });
  }
}

export async function saveSettings(
  newSettings: Settings,
  deps: SubmitSettingsDependencies,
  loaded?: Settings,
): Promise<void> {
  deps.setIsSaving(true);
  // A new save starts from no outcome, so "Saved at …" and "Could not save settings." always describe this one.
  deps.setSaveStatus(NO_SAVE_STATUS);

  try {
    await submitSettings(newSettings, deps, loaded);
  } catch (error) {
    console.error('Failed to save settings:', error);
    deps.setSaveStatus({ outcome: 'failed', reason: `✗ Error: ${error instanceof Error ? error.message : 'Network error'}` });
  }

  deps.setIsSaving(false);
}

function withoutSecretFields(settings: Settings): Settings {
  const result = { ...settings };
  for (const key of SETTING_KEYS) {
    if (SETTINGS_SCHEMA[key].secret) delete result[key];
  }
  return result;
}

function normalizeSettings(data: Record<string, unknown>): Settings {
  const entries = Object.entries(data).flatMap(([key, value]) => {
    if (typeof value === 'string') return [[key, value]];
    if (typeof value === 'number' || typeof value === 'boolean') return [[key, String(value)]];
    if (isSettingKey(key) && SETTINGS_SCHEMA[key].kind === 'boolean') {
      // Keep a supplied value present even when settings.json contains a non-scalar value.
      return [[key, key === 'CLAUDE_MEM_WELCOME_HINT_ENABLED' ? String(value ?? '') : '']];
    }
    if (key === 'CLAUDE_MEM_PROVIDER_BY_SOURCE' && value && typeof value === 'object') return [[key, JSON.stringify(value)]];
    if (key === 'CLAUDE_MEM_OPENROUTER_MODEL' && Array.isArray(value)) {
      return [[key, value.filter(model => typeof model === 'string').join(', ')]];
    }
    return [];
  });
  return withoutSecretFields(Object.fromEntries(entries));
}

async function fetchSettings(signal: AbortSignal): Promise<Settings> {
  const response = await fetch(API_ENDPOINTS.SETTINGS, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return normalizeSettings(await response.json());
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>({});
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [metadata, setMetadata] = useState<SettingsMetadata | null>(null);
  const [isMetadataRefreshing, setIsMetadataRefreshing] = useState(true);
  const [metadataLoadError, setMetadataLoadError] = useState<string | null>(null);
  const [metadataAttempt, setMetadataAttempt] = useState(0);
  const previousOverrides = useRef<readonly SettingKey[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(NO_SAVE_STATUS);

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setSettings(data);
        setIsLoaded(true);
      })
      .catch(error => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [loadAttempt]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(API_ENDPOINTS.SETTINGS_METADATA, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(async (data: SettingsMetadata) => {
        if (controller.signal.aborted) return;
        const overrides = data.envOverriddenKeys.filter(key => isSettingKey(key) && !SETTINGS_SCHEMA[key].secret);
        const refreshKeys = new Set([...previousOverrides.current, ...overrides]);
        if (metadataAttempt > 0 && refreshKeys.size) {
          const effective = await fetchSettings(controller.signal);
          if (controller.signal.aborted) return;
          setSettings(previous => {
            const next = { ...previous };
            for (const key of refreshKeys) {
              if (effective[key] === undefined) delete next[key];
              else next[key] = effective[key];
            }
            return next;
          });
        }
        previousOverrides.current = overrides;
        setMetadata(data);
        setMetadataLoadError(null);
      })
      .catch(error => {
        if (!controller.signal.aborted) setMetadataLoadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => { if (!controller.signal.aborted) setIsMetadataRefreshing(false); });
    return () => controller.abort();
  }, [metadataAttempt]);

  const reloadMetadata = useCallback(() => {
    setMetadataLoadError(null);
    setIsMetadataRefreshing(true);
    setMetadataAttempt(attempt => attempt + 1);
  }, []);

  const reload = useCallback(() => {
    if (!isLoaded) {
      setLoadError(null);
      setLoadAttempt(attempt => attempt + 1);
    }
    reloadMetadata();
  }, [isLoaded, reloadMetadata]);

  return {
    settings, isLoaded, loadError, reload,
    metadata, isMetadataRefreshing, metadataLoadError,
    saveSettings: (newSettings: Settings) => saveSettings(newSettings, {
      fetchImpl: fetch.bind(globalThis) as typeof fetch,
      setSettings,
      setSaveStatus: status => {
        setSaveStatus(status);
        if (status.outcome === 'saved' || status.issues?.some(issue => issue.code === 'env-overridden')) reloadMetadata();
      },
      setIsSaving,
    }, settings),
    isSaving, saveStatus,
  };
}
