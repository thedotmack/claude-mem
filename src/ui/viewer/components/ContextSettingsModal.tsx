import React, { useState, useId, useEffect, useLayoutEffect, useRef } from 'react';
import { useI18n, interpolate, getLocale } from '../../i18n';
import { translateSettingsStatus } from '../../i18n/errors';
import { isSettingKey, isValidNumericSetting, PROVIDER_LABELS, SETTINGS_SCHEMA, SETTING_KEYS, PRESET_IDS, type PresetId, type SettingIssue, type SettingKey, type SettingsMetadata } from '../../../shared/settings-schema';
import type { SaveOutcome, SaveStatus } from '../hooks/useSettings';
import { replaceAddress, type SettingsDraft } from '../hooks/useSettingsDraft';
import type { Settings } from '../types';
import { InlineConfirm } from './InlineConfirm';
import { AppearanceSettings } from './AppearanceSettings';
import { SettingsField, SettingsMessage, formatSettingIssue } from './SettingsField';
import { SettingsSearchStatus } from './SettingsSearchStatus';
import type { ResolvedTheme } from '../../theme-choice';
import { ArrowRightIcon, CheckCircleIcon, ChevronLeftIcon, GoogleDriveIcon } from './icons';
import { ObserverUsagePanel } from './ObserverUsagePanel';
import { useObserverUsage } from '../hooks/useObserverUsage';
import { useBackupStatus } from '../hooks/useBackupStatus';
import { useGoogleDriveStatus } from '../hooks/useGoogleDriveStatus';
import { GDRIVE_STATE_LABELS } from '../../../shared/gdrive';
import { formatCount, formatShortTime } from '../utils/formatters';
import { SETTINGS_SECTIONS, findSettingKeys, isHostedObserverReasoningSetting, numericSettingIssue, presetDiff, savedCount, settingOptionLabel, settingVisible, settingsFooterState, type PresetChange, type SettingsFooterState, type SettingsSection } from '../utils/settings-form';
import { contextPreviewHash, settingsHash, timelineHash, type ViewRoute } from '../utils/memory-route';
import { isPlainClick } from '../utils/links';
import { isLoopbackHttpOrigin } from '../../../shared/viewer-url';

interface SettingsPageProps {
  /** The address: the category shown (#/settings/<category>) and, from `?setting=<key>`, a field to focus. */
  route: Extract<ViewRoute, { view: 'settings' }>;
  /** The saved settings. The fields edit the draft (`draft.values`), held in App by useSettingsDraft. */
  settings: Settings;
  metadata: SettingsMetadata | null;
  metadataLoadError: string | null;
  isMetadataRefreshing: boolean;
  isLoaded: boolean;
  /** Why the initial GET failed, as the network or the worker said it ("HTTP 500"), or null. */
  loadError: string | null;
  onRetryLoad: () => void;
  onSave: (settings: Settings) => void;
  isSaving: boolean;
  /** How the last save ended (useSettings is its one writer). */
  saveStatus: SaveStatus;
  draft: SettingsDraft;
  /** Saves a theme choice (App's useTheme): choosing a reading palette also chooses the theme it belongs to. */
  onThemeChange: (theme: ResolvedTheme) => void;
}

type Translate = (english: string) => string;

export const SECTION_WORDS: Record<SettingsSection, { title: string; help: string; navTitle?: string }> = {
  start: { title: 'Start', help: 'Review the settings the worker saved.' },
  'next-session': { title: 'What the next session receives', navTitle: 'Next session', help: 'Choose the memories and details to pass to the next session.' },
  'record-and-summarize': { title: 'Record and summarize', help: 'Choose the AI that writes observations and summaries.' },
  search: { title: 'Search', help: 'Set how meaning search filters matches.' },
  privacy: { title: 'Privacy', help: 'Choose what to keep and what to redact.' },
  backups: { title: 'Backups', help: 'Automatic snapshots of your memory database' },
  appearance: { title: 'Appearance and language', help: 'These preferences apply in this browser.' },
  advanced: { title: 'Advanced', help: 'Set worker logging and My Work summaries.' },
};

export const PRESET_WORDS: Record<PresetId, { title: string; help: string }> = {
  standard: { title: 'Standard', help: 'Use the worker defaults for the next session limits and the HTTP reply cap.' },
  'lower-cost': { title: 'Lower cost', help: 'Pass fewer memories to the next session and cap HTTP replies at fewer tokens.' },
  thorough: { title: 'Thorough', help: 'Pass more memories to the next session and allow longer HTTP replies.' },
};

export interface SettingsSubgroup {
  title: string;
  keys: readonly SettingKey[];
}

