import { afterEach, describe, expect, it } from 'bun:test';
import type { Request, Response } from 'express';
import { CorpusRoutes } from '../../src/services/worker/http/routes/CorpusRoutes.js';
import { scrubProperties } from '../../src/services/telemetry/scrub.js';
import { captureEvent, __resetTelemetryForTests } from '../../src/services/telemetry/telemetry.js';
import {
  cliCommandFeature,
  corpusUsageProperties,
  mcpToolFeature,
  messagesSelectionCounts,
  messagesWindowProperties,
  TOP_OF_MIND_WAIT_BAND_KEYS,
  topOfMindAskProperties,
  topOfMindLayer3Properties,
  workerFeature,
} from '../../src/services/telemetry/usage.js';
import { postHogCaptureCalls } from '../preload';

const savedTelemetry = process.env.CLAUDE_MEM_TELEMETRY;
const savedDoNotTrack = process.env.DO_NOT_TRACK;

afterEach(() => {
  if (savedTelemetry === undefined) delete process.env.CLAUDE_MEM_TELEMETRY;
  else process.env.CLAUDE_MEM_TELEMETRY = savedTelemetry;
  if (savedDoNotTrack === undefined) delete process.env.DO_NOT_TRACK;
  else process.env.DO_NOT_TRACK = savedDoNotTrack;
  __resetTelemetryForTests();
});

