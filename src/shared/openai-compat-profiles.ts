// SPDX-License-Identifier: Apache-2.0

/**
 * CLAUDE_MEM_OPENAI_COMPAT_PROFILES: a JSON object mapping operator-defined
 * profile names to OpenAI-compatible endpoint definitions, e.g.
 * {"omniroute":{"baseUrl":"http://127.0.0.1:20128/v1","model":"deepseek-chat","keyIndexes":[0]}}.
 *
 * NO CREDENTIAL LIVES IN THIS REGISTRY. A profile only chooses a destination
 * (`preset` and/or `baseUrl`), a default `model`, optional `extraBody`, and
 * which 0-based positions of the configured key pool (`keyIndexes`) that
 * destination may receive. Any unknown field such as `apiKey`, `api_key`, or
 * `token` is dropped with a redacted warning naming only the profile id.
 *
 * One parse and one effective-endpoint resolver for every consumer (worker,
 * CLI doctor, server runtime), so validation warnings and dispatch agree.
 */

import { MAX_POOL_KEYS } from './api-key-pool.js';
import { parseChatCompletionsExtraBody } from './chat-completions-extra-body.js';
import {
  OPENAI_COMPAT_PRESETS,
  resolveOpenAICompatPreset,
  type OpenAICompatPreset,
} from './openai-compat-presets.js';
import { MAX_MODEL_ID_LENGTH, redactUserinfo } from './openai-compat-session-endpoints.js';

export const MAX_NAMED_PROFILES = 32; // Matches MAX_SESSION_ENDPOINTS; caps config parse cost and warning volume; excess entries are ignored with a warning.
export const MAX_PROFILE_NAME_LENGTH = 64; // Short identifier cap for profile names used in logs and settings; longer names are rejected.
export const MAX_FALLBACK_MODELS = 8; // Caps same-endpoint pre-work fallback models per profile (shared with CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS).
const MAX_REPORTED_PROFILE_NAMES = 20; // Bounds the aggregated warning list so a large malformed value stays readable.
const PROFILES_SETTING = 'CLAUDE_MEM_OPENAI_COMPAT_PROFILES';
const KEY_WITH_SPACE_OR_CONTROL = /[\s\x00-\x1f\x7f]/;
const ALLOWED_PROFILE_FIELDS = new Set(['preset', 'baseUrl', 'model', 'keyIndexes', 'extraBody', 'fallbackModels']);
const KNOWN_PRESET_IDS = new Set(OPENAI_COMPAT_PRESETS.map((preset) => preset.id));

export interface OpenAICompatNamedProfile {
  name: string;
  preset?: string;
  baseUrl?: string;
  model?: string;
  keyIndexes?: readonly number[];
  extraBody?: Readonly<Record<string, unknown>>;
  fallbackModels?: readonly string[];
}

export interface ParsedOpenAICompatProfiles {
  profiles: ReadonlyMap<string, OpenAICompatNamedProfile>;
  /** One aggregated line naming profile ids with a dropped entry or field; never a field name or value. */
  warning?: string;
}

export interface OpenAICompatEffectiveEndpointSettings {
  CLAUDE_MEM_OPENAI_COMPAT_PROFILES?: string;
  CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE?: string;
  CLAUDE_MEM_OPENAI_COMPAT_PRESET?: string;
  CLAUDE_MEM_OPENAI_COMPAT_BASE_URL?: string;
  CLAUDE_MEM_OPENAI_COMPAT_MODEL?: string;
  CLAUDE_MEM_OPENAI_COMPAT_EXTRA_BODY?: string;
}

export interface ResolvedOpenAICompatEffectiveEndpoint {
  preset: OpenAICompatPreset;
  baseUrl: string;
  /** True when baseUrl came from an explicit setting or profile baseUrl rather than solely from preset.baseUrl. */
  hasExplicitBaseUrl: boolean;
  model: string;
  keyIndexes?: readonly number[];
  extraBody?: Record<string, unknown>;
  /** Same-endpoint fallback models declared on the resolved named profile (empty array opts out of global fallback list). */
  fallbackModels?: readonly string[];
  /** Active named profile id when CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE resolved cleanly. */
  profileName?: string;
  /** True when CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE resolved to a valid named profile. */
  fromProfile: boolean;
  /** Non-empty when CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE named an unknown profile. */
  unknownProfileName?: string;
  /** Aggregated parse/lookup warning, if any. */
  warning?: string;
}

function invalidValueWarning(detail: string): string {
  return `${PROFILES_SETTING} ${detail}; the value was ignored`;
}

