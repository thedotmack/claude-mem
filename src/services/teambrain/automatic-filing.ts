import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import type { ParsedObservation } from '../../sdk/parser.js';
import { teamCategories } from '../../shared/team-categories.js';
import { starterFolders, type FolderCatalog } from '../../shared/team-folder-catalog.js';
import { isTeamProject, readTeamApps, writeTeamApps, type TeamApps } from '../../shared/team-apps.js';
import { isTempOrFixtureFolder } from '../../shared/team-sharing.js';
import {
  fetchTeamBrainStatus, teamBrainConnection,
  type TeamBrainConnection, type TeamBrainMembership, type TeamBrainResult,
} from '../../shared/teambrain.js';
import { SettingsDefaultsManager, type SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { expandHome } from '../../shared/expand-home.js';
import { GIT_PROBE_TIMEOUT_MS } from '../../shared/git-probe-timeout.js';
import { mcpAppFromTool } from '../../shared/mcp-app.js';
import { claudeMemToolName, isExplicitMemoryWrite, isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';
import { isTopOfMindReobservation } from '../../shared/top-of-mind-reobserve.js';
import { findSecretSpans, getRedactionConfig, hasRedactionMarker, redactSensitive } from '../../utils/redaction.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { matchProjectEnvironment, parseProjectEnvironments } from '../../utils/project-environments.js';
import { parseOriginUrlToSlug } from '../../utils/project-name.js';
import { locateGitRepository } from '../../utils/git-head.js';
import { logger } from '../../utils/logger.js';
import { mcpNames } from './team-app-gate.js';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import type { PendingMessageWithId } from '../worker-types.js';

const words = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const settings = () => SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });

const STATUS_CACHE_TTL_MS = 20_000;
const MAX_QUEUED_FILING_JOBS = 64;
const MAX_REMOTE_CACHE_ENTRIES = 256;

const CANONICAL_GIT_HOSTS = new Set([
  'github.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com', 'ssh.dev.azure.com', 'codeberg.org',
]);

const BLOCKED_ORG_WORDS = new Set([
  'private', 'personal', 'unknown', 'unknown project', 'home', 'default',
  'my work', 'top of mind', 'dev', 'test', 'tests', 'work', 'docs', 'notes', 'scratch', 'tmp', 'temp',
]);

const BLOCKED_HOST_SERVERS = new Set([
  'claude-in-chrome', 'claude-browser', 'computer-use', 'cua-repl',
  'claude-code-ios-simulator', 'claude-code-remote', 'teambrain', 'claude-mem', 'cmem',
]);

const ECHO_OR_PERSONAL_TOOLS = new Set([
  'team_search', 'team_brief', 'top_of_mind', 'top_of_mind_mark',
  'work_state_read', 'work_state_write', 'save_memory',
  'teambrain_ask', 'teambrain_standup', 'teambrain_inbox',
  'teambrain_memory_search', 'teambrain_memory_detail', 'teambrain_team_pulse',
  'teambrain_whos_active', 'teambrain_check_overlap', 'teambrain_focus',
  'teambrain_status', 'teambrain_tasks',
]);

const SHAREABLE_TYPES = new Set(['decision', 'feature', 'bugfix', 'refactor', 'discovery', 'change']);
const CJK_SCRIPT = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;