export const SECTION_SUBGROUPS: Partial<Record<SettingsSection, readonly SettingsSubgroup[]>> = {
  'next-session': [
    {
      title: 'Context size and sources',
      keys: [
        'CLAUDE_MEM_CONTEXT_OBSERVATIONS',
        'CLAUDE_MEM_CONTEXT_SESSION_COUNT',
        'CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES',
        'CLAUDE_MEM_CONTEXT_SHOW_LAST_SUMMARY',
        'CLAUDE_MEM_CONTEXT_SHOW_LAST_MESSAGE',
      ],
    },
    {
      title: 'Detail and token display',
      keys: [
        'CLAUDE_MEM_CONTEXT_FULL_COUNT',
        'CLAUDE_MEM_CONTEXT_FULL_FIELD',
        'CLAUDE_MEM_CONTEXT_SHOW_READ_TOKENS',
        'CLAUDE_MEM_CONTEXT_SHOW_WORK_TOKENS',
      ],
    },
    {
      title: 'Agent behavior and startup',
      keys: [
        'CLAUDE_MEM_FILE_READ_GATE_ENABLED',
        'CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY',
        'CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED',
        'CLAUDE_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT',
        'CLAUDE_MEM_WELCOME_HINT_ENABLED',
      ],
    },
  ],
  'record-and-summarize': [
    {
      title: 'Capture and AI provider',
      keys: [
        'CLAUDE_MEM_OBSERVER_ENABLED',
        'CLAUDE_MEM_PROVIDER',
        'CLAUDE_MEM_MODEL',
        'CLAUDE_MEM_CLAUDE_AUTH_METHOD',
        'CLAUDE_MEM_CODEX_MODEL',
        'CLAUDE_MEM_CODEX_REASONING_EFFORT',
        'CLAUDE_MEM_GEMINI_API_KEY',
        'CLAUDE_MEM_GEMINI_MODEL',
        'CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED',
        'CLAUDE_MEM_OPENROUTER_API_KEY',
        'CLAUDE_MEM_OPENROUTER_MODEL',
        'CLAUDE_MEM_OPENROUTER_BASE_URL',
        'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT',
        'CLAUDE_MEM_OPENROUTER_SITE_URL',
        'CLAUDE_MEM_OPENROUTER_APP_NAME',
        'CLAUDE_MEM_OPENAI_COMPAT_PRESET',
        'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL',
        'CLAUDE_MEM_OPENAI_COMPAT_API_KEY',
        'CLAUDE_MEM_OPENAI_COMPAT_MODEL',
        'CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL',
        'CLAUDE_MEM_OPENAI_COMPAT_REASONING',
        'CLAUDE_MEM_OPENAI_COMPAT_REASONING_EFFORT',
      ],
    },
    {
      title: 'Quota fallback',
      keys: [
        'CLAUDE_MEM_QUOTA_FALLBACK_PROVIDER',
        'CLAUDE_MEM_QUOTA_FALLBACK_MODEL',
        'CLAUDE_MEM_QUOTA_FALLBACK_AUTH_METHOD',
      ],
    },
    {
      title: 'Budget and capture filters',
      keys: [
        'CLAUDE_MEM_OBSERVER_CONTEXT_WINDOW',
        'CLAUDE_MEM_OBSERVER_MAX_OUTPUT_TOKENS',
        'CLAUDE_MEM_FIELD_CONDENSE_ENABLED',
        'CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED',
        'CLAUDE_MEM_CONVERSATION_OBSERVER_ENABLED',
        'CLAUDE_MEM_SKIP_TOOLS',
        'CLAUDE_MEM_PROVIDER_BY_SOURCE',
      ],
    },
  ],
  advanced: [
    {
      title: 'My Work AI models',
      keys: [
        'CLAUDE_MEM_WORK_VIEW_AGENT',
        'CLAUDE_MEM_WORK_VIEW_COPY_PROVIDER',
        'CLAUDE_MEM_WORK_VIEW_COPY_MODEL',
        'CLAUDE_MEM_WORK_VIEW_DECISIONS_PROVIDER',
        'CLAUDE_MEM_DREX_API_KEY',
        'CLAUDE_MEM_DREX_MODEL',
        'CLAUDE_MEM_DREX_BASE_URL',
      ],
    },
    {
      title: 'Worker and paths',
      keys: [
        'CLAUDE_MEM_LOG_LEVEL',
        'CLAUDE_MEM_WORKER_PORT',
        'CLAUDE_MEM_DATA_DIR',
        'CLAUDE_CODE_PATH',
        'CLAUDE_MEM_CODEX_PATH',
      ],
    },
  ],
};

/** The categories that show observer usage, below their fields: a compact readout on Start, the full one on Record and summarize. */
function showsObserverUsage(section: SettingsSection): boolean {
  return section === 'start' || section === 'record-and-summarize';
}

interface FooterDetail { changed: number; savedAt: number | null }

/**
 * What the footer says in each state (settingsFooterState in utils/settings-form.ts is the one writer). A failed load
 * says so in plain words; its raw cause is folded under Details (G17).
 */
const FOOTER_WORDS: Record<SettingsFooterState, (t: Translate, detail: FooterDetail) => string> = {
  loading: t => t('Loading settings…'),
  'load-failed': t => t('Could not load settings.'),
  clean: t => t('No changes to save.'),
  dirty: (t, detail) => interpolate(detail.changed === 1 ? t('{count} unsaved change') : t('{count} unsaved changes'), { count: formatCount(detail.changed) }),
  saving: t => t('Saving...'),
  saved: (t, detail) => interpolate(t('Saved at {time}'), { time: detail.savedAt === null ? '' : formatShortTime(detail.savedAt) }),
};

/**
 * The line a save's outcome adds to the footer. A save that went through says so in the footer's own "saved" state
 * ("Saved at …"); a refused one says it here, its reason folded under Details.
 */
const SAVE_OUTCOME_WORDS: Record<SaveOutcome, ((t: Translate) => string) | null> = {
  none: null,
  saved: null,
  failed: t => t('Could not save settings.'),
};

function Subsection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="display-subsection">
      <span className="subsection-label">{label}</span>
      {children}
    </div>
  );
}

function formatEpochMs(epochMs: number | null | undefined, t: Translate): string {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return t('never');
  return new Date(epochMs).toLocaleString(getLocale());
}

/** One label/value line in the backup status readout (toggle-row styling). */
function BackupStatusRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="toggle-row">
      <div className="toggle-info">
        <span className="toggle-label">{label}</span>
      </div>
      <span className="toggle-description">{value}</span>
    </div>
  );
}

