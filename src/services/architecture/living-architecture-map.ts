import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, relative, resolve, sep } from 'path';
import { redactSensitiveContent } from '../integrations/pinpoint-bridge.js';

export interface RuntimeCallEdge {
  from: string;
  to: string;
  file?: string;
  line?: number;
  count?: number;
}

export interface RuntimeCallPathInput {
  project: string;
  entryPoint: string;
  endpoint?: string;
  /** Ordered hops observed in one execution path (repeated hops preserved). */
  hops: string[];
  edges?: RuntimeCallEdge[];
  files?: string[];
  invariant?: string;
  updatedAt?: string;
  /** Pre-computed per-entry source file SHA-256 hashes (preserved across merges). */
  sourceHashes?: Record<string, string>;
  /** Pre-computed commit SHA for this observation/entry. */
  commitSha?: string;
}

export interface CallPathEvidence {
  hops: string[];
  sourceHashes: Record<string, string>;
  commitSha?: string;
  lastSeenAt: string;
}

export interface ArchitectureEntryMap {
  key: string;
  project: string;
  entryPoint: string;
  endpoint?: string;
  /** Distinct observed call paths (never flattened across unrelated branches). */
  callPaths: string[][];
  /** Per-path file hashes and commit SHAs so older retained paths never appear falsely fresh. */
  pathEvidence: CallPathEvidence[];
  edges: RuntimeCallEdge[];
  files: string[];
  /** Per-entry file SHA-256 hashes captured when this entry was recorded/updated. */
  sourceHashes: Record<string, string>;
  /** Per-entry commit SHA captured when this entry was recorded/updated. */
  commitSha?: string;
  observationCount: number;
  lastSeenAt: string;
}

export interface LivingArchitectureMap {
  version: 2;
  project: string;
  entries: ArchitectureEntryMap[];
  /** Aggregate view of tracked source hashes (entry-level hashes are authoritative). */
  sourceHashes: Record<string, string>;
  verifiedInvariants?: string[];
  commitSha?: string;
  generatedAt: string;
}

export type MapStalenessReason =
  | 'fresh'
  | 'source_hash_changed'
  | 'source_file_missing'
  | 'commit_sha_changed'
  | 'both_changed';

export interface EntryStalenessResult {
  key: string;
  stale: boolean;
  reason: MapStalenessReason;
  changedFiles: string[];
  missingFiles: string[];
  expectedCommitSha?: string;
  currentCommitSha?: string;
}

export interface MapStalenessResult {
  stale: boolean;
  reason: MapStalenessReason;
  changedFiles: string[];
  missingFiles: string[];
  expectedCommitSha?: string;
  currentCommitSha?: string;
  /** Per-entry staleness keyed by `entry.key`. */
  entryResults: Record<string, EntryStalenessResult>;
}

export interface MergeArchitectureMapOptions {
  repoDir?: string;
  existingMap?: LivingArchitectureMap;
  commitSha?: string;
  invariants?: string[];
  now?: () => string;
}

export interface DetectMapStalenessOptions {
  /** Pre-resolved git HEAD commit SHA (avoids spawning git on hot HTTP paths). */
  currentCommitSha?: string;
}