function formatProfileNames(names: ReadonlySet<string>): string {
  const shown = [...names].slice(0, MAX_REPORTED_PROFILE_NAMES);
  const remaining = names.size - shown.length;
  return remaining > 0 ? `${shown.join(', ')}, and ${remaining} more` : shown.join(', ');
}

export function safeProfileNameForLog(rawName: string): string {
  if (rawName === '') return '(blank profile name)';
  const redacted = redactUserinfo(rawName);
  const bounded = redacted.length > MAX_PROFILE_NAME_LENGTH
    ? `${redacted.slice(0, MAX_PROFILE_NAME_LENGTH)}...`
    : redacted;
  return KEY_WITH_SPACE_OR_CONTROL.test(bounded) ? JSON.stringify(bounded) : bounded;
}

function aggregatedWarning(
  ignoredEntries: ReadonlySet<string>,
  keptWithIgnoredFields: ReadonlySet<string>,
  overCapEntries: ReadonlySet<string>,
): string {
  const parts: string[] = [];
  if (ignoredEntries.size > 0) {
    parts.push(`ignored invalid entries for profile names: ${formatProfileNames(ignoredEntries)}`);
  }
  if (keptWithIgnoredFields.size > 0) {
    parts.push(`kept valid entries but ignored unknown or unusable fields for profile names: ${formatProfileNames(keptWithIgnoredFields)}`);
  }
  if (overCapEntries.size > 0) {
    parts.push(`ignored entries over the cap of ${MAX_NAMED_PROFILES} profiles for profile names: ${formatProfileNames(overCapEntries)}`);
  }
  return `${PROFILES_SETTING} ${parts.join('; ')}`;
}

function isValidHttpUrlWithoutUserinfo(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && url.username === ''
      && url.password === '';
  } catch {
    return false;
  }
}

/**
 * Parse CLAUDE_MEM_OPENAI_COMPAT_PROFILES into a validated name -> profile map.
 * Invalid entries are skipped while valid ones stay; the returned warning names
 * only profile ids (never a field name or value), so an embedded secret pasted
 * into a profile cannot reach logs through this line.
 */
