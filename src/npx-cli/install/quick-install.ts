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
import type { InstallOptions } from '../commands/install.js';
import type { ClaudeAuthMethod } from '../../ui/provider-options.js';

/** The CLAUDE_MEM_CLAUDE_AUTH_METHOD values the installer sets up ('cli' is not one), from the shared definition. */
export type InstallerClaudeAuthMethod = Exclude<ClaudeAuthMethod, 'cli'>;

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
  /**
   * Agents a picker or setup page showed ticked and the person unticked, whether or not they were installed. Quick
   * installs never connect one again; ticking it again removes it. Optional: records written before it existed
   * have none.
   */
  off?: string[];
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
    const off = value.off === undefined ? [] : stringList(value.off);
    if (!connected || !detected || !off) return null;
    return off.length ? { connected, detected, off } : { connected, detected };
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
 * `detected` holds only what a detection saw, never an agent that was only ticked: recordedAgentGone relies on it.
 */
export function nextAgentRecord(
  prior: AgentRecord | null,
  run: { connected: readonly string[]; detected: readonly string[]; exact: boolean; off?: readonly string[] },
): AgentRecord {
  const connected = [...new Set(run.exact ? [...run.connected] : [...(prior?.connected ?? []), ...run.connected])];
  // A detected agent that shares a detection with a connected one (Copilot CLI / Copilot in VS Code) was not left
  // out by the person, so it is not recorded as detected, which would read as turned off.
  const sharesConnectedDetection = (id: string) =>
    !connected.includes(id) && DETECTION_GROUPS.some(group => group.includes(id) && group.some(mate => connected.includes(mate)));
  const detected = [...new Set([...(prior?.detected ?? []), ...run.detected])].filter(id => !sharesConnectedDetection(id));
  const off = [...new Set([...(prior?.off ?? []), ...(run.off ?? [])])].filter(id => !connected.includes(id));
  return off.length ? { connected, detected, off } : { connected, detected };
}

/**
 * The record a terminal-path install writes after setting up its agents, or null to leave the file alone.
 * - `offered`: the run chose the whole set (picker or quick path), so it is recorded exactly.
 * - Otherwise (`--ide`, `update`, a non-interactive default) it only adds to an existing record, and writes none
 *   when there is no record, because it cannot say what the person turned off.
 * - `guessed`: an update that found no record and fell back to Claude Code (and OpenCode). The guess is not a
 *   choice, so nothing is written; otherwise it would turn a disabled Claude Code back on for every later run.
 * - `missing`: recorded agents uninstalled since stay connected, so they reconnect once installed again.
 */
