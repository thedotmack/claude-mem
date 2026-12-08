import { describe, expect, it } from 'bun:test';
import {
  agentLabels,
  connectingAgentsLine,
  formatAgentList,
  memoryWorkingLine,
  quickInstallAgents,
  quickInstallChooseAgents,
  quickInstallClosingLines,
  quickInstallEnabled,
  quickInstallProvider,
} from '../../src/npx-cli/install/quick-install.js';
import type { IDEInfo } from '../../src/npx-cli/commands/ide-detection.js';

const IDES: IDEInfo[] = [
  { id: 'claude-code', label: 'Claude Code', detected: true },
  { id: 'cursor', label: 'Cursor', detected: true },
  { id: 'codex', label: 'Codex', detected: true },
  { id: 'gemini-cli', label: 'Gemini CLI', detected: false },
];

describe('quickInstallEnabled', () => {
  it('is off unless the switch is set', () => {
    expect(quickInstallEnabled({ interactive: true, env: {} })).toBe(false);
    expect(quickInstallEnabled({ interactive: true, env: { CLAUDE_MEM_QUICK_INSTALL: '0' } })).toBe(false);
    expect(quickInstallEnabled({ interactive: true, env: { CLAUDE_MEM_QUICK_INSTALL: 'false' } })).toBe(false);
  });

  it('turns on with the env var or the flag', () => {
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on']) {
      expect(quickInstallEnabled({ interactive: true, env: { CLAUDE_MEM_QUICK_INSTALL: value } })).toBe(true);
    }
    expect(quickInstallEnabled({ interactive: true, flag: true, env: {} })).toBe(true);
  });

  it('never changes a non-interactive run', () => {
    expect(quickInstallEnabled({ interactive: false, flag: true, env: { CLAUDE_MEM_QUICK_INSTALL: '1' } })).toBe(false);
  });
});

describe('quickInstallChooseAgents', () => {
  it('follows the flag or CLAUDE_MEM_CHOOSE_AGENTS', () => {
    expect(quickInstallChooseAgents({ env: {} })).toBe(false);
    expect(quickInstallChooseAgents({ flag: true, env: {} })).toBe(true);
    expect(quickInstallChooseAgents({ env: { CLAUDE_MEM_CHOOSE_AGENTS: '1' } })).toBe(true);
  });
});

describe('quickInstallAgents', () => {
  it('connects every detected agent in detection order', () => {
    expect(quickInstallAgents(IDES)).toEqual({ agents: ['claude-code', 'cursor', 'codex'], fallback: false });
  });

  it('falls back to Claude Code when nothing is detected', () => {
    expect(quickInstallAgents(IDES.map(ide => ({ ...ide, detected: false })))).toEqual({ agents: ['claude-code'], fallback: true });
  });

  it('keeps the agents an existing install recorded, so a re-run never connects one turned off before', () => {
    expect(quickInstallAgents(IDES, ['cursor', 'cursor', 'retired-agent'])).toEqual({ agents: ['cursor'], fallback: false });
  });
});

describe('agent wording', () => {
  it('reads as a sentence', () => {
    expect(formatAgentList([])).toBe('');
    expect(formatAgentList(['Claude Code'])).toBe('Claude Code');
    expect(formatAgentList(['Claude Code', 'Cursor'])).toBe('Claude Code and Cursor');
    expect(formatAgentList(['Claude Code', 'Cursor', 'Codex'])).toBe('Claude Code, Cursor and Codex');
    expect(connectingAgentsLine(agentLabels(['claude-code', 'cursor', 'codex'], IDES))).toBe('Connecting Claude Code, Cursor and Codex');
    expect(memoryWorkingLine(agentLabels(['claude-code', 'unknown-id'], IDES))).toBe('Your memory is working in Claude Code and unknown-id.');
  });
});

describe('quickInstallProvider', () => {
  it('keeps a saved provider whose credentials are present', () => {
    expect(quickInstallProvider({
      persistedProvider: 'openrouter', persistedProviderUsable: true, selectedAgents: ['claude-code'], claudeCodeDetected: true,
    })).toEqual({ provider: 'openrouter', source: 'persisted', reason: 'kept-saved-provider' });
  });

  it('uses the logged-in Claude account when Claude Code is installed and connected', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, selectedAgents: ['claude-code', 'cursor'], claudeCodeDetected: true,
    })).toEqual({ provider: 'claude', source: 'default', reason: 'claude-code-login' });
  });

  it('asks when a saved provider is missing its key, rather than silently switching it', () => {
    expect(quickInstallProvider({
      persistedProvider: 'gemini', persistedProviderUsable: false, selectedAgents: ['cursor'], claudeCodeDetected: false,
    })).toBeNull();
  });

  it('asks when there is no Claude Code login to fall back on', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, selectedAgents: ['cursor', 'codex'], claudeCodeDetected: false,
    })).toBeNull();
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, selectedAgents: ['claude-code'], claudeCodeDetected: false,
    })).toBeNull();
  });
});

describe('quickInstallClosingLines', () => {
  const base = {
    agentLabels: ['Claude Code', 'Cursor'],
    workerHeadline: 'Worker running at http://127.0.0.1:37777',
    cloudSyncTrialUrl: 'https://cmem.ai/cloud-sync/start',
  };

  it('leads with what is working and offers the history import instead of running it', () => {
    const lines = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: false });
    expect(lines[0]).toBe('Your memory is working in Claude Code and Cursor.');
    expect(lines.join('\n')).toContain('npx claude-mem import chats --workspace');
    expect(lines.join('\n')).toContain(base.cloudSyncTrialUrl);
  });

  it('drops the Cloud Sync line once sync is on', () => {
    const lines = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: true });
    expect(lines.join('\n')).not.toContain(base.cloudSyncTrialUrl);
  });

  it('does not claim memory works when the worker is not running', () => {
    expect(quickInstallClosingLines({ ...base, workerOk: false, cloudSyncConfigured: false })).toEqual([base.workerHeadline]);
  });
});