function normalizePosixPath(filePath: string, repoDir?: string): string {
  let target = filePath.trim();
  if (repoDir && isAbsolute(target)) {
    target = relative(resolve(repoDir), resolve(target));
  }
  return target.split(sep).join('/').replace(/^\.\//, '');
}

function isPathInsideRoot(root: string, candidatePath: string): boolean {
  const rel = relative(root, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function entryKey(project: string, entryPoint: string, endpoint?: string): string {
  // Preserve target case so case-sensitive routes/functions (e.g. GET /Users vs GET /users) stay distinct.
  const target = endpoint?.trim() || entryPoint.trim();
  return `${project.trim().toLowerCase()}::${target}`;
}

function appendUniqueStrings(target: string[], additions: Iterable<string>): void {
  const seen = new Set(target);
  for (const item of additions) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    target.push(trimmed);
  }
}

function normalizePathHops(hops: readonly string[]): string[] {
  return hops.map(h => h.trim()).filter(Boolean);
}

function upsertPathEvidence(
  target: CallPathEvidence[],
  hops: readonly string[],
  sourceHashes: Record<string, string>,
  commitSha: string | undefined,
  seenAt: string,
): void {
  const cleaned = normalizePathHops(hops);
  if (cleaned.length === 0) return;
  const sig = cleaned.join('\0');
  const existingIdx = target.findIndex(item => item.hops.join('\0') === sig);
  const record: CallPathEvidence = {
    hops: cleaned,
    sourceHashes: { ...sourceHashes },
    ...(commitSha ? { commitSha } : {}),
    lastSeenAt: seenAt,
  };
  if (existingIdx >= 0) {
    target[existingIdx] = record;
  } else {
    target.push(record);
  }
}

function mergeEdges(existing: RuntimeCallEdge[], incoming: RuntimeCallEdge[], repoDir?: string): RuntimeCallEdge[] {
  const byKey = new Map<string, RuntimeCallEdge>();
  for (const edge of [...existing, ...incoming]) {
    const from = edge.from.trim();
    const to = edge.to.trim();
    if (!from || !to) continue;
    const key = `${from}->${to}`;
    const normalizedFile = edge.file ? normalizePosixPath(edge.file, repoDir) : undefined;
    const count = edge.count && edge.count > 0 ? edge.count : 1;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        from,
        to,
        ...(normalizedFile ? { file: normalizedFile } : {}),
        ...(edge.line !== undefined ? { line: edge.line } : {}),
        count,
      });
    } else {
      prev.count = (prev.count ?? 1) + count;
      if (!prev.file && normalizedFile) prev.file = normalizedFile;
      if (prev.line === undefined && edge.line !== undefined) prev.line = edge.line;
    }
  }
  return [...byKey.values()];
}