const SENSITIVE_TEXT = /[\r\n]|<\/(?:[a-z][a-z0-9_-]*)\s*>|<\s*(?:private|script|style|iframe|redacted|observation|summary|system)\b[^>]*>|\b(private|personal|restricted|confidential|secret|password|credentials?|tokens?|transcript|meeting|medical|payroll|salary|passport|ssn|bank|api[ _-]?key)\b/i;
const EMAIL_ADDRESS = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
const LOCAL_PRIVATE_PATH = /(?:^|[\s"'`(])(?:~\/|\/(?:Users|home|private|etc|var)\/|[A-Za-z]:\\)/;
const FORMATTED_PII = /\d{7}|\b\d{3}[- ]\d{2}[- ]\d{4}\b|(?:^|[^\d])(?:\+?\d{1,3}[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}(?:$|[^\d])|\b(?:\d{4}[- ]){3}\d{1,4}\b|\b\d{4}[- ]\d{6}[- ]\d{5}\b|\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;

export interface CanonicalGitRemote {
  host: string;
  ownerSegments: string[];
  ownerPath: string;
  repo: string;
}

/**
 * Parse a git remote URL into canonical host + full owner subgroup path + repo.
 * Preserves intermediate GitLab/Azure subgroups instead of truncating to the last two segments.
 */
export function parseCanonicalGitRemote(url: string): CanonicalGitRemote | null {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return null;
  if (/^file:/i.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('.')
    || trimmed.startsWith('~') || trimmed.startsWith('\\\\') || /^[a-z]:[\\/]/i.test(trimmed)) {
    return null;
  }
  const cleaned = trimmed.replace(/\/+$/, '').replace(/\.git$/i, '');
  const urlMatch = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^/@\s]+@)?(\[[^\]]+\]|[^/:?\s]+)(?::\d+)?\/(.+)$/i);
  const scpMatch = urlMatch ? null : cleaned.match(/^(?:[^/@\s]+@)?(\[[^\]/\s]+\]|[^:/\s[\]]+):(?!\/\/)(.+)$/);
  const rawHost = (urlMatch?.[1] ?? scpMatch?.[1])?.toLowerCase();
  const pathPart = urlMatch?.[2] ?? scpMatch?.[2];
  if (!rawHost || !pathPart) return null;

  let segments = pathPart.split('/').map(segment => {
    try { return decodeURIComponent(segment).trim(); } catch { return segment.trim(); }
  }).filter(segment => segment && segment !== '_git');

  if (rawHost === 'ssh.dev.azure.com' && segments[0]?.toLowerCase() === 'v3') {
    segments = segments.slice(1);
  }
  if (segments.length < 2) return null;
  const ownerSegments = segments.slice(0, -1);
  const repo = segments[segments.length - 1];
  if (!repo || ownerSegments.some(s => !s)) return null;
  return { host: rawHost, ownerSegments, ownerPath: ownerSegments.join('/'), repo };
}

function isInternalOrBlockedProject(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (isTempOrFixtureFolder(trimmed)) return true;
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some(seg => /^__.*__$/.test(seg) || seg.startsWith('__'))) return true;
  if (BLOCKED_ORG_WORDS.has(words(trimmed))) return true;
  return false;
}

function normalizeOrgPath(value: string): string {
  return value.split('/').map(words).filter(Boolean).join('/');
}

const remoteUrlCache = new Map<string, { stamp: string | null; url: string | null }>();

function readGitOriginUrl(cwd: string): string | null {
  const expanded = expandHome(cwd);
  const repo = locateGitRepository(expanded);
  if (!repo) return null;
  let stamp: string | null = null;
  try {
    const stat = statSync(path.join(repo.commonDir, 'config'));
    stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    stamp = null;
  }
  const cacheKey = repo.commonDir;
  const cached = remoteUrlCache.get(cacheKey);
  if (cached && cached.stamp === stamp) return cached.url;
  let url: string | null = null;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: expanded, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true, timeout: GIT_PROBE_TIMEOUT_MS, killSignal: 'SIGKILL',
    }).trim() || null;
  } catch {
    url = null;
  }
  if (remoteUrlCache.size >= MAX_REMOTE_CACHE_ENTRIES) {
    remoteUrlCache.delete(remoteUrlCache.keys().next().value!);
  }
  remoteUrlCache.set(cacheKey, { stamp, url });
  return url;
}

/**
 * Require explicit verified org scope before automatic filing can match a team:
 * 1) Explicit CLAUDE_MEM_PROJECT_ENVIRONMENTS match for the project/cwds, OR
 * 2) Verified git-remote mode with canonical host + full org/subgroup path.
 * Bare local folder basenames in default 'path' mode never match.
 */