export function agentRecordToWrite(input: {
  prior: AgentRecord | null;
  selected: readonly string[];
  missing: readonly string[];
  detected: readonly string[];
  offered: boolean;
  guessed: boolean;
  /** Agents the picker showed ticked that were left unticked (preselected minus selected). */
  off?: readonly string[];
}): AgentRecord | null {
  if (input.guessed) return null;
  if (!input.offered && !input.prior) return null;
  return nextAgentRecord(input.prior, {
    connected: [...input.selected, ...input.missing],
    detected: input.offered ? input.detected : [],
    exact: input.offered,
    off: input.offered ? input.off : [],
  });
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

/**
 * Agents whose detection is their own install marker or config folder and nothing else, so "not detected" means
 * that folder is gone. Every other agent's detection depends on PATH (which an auto-update or agent shell may trim)
 * or on another agent, so it is never read as uninstalled.
 */
const OWN_MARKER_AGENTS = new Set([
  'openclaw', 'windsurf', 'zcode', 'kiro', 'muse-code', 'cursor',
]);
// Not Roo Code either: it is found in ~/.vscode/extensions only, while VS Code Insiders, Cursor and VSCodium keep
// their extensions elsewhere.
// Not here, though detected by a folder: Codex CLI (CODEX_HOME), T3 Code (its settings path follows env vars) and
// Copilot in VS Code (COPILOT_HOME, and hidden whenever the Copilot CLI is on PATH). A run without the variable the
// person installed under would look in the wrong place, so they are never counted as gone.

/** Whether any of these recorded agents can be counted as gone, so detection is worth running for them. */
export function hasOwnMarkerAgent(ids: readonly string[]): boolean {
  return ids.some(id => OWN_MARKER_AGENTS.has(id));
}

/**
 * Whether a recorded agent is definitely uninstalled: a detection once saw it (it is in the record's `detected`, which
 * holds only what a detection saw) and its own fixed install marker or config folder is gone now. An agent that was
 * only ticked, never detected, is never gone. Agents detected through PATH, through another agent, through an
 * env-var path, or with no reliable marker are never counted as gone either: they are kept and refreshed.
 */
export function recordedAgentGone(id: string, ides: readonly IDEInfo[], recordedDetected: readonly string[]): boolean {
  if (!OWN_MARKER_AGENTS.has(id) || !recordedDetected.includes(id)) return false;
  const ide = ides.find(candidate => candidate.id === id);
  return ide !== undefined && !ide.detected;
}

/**
 * Agents that share one detection: Copilot CLI and Copilot in VS Code both live in ~/.copilot, and VS Code reads as
 * detected whenever `copilot` is not on PATH. Either one seen counts as both seen, so a run with a thinner PATH
 * never adds Copilot in VS Code as new while the Copilot CLI is recorded (or the reverse).
 */
const DETECTION_GROUPS: ReadonlyArray<readonly string[]> = [['copilot-cli', 'copilot-vscode']];

function withDetectionGroups(ids: Iterable<string>): Set<string> {
  const seen = new Set(ids);
  for (const group of DETECTION_GROUPS) {
    if (group.some(id => seen.has(id))) for (const id of group) seen.add(id);
  }
  return seen;
}

/**
 * Recorded as connected, but not shown preselected in the picker or setup page that chose this run's agents (it
 * was not installed, so it was offered unticked) and not ticked there either. It stays in the record's connected
 * list so it is not read as turned off. A recorded agent that was shown preselected and unticked is turned off,
 * so it is not returned.
 */
export function recordedAgentsNotPreselected(
  prior: AgentRecord | null,
  input: { known: readonly string[]; preselected: readonly string[]; selected: readonly string[] },
): string[] {
  if (!prior) return [];
  return prior.connected.filter(id =>
    input.known.includes(id) && !input.preselected.includes(id) && !input.selected.includes(id));
}

export interface QuickAgentSelection {
  /** Agent ids to connect, in detection order (kept agents first on a reinstall). */
  agents: string[];
  /** Agents detected now that this machine had never been offered: connected, and named ("Also connecting …"). */
  added: string[];
  /** Recorded as connected but no longer installed: not set up this run, named, and kept in the record. */
  missing: string[];
  /**
   * True when nothing was detected and Claude Code was chosen as the fallback. The fallback is a guess, not a
   * choice, so it is never written into the record (agentRecordToWrite's `guessed`).
   */
  fallback: boolean;
  /**
   * A reinstall with no record of what was turned off (an install made before the record existed). The quick
   * path then shows the agent picker once instead of guessing, and the record is written from that answer.
   */
  needsPicker: boolean;
}

/**
 * The agents a quick install connects.
 * - A record exists (whether or not the plugin files are still in place, e.g. after an uninstall or a deleted
 *   clone): what it connected, minus agents definitely uninstalled since (recordedAgentGone), plus agents detected
 *   now that it never saw. An agent it saw and did not connect is turned off and is never connected again here,
 *   not even as a fallback. When every recorded agent is gone, nothing is connected: the gone agents are named
 *   instead of guessing Claude Code or showing a picker with nothing ticked.
 * - No record, existing install: needsPicker, because "turned off" cannot be told apart from "new".
 * - No record, fresh install: every detected agent; with none detected, Claude Code (the picker's own fallback).
 */
export function quickInstallAgents(
  ides: IDEInfo[],
  input: { alreadyInstalled: boolean; record: AgentRecord | null },
): QuickAgentSelection {
  const known = new Set(ides.map(ide => ide.id));
  const detected = ides.filter(ide => ide.detected).map(ide => ide.id);
  const detectedNow = new Set(detected);
  const none = { agents: [], added: [], missing: [], fallback: false };
  const { record } = input;
  if (record) {
    const turnedOff = new Set([...record.detected.filter(id => !record.connected.includes(id)), ...(record.off ?? [])]);
    // Agents still installed are set up again; one definitely uninstalled since is named and left for a later run.
    const recorded = record.connected.filter(id => known.has(id));
    const missing = recorded.filter(id => recordedAgentGone(id, ides, record.detected));
    const kept = recorded.filter(id => !missing.includes(id));
    const seen = withDetectionGroups([...record.detected, ...record.connected]);
    const added = detected.filter(id => !seen.has(id) && !turnedOff.has(id));
    const agents = [...new Set([...kept, ...added])];
    if (agents.length) return { agents, added: kept.length ? added : [], missing, fallback: false, needsPicker: false };
    // Every recorded agent is uninstalled and nothing new is here: name them and connect nothing. A Claude Code
    // fallback would only be a guess on a machine whose choice is on record.
    if (missing.length) return { ...none, missing, needsPicker: false };
    // The record names no agent the catalog knows. Claude Code is the fallback (a guess, never recorded) unless it
    // was turned off; then there is nothing safe to pick, so ask.
    if (turnedOff.has('claude-code')) return { ...none, missing, needsPicker: true };
    return { agents: ['claude-code'], added: [], missing: [], fallback: true, needsPicker: false };
  }
  if (input.alreadyInstalled) return { ...none, needsPicker: true };
  if (detected.length) return { agents: detected, added: [], missing: [], fallback: false, needsPicker: false };
  return { agents: ['claude-code'], added: [], missing: [], fallback: true, needsPicker: false };
}

export function notConnectingMissingLine(labels: readonly string[]): string {
  const reconnect = labels.length === 1 ? 'It reconnects' : 'They reconnect';
  return `Skipping ${formatAgentList(labels)}: no longer installed. ${reconnect} when you install ${labels.length === 1 ? 'it' : 'them'} again and rerun this installer.`;
}

/** Settings only an account connection writes. Other CLOUD_SYNC_* keys have non-empty defaults. */
const ACCOUNT_SETTING_KEYS = [
  'CLAUDE_MEM_CLOUD_SYNC_TOKEN',
  'CLAUDE_MEM_CLOUD_SYNC_USER_ID',
  'CLAUDE_MEM_CLOUD_SYNC_HUB_URL',
  'CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID',
  'CLAUDE_MEM_PRO_MEMORY_KEY',
] as const;

/**
 * Whether saved settings show an earlier claude-mem setup even with the plugin files gone: a Cloud Sync
 * connection or a CMEM Pro memory key. Such a machine is never treated as fresh, so the Claude default
 * (which turns off sync and blanks the Pro settings) is never applied to it without asking.
 * `settings` must be the file as written, not merged with defaults; only the account keys count, and only
 * when non-empty, so a plain defaults file (device name, WS, batch size…) does not.
 */
export function hasSavedAccountSettings(settings: Record<string, unknown>): boolean {
  return ACCOUNT_SETTING_KEYS.some(key => {
    const value = settings[key];
    return typeof value === 'string' && value.trim().length > 0;
  });
}

const ANTHROPIC_CREDENTIAL_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] as const;