/**
 * Live backup status readout (GET /api/backup/status). Mounted only while the Backups section is the one on
 * screen, so it fetches only when someone looks at it.
 */
function BackupStatusPanel() {
  const { t } = useI18n();
  const { status, isLoading, error } = useBackupStatus();

  if (isLoading) {
    return <span className="toggle-description">{t('Loading backup status...')}</span>;
  }
  if (error) {
    return <span className="toggle-description">{t(error)}</span>;
  }
  if (!status) return null;

  if (!status.configured) {
    return (
      <span className="toggle-description">
        {t('Backups are not running. Turn on automatic snapshots, save, and restart the worker.')}
      </span>
    );
  }

  return (
    <div className="toggle-group">
      <BackupStatusRow label={t('Last snapshot')} value={formatEpochMs(status.lastSnapshotAt, t)} />
      <BackupStatusRow label={t('Snapshots on disk')} value={formatCount(status.snapshotCount ?? 0)} />
      {status.lastError && <BackupStatusRow label={t('Last error')} value={t(status.lastError)} />}
    </div>
  );
}

function GoogleDrivePanel({
  clientIdDraft,
  canEdit,
  forceAdvancedOpen,
  advancedFields,
}: {
  clientIdDraft: string;
  canEdit: boolean;
  forceAdvancedOpen?: boolean;
  advancedFields?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [clientSecretDraft, setClientSecretDraft] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const {
    status,
    snapshots,
    isLoading,
    busyAction,
    error,
    notice,
    connect,
    disconnect,
    syncNow,
    backupNow,
    restoreSnapshot,
  } = useGoogleDriveStatus(true);

  if (isLoading && !status) {
    return <span className="toggle-description">{t('Loading Google Drive status...')}</span>;
  }

  const handleConnect = async () => {
    if (status && !status.oauthClientConfigured && !clientIdDraft.trim()) {
      setAdvancedOpen(true);
    }
    await connect(clientIdDraft, clientSecretDraft);
    setClientSecretDraft('');
  };

  return (
    <div className="toggle-group">
      {!status?.configured && (
        <p className="toggle-description">
          {t('Sign in with your Google account to automatically set up your Drive folder, sync schedule, and snapshot backups.')}
        </p>
      )}
      <BackupStatusRow
        label={t('Google Drive status')}
        value={status ? t(GDRIVE_STATE_LABELS[status.state]) : t('Unknown')}
      />
      {status?.accountEmail && (
        <BackupStatusRow label={t('Connected Google account')} value={status.accountEmail} />
      )}
      {status?.folderId && (
        <BackupStatusRow label={t('Google Drive folder ID')} value={status.folderId} />
      )}
      {status?.configured && (
        <>
          <BackupStatusRow label={t('Pending sync operations')} value={formatCount(status.sync.pending)} />
          <BackupStatusRow label={t('Last Drive sync')} value={formatEpochMs(status.sync.lastSyncAt, t)} />
          <BackupStatusRow label={t('Last Drive backup')} value={formatEpochMs(status.backup.lastBackupAt, t)} />
        </>
      )}
      {(error || status?.lastError) && (
        <p className="toggle-description error">{error ?? status?.lastError}</p>
      )}
      {notice && <p className="toggle-description success">{notice}</p>}
      <div className="mem-footeracts" style={{ marginTop: 8, flexWrap: 'wrap', gap: 8 }}>
        {!status?.configured || status.state === 'paused' ? (
          <button
            type="button"
            className="mem-btn mem-btn--primary"
            disabled={!canEdit || busyAction !== null}
            onClick={() => void handleConnect()}
          >
            <GoogleDriveIcon size={16} />
            {busyAction === 'connect' || status?.connecting
              ? t('Waiting for Google sign-in...')
              : status?.state === 'paused'
                ? t('Reconnect Google Drive')
                : t('Connect Google Drive')}
          </button>
        ) : (
          <>
            {status.sync.enabled && (
              <button
                type="button"
                className="mem-btn"
                disabled={!canEdit || busyAction !== null}
                onClick={() => void syncNow()}
              >
                {busyAction === 'sync' ? t('Syncing...') : t('Sync now')}
              </button>
            )}
            <button
              type="button"
              className="mem-btn"
              disabled={!canEdit || busyAction !== null}
              onClick={() => void backupNow()}
            >
              {busyAction === 'backup' ? t('Uploading...') : t('Back up to Drive')}
            </button>
            <button
              type="button"
              className="mem-btn"
              disabled={!canEdit || busyAction !== null}
              onClick={() => void disconnect()}
            >
              {busyAction === 'disconnect' ? t('Disconnecting...') : t('Disconnect')}
            </button>
          </>
        )}
      </div>
      {snapshots.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <span className="subsection-label">{t('Drive snapshots')}</span>
          <div className="toggle-group">
            {snapshots.slice(0, 5).map(snap => (
              <div key={snap.id} className="toggle-row">
                <div className="toggle-info">
                  <span className="toggle-label">{snap.name}</span>
                  <span className="toggle-description">{snap.deviceId}</span>
                </div>
                <button
                  type="button"
                  className="mem-btn"
                  disabled={!canEdit || busyAction !== null}
                  onClick={() => void restoreSnapshot(snap.id, snap.name)}
                >
                  {busyAction === `restore:${snap.id}` ? t('Staging...') : t('Restore')}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      <details
        className="settings-error-details"
        style={{ marginTop: 12 }}
        open={Boolean(forceAdvancedOpen || advancedOpen)}
        onToggle={event => setAdvancedOpen(event.currentTarget.open)}
      >
        <summary>{t('Advanced')}</summary>
        <div className="settings-subgroup-fields" style={{ marginTop: 10 }}>
          {advancedFields}
          <div className="form-field">
            <label htmlFor="gdrive-client-secret-draft">{t('Google OAuth Client Secret (optional)')}</label>
            <input
              id="gdrive-client-secret-draft"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              disabled={!canEdit}
              value={clientSecretDraft}
              placeholder="GOCSPX-..."
              onChange={event => setClientSecretDraft(event.target.value)}
            />
          </div>
        </div>
      </details>
    </div>
  );
}

/** The question asked in the page before the settings pages are left with unsaved changes (useSettingsDraft asks it). */
export function LeaveQuestion({ draft }: { draft: SettingsDraft }) {
  const { t } = useI18n();
  if (!draft.leaveQuestion) return null;
  const count = draft.changedKeys.length;
  return (
    <InlineConfirm
      question={count === 1
        ? t('Leave without saving? Your 1 unsaved change will be lost.')
        : interpolate(t('Leave without saving? Your {count} unsaved changes will be lost.'), { count: formatCount(count) })}
      confirmLabel={t('Discard changes')}
      busyLabel={t('Discard changes')}
      busy={false}
      onConfirm={draft.discardAndLeave}
      onCancel={draft.keepEditing}
    />
  );
}

/**
 * What a category's name adds after it: Images says whether images are kept (#5426), once the saved settings are read.
 * `keepImages` is null before then, when the form holds defaults that must not be presented as this install's.
 */
export function categoryHint(section: SettingsSection, keepImages: boolean | null, t: Translate): string | null {
  return section === 'privacy' && keepImages !== null ? (keepImages ? t('Images kept') : t('Images not kept')) : null;
}

/** A category's name as the phone's select shows it, with its hint. */
export function categoryLabel(section: SettingsSection, keepImages: boolean | null, t: Translate): string {
  const title = t(SECTION_WORDS[section].title);
  const hint = categoryHint(section, keepImages, t);
  return hint ? `${title} · ${hint}` : title;
}

function modelSettingKey(provider: string): SettingKey {
  switch (provider) {
    case 'codex': return 'CLAUDE_MEM_CODEX_MODEL';
    case 'gemini': return 'CLAUDE_MEM_GEMINI_MODEL';
    case 'openrouter': return 'CLAUDE_MEM_OPENROUTER_MODEL';
    case 'openai-compatible': return 'CLAUDE_MEM_OPENAI_COMPAT_MODEL';
    default: return 'CLAUDE_MEM_MODEL';
  }
}

function savedSettingLabel(key: SettingKey, settings: Settings, defaultValue: string | undefined, t: Translate): string {
  const field = SETTINGS_SCHEMA[key];
  const value = settings[key] || (field.kind === 'select' ? defaultValue : undefined);
  const option = field.kind === 'select' ? field.options.find(option => option.value === value) : undefined;
  return option ? t(settingOptionLabel(key, option, settings)) : value || t('Default');
}

/** A saved count for the Start summary: the number the worker uses, or "Default" when neither it nor the default reads. */
function savedCountLabel(key: SettingKey, settings: Settings, defaultValue: string | undefined, t: Translate): string {
  const count = savedCount(key, settings, defaultValue);
  return count === null ? t('Default') : formatCount(count);
}

function hiddenSettingReason(key: SettingKey, settings: Settings, t: Translate): string {
  if (isHostedObserverReasoningSetting(key, settings)) return t('Unavailable with the hosted claude-mem observer.');
  const providers = SETTINGS_SCHEMA[key].visibleFor;
  return providers?.length
    ? interpolate(t('Available for {providers}.'), { providers: providers.map(provider => t(PROVIDER_LABELS[provider])).join(', ') })
    : t('Available when the corresponding fallback is active.');
}

/**
 * Memory settings as a page (#/settings/<category>; design pass Phase 11, Codex D19, Claude D20), not a dialog over
 * the timeline. One category at a time, chosen in a column on a desktop and in a select on a phone (the template's
 * 767px breakpoint draws one or the other); a choice replaces the address, so Back leaves the settings rather than
 * stepping through the categories. The saved context preview is its own page, one link from every category, under the
 * column on a desktop and beside the select on a phone. The draft, its save state and the leave question live in App
 * (useSettingsDraft), so the trip to the preview keeps them; the breadcrumb and Cancel ask it before leaving.
 */
export function SettingsPage({
  route, settings, metadata, metadataLoadError, isMetadataRefreshing, isLoaded: settingsLoaded,
  loadError: settingsLoadError,
  onRetryLoad, onSave, isSaving, saveStatus, draft, onThemeChange,
}: SettingsPageProps) {
  const { t, locale } = useI18n();
  const activeSection = route.section;
  const idPrefix = useId();
  const observerUsage = useObserverUsage(showsObserverUsage(activeSection) ? activeSection : null);
  const formState = draft.values;
  const { updateSetting, applySettingsPatch, discardSetting, changedKeys, savedAt } = draft;
  const [preview, setPreview] = useState<{ id: PresetId; changes: PresetChange[] } | null>(null);
  const presetFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (activeSection !== 'start' && preview) setPreview(null);
    if (!preview && presetFocus.current) {
      presetFocus.current.focus();
      presetFocus.current = null;
    }
  }, [activeSection, preview]);

  const previewPreset = (id: PresetId, button: HTMLElement) => {
    if (!metadata) return;
    presetFocus.current = button;
    setPreview({ id, changes: presetDiff(id, formState, metadata) });
  };

  const confirmPreset = () => {
    if (!preview || !metadata || isMetadataRefreshing || isSaving) return;
    const latest = presetDiff(preview.id, formState, metadata);
    const stillMatches = latest.length === preview.changes.length && latest.every((change, index) => {
      const shown = preview.changes[index];
      return change.key === shown.key && change.before === shown.before && change.after === shown.after;
    });
    if (!stillMatches) {
      setPreview({ id: preview.id, changes: latest });
      return;
    }
    applySettingsPatch(Object.fromEntries(latest.map(({ key, after }) => [key, after])));
    setPreview(null);
  };
  const isLoaded = settingsLoaded && metadata !== null;
  const loadError = settingsLoadError ?? (metadata === null ? metadataLoadError : null);
  const isDirty = changedKeys.length > 0;
  const canEdit = isLoopbackHttpOrigin(window.location);
  const showRestart = canEdit && isLoaded && !isMetadataRefreshing && !metadataLoadError && !!metadata?.restartPendingKeys.length;
  const restartDisabled = isDirty || isSaving;
  const showFailure = !isSaving && saveStatus !== draft.setAsideFailure;
  const reportedIssues = showFailure ? saveStatus.issues ?? [] : [];
  const validationIssues = reportedIssues.filter(issue => issue.code !== 'env-overridden' &&
    (issue.submittedValue === undefined || !isSettingKey(issue.key) || formState[issue.key] === issue.submittedValue));
  const staleKeys = changedKeys.filter(key =>
    metadata?.envOverriddenKeys.includes(key) || reportedIssues.some(issue => issue.key === key && issue.code === 'env-overridden'));
  const numericIssues = changedKeys.flatMap(key => numericSettingIssue(formState[key] ?? '', key) ?? []);
  const staleIssues = staleKeys.map((key): SettingIssue => ({ key, code: 'env-overridden', params: {} }));
  const saveBlocked = staleIssues.length > 0 || numericIssues.length > 0;
  const issueByKey = new Map([
    ...numericIssues, ...validationIssues, ...staleIssues,
  ].map(issue => [issue.key, issue]));
  const fieldVisible = (key: SettingKey) => settingVisible(key, formState);
  const hiddenIssues = [...issueByKey.values()].filter(({ key }) =>
    !isSettingKey(key) || activeSection !== SETTINGS_SCHEMA[key].group || !fieldVisible(key));
  const failureWords = showFailure ? SAVE_OUTCOME_WORDS[saveStatus.outcome]?.(t) ?? null : null;

  const handleSave = () => {
    if (canEdit && isLoaded && isDirty && !saveBlocked) onSave(formState);
  };
  const chooseCategory = (section: SettingsSection) => replaceAddress(settingsHash(section));
  const leaveByLink = (hash: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    draft.requestLeave(hash);
  };

  const [query, setQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [selection, setSelection] = useState<{ key: SettingKey } | null>(null);
  const focusedSelection = useRef<typeof selection>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const match = selection?.key;
  const searchResults = findSettingKeys(query, locale, t);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isSearchOpen) return;
    const closeIfOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && searchBoxRef.current?.contains(target)) return;
      setIsSearchOpen(false);
    };
    document.addEventListener('mousedown', closeIfOutside);
    document.addEventListener('focusin', closeIfOutside);
    return () => {
      document.removeEventListener('mousedown', closeIfOutside);
      document.removeEventListener('focusin', closeIfOutside);
    };
  }, [isSearchOpen]);
  // A link that names a field (#/settings/<category>?setting=<key>, from "Ways to lower this") selects it like a search result.
  useLayoutEffect(() => {
    if (route.setting && isSettingKey(route.setting)) setSelection({ key: route.setting });
  }, [route.section, route.setting]);
  useLayoutEffect(() => { mainRef.current?.scrollTo({ top: 0 }); }, [activeSection]);
  useLayoutEffect(() => {
    if (!isLoaded || !selection || selection === focusedSelection.current || SETTINGS_SCHEMA[selection.key].group !== activeSection) return;
    const match = selection.key;
    const control = document.getElementById(match);
    const field = control?.matches(':disabled') ? control.closest<HTMLElement>('.form-field') : control;
    const target = field ?? document.getElementById(`${match}-condition`);
    if (target) {
      target.focus();
      focusedSelection.current = selection;
    }
  }, [selection, activeSection, isLoaded]);

  const footerState = settingsFooterState({ isLoaded, loadError, isSaving, changedCount: changedKeys.length, savedAt });
  const footerWords = loadError === 'HTTP 404' && settingsLoaded
    ? t('The connected worker does not provide editable settings.')
    : FOOTER_WORDS[footerState](t, { changed: changedKeys.length, savedAt });
  const footerLineId = `${idPrefix}-footer-line`;
  const categorySelectId = `${idPrefix}-category`;
  const imagesKeptHint = settingsLoaded
    ? (formState.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED ?? metadata?.defaults.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED) === 'true'
    : null;
  const providerDefault = metadata?.defaults.CLAUDE_MEM_PROVIDER || 'claude';
  const modelKey = modelSettingKey(settings.CLAUDE_MEM_PROVIDER || providerDefault);
  const previewPresetLabel = t('Preview preset');

  const renderField = (key: SettingKey) => {
    if (!metadata || !fieldVisible(key)) return null;
    const definition = SETTINGS_SCHEMA[key];
    const isDraftEdit = changedKeys.includes(key);
    const useDefault = definition.kind === 'boolean'
      || ((definition.kind === 'count' || definition.kind === 'number') && !definition.allowEmpty);
    const value = formState[key] ?? (useDefault ? metadata.defaults[key] ?? '' : '');
    return <SettingsField key={key} settingKey={key} value={value} metadata={metadata} values={formState}
      issue={isDraftEdit ? issueByKey.get(key) : undefined}
      isDraftEdit={isDraftEdit} onChange={next => updateSetting(key, next)}
      onReset={() => definition.secret || staleKeys.includes(key) ? discardSetting(key) : updateSetting(key, metadata.defaults[key] ?? '')} />;
  };

  const renderSectionFields = (section: SettingsSection) => {
    const sectionKeys = SETTING_KEYS.filter(key => SETTINGS_SCHEMA[key].group === section);
    const subgroups = SECTION_SUBGROUPS[section];
    if (!subgroups?.length) return sectionKeys.map(renderField);
    const grouped = new Set<SettingKey>();
    const blocks: React.ReactNode[] = [];
    for (const subgroup of subgroups) {
      const visible = subgroup.keys.filter(key => SETTINGS_SCHEMA[key].group === section);
      visible.forEach(key => grouped.add(key));
      const rendered = visible.map(renderField).filter(Boolean);
      if (rendered.length) {
        blocks.push(
          <div key={subgroup.title} className="settings-subgroup">
            <h3 className="settings-subgroup-title">{t(subgroup.title)}</h3>
            <div className="settings-subgroup-fields">{rendered}</div>
          </div>
        );
      }
    }
    const remaining = sectionKeys.filter(key => !grouped.has(key)).map(renderField).filter(Boolean);
    if (remaining.length) {
      blocks.push(<div key="__remaining" className="settings-subgroup-fields">{remaining}</div>);
    }
    return blocks;
  };

  const panel = (section: SettingsSection, children: React.ReactNode) => (
    <section
      key={section}
      id={`${idPrefix}-panel-${section}`}
      aria-labelledby={`${idPrefix}-heading-${section}`}
      hidden={activeSection !== section}
      className="mem-panel settings-category-panel"
    >
      <div className="settings-category-heading">
        <h2 className="mem-panel-title" id={`${idPrefix}-heading-${section}`}>{t(SECTION_WORDS[section].title)}</h2>
        <p>{t(SECTION_WORDS[section].help)}</p>
      </div>
      {section === 'appearance' ? children : (
        // Before the initial load the form holds defaults; saving them would overwrite settings.json. The usage
        // readout sits outside, so its Retry still works while the settings cannot be edited.
        <fieldset className="settings-fields" disabled={isSaving || !isLoaded || !canEdit}>
          {children}
        </fieldset>
      )}
      {section === activeSection && showsObserverUsage(section) && (
        <ObserverUsagePanel usage={observerUsage} compact={section === 'start'} />
      )}
    </section>
  );

  return (
    <main ref={mainRef} className="mem-scroll settings-page" aria-labelledby={`${idPrefix}-title`}>
      <div className="mem-page mem-page--reading">
        <nav className="mem-crumbs" aria-label={t('Breadcrumb')}>
          <a href={timelineHash()} onClick={leaveByLink(timelineHash())}><ChevronLeftIcon size={14} />{t('Memory')}</a>
        </nav>
        <header className="mem-pagehead settings-pagehead">
          <div className="settings-pagehead-row">
            <h1 className="mem-title" id={`${idPrefix}-title`} tabIndex={-1}>{t('Memory settings')}</h1>
            <div className="settings-search-box" ref={searchBoxRef}>
              <label className="visually-hidden" htmlFor={`${idPrefix}-search`}>{t('Find a setting')}</label>
              <input id={`${idPrefix}-search`} className="mem-input settings-search-input" type="search"
                placeholder={t('Find a setting')}
                value={query}
                onFocus={() => { if (query.trim()) setIsSearchOpen(true); }}
                onChange={event => {
                  const next = event.target.value;
                  setQuery(next);
                  setSelection(null);
                  setIsSearchOpen(next.trim().length > 0);
                }}
                onKeyDown={event => {
                  if (event.key === 'Escape' && isSearchOpen) {
                    event.preventDefault();
                    setIsSearchOpen(false);
                  }
                }} />
              {isSearchOpen && query.trim() && <ul className="settings-search-results" aria-label={t('Matching settings')}>
                {!searchResults.length && <li className="settings-search-empty">{t('No matching settings')}</li>}
                {searchResults.map(key => <li key={key}>
                  <button type="button" className="mem-textbtn" data-setting-result={key} onClick={() => {
                    setSelection({ key });
                    setIsSearchOpen(false);
                    chooseCategory(SETTINGS_SCHEMA[key].group);
                  }}><strong>{t(SETTINGS_SCHEMA[key].label)}</strong> <span>{t(SECTION_WORDS[SETTINGS_SCHEMA[key].group].title)}</span></button>
                </li>)}
              </ul>}
            </div>
          </div>
        </header>

        <div className="settings-layout">
          {/* The categories and the preview: a column on a desktop; at 767px and below the select takes the column's
              place, with the preview beside it. */}
          <div className="settings-side">
            <nav className="settings-categories" aria-label={t('Settings category')}>
              <ul>
                {SETTINGS_SECTIONS.map(section => {
                  const hint = categoryHint(section, imagesKeptHint, t);
                  const dirtyCount = changedKeys.filter(key => SETTINGS_SCHEMA[key].group === section).length;
                  return (
                    <li key={section}>
                      <a
                        href={settingsHash(section)}
                        aria-current={activeSection === section ? 'page' : undefined}
                        onClick={event => {
                          if (!isPlainClick(event)) return;
                          event.preventDefault();
                          setSelection(null);
                          chooseCategory(section);
                        }}
                      >
                        <span className="settings-category-name">{t(SECTION_WORDS[section].navTitle ?? SECTION_WORDS[section].title)}</span>
                        {/* Images are kept by default (#5426), so whether they are is in view from the list itself. */}
                        {hint && <span className="settings-category-hint">{hint}</span>}
                        {dirtyCount > 0 && <span className="settings-category-dirty" aria-hidden="true">{formatCount(dirtyCount)}</span>}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <div className="mem-formrow settings-category-select">
              <label htmlFor={categorySelectId}>{t('Settings category')}</label>
              <select id={categorySelectId} className="mem-select" value={activeSection}
                onChange={event => { setSelection(null); chooseCategory(event.target.value as SettingsSection); }}>
                {SETTINGS_SECTIONS.map(section => <option key={section} value={section}>{categoryLabel(section, imagesKeptHint, t)}</option>)}
              </select>
            </div>
            <section className="settings-preview-link" aria-labelledby={`${idPrefix}-preview`}>
              <h2 className="settings-preview-link-title" id={`${idPrefix}-preview`}>{t('Saved context preview')}</h2>
              <p className="visually-hidden" id={`${idPrefix}-preview-text`}>{t('See what the saved settings include for a source and project.')}</p>
              <a className="mem-textbtn" href={contextPreviewHash()} aria-describedby={`${idPrefix}-preview-text`}>
                {t('Open preview')}<ArrowRightIcon size={18} />
              </a>
            </section>
          </div>

          {activeSection === 'appearance' ? <div className="settings-column">
            {panel('appearance', <AppearanceSettings onThemeChange={onThemeChange} />)}
          </div> : <div className="settings-column">
            {SETTINGS_SECTIONS.filter(section => section !== 'appearance').map(section => panel(section, <>
              {section === activeSection && section === 'start' && <>
                {settingsLoaded && <dl className="settings-summary">
                  <div className="settings-summary-item"><dt>{t('Saved AI provider')}</dt><dd>{savedSettingLabel('CLAUDE_MEM_PROVIDER', settings, providerDefault, t)}</dd></div>
                  <div className="settings-summary-item"><dt>{t('Model')}</dt><dd>{savedSettingLabel(modelKey, settings, metadata?.defaults[modelKey], t)}</dd></div>
                  <div className="settings-summary-item"><dt>{t('Observations')}</dt><dd>{savedCountLabel('CLAUDE_MEM_CONTEXT_OBSERVATIONS', settings, metadata?.defaults.CLAUDE_MEM_CONTEXT_OBSERVATIONS, t)}</dd></div>
                  <div className="settings-summary-item"><dt>{t('Sessions')}</dt><dd>{savedCountLabel('CLAUDE_MEM_CONTEXT_SESSION_COUNT', settings, metadata?.defaults.CLAUDE_MEM_CONTEXT_SESSION_COUNT, t)}</dd></div>
                </dl>}
                <SettingsSearchStatus />
                {metadata && <section className="settings-presets" aria-label={t('Presets')}>
                  <h3>{t('Presets')}</h3>
                  <ul>{PRESET_IDS.map(id => <li key={id}>
                    <div><strong>{t(PRESET_WORDS[id].title)}</strong><p>{t(PRESET_WORDS[id].help)}</p></div>
                    <button type="button" className="mem-btn" data-settings-preset={id}
                      aria-label={`${previewPresetLabel} (${t(PRESET_WORDS[id].title)})`}
                      onClick={event => previewPreset(id, event.currentTarget)}>{previewPresetLabel}</button>
                  </li>)}</ul>
                  {preview && <div className="settings-preset-preview" aria-label={t(PRESET_WORDS[preview.id].title)}>
                    <h4>{t(PRESET_WORDS[preview.id].title)}</h4>
                    {preview.changes.length ? <>
                      <ul className="settings-preset-diff">{preview.changes.map(({ key, before, after }) => (
                        <li key={key}><span>{t(SETTINGS_SCHEMA[key].label)}</span>{' '}
                          {isValidNumericSetting(key, before) ? formatCount(Number(before)) : before || '—'} → {formatCount(Number(after))}</li>
                      ))}</ul>
                      <InlineConfirm question={t('Apply these changes to the draft? Save to send them to the worker.')}
                        confirmLabel={t('Apply to draft')} busyLabel={t('Apply to draft')} busy={isMetadataRefreshing}
                        onConfirm={confirmPreset} onCancel={() => setPreview(null)} />
                    </> : <>
                      <p role="status">{t('Already matches this preset.')}</p>
                      <button type="button" className="mem-btn" onClick={() => setPreview(null)}>{t('Dismiss')}</button>
                    </>}
                  </div>}
                </section>}
              </>}
              {section === 'search' && section === activeSection && <SettingsSearchStatus />}
              {match && section === activeSection && SETTINGS_SCHEMA[match].group === section && !fieldVisible(match) && (
                <div id={`${match}-condition`} tabIndex={-1} className="form-field">
                  <p>{t(SETTINGS_SCHEMA[match].label)}</p>
                  <p className="field-help">{t(SETTINGS_SCHEMA[match].help)}</p>
                  <p className="field-help">{hiddenSettingReason(match, formState, t)}</p>
                </div>
              )}
              {section === 'backups' ? <>
                <div className="settings-subgroup">
                  <h3 className="settings-subgroup-title">{t('Automatic snapshots')}</h3>
                  <div className="settings-subgroup-fields">
                    {renderField('CLAUDE_MEM_BACKUP_ENABLED')}
                    {renderField('CLAUDE_MEM_BACKUP_INTERVAL_HOURS')}
                    {renderField('CLAUDE_MEM_BACKUP_RETAIN_COUNT')}
                  </div>
                  <Subsection label={t('Status')}>
                    {section === activeSection && <BackupStatusPanel />}
                  </Subsection>
                  <p className="toggle-description"><SettingsMessage message="Run {command} to restore a snapshot."
                    values={{ command: <code>npx claude-mem restore &lt;file&gt;</code> }} /></p>
                </div>
                <div className="settings-subgroup">
                  <h3 className="settings-subgroup-title">{t('Google Drive (optional · per user)')}</h3>
                  {section === activeSection && (
                    <GoogleDrivePanel
                      clientIdDraft={formState.CLAUDE_MEM_GDRIVE_CLIENT_ID ?? ''}
                      canEdit={canEdit && isLoaded}
                      forceAdvancedOpen={
                        match === 'CLAUDE_MEM_GDRIVE_CLIENT_ID'
                        || match === 'CLAUDE_MEM_GDRIVE_MODE'
                        || match === 'CLAUDE_MEM_GDRIVE_SYNC_INTERVAL_SEC'
                        || match === 'CLAUDE_MEM_GDRIVE_ENABLED'
                      }
                      advancedFields={<>
                        {renderField('CLAUDE_MEM_GDRIVE_MODE')}
                        {renderField('CLAUDE_MEM_GDRIVE_SYNC_INTERVAL_SEC')}
                        {renderField('CLAUDE_MEM_GDRIVE_ENABLED')}
                        {renderField('CLAUDE_MEM_GDRIVE_CLIENT_ID')}
                      </>}
                    />
                  )}
                </div>
              </> : renderSectionFields(section)}
            </>))}
          </div>}
        </div>

        {/* Stays in view at the foot of the window however long the category is, as the dialog's footer did. */}
        <footer className={`settings-footer${isDirty ? ' settings-footer--dirty' : ''}${activeSection === 'appearance' && !isDirty ? ' settings-footer--browser-only' : ''}`}>
          <LeaveQuestion draft={draft} />
          <div className="mem-footeracts settings-footer-acts" hidden={!!draft.leaveQuestion}>
            <button
              type="button"
              className="mem-btn mem-btn--primary save-btn"
              onClick={handleSave}
              disabled={isSaving || !isLoaded || !canEdit}
              aria-disabled={!isDirty || saveBlocked || undefined}
              aria-describedby={footerLineId}
            >
              {isSaving ? t('Saving...') : t('Save settings')}
            </button>
            {/* Leaving asks first when changes would be lost (useSettingsDraft). */}
            <a className="mem-textbtn settings-cancel" href={timelineHash()} onClick={leaveByLink(timelineHash())}>{t('Cancel')}</a>
            {showRestart && <a className="mem-btn settings-restart" href={restartDisabled ? undefined : '/restart'}
              role={restartDisabled ? 'link' : undefined} aria-disabled={restartDisabled || undefined}>{t('Restart worker')}</a>}
            <div className="settings-footer-state" id={footerLineId}>
              {!canEdit && <p>{t('Open the viewer on the worker machine to change worker settings.')}</p>}
              {canEdit && (footerState === 'clean' || footerState === 'dirty') && (
                <p className={`settings-changes settings-changes--${footerState}`}>{footerWords}</p>
              )}
              <div className="save-status" role="status" aria-live="polite">
                {isLoaded && metadataLoadError && (
                  <span className="error">
                    {t('Could not refresh settings details. Showing the last loaded details.')}
                    <button type="button" className="mem-btn" onClick={onRetryLoad}>{t('Retry')}</button>
                  </span>
                )}
                {footerState === 'loading' && <span>{footerWords}</span>}
                {footerState === 'load-failed' && (
                  // G17: the plain words, the raw cause folded under Details in monospace, then Retry. A refused read
                  // (the Fly host's gate refuses /api/settings) lands here: the fields stay disabled on their defaults.
                  <span className="error" role="alert">
                    {footerWords}
                    {loadError && (
                      <details className="settings-error-details">
                        <summary>{t('Details')}</summary>
                        <pre>{loadError}</pre>
                      </details>
                    )}
                    <button type="button" className="mem-btn" onClick={onRetryLoad}>{t('Retry')}</button>
                  </span>
                )}
                {footerState === 'saving' && <span>{footerWords}</span>}
                {footerState === 'saved' && <span className="success"><CheckCircleIcon size={16} />{footerWords}</span>}
                {failureWords && footerState !== 'saving' && (
                  <span className="error">
                    {failureWords}
                    {saveStatus.reason && !reportedIssues.length && (
                      <details className="settings-error-details">
                        <summary>{t('Details')}</summary>
                        <pre>{translateSettingsStatus(saveStatus.reason, t)}</pre>
                      </details>
                    )}
                  </span>
                )}
                {hiddenIssues.length > 0 && <ul className="settings-issue-summary error">
                  {hiddenIssues.map(issue => <li key={issue.key}>
                    {formatSettingIssue(issue, t)}{' '}
                    {issue.code === 'env-overridden' && isSettingKey(issue.key) && <button type="button" className="mem-textbtn"
                      onClick={() => { if (isSettingKey(issue.key)) discardSetting(issue.key); }}>{t('Discard edit')}</button>}
                  </li>)}
                </ul>}
              </div>
            </div>
          </div>
        </footer>
      </div>
    </main>
  );
}
