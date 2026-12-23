// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'crypto';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { keysForEndpoint } from '../../shared/cmem-gateway.js';
import { resolveOpenAICompatPreset, type OpenAICompatPreset } from '../../shared/openai-compat-presets.js';
import { configuredOpenAICompatKeyPool } from '../../shared/openai-compat-key-pool.js';
import {
  describeProfileKeySelectionProblem,
  parseOpenAICompatProfiles,
  safeProfileNameForLog,
  selectProfileKeys,
} from '../../shared/openai-compat-profiles.js';
import { redactUserinfo } from '../../shared/openai-compat-session-endpoints.js';
import { resolveOpenRouterChatCompletionsUrl } from '../../shared/openrouter-base-url.js';
import { normalizeEndpointForScope, resolveQuotaCooldownMs } from '../../shared/quota-cooldown.js';
import { logger } from '../../utils/logger.js';
import {
  ClassifiedProviderError,
  DEADLINE_EXCEEDED_CODE,
  HOST_MODEL_NOT_SERVED_CODE,
  OWN_MODEL_NOT_SERVED_CODE,
  PAID_SEND_BUDGET_EXHAUSTED_CODE,
  isClassified,
  paidSendOutcomeOf,
} from './provider-errors.js';

// Bounds the CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS list read from settings, so a pasted list cannot make every
// refusal walk an unbounded candidate set; extra ids are dropped with a warning.
export const MAX_FALLBACK_MODELS = 8;
// Bounds the in-memory target-cooldown map (endpoint x model x key pool). Expired entries go first; when every
// entry is still active, the one closest to expiry is dropped with a warning, never silently.
export const MAX_TARGET_COOLDOWNS = 64;
// Hops inside one query(): each hop is another full request inside the same perAttemptTimeoutMs, so this caps the
// worst-case added latency of one observation at three extra unpaid refusals.
export const MAX_FAILOVER_HOPS = 3;

export interface FailoverTargetConfig {
  apiKey: string;
  apiKeys: string[];
  model: string;
  apiUrl: string;
  preset: OpenAICompatPreset;
  requiresApiKey: boolean;
  sessionEndpointProvider?: string;
  failoverSecondary?: boolean;
  profileName?: string;
  profileKeyIndexes?: readonly number[];
  extraBody?: Record<string, unknown>;
}

interface TargetCooldownEntry {
  untilMs: number;
  kind: string;
}

const targetCooldowns = new Map<string, TargetCooldownEntry>();
const endpointPoolCooldowns = new Map<string, TargetCooldownEntry>();

export function modelRefusalKey(apiUrl: string, model: string): string {
  return `${apiUrl}\n${model}`;
}

export function cooldownTargetKey(apiUrl: string, model: string, keyPoolId: string): string {
  return `${normalizeEndpointForScope(apiUrl)}\n${model.trim().toLowerCase()}\n${keyPoolId}`;
}

function endpointPoolKey(apiUrl: string, keyPoolId: string): string {
  return `${normalizeEndpointForScope(apiUrl)}\n${keyPoolId}`;
}

function isLocalFallbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
    if (host.endsWith('.local')) return true;
    // Only an IPv4 literal can be a private address; a public DNS name that
    // merely starts like one (10.example.com) is remote. Mirrors
    // isLocalEndpointUrl in shared/local-endpoint-url.ts.
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
    const m = /^172\.(\d+)\./.exec(host);
    if (m) {
      const second = Number(m[1]);
      if (second >= 16 && second <= 31) return true;
    }
    return false;
  } catch (err) {
    logger.debug('SDK', 'Failed to parse fallback endpoint URL', {}, err as Error);
    return false;
  }
}

function parseKeyList(single: string | undefined, multi: string | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  if (single) add(single);
  if (multi) {
    for (const part of multi.split(/[\n,]/)) add(part);
  }
  return out;
}

let lastWarnedFallbackModelList: string | null = null;
const warnedFallbackProfileKeys = new Set<string>();
const MAX_FALLBACK_PROFILE_WARNING_KEYS = 32; // Bounds deduped fallback-profile warning cache so malformed configs cannot grow memory unboundedly.