/**
 * Whether this machine holds a saved Anthropic API-key or gateway setup for the Claude provider: an auth method
 * other than subscription in settings, or an Anthropic key, base URL or token in ~/.claude-mem/.env or settings.
 * The Claude subscription default (useSubscriptionAuth) blanks all of these, so such a machine counts as an
 * existing setup with a saved Claude choice. Both inputs must be read without writing (file as written, .env read).
 */
export function hasSavedAnthropicCredentials(
  settings: Record<string, unknown>,
  env: Partial<Record<(typeof ANTHROPIC_CREDENTIAL_KEYS)[number], string>>,
): boolean {
  const method = settings.CLAUDE_MEM_CLAUDE_AUTH_METHOD;
  if (typeof method === 'string' && method.trim() && method.trim() !== 'subscription') return true;
  return ANTHROPIC_CREDENTIAL_KEYS.some(key => [env[key], settings[key]].some(value =>
    typeof value === 'string' && value.trim().length > 0));
}

/** A list of agents to set up, and whether it is a guess rather than a recorded choice. */
export interface AgentRefresh {
  agents: string[];
  /** Recorded agents no longer installed: not set up, named, and kept in the record. */
  missing: string[];
  /** True for a fallback list: agentRecordToWrite then writes nothing, so a guess never becomes a choice. */
  guessed: boolean;
}

