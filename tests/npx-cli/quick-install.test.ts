import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentLabels,
  agentRecordFromSetup,
  alsoConnectingLine,
  nextAgentRecord,
  readAgentRecord,
  writeAgentRecord,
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
  const fresh = { alreadyInstalled: false, record: null };

  it('connects every detected agent in detection order on a fresh install', () => {
    expect(quickInstallAgents(IDES, fresh)).toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: [], fallback: false, needsPicker: false });
  });

  it('falls back to Claude Code when nothing is detected', () => {
    expect(quickInstallAgents(IDES.map(ide => ({ ...ide, detected: false })), fresh))
      .toEqual({ agents: ['claude-code'], added: [], fallback: true, needsPicker: false });
  });

  it('connects a newly detected agent on a reinstall, and names it', () => {
    const record = { connected: ['claude-code'], detected: ['claude-code'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: ['cursor', 'codex'], fallback: false, needsPicker: false });
  });

  it('never reconnects an agent that was detected and left out', () => {
    const record = { connected: ['claude-code', 'codex'], detected: ['claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'codex'], added: [], fallback: false, needsPicker: false });
  });

  it('behaves as before when nothing new is installed', () => {
    const record = { connected: ['claude-code', 'cursor', 'codex'], detected: ['claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: [], fallback: false, needsPicker: false });
  });

  it('keeps a connected agent that is no longer detected, and drops one this installer no longer knows', () => {
    const record = { connected: ['gemini-cli', 'retired-agent'], detected: ['gemini-cli', 'retired-agent', 'claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }).agents).toEqual(['gemini-cli']);
  });

  it('asks once on a reinstall with no record, rather than guessing what was turned off', () => {
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record: null }).needsPicker).toBe(true);
  });
});

describe('agent record', () => {
  it('records a full choice exactly, so a left-out agent reads as turned off', () => {
    const prior = { connected: ['claude-code', 'cursor'], detected: ['claude-code', 'cursor'] };
    expect(nextAgentRecord(prior, { connected: ['claude-code'], detected: ['claude-code', 'cursor', 'codex'], exact: true }))
      .toEqual({ connected: ['claude-code'], detected: ['claude-code', 'cursor', 'codex'] });
  });

  it('only adds on a run that offered no choice', () => {
    const prior = { connected: ['claude-code'], detected: ['claude-code', 'cursor'] };
    expect(nextAgentRecord(prior, { connected: ['codex'], detected: [], exact: false }))
      .toEqual({ connected: ['claude-code', 'codex'], detected: ['claude-code', 'cursor', 'codex'] });
  });

  it('derives the same facts from a browser setup saved before the record existed', () => {
    expect(agentRecordFromSetup({
      catalog: { agents: [{ id: 'claude-code', detected: true }, { id: 'cursor', detected: true }, { id: 'codex', detected: false }] },
      selection: { agents: ['claude-code'] },
    })).toEqual({ connected: ['claude-code'], detected: ['claude-code', 'cursor'] });
    expect(agentRecordFromSetup({ catalog: { agents: [] }, selection: null })).toBeNull();
    expect(agentRecordFromSetup(undefined)).toBeNull();
  });

  it('round-trips through its file and ignores one it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-agent-record-'));
    try {
      const path = join(dir, 'installed-agents.json');
      expect(readAgentRecord(path)).toBeNull();
      expect(writeAgentRecord({ connected: ['cursor'], detected: ['cursor', 'codex'] }, path)).toBe(true);
      expect(readAgentRecord(path)).toEqual({ connected: ['cursor'], detected: ['cursor', 'codex'] });
      writeFileSync(path, '{"connected": "cursor"}');
      expect(readAgentRecord(path)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('agent wording', () => {
  it('reads as a sentence', () => {
    expect(formatAgentList([])).toBe('');
    expect(formatAgentList(['Claude Code'])).toBe('Claude Code');
    expect(formatAgentList(['Claude Code', 'Cursor'])).toBe('Claude Code and Cursor');
    expect(formatAgentList(['Claude Code', 'Cursor', 'Codex'])).toBe('Claude Code, Cursor and Codex');
    expect(connectingAgentsLine(agentLabels(['claude-code', 'cursor', 'codex'], IDES))).toBe('Connecting Claude Code, Cursor and Codex');
    expect(alsoConnectingLine(['Cursor'])).toBe('Also connecting Cursor');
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
    // One line that says what it is for, with no urgency.
    const offer = lines.filter(line => line.includes(base.cloudSyncTrialUrl));
    expect(offer).toHaveLength(1);
    expect(offer[0]).toContain('Optional');
    expect(offer[0]).not.toMatch(/limited|hurry|now|today|expires|last chance/i);
  });

  it('drops the Cloud Sync line once sync is on', () => {
    const lines = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: true });
    expect(lines.join('\n')).not.toContain(base.cloudSyncTrialUrl);
  });

  it('does not claim memory works when the worker is not running', () => {
    expect(quickInstallClosingLines({ ...base, workerOk: false, cloudSyncConfigured: false })).toEqual([base.workerHeadline]);
  });
});