export function computeFileSha256(filePath: string): string {
  const buf = readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export function collectSourceHashes(repoDir: string, files: Iterable<string>): Record<string, string> {
  const root = resolve(repoDir);
  const normalizedFiles = [...new Set([...files].map(f => normalizePosixPath(f, root)).filter(Boolean))].sort();
  const hashes: Record<string, string> = {};
  for (const relPath of normalizedFiles) {
    if (relPath.startsWith('..') || isAbsolute(relPath)) continue;
    const fullPath = resolve(root, relPath);
    if (!isPathInsideRoot(root, fullPath)) continue;
    if (!existsSync(fullPath)) continue;
    try {
      hashes[relPath] = computeFileSha256(fullPath);
    } catch {
      // Unreadable entry (e.g. directory); omit from sourceHashes
    }
  }
  return hashes;
}

export function readGitHeadSha(repoDir: string): string | undefined {
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{7,64}$/i.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Merges distilled runtime call paths per `(project, endpoint/entry)` into a
 * compact architecture map:
 * - Distinct call paths (`A -> B -> C` vs `A -> B -> D`) are kept separate.
 * - Source hashes and commit SHAs are tracked PER ENTRY so updating endpoint B
 *   never silently refreshes stale hashes on endpoint A.
 */
export function mergeRuntimeCallPaths(
  project: string,
  paths: RuntimeCallPathInput[],
  options: MergeArchitectureMapOptions = {},
): LivingArchitectureMap {
  const nowIso = (options.now ?? (() => new Date().toISOString()))();
  const entriesByKey = new Map<string, ArchitectureEntryMap>();

  if (options.existingMap) {
    for (const existing of options.existingMap.entries) {
      const copiedEvidence: CallPathEvidence[] = Array.isArray(existing.pathEvidence) && existing.pathEvidence.length > 0
        ? existing.pathEvidence.map(pe => ({
            hops: [...pe.hops],
            sourceHashes: { ...(pe.sourceHashes ?? {}) },
            ...(pe.commitSha ? { commitSha: pe.commitSha } : {}),
            lastSeenAt: pe.lastSeenAt,
          }))
        : existing.callPaths.map(p => ({
            hops: [...p],
            sourceHashes: { ...(existing.sourceHashes ?? {}) },
            ...(existing.commitSha ? { commitSha: existing.commitSha } : {}),
            lastSeenAt: existing.lastSeenAt,
          }));
      entriesByKey.set(existing.key, {
        ...existing,
        callPaths: copiedEvidence.map(pe => [...pe.hops]),
        pathEvidence: copiedEvidence,
        edges: existing.edges.map(e => ({ ...e })),
        files: [...existing.files],
        sourceHashes: { ...(existing.sourceHashes ?? {}) },
      });
    }
  }

  let latestCommitSha: string | undefined = options.existingMap?.commitSha;
  let cachedGitHeadSha: string | null = null;
  const resolveHeadSha = (): string | undefined => {
    if (options.commitSha) return options.commitSha;
    if (!options.repoDir) return undefined;
    if (cachedGitHeadSha === null) {
      cachedGitHeadSha = readGitHeadSha(options.repoDir) ?? '';
    }
    return cachedGitHeadSha || undefined;
  };

  for (const input of paths) {
    const effectiveProject = input.project.trim() || project;
    const entryPoint = input.entryPoint.trim();
    const endpoint = input.endpoint?.trim() || undefined;
    if (!entryPoint && !endpoint) continue;

    const key = entryKey(effectiveProject, entryPoint || endpoint!, endpoint);
    const derivedFiles = [
      ...(input.files ?? []),
      ...(input.edges ?? []).map(e => e.file).filter((f): f is string => Boolean(f)),
    ].map(f => normalizePosixPath(f, options.repoDir));

    // Only hash the files touched by THIS observation/entry; never re-hash unrelated entries.
    const entryInputHashes = input.sourceHashes
      ? { ...input.sourceHashes }
      : (options.repoDir ? collectSourceHashes(options.repoDir, derivedFiles) : {});
    const entryCommitSha = input.commitSha ?? resolveHeadSha();
    if (entryCommitSha) latestCommitSha = entryCommitSha;

    const seenAt = input.updatedAt ?? nowIso;
    const existing = entriesByKey.get(key);
    if (!existing) {
      const pathEvidence: CallPathEvidence[] = [];
      upsertPathEvidence(pathEvidence, input.hops, entryInputHashes, entryCommitSha, seenAt);
      const files: string[] = [];
      appendUniqueStrings(files, derivedFiles);
      entriesByKey.set(key, {
        key,
        project: effectiveProject,
        entryPoint: entryPoint || endpoint!,
        ...(endpoint ? { endpoint } : {}),
        callPaths: pathEvidence.map(pe => [...pe.hops]),
        pathEvidence,
        edges: mergeEdges([], input.edges ?? [], options.repoDir),
        files,
        sourceHashes: entryInputHashes,
        ...(entryCommitSha ? { commitSha: entryCommitSha } : {}),
        observationCount: 1,
        lastSeenAt: seenAt,
      });
    } else {
      upsertPathEvidence(existing.pathEvidence, input.hops, entryInputHashes, entryCommitSha, seenAt);
      existing.callPaths = existing.pathEvidence.map(pe => [...pe.hops]);
      existing.edges = mergeEdges(existing.edges, input.edges ?? [], options.repoDir);
      appendUniqueStrings(existing.files, derivedFiles);
      existing.sourceHashes = { ...existing.sourceHashes, ...entryInputHashes };
      if (entryCommitSha) existing.commitSha = entryCommitSha;
      existing.observationCount += 1;
      existing.lastSeenAt = seenAt;
    }
  }

  const entries = [...entriesByKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  const aggregateHashes: Record<string, string> = {};
  for (const entry of entries) {
    for (const [file, hash] of Object.entries(entry.sourceHashes)) {
      if (!(file in aggregateHashes)) {
        aggregateHashes[file] = hash;
      }
    }
  }

  const mergedInvariants: string[] = [];
  appendUniqueStrings(mergedInvariants, options.existingMap?.verifiedInvariants ?? []);
  for (const input of paths) {
    if (input.invariant) appendUniqueStrings(mergedInvariants, [input.invariant]);
  }
  if (options.invariants) {
    appendUniqueStrings(mergedInvariants, options.invariants);
  }
  const verifiedInvariants = mergedInvariants.slice(-8);

  return {
    version: 2,
    project,
    entries,
    sourceHashes: aggregateHashes,
    ...(verifiedInvariants.length > 0 ? { verifiedInvariants } : {}),
    ...(latestCommitSha ? { commitSha: latestCommitSha } : {}),
    generatedAt: nowIso,
  };
}

function classifyStalenessReason(
  changedCount: number,
  missingCount: number,
  commitChanged: boolean,
): MapStalenessReason {
  const filesChanged = changedCount > 0;
  const hashMismatchCount = changedCount - missingCount;
  if (filesChanged && commitChanged) return 'both_changed';
  if (commitChanged) return 'commit_sha_changed';
  if (missingCount > 0 && hashMismatchCount === 0) return 'source_file_missing';
  if (filesChanged) return 'source_hash_changed';
  return 'fresh';
}

/**
 * Recomputes SHA-256 hashes per entry against `repoDir` (rejecting any path escaping
 * `repoDir`) and compares each entry's `commitSha` against current git HEAD.
 */
export function detectMapStaleness(
  map: LivingArchitectureMap,
  repoDir: string,
  options: DetectMapStalenessOptions = {},
): MapStalenessResult {
  const root = resolve(repoDir);
  const currentCommitSha = options.currentCommitSha?.trim() || readGitHeadSha(root);

  // Cache disk hash reads across entries during one staleness check.
  const fileCheckCache = new Map<string, { missing: boolean; hash?: string; unreadable?: boolean }>();
  const inspectRelPath = (relPath: string): { skip: true } | { skip: false; missing: boolean; hash?: string; unreadable?: boolean } => {
    if (isAbsolute(relPath)) return { skip: true };
    const fullPath = resolve(root, relPath);
    if (!isPathInsideRoot(root, fullPath)) return { skip: true };
    let cached = fileCheckCache.get(relPath);
    if (!cached) {
      if (!existsSync(fullPath)) {
        cached = { missing: true };
      } else {
        try {
          cached = { missing: false, hash: computeFileSha256(fullPath) };
        } catch {
          cached = { missing: false, unreadable: true };
        }
      }
      fileCheckCache.set(relPath, cached);
    }
    return { skip: false, ...cached };
  };

  const entryResults: Record<string, EntryStalenessResult> = {};
  const allChanged = new Set<string>();
  const allMissing = new Set<string>();
  let anyCommitChanged = false;

  for (const entry of map.entries) {
    const entryChangedSet = new Set<string>();
    const entryMissingSet = new Set<string>();
    let entryCommitChanged = false;

    const evidenceList = Array.isArray(entry.pathEvidence) && entry.pathEvidence.length > 0
      ? entry.pathEvidence
      : [{ hops: [], sourceHashes: entry.sourceHashes ?? {}, commitSha: entry.commitSha, lastSeenAt: entry.lastSeenAt }];

    for (const ev of evidenceList) {
      for (const [relPath, expectedHash] of Object.entries(ev.sourceHashes ?? {})) {
        const check = inspectRelPath(relPath);
        if (check.skip) continue;
        if (check.missing) {
          entryChangedSet.add(relPath);
          entryMissingSet.add(relPath);
          allChanged.add(relPath);
          allMissing.add(relPath);
        } else if (check.unreadable || check.hash !== expectedHash) {
          entryChangedSet.add(relPath);
          allChanged.add(relPath);
        }
      }
      if (ev.commitSha && currentCommitSha && ev.commitSha !== currentCommitSha) {
        entryCommitChanged = true;
      }
    }
    if (entryCommitChanged) anyCommitChanged = true;
    const entryChanged = [...entryChangedSet].sort();
    const entryMissing = [...entryMissingSet].sort();
    const entryReason = classifyStalenessReason(entryChanged.length, entryMissing.length, entryCommitChanged);
    entryResults[entry.key] = {
      key: entry.key,
      stale: entryChanged.length > 0 || entryCommitChanged,
      reason: entryReason,
      changedFiles: entryChanged,
      missingFiles: entryMissing,
      ...(entry.commitSha ? { expectedCommitSha: entry.commitSha } : {}),
      ...(currentCommitSha ? { currentCommitSha } : {}),
    };
  }

  // Fallback for any top-level sourceHashes on maps with zero entries
  if (map.entries.length === 0) {
    for (const [relPath, expectedHash] of Object.entries(map.sourceHashes ?? {})) {
      const check = inspectRelPath(relPath);
      if (check.skip) continue;
      if (check.missing) {
        allChanged.add(relPath);
        allMissing.add(relPath);
      } else if (check.unreadable || check.hash !== expectedHash) {
        allChanged.add(relPath);
      }
    }
    if (map.commitSha && currentCommitSha && map.commitSha !== currentCommitSha) {
      anyCommitChanged = true;
    }
  }

  const changedFiles = [...allChanged].sort();
  const missingFiles = [...allMissing].sort();
  const reason = classifyStalenessReason(changedFiles.length, missingFiles.length, anyCommitChanged);

  return {
    stale: changedFiles.length > 0 || anyCommitChanged,
    reason,
    changedFiles,
    missingFiles,
    ...(map.commitSha ? { expectedCommitSha: map.commitSha } : {}),
    ...(currentCommitSha ? { currentCommitSha } : {}),
    entryResults,
  };
}

function scrubText(value: string): string {
  return redactSensitiveContent(value).redacted;
}

function safeTruncateMarkdown(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  let cut = text.slice(0, maxChars - 3);
  const lastLt = cut.lastIndexOf('<');
  if (lastLt !== -1 && cut.indexOf('>', lastLt) === -1) {
    const tail = cut.slice(lastLt);
    if ('<redacted '.startsWith(tail) || tail.startsWith('<redacted')) {
      cut = cut.slice(0, lastLt);
    }
  }
  const lastCode = cut.length > 0 ? cut.charCodeAt(cut.length - 1) : 0;
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}...`;
}

export function formatLivingArchitectureMapMarkdown(
  map: LivingArchitectureMap,
  maxChars: number = 3200,
  staleness?: MapStalenessResult,
): string {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 3200;

  const safeProject = scrubText(map.project);
  const safeCommit = map.commitSha ? scrubText(map.commitSha.slice(0, 12)) : undefined;

  const headerLines: string[] = [
    `# Living Architecture Map: ${safeProject}`,
    ...(safeCommit ? [`- commit: \`${safeCommit}\``] : []),
    `- entries: ${map.entries.length}, tracked files: ${Object.keys(map.sourceHashes).length}`,
  ];

  if (staleness?.stale) {
    const changedAll = [...new Set([...staleness.changedFiles, ...staleness.missingFiles])]
      .map(f => scrubText(f))
      .slice(0, 6);
    const changedPart = changedAll.length > 0 ? `; changed: ${changedAll.join(', ')}` : '';
    headerLines.push(`> [STALE: ${staleness.reason}${changedPart}]`);
  }

  const scrubbedInvariants = (map.verifiedInvariants ?? [])
    .map(inv => scrubText(inv).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (scrubbedInvariants.length > 0) {
    headerLines.push('', '## Verified Invariants');
    for (const inv of scrubbedInvariants) {
      headerLines.push(`- ${inv}`);
    }
  }

  const renderedEntries = map.entries.map((entry, idx) => {
    const safeEndpoint = entry.endpoint ? scrubText(entry.endpoint) : undefined;
    const safeEntry = scrubText(entry.entryPoint);
    const label = safeEndpoint ? `${safeEndpoint} (${safeEntry})` : safeEntry;
    const entryStale = staleness?.entryResults?.[entry.key];
    const staleTag = entryStale?.stale ? ` [STALE: ${entryStale.reason}]` : '';
    const entryLines: string[] = [`\n## ${label} [seen x${entry.observationCount}]${staleTag}`];
    for (const callPath of entry.callPaths) {
      if (callPath.length > 0) {
        entryLines.push(`- path: ${callPath.map(h => scrubText(h)).join(' -> ')}`);
      }
    }
    if (entry.edges.length > 0) {
      const edgeText = entry.edges
        .map(e => `${scrubText(e.from)}->${scrubText(e.to)}${e.count && e.count > 1 ? `(x${e.count})` : ''}`)
        .join(', ');
      entryLines.push(`- edges: ${edgeText}`);
    }
    if (entry.files.length > 0) {
      entryLines.push(`- files: ${entry.files.map(f => scrubText(f)).join(', ')}`);
    }
    return {
      idx,
      observationCount: entry.observationCount,
      lastSeenAt: entry.lastSeenAt,
      block: entryLines.join('\n'),
    };
  });

  const assemble = (keptIndices: Set<number>): string => {
    const blocks = renderedEntries
      .filter(e => keptIndices.has(e.idx))
      .map(e => e.block);
    const omittedCount = renderedEntries.length - blocks.length;
    const parts = [...headerLines, ...blocks];
    if (omittedCount > 0) {
      parts.push(`\n- (${omittedCount} older/low-frequency map entries omitted to fit budget)`);
    }
    return parts.join('\n');
  };

  const kept = new Set(renderedEntries.map(e => e.idx));
  let output = assemble(kept);

  if (output.length > limit && renderedEntries.length > 0) {
    // Prune lowest-frequency / oldest entries first so Verified Invariants and [STALE: ...] remain intact
    const pruneOrder = [...renderedEntries].sort((a, b) => {
      if (a.observationCount !== b.observationCount) {
        return a.observationCount - b.observationCount;
      }
      const timeCmp = a.lastSeenAt.localeCompare(b.lastSeenAt);
      if (timeCmp !== 0) return timeCmp;
      return a.idx - b.idx;
    });
    for (const candidate of pruneOrder) {
      if (output.length <= limit) break;
      kept.delete(candidate.idx);
      output = assemble(kept);
    }
  }

  return output.length <= limit ? output : safeTruncateMarkdown(output, limit);
}

export function formatLivingArchitectureMapJson(map: LivingArchitectureMap): string {
  return JSON.stringify(map, null, 2);
}