/**
 * The fallback when a run has no recorded agents: refresh the shared Claude Code plugin (and an existing OpenCode
 * copy). Always marked as a guess. Every guessed list goes through here so no branch can forget the mark.
 */
export function guessedAgentRefresh(openCodeInstalled: boolean, missing: string[] = []): AgentRefresh {
  return { agents: openCodeInstalled ? ['claude-code', 'opencode'] : ['claude-code'], missing, guessed: true };
}

/**
 * What `update` refreshes: the recorded agents, minus those definitely uninstalled (recordedAgentGone), which are
 * reported as missing and stay in the record. Claude Code and agents detected through PATH or another agent are
 * always kept: an auto-update shell may trim PATH. Ids the catalog does not know are dropped.
 * A record refreshes only what it names: with its agents all gone, or none named at all, it refreshes nothing. It
 * is a choice, so the Claude Code guess is not used. Only a machine with no record is given the guessed refresh.
 */
export function recordedAgentRefresh(input: {
  recorded: readonly string[];
  /**
   * The record's `detected` list when the agents come from a record (installed-agents.json or a saved setup), or null
   * when this machine has no record at all.
   */
  recordedDetected: readonly string[] | null;
  /**
   * This run's detection, or null when it was skipped (an auto-update run, or a record with no agent that can be
   * counted as gone). Then every recorded agent is refreshed as before; setupIDEs skips an id it does not know.
   */
  ides: readonly IDEInfo[] | null;
  openCodeInstalled: boolean;
}): AgentRefresh {
  const { ides } = input;
  const known = ides ? new Set(ides.map(ide => ide.id)) : null;
  const recorded = [...new Set(input.recorded)].filter(id => !known || known.has(id));
  if (!recorded.length) {
    return input.recordedDetected ? { agents: [], missing: [], guessed: false } : guessedAgentRefresh(input.openCodeInstalled);
  }
  if (!ides) return { agents: recorded, missing: [], guessed: false };
  const recordedDetected = input.recordedDetected ?? [];
  const missing = recorded.filter(id => recordedAgentGone(id, ides, recordedDetected));
  return { agents: recorded.filter(id => !missing.includes(id)), missing, guessed: false };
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

/**
 * The provider the installer last finished setting up, kept in <data dir>/installer-provider.json.
 *
 * settings.json cannot answer "did the person choose this provider": a settings read on a fresh machine
 * writes the defaults file, and the default provider (`claude`, subscription auth) is exactly what the Claude
 * choice writes. So a run cancelled at the provider question would look, next time, like a saved Claude
 * choice. This marker is written only once the provider step has finished.
 */
export function providerMarkerPath(dataDir: string = resolveDataDir()): string {
  return join(dataDir, 'installer-provider.json');
}

export function readConfirmedProvider(path: string = providerMarkerPath()): string | null {
  if (!existsSync(path)) return null;
  try {
    const value = (JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>).provider;
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

export function writeConfirmedProvider(provider: string, path: string = providerMarkerPath()): boolean {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, `${JSON.stringify({ provider }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
    return true;
  } catch {
    try { unlinkSync(temp); } catch { /* the temp may not exist */ }
    return false;
  }
}

/**
 * The provider in settings.json that counts as the person's choice, or null. A non-default provider can only have
 * been chosen. The default one counts only when the installer recorded finishing it (readConfirmedProvider);
 * otherwise it may just be the defaults file, and the question is asked again.
 */
export function savedProviderChoice(input: {
  fileProvider: string | null;
  confirmedProvider: string | null;
  defaultProvider: string;
  /**
   * An existing install whose settings file holds a Cloud Sync or CMEM Pro account (hasSavedAccountSettings).
   * A defaults file never has those, so its default provider is a real choice, made before the marker existed.
   * Asking again would let the Claude answer blank that account.
   */
  accountInstalled?: boolean;
  /**
   * A saved Anthropic API-key or gateway setup (hasSavedAnthropicCredentials). It is a Claude choice even with no
   * provider in the file (older installers), and the Claude subscription default would wipe it.
   */
  claudeCredentials?: boolean;
}): string | null {
  if (!input.fileProvider) return input.claudeCredentials ? 'claude' : null;
  if (input.fileProvider !== input.defaultProvider) return input.fileProvider;
  if (input.accountInstalled || input.claudeCredentials) return input.fileProvider;
  return input.confirmedProvider === input.fileProvider ? input.fileProvider : null;
}

/**
 * What a saved provider is missing before it can run, or null when it can run.
 * - claude: subscription auth needs a Claude Code login; api-key auth an Anthropic key (or token); gateway auth its
 *   base URL (a gateway may take no token).
 * - codex: a Codex CLI ChatGPT login, the same check the observer makes.
 * - gemini / openrouter: their API key (missingKey, from the update flow's check).
 * - Anything else needs nothing the installer can check.
 */
export type ProviderGap =
  | 'api-key'
  | 'claude-login'
  | 'anthropic-key'
  | 'gateway-url'
  | 'codex-login';

/**
 * How each provider gap is worded: `warning` when the repair names it, `signIn` (login gaps only, which the
 * installer cannot fix) repeated in the closing lines.
 */
export const PROVIDER_GAP_WORDING: Record<ProviderGap, { warning: string; signIn?: string }> = {
  'api-key': { warning: 'The configured provider needs its missing API key to finish setup.' },
  'claude-login': {
    warning: 'Memory runs on your Claude account, which is not signed in here. Run `claude` and sign in (/login); memory starts after that.',
    signIn: 'Sign in to Claude Code to start memory: run `claude`, then /login.',
  },
  'anthropic-key': { warning: 'The configured Claude provider uses an Anthropic API key, which is missing.' },
  'gateway-url': { warning: 'The configured Claude provider uses a gateway whose URL is missing.' },
  'codex-login': {
    warning: 'Memory runs on Codex, which is not signed in here. Run `codex login` with your ChatGPT account; memory starts after that.',
    signIn: 'Sign in to Codex to start memory: run `codex login` with your ChatGPT account.',
  },
};

export function savedProviderReadiness(input: {
  provider: string;
  /** The update flow's missingProviderKey result for gemini / openrouter. */
  missingKey: boolean;
  claudeAuthMethod: InstallerClaudeAuthMethod;
  claudeLoggedIn: () => boolean;
  /** Anthropic credentials from ~/.claude-mem/.env and settings, read without writing. */
  anthropic: { apiKey: boolean; authToken: boolean; baseUrl: boolean };
  codexLoggedIn: () => boolean;
}): ProviderGap | null {
  if (input.missingKey) return 'api-key';
  if (input.provider === 'claude') {
    if (input.claudeAuthMethod === 'gateway') return input.anthropic.baseUrl ? null : 'gateway-url';
    if (input.claudeAuthMethod === 'api-key') return input.anthropic.apiKey || input.anthropic.authToken ? null : 'anthropic-key';
    return input.claudeLoggedIn() ? null : 'claude-login';
  }
  if (input.provider === 'codex') return input.codexLoggedIn() ? null : 'codex-login';
  return null;
}

/**
 * Why a run that asked for the quick path (`--quick`, `--choose-agents` or CLAUDE_MEM_QUICK_INSTALL) does not take
 * it, or null when it does or was not asked for.
 */
export function quickInstallRejectedReason(input: {
  /** `--quick` or CLAUDE_MEM_QUICK_INSTALL. */
  quickRequested: boolean;
  /** `--choose-agents` or CLAUDE_MEM_CHOOSE_AGENTS. */
  chooseAgentsRequested: boolean;
  interactive: boolean;
  update: boolean;
  setup: boolean;
  serverRuntime: boolean;
}): string | null {
  if (!input.quickRequested && !input.chooseAgentsRequested) return null;
  const why = !input.interactive ? 'this is not an interactive terminal'
    : input.update ? '`update` keeps its own flow'
      : input.setup ? '--setup keeps its own flow'
        : input.serverRuntime ? 'this machine uses the server runtime, whose setup can replace its saved URL or key'
          : !input.quickRequested ? '--choose-agents applies only with --quick or CLAUDE_MEM_QUICK_INSTALL=1'
            : null;
  return why && `Quick install is off for this run: ${why}.`;
}

/** InstallOptions' provider sources; Extract below turns a source that no longer exists there into a type error. */
type ProviderSource = NonNullable<InstallOptions['providerSource']>;

/**
 * A saved provider is always kept as `persisted`; one that cannot run yet is repaired (completeUpdateProviderSetup
 * with the ProviderGap), never switched. The Claude default is `default`.
 */
export type QuickProviderDecision =
  | { provider: string; source: Extract<ProviderSource, 'persisted'> }
  | { provider: 'claude'; source: Extract<ProviderSource, 'default'> }
  | null;

/**
 * The provider a quick install uses without asking, or null to ask as before.
 *
 * - A provider already saved on this machine, with its credentials present, is
 *   kept: re-running must not reset a working setup (the Claude branch of the
 *   provider step blanks Cloud Sync and a CMEM Pro key).
 * - A saved provider that cannot run (its key or login is missing, see
 *   savedProviderReadiness) is kept too, and only its missing key or login is
 *   asked for. It is never swapped for another, and Cloud Sync is never touched.
 * - An existing install with no saved provider (older installers did not save
 *   one) is asked too, for the same reason: it may hold sync or CMEM settings.
 * - Otherwise, on a fresh install where Claude Code is installed, signed in and
 *   being connected, memory runs on the person's logged-in Claude account: no key, no
 *   claude-mem account. This is the same default non-interactive installs use.
 * - Otherwise there is no safe zero-question default (Codex, Gemini, OpenRouter
 *   and CMEM Pro all need a sign-in or a key), so the existing question stays.
 *
 * `selectedAgents` must be the final selection, after any picker.
 */
export function quickInstallProvider(input: {
  persistedProvider: string | null;
  alreadyInstalled: boolean;
  selectedAgents: readonly string[];
  claudeCodeDetected: boolean;
  /** A Claude Code login (credentials file, signed-in account or OAuth token), not just a `claude` binary. */
  claudeLoggedIn: boolean;
}): QuickProviderDecision {
  if (input.persistedProvider) {
    return { provider: input.persistedProvider, source: 'persisted' };
  }
  if (input.alreadyInstalled) return null;
  if (input.claudeCodeDetected && input.claudeLoggedIn && input.selectedAgents.includes('claude-code')) {
    return { provider: 'claude', source: 'default' };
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
  /** Agents whose setup succeeded. */
  agentLabels: readonly string[];
  /** Agents whose setup failed: named on their own line, never as working. */
  failedAgentLabels?: readonly string[];
  /** Connected but not installed on this machine yet: never named as working. */
  pendingAgentLabels?: readonly string[];
  /** The saved provider still needs a sign-in the installer cannot do: memory is not working until it is done. */
  signInLine?: string;
  workerHeadline: string;
  /** The worker answered ready (not merely starting). */
  workerOk: boolean;
  cloudSyncConfigured: boolean;
  cloudSyncTrialUrl: string;
}): string[] {
  const failed = input.failedAgentLabels ?? [];
  const pending = input.pendingAgentLabels ?? [];
  const failedLine = [
    ...(failed.length
      ? [`Setup did not finish for ${formatAgentList(failed)}; see the warning above, then run npx claude-mem install again.`]
      : []),
    ...(pending.length ? [`${formatAgentList(pending)} ${pending.length === 1 ? 'connects' : 'connect'} once installed.`] : []),
  ];
  const privacy = input.cloudSyncConfigured
    ? 'Saved memories sync across your connected agents and devices.'
    : 'Everything stays in ~/.claude-mem on this machine; cmem.ai receives nothing unless you sign in. Telemetry is separate: npx claude-mem telemetry.';
  const signIn = input.signInLine ? [input.signInLine] : [];
  if (!input.workerOk || !input.agentLabels.length || signIn.length) return [input.workerHeadline, ...signIn, ...failedLine, '', privacy];
  const lines = [
    memoryWorkingLine(input.agentLabels),
    ...failedLine,
    'It builds as you work; from your next session in a project, your agent starts with what it learned.',
    input.workerHeadline,
    '',
    'Bring in your last 30 days of chats so memory is not empty today:',
    '  npx claude-mem import chats --workspace   (run in a project folder; free preview, add --apply to import)',
    '',
    privacy,
  ];
  if (!input.cloudSyncConfigured) {
    lines.push(`Optional: Cloud Sync brings this memory to your other machines. ${input.cloudSyncTrialUrl}`);
  }
  return lines;
}
