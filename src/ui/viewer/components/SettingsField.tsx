import React, { useEffect, useRef, useState } from 'react';
import { interpolate, useI18n } from '../../i18n';
import { isSettingKey, SETTINGS_SCHEMA, type SettingIssue, type SettingIssueCode, type SettingKey, type SettingsMetadata } from '../../../shared/settings-schema';
import { isObserverCaptureEnabled } from '../../../shared/observer-capture';
import { isWelcomeHintEnabled } from '../../../shared/welcome-hint-setting';
import type { Settings } from '../types';
import { openAICompatPresetOption } from '../constants/openai-compat-presets';
import { formatCount } from '../utils/formatters';
import { isClaudeMemObserverBaseUrl } from '../utils/observer-endpoint';
import { settingOptionLabel } from '../utils/settings-form';
import { InlineConfirm } from './InlineConfirm';
import { LockIcon, WarningIcon } from './icons';

const SETTINGS_FILE = '~/.claude-mem/settings.json';
const ENV_FILE = '~/.claude-mem/.env';

export const SETTING_ISSUE_WORDS: Record<SettingIssueCode, string> = {
  boolean: 'Choose On or Off for {field}.',
  type: 'Enter a valid value for {field}.',
  option: 'Choose a listed value for {field}.',
  range: 'Enter a number from {min} to {max} for {field}.',
  format: 'Check the format of {field}.',
  'env-overridden': '{field} is set by the worker environment. Discard this edit to continue.',
};

export function formatSettingIssue(issue: SettingIssue, t: (english: string) => string): string {
  const field = isSettingKey(issue.key) ? t(SETTINGS_SCHEMA[issue.key].label) : issue.key;
  const min = typeof issue.params.min === 'number' ? formatCount(issue.params.min) : undefined;
  const max = typeof issue.params.max === 'number' ? formatCount(issue.params.max) : undefined;
  if (issue.code === 'range' && max === undefined) {
    return min === undefined ? interpolate(t(SETTING_ISSUE_WORDS.type), { field })
      : interpolate(t('Enter a number of at least {min} for {field}.'), { field, min });
  }
  return interpolate(t(SETTING_ISSUE_WORDS[issue.code]), { field, min: min ?? '', max: max ?? '' });
}

export function SettingsMessage({ message, values }: { message: string; values: Record<string, React.ReactNode> }): React.JSX.Element {
  const { t } = useI18n();
  return <>{t(message).split(/(\{\w+\})/).map((part, index) => {
    const key = part.slice(1, -1);
    const value = part.startsWith('{') && Object.hasOwn(values, key) ? values[key] : part;
    return <React.Fragment key={index}>{value}</React.Fragment>;
  })}</>;
}

function publicEndpoint(raw: string): string {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.username && !url.password && !url.search && !url.hash) return raw;
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

function isSwitchOn(key: SettingKey, value: string): boolean {
  switch (key) {
    case 'CLAUDE_MEM_OBSERVER_ENABLED':
      return isObserverCaptureEnabled({ CLAUDE_MEM_OBSERVER_ENABLED: value });
    case 'CLAUDE_MEM_FILE_READ_GATE_ENABLED':
    case 'CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY':
    case 'CLAUDE_MEM_MEMORY_INSTRUCTIONS_ENABLED':
    case 'CLAUDE_MEM_GEMINI_RATE_LIMITING_ENABLED':
      return value !== 'false';
    case 'CLAUDE_MEM_WELCOME_HINT_ENABLED':
      return isWelcomeHintEnabled(value);
    default:
      return value === 'true';
  }
}