describe('usage-shape properties', () => {
  it('describes a corpus query without the question, name, or filter text', () => {
    const properties = corpusUsageProperties({
      action: 'query',
      status: 200,
      durationMs: 1500.4,
      transport: 'sse',
      questionChars: 420,
      observationCount: 80,
      tokenEstimate: 12000,
      wasPrimed: true,
      observationsSent: 20,
      observationsMatching: 35,
      observationsTruncated: 2,
      filter: {
        project: 'secret-repo',
        types: ['decision', 'bugfix'],
        concepts: ['auth'],
        files: ['src/secret.ts'],
        query: 'how does login work',
        date_start: '2026-01-01',
        date_end: '2026-01-11',
        limit: 100,
      },
      typeBreakdown: { decision: 4, bugfix: 1, 'custom-mode': 3 },
    });
    const scrubbed = scrubProperties(properties);
    const encoded = JSON.stringify(scrubbed);
    expect(scrubbed.corpus_action).toBe('query');
    expect(scrubbed.outcome).toBe('ok');
    expect(scrubbed.duration_ms).toBe(1500);
    expect(scrubbed.question_length).toBe('long');
    expect(scrubbed.has_project).toBe(true);
    expect(scrubbed.has_query).toBe(true);
    expect(scrubbed.has_files).toBe(true);
    expect(scrubbed.type_count).toBe(2);
    expect(scrubbed.file_count).toBe(1);
    expect(scrubbed.requested_limit).toBe(100);
    expect(scrubbed.timeline_depth_days).toBe(10);
    expect(scrubbed.observation_count).toBe(80);
    expect(scrubbed.obs_type_decision).toBe(4);
    expect(scrubbed.obs_type_other).toBe(3);
    expect(encoded).not.toContain('secret');
    expect(encoded).not.toContain('login');
    expect(encoded).not.toContain('custom-mode');
    expect(encoded).not.toContain('how does login work');
  });

  it('describes a top-of-mind question as its outcome, its wait and the lines shown', () => {
    const properties = scrubProperties(topOfMindAskProperties('answered', 2450.6, 2));
    expect(properties).toEqual({
      outcome: 'answered', duration_ms: 2451, shown_count: 2,
      wait_under_1s: 0, wait_1_to_2s: 0, wait_2_to_3s: 1, wait_3_to_5s: 0, wait_5_to_10s: 0, wait_10s_plus: 0,
      ask_path: 'none', provider: 'none', error_reason: 'none', input_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
      cache_cold: 0, ttft_ms: 0, note_chars: 0,
    });
    // Every key survives the whitelist, and exactly one wait band is set.
    expect(Object.keys(properties).sort()).toEqual(Object.keys(topOfMindAskProperties('no_match', 0)).sort());
    const band = (ms: number) => TOP_OF_MIND_WAIT_BAND_KEYS.filter(key => topOfMindAskProperties('timed_out', ms)[key] === 1);
    expect(band(0)).toEqual(['wait_under_1s']);
    expect(band(999)).toEqual(['wait_under_1s']);
    expect(band(1000)).toEqual(['wait_1_to_2s']);
    expect(band(4100)).toEqual(['wait_3_to_5s']);
    expect(band(9999)).toEqual(['wait_5_to_10s']);
    expect(band(60_000)).toEqual(['wait_10s_plus']);
    expect(topOfMindAskProperties('error', -5, 9)).toMatchObject({ duration_ms: 0, shown_count: 3 });
    expect(topOfMindAskProperties('error', Number.NaN, Number.NaN)).toMatchObject({ duration_ms: 0, shown_count: 0 });
  });

  it('says how a top-of-mind question was asked and what it cost, in closed values and counts only', () => {
    const fork = scrubProperties(topOfMindAskProperties('answered', 1200, 1, {
      path: 'fork', provider: 'claude_plan', usage: { inputTokens: 9000, cacheReadTokens: 8800, cacheWriteTokens: 0, ttftMs: 640 }, noteChars: 450,
    }));
    expect(fork).toMatchObject({ ask_path: 'fork', provider: 'claude_plan', error_reason: 'none', input_tokens: 9000, cache_read_tokens: 8800, cache_cold: 0, ttft_ms: 640, note_chars: 450 });
    const cold = topOfMindAskProperties('answered', 1200, 1, { path: 'fork', provider: 'claude_api_key', usage: { inputTokens: 9000, cacheReadTokens: 0, cacheWriteTokens: 9000 } });
    expect(cold).toMatchObject({ cache_cold: 1, cache_write_tokens: 9000 });
    expect(topOfMindAskProperties('missed', 900, 0, { path: 'api', provider: 'openrouter' })).toMatchObject({ outcome: 'missed', ask_path: 'api' });
    // Anything outside the closed sets never leaves as itself.
    expect(topOfMindAskProperties('error', 10, 0, { path: 'secret-path', provider: 'my-model-name', reason: 'the prompt text' }))
      .toMatchObject({ ask_path: 'none', provider: 'other', error_reason: 'none' });
  });

  it('says how a layer 3 decision ended and what it cost, in closed values and counts only', () => {
    const learned = scrubProperties(topOfMindLayer3Properties({
      outcome: 'learned', runner: 'configured', durationMs: 4200.4, calls: 1, evidenceEvents: 9, evidenceChars: 8_100,
      usage: { inputTokens: 3_100, outputTokens: 180 },
    }));
    expect(learned).toEqual({
      outcome: 'learned', layer3_runner: 'configured', duration_ms: 4200, layer3_calls: 1, evidence_events: 9, evidence_chars: 8_100,
      tokens_input: 3_100, tokens_output: 180,
    });
    // No tokens or cost unless reported; never an estimate.
    expect(topOfMindLayer3Properties({ outcome: 'skipped_no_turn' })).toEqual({
      outcome: 'skipped_no_turn', layer3_runner: 'none', duration_ms: 0, layer3_calls: 0, evidence_events: 0, evidence_chars: 0,
    });
    expect(topOfMindLayer3Properties({ outcome: 'nothing_found', runner: 'configured', calls: 1, costUsd: 0.0012 })).toMatchObject({ cost_usd: 0.0012 });
    // A job, a model name or a value outside the closed sets never leaves as itself.
    const odd = topOfMindLayer3Properties({ outcome: 'rotate the signing key' as never, runner: 'llama3.2:latest' } as never);
    expect(odd).toMatchObject({ outcome: 'failed', layer3_runner: 'none' });
    expect(JSON.stringify(odd)).not.toContain('signing');
    expect(Object.keys(scrubProperties(topOfMindLayer3Properties({ outcome: 'learned', runner: 'configured', calls: 1, usage: { inputTokens: 1, outputTokens: 1 }, costUsd: 0.1 }))).sort())
      .toEqual(['cost_usd', 'duration_ms', 'evidence_chars', 'evidence_events', 'layer3_calls', 'layer3_runner', 'outcome', 'tokens_input', 'tokens_output']);
  });

  it('classifies corpus failures without keeping the error text', () => {
    expect(corpusUsageProperties({ action: 'rebuild', status: 409, durationMs: 5, shrinkRefused: true, previousObservationCount: 10, observationCount: 2 }).error_category).toBe('shrink');
    expect(corpusUsageProperties({ action: 'prime', status: 409, durationMs: 5 }).error_category).toBe('busy');
    expect(corpusUsageProperties({ action: 'query', status: 409, durationMs: 5, failureCode: 'CORPUS_NOT_PRIMED' }).error_category).toBe('not_primed');
    expect(corpusUsageProperties({ action: 'prime', status: 424, durationMs: 5 }).error_category).toBe('setup');
    expect(corpusUsageProperties({ action: 'query', status: 504, durationMs: 5 }).outcome).toBe('aborted');
    expect(corpusUsageProperties({ action: 'build', status: 0, disconnected: true, durationMs: 5 }).error_category).toBe('disconnect');
    const scrubbed = scrubProperties({ ...corpusUsageProperties({ action: 'get', status: 404, durationMs: 1 }), name: 'private-corpus', question: 'secret question' });
    expect(scrubbed.name).toBeUndefined();
    expect(scrubbed.question).toBeUndefined();
    expect(scrubbed.error_category).toBe('not_found');
  });

  it('keeps CLI, MCP, worker, and Messages ids inside the closed sets', () => {
    expect(cliCommandFeature('doctor')).toBe('doctor');
    expect(cliCommandFeature('t3')).toBe('t3code');
    expect(cliCommandFeature('gbrain')).toBe('gbrain');
    expect(cliCommandFeature('upgrade')).toBeNull();
    expect(cliCommandFeature('hook')).toBeNull();
    expect(cliCommandFeature('start')).toBeNull();
    expect(cliCommandFeature('install')).toBeNull();
    expect(cliCommandFeature('not-a-command')).toBeNull();
    expect(mcpToolFeature('query_corpus')).toBe('query_corpus');
    expect(mcpToolFeature('user-typed-tool')).toBe('other');
    expect(workerFeature('POST', '/api/memory/save')).toBe('memory_save');
    expect(workerFeature('GET', '/api/timeline')).toBe('timeline');
    expect(workerFeature('POST', '/api/work-view/rules')).toBe('work_rules');
    expect(workerFeature('DELETE', '/api/observation/12')).toBe('memory_delete');
    expect(workerFeature('POST', '/api/sessions/observations')).toBeNull();
    expect(workerFeature('GET', '/api/search')).toBeNull();
    expect(workerFeature('POST', '/api/corpus')).toBeNull();
    expect(workerFeature('POST', '/api/work-view/usage')).toBeNull();
    expect(workerFeature('GET', '/api/observations')).toBeNull();
    const window = messagesWindowProperties({ outcome: 'sent', messageCount: 4, isGroup: true }, 'mac');
    expect(window).toEqual({ source: 'mac', outcome: 'ok', message_count: 4, is_group: true });
    expect(messagesWindowProperties({ outcome: 'skipped', messageCount: 1, isGroup: false }, 'photon').error_category).toBe('skipped');
    expect(messagesWindowProperties({ outcome: 'dropped', messageCount: 2, isGroup: true }, 'mac').error_category).toBe('dropped');
    expect(messagesSelectionCounts(['iMessage;+;group', 'iMessage;-;direct'], guid => guid.includes('group'))).toEqual({
      chat_count: 2, group_count: 1, direct_count: 1, focused_count: 1,
    });
  });
});

