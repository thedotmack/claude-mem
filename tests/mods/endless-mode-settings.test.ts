import { describe, expect, it } from 'bun:test';
import { isEndlessModeEnabled, localWorker, WORKER_TOKEN_HEADER } from '../../src/mods/endless-mode/settings.js';
import { LOCAL_API_TOKEN_HEADER } from '../../src/shared/local-api-token.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

describe('Endless Mode settings', () => {
  it('ships off and turns on only for an explicit true', () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_ENDLESS_MODE_ENABLED).toBe('false');
    expect(isEndlessModeEnabled({ env: {}, document: null })).toBe(false);
    expect(isEndlessModeEnabled({ env: {}, document: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: '1' } })).toBe(false);
    expect(isEndlessModeEnabled({ env: {}, document: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: true } })).toBe(true);
    expect(isEndlessModeEnabled({ env: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'false' }, document: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'true' } })).toBe(false);
  });

  it('leaves a Claude Code connected to the Wire Gateway to the gateway', () => {
    const on = (ANTHROPIC_BASE_URL: string) => isEndlessModeEnabled({ env: { CLAUDE_MEM_ENDLESS_MODE_ENABLED: 'true', ANTHROPIC_BASE_URL }, document: null });
    expect(on('http://127.0.0.1:37601/r/claude-code')).toBe(false);
    expect(on('https://team.example/k/key/r/claude-code')).toBe(false);
    expect(on('https://openrouter.ai/api')).toBe(true);
  });

  it('finds the worker by its setting, else by the port the running worker recorded', () => {
    const pidFile = JSON.stringify({ pid: 1, port: 37701, startedAt: '' });
    expect(localWorker({ env: {}, document: null, workerPidFile: pidFile })).toEqual({ port: 37701, headers: {} });
    expect(localWorker({ env: {}, document: { CLAUDE_MEM_WORKER_PORT: '40000' }, workerPidFile: pidFile })?.port).toBe(40000);
    expect(localWorker({ env: {}, document: null, workerPidFile: null })).toBeNull();
    expect(localWorker({ env: {}, document: null, workerPidFile: 'not json' })).toBeNull();
    expect(localWorker({ env: { CLAUDE_MEM_WORKER_PORT: '37700abc' }, document: null, workerPidFile: pidFile })).toBeNull();
  });

  it('never asks a worker on another computer, and sends the token from settings.json alone', () => {
    const at = (env: Record<string, string>) => localWorker({ env: { CLAUDE_MEM_WORKER_PORT: '37700', ...env }, document: { CLAUDE_MEM_LOCAL_API_TOKEN: ' s3cret ' }, workerPidFile: null });
    expect(at({ CLAUDE_MEM_WORKER_HOST: '10.0.0.4' })).toBeNull();
    expect(at({ CLAUDE_MEM_WORKER_URL: 'https://worker.example' })).toBeNull();
    expect(at({ CLAUDE_MEM_WORKER_HOST: 'localhost' })).toEqual({ port: 37700, headers: { [LOCAL_API_TOKEN_HEADER]: 's3cret' } });
    expect(WORKER_TOKEN_HEADER).toBe(LOCAL_API_TOKEN_HEADER);
  });
});
