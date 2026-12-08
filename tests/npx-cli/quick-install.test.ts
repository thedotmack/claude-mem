import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentLabels,
  agentRecordFromSetup,
  agentRecordToWrite,
  guessedAgentRefresh,
  readConfirmedProvider,
  recordedAgentRefresh,
  savedProviderChoice,
  writeConfirmedProvider,
  hasSavedAccountSettings,
  notConnectingMissingLine,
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
    expect(quickInstallAgents(IDES, fresh)).toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: [], missing: [], fallback: false, needsPicker: false });
  });

  it('falls back to Claude Code when nothing is detected', () => {
    expect(quickInstallAgents(IDES.map(ide => ({ ...ide, detected: false })), fresh))
      .toEqual({ agents: ['claude-code'], added: [], missing: [], fallback: true, needsPicker: false });
  });

  it('connects a newly detected agent on a reinstall, and names it', () => {
    const record = { connected: ['claude-code'], detected: ['claude-code'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: ['cursor', 'codex'], missing: [], fallback: false, needsPicker: false });
  });

  it('never reconnects an agent that was detected and left out', () => {
    const record = { connected: ['claude-code', 'codex'], detected: ['claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'codex'], added: [], missing: [], fallback: false, needsPicker: false });
  });

  it('behaves as before when nothing new is installed', () => {
    const record = { connected: ['claude-code', 'cursor', 'codex'], detected: ['claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: [], missing: [], fallback: false, needsPicker: false });
  });

  it('does not set up a recorded agent that is no longer installed, and names it instead', () => {
    const record = { connected: ['claude-code', 'gemini-cli', 'retired-agent'], detected: ['gemini-cli', 'retired-agent', 'claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: ['gemini-cli'], fallback: false, needsPicker: false });
    expect(notConnectingMissingLine(['Gemini CLI'])).toContain('Skipping Gemini CLI: no longer installed');
  });

  it('does not report Claude Code as skipped when the fallback connects it', () => {
    const nothingInstalled = IDES.map(ide => ({ ...ide, detected: false }));
    const record = { connected: ['claude-code', 'gemini-cli'], detected: ['claude-code', 'gemini-cli'] };
    expect(quickInstallAgents(nothingInstalled, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: ['gemini-cli'], fallback: true, needsPicker: false });
  });

  it('falls through to the default when every recorded agent is uninstalled', () => {
    const nothingInstalled = IDES.map(ide => ({ ...ide, detected: false }));
    const record = { connected: ['gemini-cli'], detected: ['gemini-cli'] };
    expect(quickInstallAgents(nothingInstalled, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: ['gemini-cli'], fallback: true, needsPicker: false });
  });

  it('never falls back to a turned-off agent when everything recorded is gone', () => {
    const onlyCursor = IDES.map(ide => ({ ...ide, detected: ide.id === 'cursor' }));
    const record = { connected: ['retired-agent'], detected: ['retired-agent', 'cursor'] };
    expect(quickInstallAgents(onlyCursor, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: [], fallback: true, needsPicker: false });
    // With Claude Code turned off too, there is nothing safe to pick: ask.
    const claudeOff = { connected: ['retired-agent'], detected: ['retired-agent', 'cursor', 'claude-code'] };
    expect(quickInstallAgents(onlyCursor, { alreadyInstalled: true, record: claudeOff }).needsPicker).toBe(true);
  });

  it('honors the record when the plugin files are gone (uninstall, deleted clone)', () => {
    const record = { connected: ['claude-code'], detected: ['claude-code', 'cursor'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: false, record }))
      .toEqual({ agents: ['claude-code', 'codex'], added: ['codex'], missing: [], fallback: false, needsPicker: false });
  });

  it('asks once on a reinstall with no record, rather than guessing what was turned off', () => {
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record: null }).needsPicker).toBe(true);
  });
});