function resolveVerifiedOrg(
  source: string,
  batch: PendingMessageWithId[],
  config: SettingsDefaults,
): string | null {
  if (isInternalOrBlockedProject(source)) return null;
  const cwds = [...new Set(batch.map(m => m.cwd?.trim()).filter((c): c is string => Boolean(c)))];

  // 1) Explicit CLAUDE_MEM_PROJECT_ENVIRONMENTS declaration.
  const rawEnvs = process.env.CLAUDE_MEM_PROJECT_ENVIRONMENTS ?? config.CLAUDE_MEM_PROJECT_ENVIRONMENTS;
  const envs = parseProjectEnvironments(rawEnvs);
  if (envs.length > 0) {
    const matchingEnv = envs.find(env => env.name === source);
    if (matchingEnv) {
      const cwdsMatchEnv = cwds.length === 0
        || cwds.every(cwd => matchProjectEnvironment(expandHome(cwd), [matchingEnv]) !== null);
      if (cwdsMatchEnv) {
        const parts = source.split('/').filter(Boolean);
        const orgCandidate = parts.length >= 2 ? parts.slice(0, -1).map(words).join('/') : words(source);
        return orgCandidate && !BLOCKED_ORG_WORDS.has(orgCandidate) ? orgCandidate : null;
      }
    }
  }

  // 2) Verified git-remote mode only — never match bare folder names in default 'path' mode.
  const mode = String(process.env.CLAUDE_MEM_PROJECT_NAME_SOURCE ?? config.CLAUDE_MEM_PROJECT_NAME_SOURCE ?? 'path')
    .trim().toLowerCase();
  if (mode !== 'git-remote') return null;
  if (!source.includes('/')) return null;

  if (cwds.length > 0) {
    let verifiedHost: string | null = null;
    let verifiedOwner: string | null = null;
    for (const cwd of cwds) {
      const remoteUrl = readGitOriginUrl(cwd);
      const parsed = remoteUrl ? parseCanonicalGitRemote(remoteUrl) : null;
      if (!parsed || !CANONICAL_GIT_HOSTS.has(parsed.host)) return null;
      const derivedSlug = parseOriginUrlToSlug(remoteUrl!);
      const fullSlug = `${parsed.ownerPath}/${parsed.repo}`;
      const lowerSource = source.toLowerCase();
      if (derivedSlug?.toLowerCase() !== lowerSource
        && fullSlug.toLowerCase() !== lowerSource
        && `${parsed.host}/${fullSlug}`.toLowerCase() !== lowerSource) {
        return null;
      }
      const ownerKey = parsed.ownerSegments.map(words).join('/');
      if (!ownerKey || parsed.ownerSegments.some(seg => !words(seg)) || BLOCKED_ORG_WORDS.has(ownerKey)) return null;
      if (verifiedHost === null) {
        verifiedHost = parsed.host;
        verifiedOwner = ownerKey;
      } else if (verifiedHost !== parsed.host || verifiedOwner !== ownerKey) {
        return null;
      }
    }
    return verifiedOwner;
  }

  // When cwd is absent in git-remote mode, still require an explicit org/repo slug
  // (never a bare basename) and preserve any host/subgroup prefix without truncating.
  const segments = source.split('/').filter(Boolean);
  if (segments.length < 2) return null;
  let ownerSegments: string[];
  if (segments.length >= 3 && segments[0].includes('.')) {
    if (!CANONICAL_GIT_HOSTS.has(segments[0].toLowerCase())) return null;
    ownerSegments = segments.slice(1, -1);
  } else {
    ownerSegments = segments.slice(0, -1);
  }
  if (!ownerSegments.length || ownerSegments.some(seg => !words(seg))) return null;
  const orgKey = ownerSegments.map(words).join('/');
  return orgKey && !BLOCKED_ORG_WORDS.has(orgKey) ? orgKey : null;
}

export function isDisallowedAutoFilingTool(toolName: string, platform: string): boolean {
  const trimmed = toolName.trim();
  if (!trimmed) return true;
  if (claudeMemToolName(trimmed) !== null) return true;
  if (isRecursiveMemoryTool(trimmed) || isExplicitMemoryWrite(trimmed) || isTopOfMindReobservation(trimmed)) return true;
  if (mcpAppFromTool(trimmed, mcpNames(), platform) !== null) return true;

  const lower = trimmed.toLowerCase();
  if (ECHO_OR_PERSONAL_TOOLS.has(lower)) return true;
  if (lower.startsWith('browser_') || lower.startsWith('computer_use') || lower.startsWith('claude_in_chrome')) return true;

  const parts = lower.split('__');
  if (parts.length >= 2) {
    const server = (parts[0] === 'mcp' ? parts[1] : parts[0]).replace(/[_\s]+/g, '-');
    const tool = parts[parts.length - 1];
    if (BLOCKED_HOST_SERVERS.has(server) || ECHO_OR_PERSONAL_TOOLS.has(tool)) return true;
  }
  return false;
}

function containsSensitiveOrSecret(text: string): boolean {
  const normalized = text.normalize('NFKC');
  if (SENSITIVE_TEXT.test(normalized) || EMAIL_ADDRESS.test(normalized)
    || LOCAL_PRIVATE_PATH.test(normalized) || FORMATTED_PII.test(normalized)) {
    return true;
  }
  if (hasRedactionMarker(normalized) || findSecretSpans(normalized).length > 0) return true;
  const customPatterns = getRedactionConfig().customPatterns;
  const result = redactSensitive(normalized, { enabled: true, genericEnabled: true, customPatterns });
  return Object.keys(result.counts).length > 0;
}

