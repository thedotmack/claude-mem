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

export interface QuickAgentSelection {
  /** Agent ids to connect, in detection order. */
  agents: string[];
  /** True when nothing was detected and Claude Code was chosen as the fallback. */
  fallback: boolean;
}

/**
 * The agents a quick install connects. An existing install keeps the agents it
 * recorded, so a re-run never connects an agent the person turned off before.
 * A fresh install connects every detected agent; with none detected it falls
 * back to Claude Code, the same fallback the picker preselects.
 */
export function quickInstallAgents(ides: IDEInfo[], savedAgents: readonly string[] = []): QuickAgentSelection {
  const known = new Set(ides.map(ide => ide.id));
  const saved = savedAgents.filter(id => known.has(id));
  if (saved.length) return { agents: [...new Set(saved)], fallback: false };
  const detected = ides.filter(ide => ide.detected).map(ide => ide.id);
  if (detected.length) return { agents: detected, fallback: false };
  return { agents: ['claude-code'], fallback: true };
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
    lines.push('', `Sync across devices: ${input.cloudSyncTrialUrl}`);
  }
  return lines;
}