describe('agent refresh for update and non-interactive runs', () => {
  it('refreshes only recorded agents still installed, and keeps the rest as missing', () => {
    expect(recordedAgentRefresh({ recorded: ['cursor', 'codex', 'cursor'], installedNow: new Set(['cursor']), openCodeInstalled: false }))
      .toEqual({ agents: ['cursor'], missing: ['codex'], guessed: false });
  });

  it('always keeps Claude Code, whose step only registers the shared plugin', () => {
    expect(recordedAgentRefresh({ recorded: ['claude-code'], installedNow: new Set(), openCodeInstalled: false }))
      .toEqual({ agents: ['claude-code'], missing: [], guessed: false });
  });

  it('falls back to the guessed refresh when nothing recorded is installed, marked as a guess', () => {
    expect(recordedAgentRefresh({ recorded: ['codex'], installedNow: new Set(), openCodeInstalled: true }))
      .toEqual({ agents: ['claude-code', 'opencode'], missing: ['codex'], guessed: true });
  });

  it('marks the non-interactive default as a guess, so it is never recorded as connected', () => {
    const refresh = guessedAgentRefresh(false);
    expect(refresh).toEqual({ agents: ['claude-code'], missing: [], guessed: true });
    const prior = { connected: ['cursor'], detected: ['cursor', 'claude-code'] };
    expect(agentRecordToWrite({ prior, selected: refresh.agents, missing: refresh.missing, detected: [], offered: false, guessed: refresh.guessed })).toBeNull();
  });
});