function hasShareableShape(note: ParsedObservation): boolean {
  const title = note.title?.trim();
  const subtitle = note.subtitle?.trim() ?? '';
  if (!title || title.length > 160 || subtitle.length > 240 || !SHAREABLE_TYPES.has(note.type)) return false;
  if (containsSensitiveOrSecret(title) || (subtitle && containsSensitiveOrSecret(subtitle))) return false;
  if (note.narrative && hasRedactionMarker(note.narrative)) return false;
  if (Array.isArray(note.facts) && note.facts.some(f => typeof f === 'string' && hasRedactionMarker(f))) return false;
  return true;
}

// Only the bounded, generated title and subtitle may leave the source project. Folder
// names and phrases are data, never extra instructions to the observer.
export function matchFolder(note: ParsedObservation, folders: FolderCatalog['folders']): number {
  if (!hasShareableShape(note)) return -1;
  const title = note.title!.trim();
  const subtitle = note.subtitle?.trim() ?? '';
  const text = ' ' + words(title) + ' ';
  const detail = ' ' + words(subtitle) + ' ';
  let best = -1, score = 0;
  folders.forEach((folder, i) => {
    const phrases = [...new Set([folder.name, ...folder.terms].map(words))];
    const points = phrases.reduce((total, term) => {
      if (!term) return total;
      const needle = CJK_SCRIPT.test(term) ? term : ' ' + term + ' ';
      return total + ([text, detail].some(field => field.includes(needle)) ? term.split(' ').length : 0);
    }, 0);
    if (points > score) { best = i; score = points; }
    else if (points === score) best = -1;
  });
  if (score) return best;
  const fallback = { decision: 'decisions', feature: 'product', bugfix: 'engineering', refactor: 'engineering' };
  return folders.findIndex(f => Object.hasOwn(fallback, note.type)
    && f.id === fallback[note.type as keyof typeof fallback] && f.name.toLowerCase() === f.id);
}

// Brief TTL cache + in-flight coalescing for GET /api/teambrain/cli/status so
// bursts of turns do not pay an HTTP round-trip on every observation batch.
const statusCache = new Map<string, { expiresAt: number; value: TeamBrainMembership[] }>();
const inFlightStatus = new Map<string, Promise<TeamBrainResult<TeamBrainMembership[]>>>();

export function resetTeamOutcomeStatusCache(): void {
  statusCache.clear();
  inFlightStatus.clear();
}

async function cachedTeamBrainStatus(
  connection: TeamBrainConnection,
  checkedAt: number,
): Promise<TeamBrainResult<TeamBrainMembership[]>> {
  const key = `${connection.teambrainUrl}\0${connection.syncUserId}\0${connection.syncToken}\0${checkedAt}`;
  const now = Date.now();
  const cached = statusCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { ok: true, value: cached.value };
  }
  const existing = inFlightStatus.get(key);
  if (existing) return existing;
  const pending = fetchTeamBrainStatus(connection, 3000, true).then(result => {
    inFlightStatus.delete(key);
    if (result.ok) {
      statusCache.set(key, { expiresAt: Date.now() + STATUS_CACHE_TTL_MS, value: result.value });
    }
    return result;
  }, error => {
    inFlightStatus.delete(key);
    throw error;
  });
  inFlightStatus.set(key, pending);
  return pending;
}

function pruneCategoryEnrollment(teamId: string, expectedSince: number): void {
  const current = readTeamApps();
  if (!current?.categoryEnrollment || current.categoryEnrollment[teamId]?.since !== expectedSince) return;
  const { [teamId]: _removed, ...remaining } = current.categoryEnrollment;
  const next: TeamApps = Object.keys(remaining).length > 0
    ? { ...current, categoryEnrollment: remaining }
    : (() => { const { categoryEnrollment: _dropped, ...rest } = current; return rest; })();
  writeTeamApps(next);
}

function isBatchExcluded(source: string, batch: PendingMessageWithId[], excluded: unknown): boolean {
  if (isProjectExcluded(source, excluded)) return true;
  return batch.some(m => Boolean(m.cwd) && isProjectExcluded(m.cwd!, excluded));
}

/** Only new, committed observations from an enrolled workspace. No provider
 * call, replay, history scan or full transcript on this path. */