function warnFallbackProfileOnce(key: string, message: string): void {
  if (warnedFallbackProfileKeys.has(key)) return;
  warnedFallbackProfileKeys.add(key);
  if (warnedFallbackProfileKeys.size > MAX_FALLBACK_PROFILE_WARNING_KEYS) {
    const oldest = warnedFallbackProfileKeys.values().next().value;
    if (oldest !== undefined) warnedFallbackProfileKeys.delete(oldest);
  }
  logger.warn('SDK', message);
}

/** Hash the raw registry so a credential pasted into it never sits in the warning cache. */
function parsedProfilesWarningKey(rawProfiles: unknown): string {
  const text = typeof rawProfiles === 'string' ? rawProfiles : warningInputText(rawProfiles);
  return `profiles:${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
}

function warningInputText(raw: unknown): string {
  try {
    return JSON.stringify(raw) ?? String(raw);
  } catch {
    return String(raw);
  }
}

function sameKeyIdentity(
  primary: FailoverTargetConfig,
  fallbackKeyIndexes: readonly number[] | undefined,
  fallbackKeys: readonly string[],
): boolean {
  if (primary.profileKeyIndexes && fallbackKeyIndexes) {
    const a = [...primary.profileKeyIndexes].sort((x, y) => x - y);
    const b = [...fallbackKeyIndexes].sort((x, y) => x - y);
    return a.length === b.length && a.every((v, idx) => v === b[idx]);
  }
  const primaryKeys = [...new Set(primary.apiKeys)].sort();
  const candidateKeys = [...new Set(fallbackKeys)].sort();
  return primaryKeys.length === candidateKeys.length
    && primaryKeys.every((v, idx) => v === candidateKeys[idx]);
}

export function parseOpenAICompatFallbackModels(raw: string | undefined, primaryModel?: string): string[] {
  if (!raw) return [];
  const primary = primaryModel?.trim() ?? '';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,]/)) {
    const id = part.trim();
    if (!id || id === primary || seen.has(id)) continue;
    if (out.length >= MAX_FALLBACK_MODELS) {
      if (lastWarnedFallbackModelList !== raw) {
        lastWarnedFallbackModelList = raw;
        logger.warn('SDK', `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS lists more than ${MAX_FALLBACK_MODELS} models (MAX_FALLBACK_MODELS); using the first ${MAX_FALLBACK_MODELS}`, { ignored: id });
      }
      break;
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function resolveOpenAICompatFallbackConfig(
  settings: SettingsDefaults,
  primary?: FailoverTargetConfig,
): FailoverTargetConfig | null {
  const fallbackProfileName = typeof settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE === 'string'
    ? settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE.trim()
    : '';
  if (fallbackProfileName) {
    const rawProfiles = settings.CLAUDE_MEM_OPENAI_COMPAT_PROFILES ?? '';
    const parsed = parseOpenAICompatProfiles(rawProfiles);
    if (parsed.warning) {
      warnFallbackProfileOnce(parsedProfilesWarningKey(rawProfiles), parsed.warning);
    }
    const profile = parsed.profiles.get(fallbackProfileName);
    if (!profile) {
      warnFallbackProfileOnce(
        `unknown:${safeProfileNameForLog(fallbackProfileName)}`,
        `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE names unknown profile "${safeProfileNameForLog(fallbackProfileName)}"; fallback disabled`,
      );
      return null;
    }

    if (primary?.profileName && primary.profileName === profile.name) {
      warnFallbackProfileOnce(
        `self-name:${profile.name}`,
        `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE "${redactUserinfo(profile.name)}" matches CLAUDE_MEM_OPENAI_COMPAT_PRIMARY_PROFILE; refusing self-failover`,
      );
      return null;
    }

    const preset = resolveOpenAICompatPreset(profile.preset);
    const rawBaseUrl = profile.baseUrl || preset.baseUrl;
    if (!rawBaseUrl) return null;
    const apiUrl = resolveOpenRouterChatCompletionsUrl(rawBaseUrl);
    if (!apiUrl) return null;
    const model = profile.model || preset.defaultModel;
    if (!model) return null;

    const requiresApiKey = profile.baseUrl ? !isLocalFallbackUrl(apiUrl) : preset.requiresApiKey;
    const pool = configuredOpenAICompatKeyPool(settings);
    // A fallback profile receives only the pool positions it names. Unlike a
    // primary profile it never takes a one-key pool by default: that key belongs
    // to the primary vendor, and the flat fallback never inherits it either.
    let rawKeys: string[] = [];
    if (profile.keyIndexes) {
      const selection = selectProfileKeys(pool, profile.keyIndexes);
      rawKeys = selection.keys;
      if (selection.problem) {
        warnFallbackProfileOnce(
          `key-${selection.problem}:${profile.name}:${pool.length}`,
          `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE "${redactUserinfo(profile.name)}" ${describeProfileKeySelectionProblem(selection.problem, pool.length)}`,
        );
        return null;
      }
    } else if (pool.length > 0) {
      warnFallbackProfileOnce(
        `key-omitted:${profile.name}`,
        `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE "${redactUserinfo(profile.name)}" names no keyIndexes; a fallback profile never inherits the primary key`,
      );
    }

    const filteredKeys = keysForEndpoint(apiUrl, rawKeys);
    if (requiresApiKey && filteredKeys.length === 0) {
      return null;
    }

    if (
      primary
      && normalizeEndpointForScope(apiUrl) === normalizeEndpointForScope(primary.apiUrl)
      && sameKeyIdentity(primary, profile.keyIndexes, filteredKeys)
    ) {
      warnFallbackProfileOnce(
        `self-endpoint:${profile.name}:${createHash('sha256').update(normalizeEndpointForScope(apiUrl)).digest('hex').slice(0, 12)}`,
        `CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE "${redactUserinfo(profile.name)}" resolves to the same endpoint and key binding as primary; refusing self-failover`,
      );
      return null;
    }

    return {
      apiKey: filteredKeys[0] ?? '',
      apiKeys: filteredKeys,
      model,
      apiUrl,
      preset,
      requiresApiKey,
      failoverSecondary: true,
      profileName: profile.name,
      ...(profile.keyIndexes ? { profileKeyIndexes: profile.keyIndexes } : {}),
      ...(profile.extraBody ? { extraBody: { ...profile.extraBody } } : {}),
    };
  }

  const presetName = settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PRESET?.trim() ?? '';
  const rawUrlSetting = settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL?.trim() ?? '';
  const modelSetting = settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL?.trim() ?? '';
  const keySetting = settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY?.trim() ?? '';
  const keysSetting = settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEYS?.trim() ?? '';

  if (!presetName && !rawUrlSetting && !modelSetting && !keySetting && !keysSetting) {
    return null;
  }

  const preset = resolveOpenAICompatPreset(presetName);
  const rawBaseUrl = rawUrlSetting || preset.baseUrl;
  if (!rawBaseUrl) return null;

  const apiUrl = resolveOpenRouterChatCompletionsUrl(rawBaseUrl);
  if (!apiUrl) return null;

  const model = modelSetting || preset.defaultModel;
  if (!model) return null;

  const requiresApiKey = !isLocalFallbackUrl(apiUrl);
  const rawKeys = parseKeyList(keySetting, keysSetting);
  const filteredKeys = keysForEndpoint(apiUrl, rawKeys);
  if (requiresApiKey && filteredKeys.length === 0) {
    return null;
  }

  return {
    apiKey: filteredKeys[0] ?? '',
    apiKeys: filteredKeys,
    model,
    apiUrl,
    preset,
    requiresApiKey,
    failoverSecondary: true,
  };
}

export function buildFailoverScopeFingerprint(settings: SettingsDefaults, primaryModel?: string): string {
  const models = parseOpenAICompatFallbackModels(settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS, primaryModel);
  const secondary = resolveOpenAICompatFallbackConfig(settings);
  if (models.length === 0 && !secondary) return '';
  const parts: string[] = [];
  if (models.length > 0) parts.push(`m:${models.join(',')}`);
  if (secondary) {
    const secKeyHash = createHash('sha256').update(secondary.apiUrl).digest('hex').slice(0, 8);
    parts.push(`s:${normalizeEndpointForScope(secondary.apiUrl)}|${secondary.model.toLowerCase()}|${secKeyHash}`);
  }
  return parts.join(';');
}

function writeBoundedCooldown(
  map: Map<string, TargetCooldownEntry>,
  key: string,
  durationMs: number,
  kind: string,
  nowMs: number,
  overflowLabel: string,
): void {
  if (durationMs <= 0) return;
  if (map.has(key)) {
    map.delete(key);
  }
  if (map.size >= MAX_TARGET_COOLDOWNS) {
    for (const [existingKey, entry] of [...map.entries()]) {
      if (entry.untilMs <= nowMs) map.delete(existingKey);
    }
  }
  if (map.size >= MAX_TARGET_COOLDOWNS) {
    let soonestKey: string | undefined;
    let soonestUntil = Infinity;
    for (const [existingKey, entry] of map) {
      if (entry.untilMs < soonestUntil) { soonestUntil = entry.untilMs; soonestKey = existingKey; }
    }
    if (soonestKey !== undefined) {
      map.delete(soonestKey);
      logger.warn('SDK', overflowLabel, { remainingMs: soonestUntil - nowMs });
    }
  }
  map.set(key, { untilMs: nowMs + durationMs, kind });
}

function readActiveCooldown(
  map: Map<string, TargetCooldownEntry>,
  key: string,
  nowMs: number,
): { remainingMs: number; kind: string } | null {
  const entry = map.get(key);
  if (!entry) return null;
  const remainingMs = entry.untilMs - nowMs;
  if (remainingMs <= 0) {
    map.delete(key);
    return null;
  }
  return { remainingMs, kind: entry.kind };
}

export function armFailoverTargetCooldown(
  apiUrl: string,
  model: string,
  keyPoolId: string,
  durationMs: number,
  kind: string,
  nowMs: number = Date.now(),
): void {
  writeBoundedCooldown(
    targetCooldowns,
    cooldownTargetKey(apiUrl, model, keyPoolId),
    durationMs,
    kind,
    nowMs,
    `OpenAI-compatible failover has ${MAX_TARGET_COOLDOWNS} active target cooldowns (MAX_TARGET_COOLDOWNS); dropped the one closest to expiry`,
  );
}

/**
 * Arm an endpoint+key-pool cooldown for refusals that apply across every model
 * sharing `(apiUrl, keyPoolId)` (auth, quota, pre-send connection refusal).
 */
export function armFailoverEndpointPoolCooldown(
  apiUrl: string,
  keyPoolId: string,
  durationMs: number,
  kind: string,
  nowMs: number = Date.now(),
): void {
  writeBoundedCooldown(
    endpointPoolCooldowns,
    endpointPoolKey(apiUrl, keyPoolId),
    durationMs,
    kind,
    nowMs,
    `OpenAI-compatible failover has ${MAX_TARGET_COOLDOWNS} active endpoint-pool cooldowns (MAX_TARGET_COOLDOWNS); dropped the one closest to expiry`,
  );
}

export function getFailoverTargetCooldown(
  apiUrl: string,
  model: string,
  keyPoolId: string,
  nowMs: number = Date.now(),
): { remainingMs: number; kind: string } | null {
  const pool = readActiveCooldown(endpointPoolCooldowns, endpointPoolKey(apiUrl, keyPoolId), nowMs);
  const target = readActiveCooldown(targetCooldowns, cooldownTargetKey(apiUrl, model, keyPoolId), nowMs);
  if (pool && target) return pool.remainingMs >= target.remainingMs ? pool : target;
  return pool ?? target;
}

export function getFailoverTargetRemainingMs(
  apiUrl: string,
  model: string,
  keyPoolId: string,
  nowMs: number = Date.now(),
): number {
  return getFailoverTargetCooldown(apiUrl, model, keyPoolId, nowMs)?.remainingMs ?? 0;
}

export function isFailoverTargetCoolingDown(
  apiUrl: string,
  model: string,
  keyPoolId: string,
  nowMs: number = Date.now(),
): boolean {
  return getFailoverTargetRemainingMs(apiUrl, model, keyPoolId, nowMs) > 0;
}

export function clearFailoverTargetCooldown(apiUrl: string, model: string, keyPoolId: string): void {
  targetCooldowns.delete(cooldownTargetKey(apiUrl, model, keyPoolId));
}

export function clearFailoverEndpointPoolCooldown(apiUrl: string, keyPoolId: string): void {
  endpointPoolCooldowns.delete(endpointPoolKey(apiUrl, keyPoolId));
}

export function resetFailoverTargetCooldownsForTesting(): void {
  targetCooldowns.clear();
  endpointPoolCooldowns.clear();
  warnedFallbackProfileKeys.clear();
}

export type FailoverHopDecision =
  | { hop: false }
  | { hop: true; scope: 'target' | 'endpoint_pool' | 'model_refused'; cooldownMs: number; kind: string };

export function classifyFailoverHop(error: unknown): FailoverHopDecision {
  if (!isClassified(error)) return { hop: false };
  if (
    error.code === DEADLINE_EXCEEDED_CODE
    || error.code === PAID_SEND_BUDGET_EXHAUSTED_CODE
    || error.kind === 'context_overflow'
  ) {
    return { hop: false };
  }
  const outcome = paidSendOutcomeOf(error);
  if (outcome !== 'refused_before_work' && outcome !== 'rejected') {
    return { hop: false };
  }
  if (error.kind === 'rate_limit') {
    const defaultMs = resolveQuotaCooldownMs('rate_limit');
    const cooldownMs = error.retryAfterMs && error.retryAfterMs > 0
      ? Math.min(error.retryAfterMs, defaultMs)
      : defaultMs;
    return { hop: true, scope: 'target', cooldownMs, kind: 'rate_limit' };
  }
  if (error.kind === 'auth_invalid') {
    return { hop: true, scope: 'endpoint_pool', cooldownMs: resolveQuotaCooldownMs(undefined), kind: 'auth_invalid' };
  }
  if (error.kind === 'quota_exhausted') {
    return { hop: true, scope: 'endpoint_pool', cooldownMs: resolveQuotaCooldownMs(undefined), kind: 'quota_exhausted' };
  }
  if (error.kind === 'transient' && outcome === 'refused_before_work') {
    return { hop: true, scope: 'endpoint_pool', cooldownMs: resolveQuotaCooldownMs('unavailable'), kind: 'transient' };
  }
  if (error.code === HOST_MODEL_NOT_SERVED_CODE || error.code === OWN_MODEL_NOT_SERVED_CODE) {
    return { hop: true, scope: 'model_refused', cooldownMs: 0, kind: 'model_refused' };
  }
  return { hop: false };
}

export function buildFailoverCandidates<T extends FailoverTargetConfig>(
  primary: T,
  settings: SettingsDefaults,
): T[] {
  if (primary.sessionEndpointProvider) {
    return [primary];
  }
  const candidates: T[] = [primary];
  const fallbackModels = parseOpenAICompatFallbackModels(
    settings.CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS,
    primary.model,
  );
  for (const model of fallbackModels) {
    candidates.push({ ...primary, model });
  }
  const secondary = resolveOpenAICompatFallbackConfig(settings, primary);
  if (secondary) {
    candidates.push(secondary as T);
  }
  return candidates;
}

export function isCandidateEligible<T extends FailoverTargetConfig>(
  candidate: T,
  keyPoolIdFor: (config: T) => string,
  isModelRefused: (apiUrl: string, model: string) => boolean,
  nowMs: number = Date.now(),
): boolean {
  if (!candidate.apiUrl || !candidate.model) return false;
  if (isModelRefused(candidate.apiUrl, candidate.model)) return false;
  if (isFailoverTargetCoolingDown(candidate.apiUrl, candidate.model, keyPoolIdFor(candidate), nowMs)) return false;
  return true;
}

export function selectFailoverTarget<T extends FailoverTargetConfig>(
  primary: T,
  settings: SettingsDefaults,
  keyPoolIdFor: (config: T) => string,
  isModelRefused: (apiUrl: string, model: string) => boolean,
  nowMs: number = Date.now(),
): T {
  const candidates = buildFailoverCandidates(primary, settings);
  for (const candidate of candidates) {
    if (isCandidateEligible(candidate, keyPoolIdFor, isModelRefused, nowMs)) {
      return candidate;
    }
  }
  return primary;
}

export interface WithFailoverPoolOptions<T extends FailoverTargetConfig> {
  primary: T;
  initial: T;
  settings: SettingsDefaults;
  signal?: AbortSignal;
  keyPoolIdFor: (config: T) => string;
  isModelRefused: (apiUrl: string, model: string) => boolean;
  onModelRefused?: (candidate: T, error: unknown) => void;
}

export interface FailoverAttemptContext {
  hasOtherHealthyTarget: boolean;
  isHopped: boolean;
}

export interface FailoverPoolResult<T extends FailoverTargetConfig, R> {
  result: R;
  candidate: T;
  hopped: boolean;
}

export async function withFailoverPool<T extends FailoverTargetConfig, R>(
  opts: WithFailoverPoolOptions<T>,
  run: (candidate: T, ctx: FailoverAttemptContext) => Promise<R>,
): Promise<FailoverPoolResult<T, R>> {
  const { primary, initial, settings, signal, keyPoolIdFor, isModelRefused, onModelRefused } = opts;
  const primaryPoolId = keyPoolIdFor(primary);
  const primaryKey = cooldownTargetKey(primary.apiUrl, primary.model, primaryPoolId);
  const initialPoolId = keyPoolIdFor(initial);
  const initialKey = cooldownTargetKey(initial.apiUrl, initial.model, initialPoolId);

  const primaryPreCooled = primaryKey !== initialKey
    ? getFailoverTargetCooldown(primary.apiUrl, primary.model, primaryPoolId)
    : null;

  // Build ordered deduplicated candidate queue starting with `initial`.
  // Only append configured fallback candidates (never hop from an unconfigured
  // host/session config to an unrelated settings default).
  const ordered: T[] = [];
  const seen = new Set<string>();
  const enqueue = (c: T) => {
    const k = cooldownTargetKey(c.apiUrl, c.model, keyPoolIdFor(c));
    if (seen.has(k)) return;
    seen.add(k);
    ordered.push(c);
  };
  enqueue(initial);
  const configuredFallbacks = buildFailoverCandidates(primary, settings).slice(1);
  for (const c of configuredFallbacks) {
    enqueue(c);
  }

  const skippedEndpointPools = new Set<string>();
  let hops = 0;
  let primaryError: unknown = null;
  let lastError: unknown = null;

  for (let i = 0; i < ordered.length; i++) {
    if (signal?.aborted) break;
    const candidate = ordered[i];
    const candPoolId = keyPoolIdFor(candidate);
    const candEndpointPool = endpointPoolKey(candidate.apiUrl, candPoolId);
    const candKey = cooldownTargetKey(candidate.apiUrl, candidate.model, candPoolId);

    if (skippedEndpointPools.has(candEndpointPool)) continue;

    if (i > 0) {
      if (hops >= MAX_FAILOVER_HOPS) break;
      if (!isCandidateEligible(candidate, keyPoolIdFor, isModelRefused)) continue;
    }

    const hasOtherHealthyTarget = ordered.slice(i + 1).some((next) => {
      const nextPoolId = keyPoolIdFor(next);
      return !skippedEndpointPools.has(endpointPoolKey(next.apiUrl, nextPoolId))
        && isCandidateEligible(next, keyPoolIdFor, isModelRefused);
    });

    try {
      const result = await run(candidate, { hasOtherHealthyTarget, isHopped: candKey !== initialKey });
      clearFailoverTargetCooldown(candidate.apiUrl, candidate.model, candPoolId);
      clearFailoverEndpointPoolCooldown(candidate.apiUrl, candPoolId);
      return { result, candidate, hopped: candKey !== initialKey };
    } catch (error) {
      lastError = error;
      if (candKey === primaryKey && primaryError === null) {
        primaryError = error;
      }
      if (signal?.aborted) throw error;

      const decision = classifyFailoverHop(error);
      if (!decision.hop) {
        throw error;
      }

      if (decision.scope === 'model_refused') {
        onModelRefused?.(candidate, error);
      } else if (decision.scope === 'endpoint_pool') {
        skippedEndpointPools.add(candEndpointPool);
        armFailoverEndpointPoolCooldown(candidate.apiUrl, candPoolId, decision.cooldownMs, decision.kind);
      } else {
        armFailoverTargetCooldown(candidate.apiUrl, candidate.model, candPoolId, decision.cooldownMs, decision.kind);
      }

      hops = Math.min(hops + 1, MAX_FAILOVER_HOPS);
    }
  }

  // Primary-breaker protection: never let a secondary profile's auth_invalid or
  // quota_exhausted arm a 30-min breaker on a healthy or throttled primary.
  if (primaryError !== null) {
    throw primaryError;
  }
  if (
    primaryPreCooled !== null
    && primaryPreCooled.kind === 'rate_limit'
    && isClassified(lastError)
    && (lastError.kind === 'auth_invalid' || lastError.kind === 'quota_exhausted')
  ) {
    throw new ClassifiedProviderError(
      'Primary model is in local failover cooldown and fallback targets failed',
      { kind: 'rate_limit', retryAfterMs: primaryPreCooled.remainingMs, cause: lastError },
    );
  }
  throw lastError;
}