export function SettingsField({ settingKey, value, metadata, issue, onChange, onReset, values = {}, isDraftEdit = false }: {
  settingKey: SettingKey;
  value: string;
  metadata: SettingsMetadata;
  issue?: SettingIssue;
  onChange: (value: string) => void;
  onReset: () => void;
  values?: Settings;
  isDraftEdit?: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const field = SETTINGS_SCHEMA[settingKey];
  const label = t(field.label);
  const [confirmClear, setConfirmClear] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const clearButton = useRef<HTMLButtonElement>(null);
  const rememberFocus = useRef(false);
  useEffect(() => {
    if (!confirmClear && rememberFocus.current) {
      rememberFocus.current = false;
      clearButton.current?.focus();
    }
  }, [confirmClear]);

  const hostedKey = settingKey === 'CLAUDE_MEM_OPENROUTER_API_KEY' && isClaudeMemObserverBaseUrl(values.CLAUDE_MEM_OPENROUTER_BASE_URL);
  const fileOnly = field.fileOnly || metadata.fileOnlyKeys.includes(settingKey);
  const env = metadata.envOverriddenKeys.includes(settingKey) || issue?.code === 'env-overridden';
  const locked = env || fileOnly || hostedKey;
  const stale = env && isDraftEdit;
  const defaultValue = metadata.defaults[settingKey] ?? '';
  const numeric = field.kind === 'number' || field.kind === 'count';
  // A blank saved backup setting already uses the worker's default.
  const usesBackupDefault = numeric && field.group === 'backups' && !isDraftEdit && value === '';
  const canReset = !locked && (field.secret ? isDraftEdit
    : !usesBackupDefault && metadata.defaults[settingKey] !== undefined && value !== defaultValue);
  const configured = metadata.configuredSecretKeys.includes(settingKey);
  const clearable = metadata.clearableSecretKeys?.includes(settingKey);
  const remaining = metadata.remainingSecretKeys?.includes(settingKey);
  const error = issue ? formatSettingIssue(issue, t) : null;
  const props = {
    id: settingKey, 'aria-describedby': `${settingKey}-help${error ? ` ${settingKey}-error` : ''}`,
    'aria-invalid': !!error || undefined,
  };
  const preset = openAICompatPresetOption(values.CLAUDE_MEM_OPENAI_COMPAT_PRESET);
  const override = values.CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL?.trim();
  const compatModel = override?.toLowerCase() === 'none' ? '' : override || preset.defaultModel;
  const fileGuidance = <SettingsMessage message="Set {key} in {settingsFile} or the worker environment."
    values={{ key: <code>{settingKey}</code>, settingsFile: <code>{SETTINGS_FILE}</code> }} />;

  let control: React.ReactNode;
  switch (field.kind) {
    case 'boolean': {
      const checked = isSwitchOn(settingKey, value);
      control = <button {...props} type="button" role="switch" aria-checked={checked} aria-labelledby={`${settingKey}-label`}
        disabled={locked} className={`toggle-switch${checked ? ' on' : ''}`} onClick={() => onChange(checked ? 'false' : 'true')}>
        <span className="toggle-track" aria-hidden="true"><span className="toggle-knob" /></span>
        <span className="toggle-word" aria-hidden="true">{t(checked ? 'On' : 'Off')}</span>
      </button>;
      break;
    }
    case 'count':
    case 'number':
      // Keep incomplete input such as "1e" in the draft so it can be checked.
      control = <input {...props} type="text" className="settings-number-input" inputMode={field.kind === 'count' ? 'numeric' : 'decimal'}
        disabled={locked} value={value}
        placeholder={field.allowEmpty || usesBackupDefault ? (defaultValue || t('Default')) : undefined}
        onChange={event => onChange(event.target.value)} />;
      break;
    case 'select': {
      const selected = value || (field.options.some(option => option.value === '') ? '' : defaultValue);
      const custom = selected && !field.options.some(option => option.value === selected);
      control = <>
        <select {...props} disabled={locked} value={selected} onChange={event => onChange(event.target.value)}>
          {custom && <option value={selected}>{selected}</option>}
          {field.options.map(option => <option key={option.value} value={option.value}>
            {t(settingOptionLabel(settingKey, option, values))}
          </option>)}
        </select>
        {field.allowCustom && <input {...props} id={`${settingKey}-custom`} type="text" aria-label={t('Custom model ID')} disabled={locked}
          value={editingCustom ? value : custom ? selected : ''} placeholder={t('Custom model ID')}
          onBlur={() => setEditingCustom(false)}
          onChange={event => { setEditingCustom(true); onChange(event.target.value); }} />}
      </>;
      break;
    }
    case 'secret': {
      const status = t(configured ? 'Credential configured' : 'Credential unconfigured');
      if (fileOnly || hostedKey) {
        control = <div className="field-readonly"><LockIcon size={16} /><input {...props} readOnly value={status} /></div>;
        break;
      }
      control = <>
        <p className="field-help">{status}</p>
        <input {...props} type="password" autoComplete="new-password" spellCheck={false} disabled={locked} value={value}
          placeholder={t('Enter a replacement key')} onChange={event => event.target.value ? onChange(event.target.value) : onReset()} />
        {!locked && clearable && !confirmClear && <button ref={clearButton} type="button" className="mem-textbtn" onClick={() => {
          rememberFocus.current = true;
          setConfirmClear(true);
        }}>{t('Clear credential')}</button>}
        {!locked && clearable && confirmClear && <InlineConfirm question={t('Clear the key in settings.json when you save?')} confirmLabel={t('Clear credential')}
          busyLabel={t('Clear credential')} busy={false} onConfirm={() => { onChange(''); setConfirmClear(false); }}
          onCancel={() => setConfirmClear(false)} />}
        {isDraftEdit && !value && <p className="field-help">{t('The key in settings.json will be cleared on Save.')}</p>}
        {!locked && remaining && <p className="field-help">{t('Keys from the environment or a key pool remain configured.')}</p>}
      </>;
      break;
    }
    case 'readonly': {
      let text = value;
      let placeholder: string | undefined;
      if (settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_PRESET') text = t(preset.label);
      if (settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_BASE_URL') {
        text = publicEndpoint(value);
        placeholder = preset.baseUrl || 'https://my-gateway.example.com/v1';
      }
      if (settingKey === 'CLAUDE_MEM_OPENROUTER_BASE_URL') {
        text = publicEndpoint(value);
        placeholder = 'https://openrouter.ai/api/v1';
      }
      control = <div className="field-readonly"><LockIcon size={16} /><input {...props} readOnly value={text} placeholder={placeholder} /></div>;
      break;
    }
    case 'text':
    case 'list': {
      let placeholder = defaultValue;
      if (settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_MODEL') placeholder = compatModel || t('model id');
      if (settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_DEFAULT_MODEL') placeholder = preset.defaultModel || t('model id');
      if (settingKey === 'CLAUDE_MEM_OPENROUTER_MODEL') placeholder = interpolate(t('e.g., {model}'), { model: defaultValue });
      if (settingKey === 'CLAUDE_MEM_CODEX_MODEL') placeholder = t('Codex default (e.g. gpt-6-luna)');
      if (settingKey === 'CLAUDE_MEM_QUOTA_FALLBACK_MODEL') placeholder = t('e.g., haiku');
      if (settingKey === 'CLAUDE_MEM_WORK_VIEW_COPY_MODEL') placeholder = t("Use the provider's configured model");
      control = <input {...props} disabled={locked} type="text" value={value} maxLength={field.maxLength}
        placeholder={placeholder} onChange={event => onChange(event.target.value)} />;
      break;
    }
  }

  return (
    <div
      className={`form-field${error ? ' form-field--error' : ''}${isDraftEdit ? ' form-field--dirty' : ''}`}
      data-setting-key={settingKey}
      data-draft-dirty={isDraftEdit ? 'true' : undefined}
      tabIndex={-1}
    >
      <label id={`${settingKey}-label`} className="form-field-label" htmlFor={settingKey}>{label}</label>
      <div className="settings-field-badges">
        {env && <span>{t('Environment override')}</span>}
        {fileOnly && <span>{t('File only')}</span>}
        {metadata.restartRequiredKeys.includes(settingKey) && <span>{t('Worker restart required')}</span>}
      </div>
      {control}
      {error && <p className="field-error" id={`${settingKey}-error`}><WarningIcon size={14} /><span>{error}</span></p>}
      <div className="field-help" id={`${settingKey}-help`}>
        <p>{numeric ? interpolate(t(field.help), { min: formatCount(field.min), max: field.max === undefined ? '' : formatCount(field.max) }) : t(field.help)}</p>
        {fileOnly && settingKey !== 'CLAUDE_MEM_OPENAI_COMPAT_API_KEY' && <p>{fileGuidance}</p>}
        {settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_API_KEY' && <p><SettingsMessage
          message="Set {key} in {settingsFile} or {envKey} in {envFile}."
          values={{ key: <code>{settingKey}</code>, settingsFile: <code>{SETTINGS_FILE}</code>, envKey: <code>OPENAI_COMPAT_API_KEY</code>, envFile: <code>{ENV_FILE}</code> }} /></p>}
        {settingKey === 'CLAUDE_MEM_OPENAI_COMPAT_PRESET' && preset.note && <p>{t(preset.note)}</p>}
        {hostedKey && <p>{t('Managed by the claude-mem observer. Run npx claude-mem install to use your own endpoint.')}</p>}
      </div>
      {(stale || canReset) && <button type="button" className="mem-textbtn settings-field-reset" onClick={event => {
        // Reset removes this button. Return keyboard focus to the control or its field if locked.
        if (event.currentTarget.matches(':focus-visible')) {
          const target = locked ? event.currentTarget.closest<HTMLElement>('.form-field') : document.getElementById(settingKey);
          target?.focus();
        }
        onReset();
      }}>{t(stale ? 'Discard edit' : field.secret ? 'Undo credential edit' : 'Reset to default')}</button>}
    </div>
  );
}
