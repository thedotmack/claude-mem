// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import {
  ClassifiedProviderError, DEADLINE_EXCEEDED_CODE, HOST_MODEL_NOT_SERVED_CODE,
  OWN_MODEL_NOT_SERVED_CODE, PAID_SEND_BUDGET_EXHAUSTED_CODE,
} from '../../src/services/worker/provider-errors.js';
import {
  armFailoverTargetCooldown, classifyFailoverHop, isFailoverTargetCoolingDown,
  parseOpenAICompatFallbackModels, resetFailoverTargetCooldownsForTesting,
  resolveOpenAICompatFallbackConfig,
} from '../../src/services/worker/openai-compat-failover.js';

afterEach(() => resetFailoverTargetCooldownsForTesting());

describe('openai-compat-failover', () => {
  it('parses fallback models: trims, dedupes, drops primary, caps at 8', () => {
    expect(parseOpenAICompatFallbackModels(' beam, iceman , deepseek, iceman, m3, m4, m5, m6, m7, m8, m9 ', 'beam'))
      .toEqual(['iceman', 'deepseek', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
  });

  it('resolves isolated secondary profile without inheriting primary or env keys and withholds cm_pro_', () => {
    const prevEnv = process.env.OPENAI_COMPAT_API_KEY;
    try {
      process.env.OPENAI_COMPAT_API_KEY = 'sk-env-primary';
      const base = SettingsDefaultsManager.getAllDefaults();
      expect(resolveOpenAICompatFallbackConfig({
        ...base, CLAUDE_MEM_OPENAI_COMPAT_API_KEY: 'sk-primary',
        CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://go.example/v1', CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'iceman',
      })).toBeNull();
      expect(resolveOpenAICompatFallbackConfig({
        ...base, CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://go.example/v1',
        CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'iceman', CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'cm_pro_leak',
      })).toBeNull();
    } finally {
      if (prevEnv === undefined) delete process.env.OPENAI_COMPAT_API_KEY;
      else process.env.OPENAI_COMPAT_API_KEY = prevEnv;
    }
  });

  it('isolates cooldownTargetKey by keyPoolId and caps targetCooldowns at 64 entries (FIFO)', () => {
    armFailoverTargetCooldown('https://ep.example/v1/chat/completions', 'beam', 'primary-pool', 60_000, 'rate_limit', 1_000);
    expect(isFailoverTargetCoolingDown('https://ep.example/v1/chat/completions', 'beam', 'primary-pool', 2_000)).toBe(true);
    expect(isFailoverTargetCoolingDown('https://ep.example/v1/chat/completions', 'beam', 'fallback-pool', 2_000)).toBe(false);
    for (let i = 0; i < 70; i++) armFailoverTargetCooldown(`https://ep${i}.example/v1`, 'm', 'p', 60_000, 'rate_limit', 1_000 + i);
    expect(isFailoverTargetCoolingDown('https://ep0.example/v1', 'm', 'p', 2_000)).toBe(false);
    expect(isFailoverTargetCoolingDown('https://ep69.example/v1', 'm', 'p', 2_000)).toBe(true);
  });

  it('classifyFailoverHop allows only unpaid pre-work refusals and rejects 400, 503, deadline, output_failure, context_overflow, and budget errors', () => {
    expect(classifyFailoverHop(new ClassifiedProviderError('429', { kind: 'rate_limit' }))).toMatchObject({ hop: true, scope: 'target' });
    expect(classifyFailoverHop(new ClassifiedProviderError('401', { kind: 'auth_invalid' }))).toMatchObject({ hop: true, scope: 'endpoint_pool' });
    expect(classifyFailoverHop(new ClassifiedProviderError('quota', { kind: 'quota_exhausted' }))).toMatchObject({ hop: true, scope: 'endpoint_pool' });
    expect(classifyFailoverHop(new ClassifiedProviderError('connrefused', { kind: 'transient', paidSendOutcome: 'refused_before_work' }))).toMatchObject({ hop: true, scope: 'endpoint_pool' });
    expect(classifyFailoverHop(new ClassifiedProviderError('host-404', { kind: 'unrecoverable', code: HOST_MODEL_NOT_SERVED_CODE }))).toMatchObject({ hop: true, scope: 'model_refused' });
    expect(classifyFailoverHop(new ClassifiedProviderError('own-404', { kind: 'unrecoverable', code: OWN_MODEL_NOT_SERVED_CODE }))).toMatchObject({ hop: true, scope: 'model_refused' });
    expect(classifyFailoverHop(new ClassifiedProviderError('400', { kind: 'unrecoverable' }))).toEqual({ hop: false });
    expect(classifyFailoverHop(new ClassifiedProviderError('503', { kind: 'transient' }))).toEqual({ hop: false });
    expect(classifyFailoverHop(new ClassifiedProviderError('deadline', { kind: 'transient', code: DEADLINE_EXCEEDED_CODE, paidSendOutcome: 'ambiguous' }))).toEqual({ hop: false });
    expect(classifyFailoverHop(new ClassifiedProviderError('mid-stream', { kind: 'unrecoverable', paidSendOutcome: 'output_failure' }))).toEqual({ hop: false });
    expect(classifyFailoverHop(new ClassifiedProviderError('overflow', { kind: 'context_overflow' }))).toEqual({ hop: false });
    expect(classifyFailoverHop(new ClassifiedProviderError('budget', { kind: 'transient', code: PAID_SEND_BUDGET_EXHAUSTED_CODE }))).toEqual({ hop: false });
  });
});
