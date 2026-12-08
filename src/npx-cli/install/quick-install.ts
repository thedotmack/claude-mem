/**
 * Quick install: the interactive installer with the questions taken out.
 *
 * Off by default. Turned on with `CLAUDE_MEM_QUICK_INSTALL=1` (or `--quick`).
 * It only changes interactive (TTY) runs; non-interactive, CI and agent-shell
 * runs already ask nothing and keep their own defaults.
 *
 * With it on, a typical `npx claude-mem install`:
 *  - connects every detected agent, printing the list instead of a multiselect
 *    (`--choose-agents` or `CLAUDE_MEM_CHOOSE_AGENTS=1` brings the picker back);
 *    a reinstall also connects agents installed since, never one turned off (AgentRecord);
 *  - asks for no email or "what are you working on" note;
 *  - keeps the default runtime (worker), observer model and Claude Code
 *    auto-memory setting, all still changeable with flags and settings;
 *  - updates an existing install in place without "Overwrite existing
 *    installation?", reusing the provider already saved there;
 *  - picks the provider only when a zero-question default is safe (see
 *    quickInstallProvider), and otherwise still asks;
 *  - ends on "Your memory is working in …" instead of a list of next steps.
 *
 * The telemetry consent question is not part of this: it is asked exactly as before.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveDataDir } from '../../shared/paths.js';
import type { IDEInfo } from '../commands/ide-detection.js';

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function envFlag(value: string | undefined): boolean {
  return TRUTHY.has(String(value ?? '').trim().toLowerCase());
}

/** Whether this run takes the quick path. Never for a non-interactive run, whatever the switch says. */
export function quickInstallEnabled(input: {
  interactive: boolean;
  flag?: boolean;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (!input.interactive) return false;
  return input.flag === true || envFlag((input.env ?? process.env).CLAUDE_MEM_QUICK_INSTALL);
}

/** `--choose-agents` or `CLAUDE_MEM_CHOOSE_AGENTS=1`: show the agent picker even on the quick path. */
export function quickInstallChooseAgents(input: { flag?: boolean; env?: NodeJS.ProcessEnv }): boolean {
  return input.flag === true || envFlag((input.env ?? process.env).CLAUDE_MEM_CHOOSE_AGENTS);
}

/**
 * Which agents this machine connected, and which it saw installed, as of the last install that chose agents.
 * An agent in `detected` but not in `connected` was offered and left out (unticked in the picker or the setup
 * page), so it counts as turned off. An agent in neither was not installed then, so it counts as new.
 * Kept in <data dir>/installed-agents.json; written by every installer path that connects agents.
 */
export interface AgentRecord {
  connected: string[];
  detected: string[];
}

export function agentRecordPath(dataDir: string = resolveDataDir()): string {
  return join(dataDir, 'installed-agents.json');
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? [...new Set(value as string[])] : null;
}

/** The saved record, or null when there is none or it cannot be read (then nothing is assumed). */
export function readAgentRecord(path: string = agentRecordPath()): AgentRecord | null {
  if (!existsSync(path)) return null;
  try {
    const value = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>;
    const connected = stringList(value.connected);
    const detected = stringList(value.detected);
    return connected && detected ? { connected, detected } : null;
  } catch {
    return null;
  }
}

/** Best effort: a record that cannot be written only means the next quick reinstall asks once. */
export function writeAgentRecord(record: AgentRecord, path: string = agentRecordPath()): boolean {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
    return true;
  } catch {
    try { unlinkSync(temp); } catch { /* the temp may not exist */ }
    return false;
  }
}

/**
 * The record after an install connected `connected` while `detected` were installed.
 * `exact`: the run chose the whole set (picker, setup page, quick install), so an agent it left out is off.
 * Otherwise (`--ide`, `update`) it only adds to what was connected before.
 * Detection only grows: an agent turned off stays off even after it is uninstalled and installed again.
 */
export function nextAgentRecord(
  prior: AgentRecord | null,
  run: { connected: readonly string[]; detected: readonly string[]; exact: boolean },
): AgentRecord {
  const connected = run.exact ? [...run.connected] : [...(prior?.connected ?? []), ...run.connected];
  return {
    connected: [...new Set(connected)],
    detected: [...new Set([...(prior?.detected ?? []), ...run.detected, ...run.connected])],
  };
}

/** A browser setup saved by an older installer carries the same facts: its catalog's detection and its selection. */
export function agentRecordFromSetup(install: {
  catalog?: { agents?: Array<{ id: string; detected: boolean }> };
  selection?: { agents?: string[] } | null;
} | null | undefined): AgentRecord | null {
  const connected = install?.selection?.agents;
  const agents = install?.catalog?.agents;
  if (!connected?.length || !agents) return null;
  return { connected: [...new Set(connected)], detected: agents.filter(agent => agent.detected).map(agent => agent.id) };
}