export function parseOpenAICompatProfiles(raw: unknown): ParsedOpenAICompatProfiles {
  const profiles = new Map<string, OpenAICompatNamedProfile>();
  if (raw === undefined || raw === null) return { profiles };
  if (typeof raw !== 'string') {
    return {
      profiles,
      warning: invalidValueWarning('must be a JSON string containing an object mapping a profile name to { preset?, baseUrl?, model?, keyIndexes?, extraBody? }'),
    };
  }
  const text = raw.trim();
  if (text === '') return { profiles };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { profiles, warning: invalidValueWarning('is not valid JSON') };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      profiles,
      warning: invalidValueWarning('must be a JSON object mapping a profile name to { preset?, baseUrl?, model?, keyIndexes?, extraBody? }'),
    };
  }

  const ignoredEntries = new Set<string>();
  const keptWithIgnoredFields = new Set<string>();
  const overCapEntries = new Set<string>();
  const report = (profileName: string, kind: 'ignored' | 'fields' | 'over-cap'): void => {
    const label = safeProfileNameForLog(profileName);
    if (kind === 'ignored') {
      keptWithIgnoredFields.delete(label);
      ignoredEntries.add(label);
    } else if (kind === 'fields') {
      if (!ignoredEntries.has(label)) keptWithIgnoredFields.add(label);
    } else {
      overCapEntries.add(label);
    }
  };

  for (const [rawKey, value] of Object.entries(parsed)) {
    const name = rawKey.trim();
    if (name === '' || rawKey !== name || KEY_WITH_SPACE_OR_CONTROL.test(name) || name.length > MAX_PROFILE_NAME_LENGTH) {
      report(name, 'ignored');
      continue;
    }
    if (profiles.size >= MAX_NAMED_PROFILES) {
      report(name, 'over-cap');
      continue;
    }
    if (profiles.has(name)) {
      report(name, 'ignored');
      continue;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      report(name, 'ignored');
      continue;
    }

    const entry = value as Record<string, unknown>;
    if (Object.keys(entry).some((field) => !ALLOWED_PROFILE_FIELDS.has(field))) {
      // Unknown fields (including apiKey, api_key, token) are dropped without
      // reading or echoing the field name or value.
      report(name, 'fields');
    }

    const profile: {
      name: string;
      preset?: string;
      baseUrl?: string;
      model?: string;
      keyIndexes?: number[];
      extraBody?: Record<string, unknown>;
      fallbackModels?: string[];
    } = { name };

    let presetBaseUrl = '';
    let explicitBaseUrl = '';
    if (Object.hasOwn(entry, 'baseUrl')) {
      if (typeof entry.baseUrl !== 'string') {
        report(name, 'ignored');
        continue;
      }
      explicitBaseUrl = entry.baseUrl.trim();
      if (explicitBaseUrl !== '' && !isValidHttpUrlWithoutUserinfo(explicitBaseUrl)) {
        report(name, 'ignored');
        continue;
      }
    }

    if (Object.hasOwn(entry, 'preset')) {
      if (typeof entry.preset !== 'string') {
        report(name, 'ignored');
        continue;
      }
      const presetId = entry.preset.trim().toLowerCase();
      if (presetId !== '') {
        if (!KNOWN_PRESET_IDS.has(presetId)) {
          // An empty optional field means "not set". An unknown preset with a
          // usable baseUrl drops only the preset; the entry keeps its endpoint.
          if (explicitBaseUrl === '') {
            report(name, 'ignored');
            continue;
          }
          report(name, 'fields');
        } else {
          profile.preset = presetId;
          presetBaseUrl = resolveOpenAICompatPreset(presetId).baseUrl;
        }
      }
    }

    if (explicitBaseUrl !== '') {
      profile.baseUrl = explicitBaseUrl;
    }

    if (!profile.baseUrl && !presetBaseUrl) {
      report(name, 'ignored');
      continue;
    }

    if (Object.hasOwn(entry, 'model')) {
      if (typeof entry.model !== 'string') {
        report(name, 'ignored');
        continue;
      }
      const model = entry.model.trim();
      if (model !== '') {
        if (KEY_WITH_SPACE_OR_CONTROL.test(model) || model.length > MAX_MODEL_ID_LENGTH) {
          report(name, 'ignored');
          continue;
        }
        profile.model = model;
      }
    }

    if (Object.hasOwn(entry, 'keyIndexes')) {
      const rawIndexes = entry.keyIndexes;
      if (
        !Array.isArray(rawIndexes)
        || rawIndexes.length === 0
        || rawIndexes.length > MAX_POOL_KEYS
        || !rawIndexes.every((index) => Number.isInteger(index) && index >= 0 && index < MAX_POOL_KEYS)
      ) {
        report(name, 'ignored');
        continue;
      }
      profile.keyIndexes = [...new Set(rawIndexes as number[])];
    }

    if (Object.hasOwn(entry, 'extraBody')) {
      const rawExtra = entry.extraBody;
      if (rawExtra !== null && rawExtra !== undefined) {
        if (typeof rawExtra !== 'object' || Array.isArray(rawExtra)) {
          report(name, 'ignored');
          continue;
        }
        const parsedExtra = parseChatCompletionsExtraBody(rawExtra, `${PROFILES_SETTING}.${name}.extraBody`);
        if (parsedExtra.warning) {
          report(name, 'fields');
        }
        if (parsedExtra.extraBody) {
          profile.extraBody = parsedExtra.extraBody;
        }
      }
    }

    if (Object.hasOwn(entry, 'fallbackModels')) {
      const rawFallbacks = entry.fallbackModels;
      if (!Array.isArray(rawFallbacks)) {
        report(name, 'fields');
      } else {
        const seen = new Set<string>();
        const out: string[] = [];
        let hadInvalidOrExcess = false;
        const primaryModel = profile.model ?? '';
        for (const item of rawFallbacks) {
          if (typeof item !== 'string') {
            hadInvalidOrExcess = true;
            continue;
          }
          const id = item.trim();
          if (id === '' || KEY_WITH_SPACE_OR_CONTROL.test(id) || id.length > MAX_MODEL_ID_LENGTH) {
            hadInvalidOrExcess = true;
            continue;
          }
          if (id === primaryModel || seen.has(id)) continue;
          if (out.length >= MAX_FALLBACK_MODELS) {
            hadInvalidOrExcess = true;
            continue;
          }
          seen.add(id);
          out.push(id);
        }
        if (hadInvalidOrExcess) {
          report(name, 'fields');
        }
        profile.fallbackModels = out;
      }
    }

    profiles.set(name, profile);
  }

  if (ignoredEntries.size === 0 && keptWithIgnoredFields.size === 0 && overCapEntries.size === 0) {
    return { profiles };
  }
  return { profiles, warning: aggregatedWarning(ignoredEntries, keptWithIgnoredFields, overCapEntries) };
}