describe('saved provider choice', () => {
  const defaults = { defaultProvider: 'claude' };

  it('counts a non-default provider as chosen', () => {
    expect(savedProviderChoice({ ...defaults, fileProvider: 'gemini', confirmedProvider: null })).toBe('gemini');
  });

  it('does not count the default provider from a defaults file', () => {
    expect(savedProviderChoice({ ...defaults, fileProvider: 'claude', confirmedProvider: null })).toBeNull();
    expect(savedProviderChoice({ ...defaults, fileProvider: 'claude', confirmedProvider: 'gemini' })).toBeNull();
    expect(savedProviderChoice({ ...defaults, fileProvider: null, confirmedProvider: 'claude' })).toBeNull();
  });

  it('counts the default provider once the installer recorded finishing it', () => {
    expect(savedProviderChoice({ ...defaults, fileProvider: 'claude', confirmedProvider: 'claude' })).toBe('claude');
  });

  it('round-trips the marker and ignores one it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cmem-provider-marker-'));
    try {
      const path = join(dir, 'installer-provider.json');
      expect(readConfirmedProvider(path)).toBeNull();
      expect(writeConfirmedProvider('claude', path)).toBe(true);
      expect(readConfirmedProvider(path)).toBe('claude');
      writeFileSync(path, 'not json');
      expect(readConfirmedProvider(path)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('agent record', () => {
  const run = { prior: null, selected: ['claude-code'], missing: [], detected: ['claude-code', 'cursor'], offered: false, guessed: false };

  it('writes nothing for an update that guessed its agents, so a disabled Claude Code stays off', () => {
    const prior = { connected: ['cursor'], detected: ['cursor', 'claude-code'] };
    expect(agentRecordToWrite({ ...run, prior, guessed: true })).toBeNull();
    expect(agentRecordToWrite({ ...run, guessed: true })).toBeNull();
  });

  it('writes nothing for a no-choice run with no record, and only adds to one that exists', () => {
    expect(agentRecordToWrite(run)).toBeNull();
    const prior = { connected: ['cursor'], detected: ['cursor', 'codex'] };
    expect(agentRecordToWrite({ ...run, prior, selected: ['cursor'] })).toEqual(prior);
  });

  it('records an offered choice exactly and keeps uninstalled agents connected', () => {
    expect(agentRecordToWrite({ ...run, offered: true, missing: ['gemini-cli'] }))
      .toEqual({ connected: ['claude-code', 'gemini-cli'], detected: ['claude-code', 'cursor', 'gemini-cli'] });
  });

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

describe('hasSavedAccountSettings', () => {
  it('sees a Cloud Sync connection or a CMEM Pro memory key', () => {
    expect(hasSavedAccountSettings({})).toBe(false);
    expect(hasSavedAccountSettings({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: '' , CLAUDE_MEM_MODEL: 'haiku' })).toBe(false);
    expect(hasSavedAccountSettings({ CLAUDE_MEM_CLOUD_SYNC_TOKEN: 'token' })).toBe(true);
    expect(hasSavedAccountSettings({ CLAUDE_MEM_PRO_MEMORY_KEY: 'cm_pro_x' })).toBe(true);
  });
});

describe('quickInstallProvider', () => {
  it('keeps a saved provider whose credentials are present', () => {
    expect(quickInstallProvider({
      persistedProvider: 'openrouter', persistedProviderUsable: true, alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toEqual({ provider: 'openrouter', source: 'persisted', reason: 'kept-saved-provider' });
  });

  it('uses the logged-in Claude account when Claude Code is installed and connected', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, alreadyInstalled: false, selectedAgents: ['claude-code', 'cursor'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toEqual({ provider: 'claude', source: 'default', reason: 'claude-code-login' });
  });

  it('asks when a saved provider is missing its key, rather than silently switching it', () => {
    expect(quickInstallProvider({
      persistedProvider: 'gemini', persistedProviderUsable: false, alreadyInstalled: false, selectedAgents: ['cursor'], claudeCodeDetected: false, claudeLoggedIn: false,
    })).toBeNull();
  });

  it('asks, even with Claude Code installed, when the saved provider is missing its key', () => {
    // The Claude branch would turn off Cloud Sync and blank the CMEM settings, so it is never chosen silently.
    for (const provider of ['gemini', 'openrouter']) {
      expect(quickInstallProvider({
        persistedProvider: provider, persistedProviderUsable: false, alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
      })).toBeNull();
    }
  });

  it('asks on an existing install that saved no provider, even with Claude Code installed', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toBeNull();
  });

  it('asks when Claude Code is installed but not signed in', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, alreadyInstalled: false, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: false,
    })).toBeNull();
  });

  it('asks when there is no Claude Code login to fall back on', () => {
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, alreadyInstalled: false, selectedAgents: ['cursor', 'codex'], claudeCodeDetected: false, claudeLoggedIn: false,
    })).toBeNull();
    expect(quickInstallProvider({
      persistedProvider: null, persistedProviderUsable: false, alreadyInstalled: false, selectedAgents: ['claude-code'], claudeCodeDetected: false, claudeLoggedIn: false,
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

  it('keeps a short privacy line', () => {
    const local = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: false }).join('\n');
    expect(local).toContain('Everything stays in ~/.claude-mem on this machine');
    const failed = quickInstallClosingLines({ ...base, workerOk: false, cloudSyncConfigured: false }).join('\n');
    expect(failed).toContain('Everything stays in ~/.claude-mem on this machine');
    const synced = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: true }).join('\n');
    expect(synced).toContain('sync across your connected agents');
  });

  it('names agents whose setup failed separately, never as working', () => {
    const lines = quickInstallClosingLines({ ...base, agentLabels: ['Claude Code'], failedAgentLabels: ['Cursor'], workerOk: true, cloudSyncConfigured: true });
    expect(lines[0]).toBe('Your memory is working in Claude Code.');
    expect(lines[1]).toContain('Setup did not finish for Cursor');
    const none = quickInstallClosingLines({ ...base, agentLabels: [], failedAgentLabels: ['Cursor'], workerOk: true, cloudSyncConfigured: true });
    expect(none.join('\n')).not.toContain('Your memory is working');
  });

  it('does not claim memory works when the worker is not running', () => {
    const lines = quickInstallClosingLines({ ...base, workerOk: false, cloudSyncConfigured: false });
    expect(lines[0]).toBe(base.workerHeadline);
    expect(lines.join('\n')).not.toContain('Your memory is working');
  });
});