export interface QuickAgentSelection {
  /** Agent ids to connect, in detection order (kept agents first on a reinstall). */
  agents: string[];
  /** Agents detected now that this machine had never been offered: connected, and named ("Also connecting …"). */
  added: string[];
  /** True when nothing was detected and Claude Code was chosen as the fallback. */
  fallback: boolean;
  /**
   * A reinstall with no record of what was turned off (an install made before the record existed). The quick
   * path then shows the agent picker once instead of guessing, and the record is written from that answer.
   */
  needsPicker: boolean;
}

/**
 * The agents a quick install connects.
 * - Fresh install: every detected agent; with none detected, Claude Code (the picker's own fallback).
 * - Reinstall with a record: what it connected, plus agents detected now that it never saw. An agent it saw and
 *   did not connect is turned off and is never connected again here.
 * - Reinstall without a record: needsPicker, because "turned off" cannot be told apart from "new".
 */
export function quickInstallAgents(
  ides: IDEInfo[],
  input: { alreadyInstalled: boolean; record: AgentRecord | null },
): QuickAgentSelection {
  const known = new Set(ides.map(ide => ide.id));
  const detected = ides.filter(ide => ide.detected).map(ide => ide.id);
  if (input.alreadyInstalled) {
    if (!input.record) return { agents: [], added: [], fallback: false, needsPicker: true };
    const kept = input.record.connected.filter(id => known.has(id));
    const seen = new Set([...input.record.detected, ...input.record.connected]);
    const added = detected.filter(id => !seen.has(id));
    const agents = [...new Set([...kept, ...added])];
    if (agents.length) return { agents, added: kept.length ? added : [], fallback: false, needsPicker: false };
    // Everything recorded is gone and nothing new is here: the same fallback a fresh install uses.
  }
  if (detected.length) return { agents: detected, added: [], fallback: false, needsPicker: false };
  return { agents: ['claude-code'], added: [], fallback: true, needsPicker: false };
}

export function alsoConnectingLine(labels: readonly string[]): string {
  return `Also connecting ${formatAgentList(labels)}`;
}

/** "Claude Code", "Claude Code and Cursor", "Claude Code, Cursor and Codex". */
export function formatAgentList(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** Human labels for agent ids, falling back to the id for one the catalog does not know. */
export function agentLabels(agentIds: readonly string[], ides: IDEInfo[]): string[] {
  return agentIds.map(id => ides.find(ide => ide.id === id)?.label ?? id);
}

export function connectingAgentsLine(labels: readonly string[]): string {
  return `Connecting ${formatAgentList(labels)}`;
}

export function memoryWorkingLine(labels: readonly string[]): string {
  return `Your memory is working in ${formatAgentList(labels)}.`;
}

export type QuickProviderDecision =
  | { provider: string; source: 'persisted'; reason: 'kept-saved-provider' }
  | { provider: 'claude'; source: 'default'; reason: 'claude-code-login' }
  | null;

/**
 * The provider a quick install uses without asking, or null to ask as before.
 *
 * - A provider already saved on this machine, with its credentials present, is
 *   kept: re-running must not reset a working setup (the Claude branch of the
 *   provider step blanks Cloud Sync and a CMEM Pro key).
 * - Otherwise, when Claude Code is installed and being connected, memory runs on
 *   the person's logged-in Claude account: no key, no claude-mem account. This is
 *   the same default non-interactive installs already use.
 * - Otherwise there is no safe zero-question default (Codex, Gemini, OpenRouter
 *   and CMEM Pro all need a sign-in or a key), so the existing question stays.
 */
export function quickInstallProvider(input: {
  persistedProvider: string | null;
  persistedProviderUsable: boolean;
  selectedAgents: readonly string[];
  claudeCodeDetected: boolean;
}): QuickProviderDecision {
  if (input.persistedProvider && input.persistedProviderUsable) {
    return { provider: input.persistedProvider, source: 'persisted', reason: 'kept-saved-provider' };
  }
  if (input.claudeCodeDetected && input.selectedAgents.includes('claude-code')) {
    return { provider: 'claude', source: 'default', reason: 'claude-code-login' };
  }
  return null;
}

/**
 * The closing screen of a quick install: one line that says memory is on, plus
 * the one thing that makes day one useful (bringing in recent chats).
 *
 * The history import is offered, not run: its preview is free, but `--apply`
 * replays turns through a local Ollama model, which may not be installed and can
 * take minutes, so it is the person's call.
 */
export function quickInstallClosingLines(input: {
  agentLabels: readonly string[];
  workerHeadline: string;
  workerOk: boolean;
  cloudSyncConfigured: boolean;
  cloudSyncTrialUrl: string;
}): string[] {
  if (!input.workerOk) return [input.workerHeadline];
  const lines = [
    memoryWorkingLine(input.agentLabels),
    'It builds as you work; from your next session in a project, your agent starts with what it learned.',
    input.workerHeadline,
    '',
    'Bring in your last 30 days of chats so memory is not empty today:',
    '  npx claude-mem import chats --workspace   (run in a project folder; free preview, add --apply to import)',
  ];
  if (!input.cloudSyncConfigured) {
    lines.push('', `Optional: Cloud Sync brings this memory to your other machines. ${input.cloudSyncTrialUrl}`);
  }
  return lines;
}