export type ProfileKeySelectionProblem = 'out-of-pool' | 'omitted-with-multi-key-pool';

export interface ProfileKeySelection {
  keys: string[];
  problem?: ProfileKeySelectionProblem;
}

const PROFILE_KEY_SELECTION_PROBLEM_TEXT: Record<ProfileKeySelectionProblem, (poolSize: number) => string> = {
  'out-of-pool': (poolSize) => `names keyIndexes outside the configured key pool of ${poolSize}`,
  'omitted-with-multi-key-pool': (poolSize) =>
    `omits keyIndexes while the configured key pool holds ${poolSize} keys; refusing to rotate unrelated keys onto it`,
};

export function describeProfileKeySelectionProblem(problem: ProfileKeySelectionProblem, poolSize: number): string {
  return PROFILE_KEY_SELECTION_PROBLEM_TEXT[problem](poolSize);
}

/**
 * The keys a primary profile may receive from the configured pool: exactly the
 * positions its `keyIndexes` name; with no `keyIndexes`, the whole pool only
 * while it holds at most one key. A fallback profile is stricter (it never
 * inherits a key it does not name) and applies that rule before calling this.
 */
export function selectProfileKeys(
  pool: readonly string[],
  keyIndexes: readonly number[] | undefined,
): ProfileKeySelection {
  if (keyIndexes) {
    const keys = keyIndexes.flatMap((index) => (index < pool.length ? [pool[index]] : []));
    return keys.length === 0 && pool.length > 0 ? { keys, problem: 'out-of-pool' } : { keys };
  }
  if (pool.length <= 1) return { keys: [...pool] };
  return { keys: [], problem: 'omitted-with-multi-key-pool' };
}

/**
 * Resolve the effective primary OpenAI-compatible endpoint from settings,
 * honoring CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE when configured and falling
 * back cleanly to the legacy flat keys when unset or unknown.
 */
export function resolveOpenAICompatEffectiveEndpoint(
  settings: OpenAICompatEffectiveEndpointSettings,
): ResolvedOpenAICompatEffectiveEndpoint {
  const flatPreset = resolveOpenAICompatPreset(settings.CLAUDE_MEM_OPENAI_COMPAT_PRESET);
  const flatBaseUrl = typeof settings.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL === 'string'
    ? settings.CLAUDE_MEM_OPENAI_COMPAT_BASE_URL.trim()
    : '';
  const flatModel = typeof settings.CLAUDE_MEM_OPENAI_COMPAT_MODEL === 'string'
    ? settings.CLAUDE_MEM_OPENAI_COMPAT_MODEL.trim()
    : '';
  const flatResult: ResolvedOpenAICompatEffectiveEndpoint = {
    preset: flatPreset,
    baseUrl: flatBaseUrl || flatPreset.baseUrl,
    hasExplicitBaseUrl: flatBaseUrl.length > 0,
    model: flatModel,
    fromProfile: false,
  };

  const primaryProfileName = typeof settings.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE === 'string'
    ? settings.CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE.trim()
    : '';
  if (!primaryProfileName) {
    return flatResult;
  }

  const parsed = parseOpenAICompatProfiles(settings.CLAUDE_MEM_OPENAI_COMPAT_PROFILES);
  const profile = parsed.profiles.get(primaryProfileName);
  if (!profile) {
    const unknownWarning = `CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE names unknown profile "${safeProfileNameForLog(primaryProfileName)}"; falling back to flat openai-compatible settings`;
    return {
      ...flatResult,
      unknownProfileName: primaryProfileName,
      warning: parsed.warning ? `${parsed.warning}; ${unknownWarning}` : unknownWarning,
    };
  }

  const preset = resolveOpenAICompatPreset(profile.preset);
  const explicitBaseUrl = profile.baseUrl ?? '';
  return {
    preset,
    baseUrl: explicitBaseUrl || preset.baseUrl,
    hasExplicitBaseUrl: explicitBaseUrl.length > 0,
    model: profile.model ?? '',
    ...(profile.keyIndexes ? { keyIndexes: profile.keyIndexes } : {}),
    ...(profile.extraBody ? { extraBody: { ...profile.extraBody } } : {}),
    ...(profile.fallbackModels !== undefined ? { fallbackModels: [...profile.fallbackModels] } : {}),
    profileName: profile.name,
    fromProfile: true,
    ...(parsed.warning ? { warning: parsed.warning } : {}),
  };
}