export async function fileTeamOutcomes(
  db: DatabaseManager, source: string, platform: string,
  batch: PendingMessageWithId[], notes: ParsedObservation[],
): Promise<void> {
  if (!notes.length || !batch.length || batch.some(m => m.type !== 'observation' || !m.tool_name
    || (m.captureProject && m.captureProject !== source) || m.mediaRefs?.length
    || m.mcpToolName || isDisallowedAutoFilingTool(m.tool_name, platform))) return;

  // Pre-filter candidates locally before reading remote status.
  const shareableNotes = notes.filter(hasShareableShape);
  if (!shareableNotes.length) return;

  const local = readTeamApps();
  if (!local?.categoryEnrollment || !local.checkedAt) return;
  const start = settings();
  const connection = teamBrainConnection(start);
  if (!connection || isBatchExcluded(source, batch, start.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;

  const org = resolveVerifiedOrg(source, batch, start);
  if (!org) return;

  const eligible = Object.entries(local.categoryEnrollment).filter(([, e]) =>
    e.origin === connection.teambrainUrl && e.user === connection.syncUserId && normalizeOrgPath(e.name) === org);
  if (eligible.length !== 1) return;
  const [id, enrollment] = eligible[0];
  if (!local.teamProjects?.[id]?.length || batch.some(m => !(m._originalTimestamp >= enrollment.since))) return;

  const status = await cachedTeamBrainStatus(connection, local.checkedAt);
  if (!status.ok) return;

  const finish = settings();
  const current = teamBrainConnection(finish);
  const latest = readTeamApps();
  if (!current || current.syncToken !== connection.syncToken || current.syncUserId !== connection.syncUserId
    || current.teambrainUrl !== connection.teambrainUrl || isBatchExcluded(source, batch, finish.CLAUDE_MEM_EXCLUDED_PROJECTS)
    || !latest?.checkedAt || latest.categoryEnrollment?.[id]?.since !== enrollment.since || !latest.teamProjects?.[id]?.length) return;

  const team = status.value.find(t => t.id === id);
  if (!team || !team.broadcasting || !team.projects?.length) {
    pruneCategoryEnrollment(id, enrollment.since);
    return;
  }
  const ambiguous = status.value.some(t => t.id !== id && normalizeOrgPath(t.name) === org);
  if (ambiguous || status.value.some(t => t.broadcasting && isTeamProject(t.projects, source))) return;

  const folders = team.folderCatalog?.folders ?? starterFolders;
  const keys = teamCategories(connection.teambrainUrl, team);
  let insertedAny = false;
  for (const note of shareableNotes) {
    const key = keys[matchFolder(note, folders)];
    if (!key || !team.projects.includes(key) || isProjectExcluded(key, finish.CLAUDE_MEM_EXCLUDED_PROJECTS)
      || status.value.some(t => t.id !== id && t.broadcasting && isTeamProject(t.projects, key))) continue;
    const store = db.getSessionStore();
    const session = store.getOrCreateManualSession(key, platform);
    const saved = store.storeObservation(session, key, {
      title: note.title!.trim(), type: note.type, subtitle: note.subtitle?.trim() || null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    });
    if (saved.inserted) insertedAny = true;
  }
  if (insertedAny) db.getCloudSync()?.notify();
}

// Bounded serial background queue so automatic filing never stalls the observer
// response pipeline, SSE broadcasts, or SessionManager turn pacing.
const filingQueue: Array<() => Promise<void>> = [];
let filingDrain: Promise<void> | null = null;

function drainFilingQueue(): Promise<void> {
  if (!filingDrain) {
    filingDrain = (async () => {
      while (filingQueue.length > 0) {
        const job = filingQueue.shift()!;
        try {
          await job();
        } catch {
          logger.warn('DB', 'Could not file TeamBrain outcomes. Original observations were saved.');
        }
      }
    })().finally(() => {
      filingDrain = null;
      if (filingQueue.length > 0) drainFilingQueue();
    });
  }
  return filingDrain;
}

export function enqueueTeamOutcomes(
  db: DatabaseManager, source: string, platform: string,
  batch: PendingMessageWithId[], notes: ParsedObservation[],
): void {
  if (!notes.length || !batch.length) return;
  if (filingQueue.length >= MAX_QUEUED_FILING_JOBS) {
    logger.debug('DB', 'TeamBrain auto-filing queue full; skipping oldest pending batch');
    filingQueue.shift();
  }
  const batchCopy = [...batch];
  const notesCopy = [...notes];
  filingQueue.push(() => fileTeamOutcomes(db, source, platform, batchCopy, notesCopy));
  void drainFilingQueue();
}

/** Wait for all queued background auto-filing tasks to settle (primarily for tests). */
export async function flushTeamOutcomes(): Promise<void> {
  while (filingDrain || filingQueue.length > 0) {
    await (filingDrain ?? drainFilingQueue());
  }
}
