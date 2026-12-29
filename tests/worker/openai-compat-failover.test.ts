// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import {
  ClassifiedProviderError, DEADLINE_EXCEEDED_CODE, HOST_MODEL_NOT_SERVED_CODE,
  OWN_MODEL_NOT_SERVED_CODE, PAID_SEND_BUDGET_EXHAUSTED_CODE,
} from '../../src/services/worker/provider-errors.js';
import {
  armFailoverEndpointPoolCooldown, armFailoverTargetCooldown, classifyFailoverHop,
  clearFailoverEndpointPoolCooldown, isFailoverTargetCoolingDown,
  parseOpenAICompatFallbackModels, resetFailoverTargetCooldownsForTesting,
  resolveOpenAICompatFallbackConfig, selectFailoverTarget, withFailoverPool,
  type FailoverTargetConfig,
} from '../../src/services/worker/openai-compat-failover.js';
import { OPENAI_COMPAT_PRESETS } from '../../src/shared/openai-compat-presets.js';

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

  it('needs a fallback key for a public name that only starts like a private address', () => {
    const base = SettingsDefaultsManager.getAllDefaults();
    const flatFallback = (baseUrl: string) => resolveOpenAICompatFallbackConfig({
      ...base,
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: baseUrl,
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'iceman',
    });
    const profileFallback = (baseUrl: string) => resolveOpenAICompatFallbackConfig({
      ...base,
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({ spare: { baseUrl, model: 'iceman' } }),
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'spare',
    });
    for (const resolveFallback of [flatFallback, profileFallback]) {
      for (const host of ['10.example.com', '192.168.example.com', '172.16.example.com', '10.0.0.5.example.com']) {
        expect(resolveFallback(`https://${host}/v1`)).toBeNull();
      }
      for (const host of ['10.0.0.5', '192.168.1.10', '172.31.255.1', 'gpu-box.local', 'ollama', 'host.docker.internal', '100.101.102.103']) {
        expect(resolveFallback(`http://${host}:8000/v1`)).toMatchObject({ requiresApiKey: false, model: 'iceman' });
      }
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

  it('persists endpoint_pool cooldowns across requests so subsequent selectFailoverTarget skips sibling fallback models on the same pool while preserving target-only rate_limit and pool isolation', async () => {
    const base = SettingsDefaultsManager.getAllDefaults();
    const settings = {
      ...base,
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'iceman,deepseek',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_BASE_URL: 'https://secondary.example/v1',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODEL: 'go-model',
      CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_API_KEY: 'sk-secondary',
    };
    const preset = OPENAI_COMPAT_PRESETS.find((p) => p.id === 'custom')!;
    const primary: FailoverTargetConfig = {
      apiKey: 'sk-primary',
      apiKeys: ['sk-primary'],
      model: 'beam',
      apiUrl: 'https://primary.example/v1/chat/completions',
      preset,
      requiresApiKey: true,
    };
    const poolFor = (c: FailoverTargetConfig) => (c.failoverSecondary ? 'secondary-pool' : 'primary-pool');

    for (const err of [
      new ClassifiedProviderError('401', { kind: 'auth_invalid' }),
      new ClassifiedProviderError('quota', { kind: 'quota_exhausted' }),
      new ClassifiedProviderError('refused', { kind: 'transient', paidSendOutcome: 'refused_before_work' }),
    ]) {
      resetFailoverTargetCooldownsForTesting();
      const first = await withFailoverPool(
        { primary, initial: primary, settings, keyPoolIdFor: poolFor, isModelRefused: () => false },
        async (candidate) => {
          if (!candidate.failoverSecondary) throw err;
          return 'ok';
        },
      );
      expect(first.candidate.model).toBe('go-model');

      // Subsequent selection must skip every fallback model sharing (primary.apiUrl, primary-pool).
      const next = selectFailoverTarget(primary, settings, poolFor, () => false);
      expect(next.model).toBe('go-model');
      expect(next.apiUrl).toBe('https://secondary.example/v1/chat/completions');
      expect(isFailoverTargetCoolingDown(primary.apiUrl, 'iceman', 'primary-pool')).toBe(true);
      expect(isFailoverTargetCoolingDown(primary.apiUrl, 'deepseek', 'primary-pool')).toBe(true);
      // A distinct keyPoolId on the same endpoint stays isolated.
      expect(isFailoverTargetCoolingDown(primary.apiUrl, 'iceman', 'other-pool')).toBe(false);
    }

    // Control: model-specific rate_limit only cools down that target model, leaving sibling fallback models eligible.
    resetFailoverTargetCooldownsForTesting();
    await withFailoverPool(
      { primary, initial: primary, settings, keyPoolIdFor: poolFor, isModelRefused: () => false },
      async (candidate) => {
        if (candidate.model === 'beam') throw new ClassifiedProviderError('429', { kind: 'rate_limit' });
        return 'ok';
      },
    );
    expect(isFailoverTargetCoolingDown(primary.apiUrl, 'beam', 'primary-pool')).toBe(true);
    expect(isFailoverTargetCoolingDown(primary.apiUrl, 'iceman', 'primary-pool')).toBe(false);
    expect(selectFailoverTarget(primary, settings, poolFor, () => false).model).toBe('iceman');

    // Recovery: succeeding on a target clears any endpoint-pool cooldown for its pool; explicit clear and FIFO cap also work.
    // Arm with the real clock so the hold is still live when withFailoverPool reads it:
    // the final assertion then proves the success-time clear, not an expiry.
    resetFailoverTargetCooldownsForTesting();
    armFailoverEndpointPoolCooldown(primary.apiUrl, 'primary-pool', 60_000, 'auth_invalid');
    expect(isFailoverTargetCoolingDown(primary.apiUrl, 'iceman', 'primary-pool')).toBe(true);
    const servedModels: string[] = [];
    await withFailoverPool(
      { primary, initial: primary, settings, keyPoolIdFor: poolFor, isModelRefused: () => false },
      async (candidate) => { servedModels.push(candidate.model); return 'recovered'; },
    );
    expect(servedModels).toEqual(['beam']);
    expect(isFailoverTargetCoolingDown(primary.apiUrl, 'iceman', 'primary-pool')).toBe(false);

    armFailoverEndpointPoolCooldown(primary.apiUrl, 'primary-pool', 60_000, 'quota_exhausted', 1_000);
    clearFailoverEndpointPoolCooldown(primary.apiUrl, 'primary-pool');
    expect(isFailoverTargetCoolingDown(primary.apiUrl, 'beam', 'primary-pool', 2_000)).toBe(false);

    for (let i = 0; i < 70; i++) {
      armFailoverEndpointPoolCooldown(`https://ep${i}.example/v1`, 'p', 60_000, 'auth_invalid', 1_000 + i);
    }
    expect(isFailoverTargetCoolingDown('https://ep0.example/v1', 'm', 'p', 2_000)).toBe(false);
    expect(isFailoverTargetCoolingDown('https://ep69.example/v1', 'm', 'p', 2_000)).toBe(true);
  });

  it('allows 3 full failover hops, stops before hop 4, does not count skipped targets, and clears hasOtherHealthyTarget on hop 3', async () => {
    const base = SettingsDefaultsManager.getAllDefaults();
    const primary: FailoverTargetConfig = {
      apiKey: 'sk-primary', apiKeys: ['sk-primary'], model: 'm0', apiUrl: 'https://primary.example/v1/chat/completions',
      preset: OPENAI_COMPAT_PRESETS.find((p) => p.id === 'custom')!, requiresApiKey: true,
    };
    const opts = {
      primary, initial: primary, keyPoolIdFor: () => 'primary-pool', isModelRefused: () => false,
      settings: { ...base, CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'm1,m2,m3,m4' },
    };
    const seen: Array<{ model: string; hasOtherHealthyTarget: boolean; isHopped: boolean }> = [];
    const ok = await withFailoverPool(opts, async (c, ctx) => {
      seen.push({ model: c.model, ...ctx });
      if (c.model !== 'm3') throw new ClassifiedProviderError(`${c.model}-429`, { kind: 'rate_limit' });
      return 'ok-m3';
    });
    expect(ok).toMatchObject({ result: 'ok-m3', hopped: true, candidate: { model: 'm3' } });
    expect(seen).toEqual([
      { model: 'm0', hasOtherHealthyTarget: true, isHopped: false }, { model: 'm1', hasOtherHealthyTarget: true, isHopped: true },
      { model: 'm2', hasOtherHealthyTarget: true, isHopped: true }, { model: 'm3', hasOtherHealthyTarget: false, isHopped: true },
    ]);

    resetFailoverTargetCooldownsForTesting();
    const called: string[] = [];
    await expect(withFailoverPool(opts, async (c) => {
      called.push(c.model);
      throw new ClassifiedProviderError(`${c.model}-429`, { kind: 'rate_limit' });
    })).rejects.toThrow('m0-429');
    expect(called).toEqual(['m0', 'm1', 'm2', 'm3']);

    // Skipped endpoint-pool (m1, m2) and pre-cooled (s0) candidates must not consume hops.
    resetFailoverTargetCooldownsForTesting();
    const skipSettings = {
      ...base, CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_MODELS: 'm1,m2', CLAUDE_MEM_OPENAI_COMPAT_FALLBACK_PROFILE: 'secondary',
      CLAUDE_MEM_OPENAI_COMPAT_PROFILES: JSON.stringify({
        secondary: { baseUrl: 'http://127.0.0.1:9999/v1', model: 's0', fallbackModels: ['s1', 's2', 's3', 's4'] },
      }),
    };
    armFailoverTargetCooldown('http://127.0.0.1:9999/v1/chat/completions', 's0', 'secondary-pool', 60_000, 'rate_limit');
    const skipSeen: Array<{ model: string; hasOtherHealthyTarget: boolean }> = [];
    await withFailoverPool(
      {
        primary, initial: primary, settings: skipSettings, isModelRefused: () => false,
        keyPoolIdFor: (c) => (c.failoverSecondary ? 'secondary-pool' : 'primary-pool'),
      },
      async (c, ctx) => {
        skipSeen.push({ model: c.model, hasOtherHealthyTarget: ctx.hasOtherHealthyTarget });
        if (c.model === 'm0') throw new ClassifiedProviderError('401', { kind: 'auth_invalid' });
        if (c.model !== 's3') throw new ClassifiedProviderError('429', { kind: 'rate_limit' });
        return 'ok-s3';
      },
    );
    expect(skipSeen).toEqual([
      { model: 'm0', hasOtherHealthyTarget: true }, { model: 's1', hasOtherHealthyTarget: true },
      { model: 's2', hasOtherHealthyTarget: true }, { model: 's3', hasOtherHealthyTarget: false },
    ]);
  });
});
