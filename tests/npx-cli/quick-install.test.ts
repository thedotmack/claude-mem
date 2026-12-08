import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PROVIDER_GAP_WORDING,
  agentLabels,
  agentRecordFromSetup,
  agentRecordToWrite,
  guessedAgentRefresh,
  readConfirmedProvider,
  recordedAgentRefresh,
  savedProviderChoice,
  writeConfirmedProvider,
  hasSavedAccountSettings,
  recordedAgentGone,
  savedProviderReadiness,
  quickInstallRejectedReason,
  hasOwnMarkerAgent,
  recordedAgentsNotPreselected,
  hasSavedAnthropicCredentials,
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
  { id: 'windsurf', label: 'Windsurf', detected: false },
  // Detected through PATH only: never read as uninstalled.
  { id: 'copilot-cli', label: 'Copilot CLI', detected: false },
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

describe('quickInstallRejectedReason', () => {
  const base = { quickRequested: true, chooseAgentsRequested: false, interactive: true, update: false, setup: false, serverRuntime: false };
  it('says why a requested quick install does not run', () => {
    expect(quickInstallRejectedReason(base)).toBeNull();
    expect(quickInstallRejectedReason({ ...base, quickRequested: false })).toBeNull();
    expect(quickInstallRejectedReason({ ...base, interactive: false })).toContain('not an interactive terminal');
    expect(quickInstallRejectedReason({ ...base, update: true })).toContain('`update`');
    expect(quickInstallRejectedReason({ ...base, setup: true })).toContain('--setup');
    expect(quickInstallRejectedReason({ ...base, serverRuntime: true })).toContain('server runtime');
    expect(quickInstallRejectedReason({ ...base, quickRequested: false, chooseAgentsRequested: true })).toContain('--choose-agents applies only with --quick');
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

  it('never reconnects an agent the record lists as off, even one no detection saw', () => {
    const record = { connected: ['claude-code'], detected: ['claude-code'], off: ['cursor'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'codex'], added: ['codex'], missing: [], fallback: false, needsPicker: false });
  });

  it('behaves as before when nothing new is installed', () => {
    const record = { connected: ['claude-code', 'cursor', 'codex'], detected: ['claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'cursor', 'codex'], added: [], missing: [], fallback: false, needsPicker: false });
  });

  it('does not set up a recorded agent that is no longer installed, and names it instead', () => {
    const record = { connected: ['claude-code', 'windsurf', 'retired-agent'], detected: ['windsurf', 'retired-agent', 'claude-code', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: ['windsurf'], fallback: false, needsPicker: false });
    expect(notConnectingMissingLine(['Gemini CLI'])).toBe('Skipping Gemini CLI: no longer installed. It reconnects when you install it again and rerun this installer.');
    expect(notConnectingMissingLine(['Cursor', 'Windsurf'])).toBe('Skipping Cursor and Windsurf: no longer installed. They reconnect when you install them again and rerun this installer.');
  });

  it('keeps a recorded Claude Code, detected only through PATH, and does not report it as skipped', () => {
    const nothingInstalled = IDES.map(ide => ({ ...ide, detected: false }));
    const record = { connected: ['claude-code', 'windsurf'], detected: ['claude-code', 'windsurf'] };
    expect(quickInstallAgents(nothingInstalled, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: ['windsurf'], fallback: false, needsPicker: false });
  });

  it('connects nothing and names them, with no Claude Code guess, when every recorded agent is uninstalled', () => {
    const nothingInstalled = IDES.map(ide => ({ ...ide, detected: false }));
    const record = { connected: ['windsurf'], detected: ['windsurf'] };
    expect(quickInstallAgents(nothingInstalled, { alreadyInstalled: true, record }))
      .toEqual({ agents: [], added: [], missing: ['windsurf'], fallback: false, needsPicker: false });
  });

  it('marks the Claude Code fallback as a guess, which is never written into the record', () => {
    const fallback = quickInstallAgents(IDES.map(ide => ({ ...ide, detected: false })), { alreadyInstalled: false, record: null });
    expect(fallback.fallback).toBe(true);
    expect(agentRecordToWrite({ prior: null, selected: fallback.agents, missing: fallback.missing, detected: [], offered: true, guessed: fallback.fallback })).toBeNull();
  });

  it('never falls back to a turned-off agent when everything recorded is gone', () => {
    const onlyCursor = IDES.map(ide => ({ ...ide, detected: ide.id === 'cursor' }));
    const record = { connected: ['retired-agent'], detected: ['retired-agent', 'cursor'] };
    expect(quickInstallAgents(onlyCursor, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code'], added: [], missing: [], fallback: true, needsPicker: false });
    // With Claude Code turned off too and nothing recorded to name, there is nothing safe to pick: ask.
    const claudeOff = { connected: ['retired-agent'], detected: ['retired-agent', 'cursor', 'claude-code'] };
    expect(quickInstallAgents(onlyCursor, { alreadyInstalled: true, record: claudeOff }).needsPicker).toBe(true);
  });

  it('connects nothing and names the gone agents, with no picker, when they are all gone and Claude Code is off', () => {
    const onlyCursor = IDES.map(ide => ({ ...ide, detected: ide.id === 'cursor' }));
    const record = { connected: ['windsurf'], detected: ['windsurf', 'cursor', 'claude-code'] };
    expect(quickInstallAgents(onlyCursor, { alreadyInstalled: true, record }))
      .toEqual({ agents: [], added: [], missing: ['windsurf'], fallback: false, needsPicker: false });
  });

  it('keeps and refreshes a recorded agent detected only through PATH, even when not detected now', () => {
    const record = { connected: ['claude-code', 'copilot-cli'], detected: ['claude-code', 'copilot-cli', 'cursor', 'codex'] };
    expect(quickInstallAgents(IDES, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'copilot-cli'], added: [], missing: [], fallback: false, needsPicker: false });
  });

  it('never adds Copilot in VS Code as new while the Copilot CLI is recorded (they share one detection)', () => {
    // A thinner PATH this run: `copilot` is not found, so Copilot in VS Code reads as detected.
    const ides: IDEInfo[] = [
      { id: 'claude-code', label: 'Claude Code', detected: true },
      { id: 'copilot-cli', label: 'Copilot CLI', detected: false },
      { id: 'copilot-vscode', label: 'Copilot in VS Code', detected: true },
    ];
    const record = { connected: ['claude-code', 'copilot-cli'], detected: ['claude-code', 'copilot-cli'] };
    expect(quickInstallAgents(ides, { alreadyInstalled: true, record }))
      .toEqual({ agents: ['claude-code', 'copilot-cli'], added: [], missing: [], fallback: false, needsPicker: false });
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
  it('refreshes recorded agents, leaving out only those whose own folder is gone, and drops unknown ids', () => {
    expect(recordedAgentRefresh({ recorded: ['cursor', 'windsurf', 'cursor', 'retired-agent'], recordedDetected: ['cursor', 'windsurf'], ides: IDES, openCodeInstalled: false }))
      .toEqual({ agents: ['cursor'], missing: ['windsurf'], guessed: false });
  });

  it('never counts an agent the record saw only ticked, never detected, as gone', () => {
    expect(recordedAgentRefresh({ recorded: ['cursor', 'windsurf'], recordedDetected: ['cursor'], ides: IDES, openCodeInstalled: false }))
      .toEqual({ agents: ['cursor', 'windsurf'], missing: [], guessed: false });
  });

  it('refreshes nothing, and guesses nothing, for a record that names no agent', () => {
    expect(recordedAgentRefresh({ recorded: [], recordedDetected: ['cursor'], ides: IDES, openCodeInstalled: true }))
      .toEqual({ agents: [], missing: [], guessed: false });
    expect(recordedAgentRefresh({ recorded: ['retired-agent'], recordedDetected: [], ides: IDES, openCodeInstalled: true }))
      .toEqual({ agents: [], missing: [], guessed: false });
  });

  it('always keeps Claude Code, whose step only registers the shared plugin', () => {
    const nothing = IDES.map(ide => ({ ...ide, detected: false }));
    expect(recordedAgentRefresh({ recorded: ['claude-code'], recordedDetected: ['claude-code'], ides: nothing, openCodeInstalled: false }))
      .toEqual({ agents: ['claude-code'], missing: [], guessed: false });
  });

  it('keeps agents detected through PATH or another agent, which a thin auto-update PATH can hide', () => {
    expect(recordedAgentRefresh({ recorded: ['copilot-cli'], recordedDetected: ['copilot-cli'], ides: IDES, openCodeInstalled: false }))
      .toEqual({ agents: ['copilot-cli'], missing: [], guessed: false });
  });

  it('refreshes nothing, with no Claude Code guess, when every recorded agent is gone', () => {
    expect(recordedAgentRefresh({ recorded: ['windsurf'], recordedDetected: ['windsurf'], ides: IDES, openCodeInstalled: true }))
      .toEqual({ agents: [], missing: ['windsurf'], guessed: false });
  });

  it('refreshes every recorded agent as before when detection was skipped', () => {
    expect(recordedAgentRefresh({ recorded: ['cursor', 'windsurf', 'cursor'], recordedDetected: ['cursor', 'windsurf'], ides: null, openCodeInstalled: false }))
      .toEqual({ agents: ['cursor', 'windsurf'], missing: [], guessed: false });
    expect(recordedAgentRefresh({ recorded: [], recordedDetected: null, ides: null, openCodeInstalled: false }))
      .toEqual({ agents: ['claude-code'], missing: [], guessed: true });
  });

  it('uses the guessed refresh only on a machine with no record, marked as a guess', () => {
    expect(recordedAgentRefresh({ recorded: [], recordedDetected: null, ides: IDES, openCodeInstalled: true }))
      .toEqual({ agents: ['claude-code', 'opencode'], missing: [], guessed: true });
  });

  it('marks the non-interactive default as a guess, so it is never recorded as connected', () => {
    const refresh = guessedAgentRefresh(false);
    expect(refresh).toEqual({ agents: ['claude-code'], missing: [], guessed: true });
    const prior = { connected: ['cursor'], detected: ['cursor', 'claude-code'] };
    expect(agentRecordToWrite({ prior, selected: refresh.agents, missing: refresh.missing, detected: [], offered: false, guessed: refresh.guessed })).toBeNull();
  });
});

describe('recordedAgentGone', () => {
  const everything = [...IDES.map(ide => ide.id), 'roo-code', 'codex-cli', 't3code', 'copilot-vscode', 'retired-agent'];
  it('counts an agent gone only when its own folder is', () => {
    expect(recordedAgentGone('windsurf', IDES, everything)).toBe(true);
    expect(recordedAgentGone('cursor', IDES, everything)).toBe(false);
    // PATH-only, the shared Claude Code plugin, and agents the catalog does not know are never gone.
    expect(recordedAgentGone('copilot-cli', IDES, everything)).toBe(false);
    expect(recordedAgentGone('claude-code', IDES.map(ide => ({ ...ide, detected: false })), everything)).toBe(false);
    expect(recordedAgentGone('retired-agent', IDES, everything)).toBe(false);
  });

  it('never counts an agent as gone unless a detection once saw it', () => {
    expect(recordedAgentGone('windsurf', IDES, ['claude-code'])).toBe(false);
  });

  it('never counts Roo Code as gone: other editors keep their extensions elsewhere', () => {
    expect(recordedAgentGone('roo-code', [{ id: 'roo-code', label: 'Roo Code', detected: false }], everything)).toBe(false);
  });

  it('never counts an agent whose folder can move with an env var as gone', () => {
    // CODEX_HOME, T3 Code's settings path and COPILOT_HOME: a run without the variable looks in the wrong place.
    const undetected: IDEInfo[] = ['codex-cli', 't3code', 'copilot-vscode'].map(id => ({ id, label: id, detected: false }));
    for (const ide of undetected) expect(recordedAgentGone(ide.id, undetected, everything)).toBe(false);
  });

  it('says whether a record holds an agent that can be counted as gone', () => {
    expect(hasOwnMarkerAgent(['pi', 'cursor'])).toBe(true);
    expect(hasOwnMarkerAgent(['claude-code', 'pi', 'codex-cli', 'copilot-vscode'])).toBe(false);
  });
});

describe('recordedAgentsNotPreselected', () => {
  const known = IDES.map(ide => ide.id);
  it('keeps recorded agents the picker or setup page showed unticked, and leaves out one the person unticked', () => {
    const prior = { connected: ['claude-code', 'windsurf', 'cursor', 'copilot-cli', 'retired-agent'], detected: ['claude-code', 'windsurf', 'cursor'] };
    // Cursor and Copilot CLI were shown ticked (Copilot CLI kept from the record) and unticked: turned off.
    expect(recordedAgentsNotPreselected(prior, { known, preselected: ['claude-code', 'cursor', 'copilot-cli'], selected: ['claude-code'] }))
      .toEqual(['windsurf']);
    expect(recordedAgentsNotPreselected(null, { known, preselected: [], selected: ['claude-code'] })).toEqual([]);
  });
});

describe('hasSavedAnthropicCredentials', () => {
  it('counts an API-key or gateway auth method, or an Anthropic key, URL or token in .env or settings', () => {
    expect(hasSavedAnthropicCredentials({}, {})).toBe(false);
    expect(hasSavedAnthropicCredentials({ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'subscription' }, {})).toBe(false);
    expect(hasSavedAnthropicCredentials({ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'api-key' }, {})).toBe(true);
    expect(hasSavedAnthropicCredentials({ CLAUDE_MEM_CLAUDE_AUTH_METHOD: 'gateway' }, {})).toBe(true);
    expect(hasSavedAnthropicCredentials({}, { ANTHROPIC_API_KEY: 'sk-ant-x' })).toBe(true);
    expect(hasSavedAnthropicCredentials({}, { ANTHROPIC_BASE_URL: 'https://gw.example.test' })).toBe(true);
    expect(hasSavedAnthropicCredentials({}, { ANTHROPIC_AUTH_TOKEN: 'tok' })).toBe(true);
    expect(hasSavedAnthropicCredentials({ ANTHROPIC_API_KEY: 'sk-ant-x' }, {})).toBe(true);
    expect(hasSavedAnthropicCredentials({ ANTHROPIC_API_KEY: '' }, { ANTHROPIC_BASE_URL: ' ' })).toBe(false);
  });

  it('makes a saved Anthropic setup a saved Claude choice, even with no provider in the file', () => {
    expect(savedProviderChoice({ defaultProvider: 'claude', fileProvider: null, confirmedProvider: null, claudeCredentials: true })).toBe('claude');
    expect(savedProviderChoice({ defaultProvider: 'claude', fileProvider: 'claude', confirmedProvider: null, claudeCredentials: true })).toBe('claude');
    expect(savedProviderChoice({ defaultProvider: 'claude', fileProvider: 'gemini', confirmedProvider: null, claudeCredentials: true })).toBe('gemini');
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

  it('counts the default provider on an installed machine whose settings hold an account (pre-marker installs)', () => {
    expect(savedProviderChoice({ ...defaults, fileProvider: 'claude', confirmedProvider: null, accountInstalled: true })).toBe('claude');
    expect(savedProviderChoice({ ...defaults, fileProvider: 'claude', confirmedProvider: null, accountInstalled: false })).toBeNull();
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
    expect(agentRecordToWrite({ ...run, offered: true, missing: ['windsurf'] }))
      .toEqual({ connected: ['claude-code', 'windsurf'], detected: ['claude-code', 'cursor'] });
  });

  it('records a full choice exactly, so a left-out agent reads as turned off', () => {
    const prior = { connected: ['claude-code', 'cursor'], detected: ['claude-code', 'cursor'] };
    expect(nextAgentRecord(prior, { connected: ['claude-code'], detected: ['claude-code', 'cursor', 'codex'], exact: true }))
      .toEqual({ connected: ['claude-code'], detected: ['claude-code', 'cursor', 'codex'] });
  });

  it('only adds on a run that offered no choice, and records only what a detection saw as detected', () => {
    const prior = { connected: ['claude-code'], detected: ['claude-code', 'cursor'] };
    expect(nextAgentRecord(prior, { connected: ['codex'], detected: [], exact: false }))
      .toEqual({ connected: ['claude-code', 'codex'], detected: ['claude-code', 'cursor'] });
  });

  it('records agents left unticked as off, and ticking one again takes it off that list', () => {
    const prior = { connected: ['claude-code', 'cursor'], detected: ['claude-code'] };
    const unticked = agentRecordToWrite({ ...run, prior, offered: true, selected: ['claude-code'], detected: ['claude-code'], off: ['cursor'] });
    expect(unticked).toEqual({ connected: ['claude-code'], detected: ['claude-code'], off: ['cursor'] });
    expect(nextAgentRecord(unticked, { connected: ['claude-code', 'cursor'], detected: [], exact: true }))
      .toEqual({ connected: ['claude-code', 'cursor'], detected: ['claude-code'] });
    // A run that offered no choice never turns anything off.
    expect(agentRecordToWrite({ ...run, prior, selected: ['claude-code'], off: ['cursor'] })).toEqual(prior);
  });

  it('never records Copilot in VS Code as detected while the Copilot CLI is connected', () => {
    expect(nextAgentRecord(null, { connected: ['copilot-cli'], detected: ['copilot-cli', 'copilot-vscode'], exact: true }))
      .toEqual({ connected: ['copilot-cli'], detected: ['copilot-cli'] });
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
      // `off` is optional: a record written before it existed still reads, and one with it round-trips.
      expect(writeAgentRecord({ connected: ['cursor'], detected: ['cursor'], off: ['codex'] }, path)).toBe(true);
      expect(readAgentRecord(path)).toEqual({ connected: ['cursor'], detected: ['cursor'], off: ['codex'] });
      writeFileSync(path, '{"connected": ["cursor"], "detected": ["cursor"]}');
      expect(readAgentRecord(path)).toEqual({ connected: ['cursor'], detected: ['cursor'] });
      writeFileSync(path, '{"connected": ["cursor"], "detected": ["cursor"], "off": "codex"}');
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
    expect(hasSavedAccountSettings({ CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: 'device' })).toBe(true);
  });

  it('does not count a defaults file, whose other sync settings are not empty', () => {
    expect(hasSavedAccountSettings({
      CLAUDE_MEM_CLOUD_SYNC_TOKEN: '', CLAUDE_MEM_CLOUD_SYNC_USER_ID: '', CLAUDE_MEM_CLOUD_SYNC_HUB_URL: '',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID: '', CLAUDE_MEM_PRO_MEMORY_KEY: '',
      CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME: 'laptop', CLAUDE_MEM_CLOUD_SYNC_WS: 'true', CLAUDE_MEM_CLOUD_SYNC_KEEP_PULLING: 'false',
      CLAUDE_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE: '40', CLAUDE_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS: '90000',
      CLAUDE_MEM_PRO_MEMORY_BASE_URL: 'https://x.test',
    })).toBe(false);
  });
});

describe('quickInstallProvider', () => {
  it('keeps a saved provider whose credentials are present', () => {
    expect(quickInstallProvider({
      persistedProvider: 'openrouter', alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toEqual({ provider: 'openrouter', source: 'persisted' });
  });

  it('uses the logged-in Claude account when Claude Code is installed and connected', () => {
    expect(quickInstallProvider({
      persistedProvider: null, alreadyInstalled: false, selectedAgents: ['claude-code', 'cursor'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toEqual({ provider: 'claude', source: 'default' });
  });

  it('keeps a saved provider missing its key and repairs only that, rather than switching it', () => {
    expect(quickInstallProvider({
      persistedProvider: 'gemini', alreadyInstalled: false, selectedAgents: ['cursor'], claudeCodeDetected: false, claudeLoggedIn: false,
    })).toEqual({ provider: 'gemini', source: 'persisted' });
  });

  it('repairs, never switches, even with Claude Code installed, when the saved provider cannot run', () => {
    // The Claude branch would turn off Cloud Sync and blank the CMEM settings, so it is never chosen silently.
    for (const provider of ['gemini', 'openrouter', 'claude', 'codex']) {
      expect(quickInstallProvider({
        persistedProvider: provider, alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
      })).toEqual({ provider, source: 'persisted' });
    }
  });

  it('says what a saved provider is missing before it can run', () => {
    const base = {
      missingKey: false, claudeAuthMethod: 'subscription' as const, claudeLoggedIn: () => true,
      anthropic: { apiKey: false, authToken: false, baseUrl: false }, codexLoggedIn: () => true,
    };
    expect(savedProviderReadiness({ ...base, provider: 'gemini', missingKey: true })).toBe('api-key');
    expect(savedProviderReadiness({ ...base, provider: 'claude' })).toBeNull();
    expect(savedProviderReadiness({ ...base, provider: 'claude', claudeLoggedIn: () => false })).toBe('claude-login');
    expect(savedProviderReadiness({ ...base, provider: 'claude', claudeAuthMethod: 'api-key' })).toBe('anthropic-key');
    expect(savedProviderReadiness({ ...base, provider: 'claude', claudeAuthMethod: 'api-key', anthropic: { apiKey: true, authToken: false, baseUrl: false } })).toBeNull();
    expect(savedProviderReadiness({ ...base, provider: 'claude', claudeAuthMethod: 'gateway' })).toBe('gateway-url');
    expect(savedProviderReadiness({ ...base, provider: 'claude', claudeAuthMethod: 'gateway', anthropic: { apiKey: false, authToken: false, baseUrl: true } })).toBeNull();
    expect(savedProviderReadiness({ ...base, provider: 'codex', codexLoggedIn: () => false })).toBe('codex-login');
    expect(savedProviderReadiness({ ...base, provider: 'codex' })).toBeNull();
  });

  it('asks on an existing install that saved no provider, even with Claude Code installed', () => {
    expect(quickInstallProvider({
      persistedProvider: null, alreadyInstalled: true, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: true,
    })).toBeNull();
  });

  it('asks when Claude Code is installed but not signed in', () => {
    expect(quickInstallProvider({
      persistedProvider: null, alreadyInstalled: false, selectedAgents: ['claude-code'], claudeCodeDetected: true, claudeLoggedIn: false,
    })).toBeNull();
  });

  it('asks when there is no Claude Code login to fall back on', () => {
    expect(quickInstallProvider({
      persistedProvider: null, alreadyInstalled: false, selectedAgents: ['cursor', 'codex'], claudeCodeDetected: false, claudeLoggedIn: false,
    })).toBeNull();
    expect(quickInstallProvider({
      persistedProvider: null, alreadyInstalled: false, selectedAgents: ['claude-code'], claudeCodeDetected: false, claudeLoggedIn: false,
    })).toBeNull();
  });
});

describe('PROVIDER_GAP_WORDING', () => {
  it('words every provider gap, with a sign-in line only for the login gaps', () => {
    const gaps = ['api-key', 'claude-login', 'anthropic-key', 'gateway-url', 'codex-login'] as const;
    for (const gap of gaps) expect(PROVIDER_GAP_WORDING[gap].warning.length).toBeGreaterThan(0);
    expect(gaps.filter(gap => PROVIDER_GAP_WORDING[gap].signIn)).toEqual(['claude-login', 'codex-login']);
    expect(PROVIDER_GAP_WORDING['codex-login'].signIn).toContain('codex login');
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

  it('lists agents connected but not installed yet as connecting once installed, never as working', () => {
    const lines = quickInstallClosingLines({ ...base, agentLabels: ['Cursor'], pendingAgentLabels: ['Claude Code'], workerOk: true, cloudSyncConfigured: true });
    expect(lines[0]).toBe('Your memory is working in Cursor.');
    expect(lines).toContain('Claude Code connects once installed.');
    const two = quickInstallClosingLines({ ...base, agentLabels: [], pendingAgentLabels: ['Claude Code', 'Pi'], workerOk: true, cloudSyncConfigured: true });
    expect(two).toContain('Claude Code and Pi connect once installed.');
    expect(two.join('\n')).not.toContain('Your memory is working');
  });

  it('does not claim memory works when the worker is not running', () => {
    const lines = quickInstallClosingLines({ ...base, workerOk: false, cloudSyncConfigured: false });
    expect(lines[0]).toBe(base.workerHeadline);
    expect(lines.join('\n')).not.toContain('Your memory is working');
  });

  it('repeats a missing sign-in instead of saying memory is working', () => {
    const signInLine = 'Sign in to Claude Code to start memory: run `claude`, then /login.';
    const lines = quickInstallClosingLines({ ...base, workerOk: true, cloudSyncConfigured: true, signInLine });
    expect(lines[0]).toBe(base.workerHeadline);
    expect(lines[1]).toBe(signInLine);
    expect(lines.join('\n')).not.toContain('Your memory is working');
  });
});