describe('corpus list telemetry', () => {
  function listHandler(): (req: Request, res: Response) => void {
    const routes = new CorpusRoutes(
      {
        list: () => [
          { name: 'secret-corpus', description: 'private notes', session_id: 'session-secret', stats: { observation_count: 4, token_estimate: 9, date_range: { earliest: '', latest: '' }, type_breakdown: {} } },
          { name: 'other', description: '', session_id: null, stats: { observation_count: 1, token_estimate: 1, date_range: { earliest: '', latest: '' }, type_breakdown: {} } },
        ],
        read: () => null,
        delete: () => false,
      } as never,
      { build: async () => { throw new Error('unused'); } } as never,
      { prime: async () => '', query: async () => ({ answer: '', session_id: '' }), reprime: async () => '' } as never,
    );
    let handler: (req: Request, res: Response) => void = () => {};
    const app = {
      post: () => {},
      delete: () => {},
      get: (path: string, bound: (req: Request, res: Response) => void) => {
        if (path === '/api/corpus') handler = bound;
      },
    };
    routes.setupRoutes(app as never);
    return handler;
  }

  it('counts corpora and drops their names', () => {
    __resetTelemetryForTests();
    process.env.CLAUDE_MEM_TELEMETRY = '1';
    delete process.env.DO_NOT_TRACK;
    postHogCaptureCalls.length = 0;
    const json = () => {};
    listHandler()({} as Request, { json } as unknown as Response);
    const call = postHogCaptureCalls.find(entry => entry.event === 'corpus_used');
    expect(call).toBeTruthy();
    const properties = call!.properties as Record<string, unknown>;
    expect(properties.corpus_action).toBe('list');
    expect(properties.result_count).toBe(2);
    expect(properties.primed_count).toBe(1);
    expect(properties.outcome).toBe('ok');
    const encoded = JSON.stringify(call);
    expect(encoded).not.toContain('secret-corpus');
    expect(encoded).not.toContain('private notes');
    expect(encoded).not.toContain('session-secret');
  });

  it('emits nothing when DO_NOT_TRACK is set', () => {
    __resetTelemetryForTests();
    process.env.DO_NOT_TRACK = '1';
    postHogCaptureCalls.length = 0;
    listHandler()({} as Request, { json: () => {} } as unknown as Response);
    expect(postHogCaptureCalls.filter(entry => entry.event === 'corpus_used')).toHaveLength(0);
    // The consent gate is what captureEvent itself checks.
    captureEvent('corpus_used', { corpus_action: 'list' });
    expect(postHogCaptureCalls.filter(entry => entry.event === 'corpus_used')).toHaveLength(0);
  });
});
