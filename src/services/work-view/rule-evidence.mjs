import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { logger } from '../../utils/logger.js';

// Enrich the local review screen only. Never write paths or conversation IDs
// into synced rules, the Markdown prompt, or model input. Use already bounded
// activity records, excluding prompts identified as agent-authored.
const minute = epoch => Math.floor(epoch / 60_000);
const normalize = value => value.replace(/\s+/g, ' ').trim();

export function attachRuleEvidence(rules, records, excludedPromptIds, ledgerDir, unfilteredPrompts = records.prompts) {
  const wanted = new Set();
  for (const rule of rules) for (const quote of rule.quotes) {
    const epoch = Date.parse(quote.at ?? '');
    if (Number.isFinite(epoch)) wanted.add(minute(epoch));
  }
  if (!wanted.size) return;
  let archive;
  // A synced exclusion may still occur in an older local export. Do not
  // let that archive restore the excluded prompt as a source.
  const sessions = new Map(records.sessions.map(session => [session.id, session]));
  const excluded = new Map();
  if (excludedPromptIds?.size) for (const prompt of unfilteredPrompts) {
    const key = minute(prompt.created_at_epoch);
    if (!wanted.has(key) || !excludedPromptIds.has(prompt.id)) continue;
    if (!excluded.has(key)) excluded.set(key, []);
    excluded.get(key).push({ session: sessions.get(prompt.session_db_id), words: normalize(prompt.prompt_text ?? '') });
  }
  const byMinute = new Map();
  for (const prompt of records.prompts) {
    const key = minute(prompt.created_at_epoch);
    if (!wanted.has(key) || excludedPromptIds?.has(prompt.id) || !prompt.prompt_text) continue;
    const session = sessions.get(prompt.session_db_id);
    if (!session?.content_session_id) continue;
    if (!byMinute.has(key)) byMinute.set(key, []);
    byMinute.get(key).push({ prompt, session, words: normalize(prompt.prompt_text) });
  }
  for (const rule of rules) for (const quote of rule.quotes) {
    const epoch = Date.parse(quote.at ?? '');
    const words = normalize(quote.quote).replace(/…$/, '');
    if (!words) continue;
    const inScope = project => rule.scopeTier !== 'project' || rule.scopeName === project;
    const candidates = (byMinute.get(minute(epoch)) ?? []).filter(({ session, words: prompt }) =>
      inScope(session.project || session.storedProject) && prompt.includes(words));
    // Rows written to My Rules retain minutes, original reviews can have ms.
    // Do not guess a folder from a project name, nearby timestamp or model text.
    const exact = candidates.filter(item => item.prompt.created_at_epoch === epoch);
    const matches = epoch % 60_000 === 0 ? candidates : exact;
    if (matches.length > 1) continue;
    if (ledgerDir && Number.isFinite(epoch)) {
      // The activity read is bounded. A single local match can still have
      // another candidate in the archive, even if its folder is known.
      archive ??= exportedPrompts(ledgerDir, wanted);
      const sources = (archive.get(minute(epoch)) ?? []).filter(item =>
        inScope(item.project) && item.words.includes(words));
      if (sources.length > 1) continue;
      const source = sources[0];
      if (source) {
        const sameConversation = id => id === source.session || (source.legacy && id?.slice(0, 8) === source.session);
        // A minute and a repeated phrase are not an identity. Keep unknown
        // exclusions conservative, but ignore known unrelated conversations.
        if (excluded.get(minute(epoch))?.some(({ session, words: prompt }) => {
          if (!prompt.includes(words)) return false;
          // The conversation settles it. A project label is only a fallback: it can be
          // derived again after the export was written and no longer match its label.
          if (session?.content_session_id) return sameConversation(session.content_session_id);
          const project = session?.project || session?.storedProject;
          return !project || project === '?' || inScope(project);
        })) continue;
        const local = matches[0]?.session;
        const id = local?.content_session_id;
        if (id && !sameConversation(id)) continue;
        if (source.legacy && id && records.sessions.some(other => other.id !== local.id &&
          inScope(other.project || other.storedProject) && sameConversation(other.content_session_id))) continue;
        quote.conversationId = id ?? source.session;
        if (source.folder) quote.folder = source.folder;
        if (source.project !== '?') quote.project = source.project;
      }
    }
    if (matches.length !== 1) continue;
    const { session, prompt } = matches[0];
    quote.promptId = prompt.id;
    quote.conversationId = session.content_session_id;
    if (session.cwd) quote.folder = session.cwd;
    if (session.project && session.project !== '?') quote.project = session.project;
  }
}

// The worker reads an export whole, and in step, while it answers a My Work request. Measured on
// Bun 1.4.5 (M-series Mac): about 8 ms at 4 MB (6,000 prompts), about 30 ms at 15 MB (22,000). A 31-day export
// past 16 MB would hold the page up, so its quotes keep their date and words only, and the log says so.
const MAXIMUM_EXPORT_BYTES = 16 * 1024 * 1024;
const reportedOversize = new Set();
function readableExport(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  if (stat.size <= MAXIMUM_EXPORT_BYTES) return true;
  const version = `${path}:${stat.size}`;
  if (!reportedOversize.has(version)) {
    reportedOversize.add(version);
    logger.warn('WORKER', 'My Rules: skipped a prompt export too large to look quote sources up in', { path, bytes: stat.size, maximumBytes: MAXIMUM_EXPORT_BYTES });
  }
  return false;
}

// Older exports contain only a label and a short ID. Do not reconstruct a
// path from either. A new scan can add the original location retrospectively.
function originIndex(folder) {
  const index = new Map();
  try {
    const path = join(folder, 'owner-prompt-origins.json');
    if (!readableExport(path)) return index;
    for (const row of JSON.parse(readFileSync(path, 'utf8'))) {
      if (typeof row?.digest !== 'string' || typeof row.session !== 'string') continue;
      index.set(row.digest, index.has(row.digest) ? null : row);
    }
  } catch { return new Map(); }
  return index;
}

// Share the exact bounded candidate set with the native change subscriber.
// Do not watch the entire archive or unrelated files in an export directory.
export function evidenceCandidateDirectories(ledgerDir) {
  try {
    const root = join(ledgerDir, 'owner-goals');
    return readdirSync(root, { withFileTypes: true })
      .filter(item => item.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(item.name))
      .map(item => item.name).sort().reverse().slice(0, 3).map(day => join(root, day));
  } catch { return []; }
}

function activeExport(ledgerDir) {
  try {
    // Each export covers the whole prompt window, so the newest is enough. Two older ones stand in
    // when today's folder has no export yet, or yesterday's run stopped before writing one.
    for (const folder of evidenceCandidateDirectories(ledgerDir)) {
      if (readableExport(join(folder, 'owner-prompts.md'))) return folder;
    }
  } catch { /* Local exports are optional. */ }
  return null;
}

export function evidenceSignature(ledgerDir) {
  const folder = activeExport(ledgerDir);
  if (!folder) return '';
  return [folder, ...['owner-prompts.md', 'owner-prompt-origins.json'].map(name => {
    try {
      const stat = statSync(join(folder, name), { bigint: true });
      return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    } catch { return 'missing'; }
  })].join('|');
}

function exportedPrompts(ledgerDir, wanted) {
  const index = new Map();
  const directory = activeExport(ledgerDir);
  if (!directory) return index;
  try {
    const file = join(directory, 'owner-prompts.md');
    const origins = originIndex(directory);
    for (const block of readFileSync(file, 'utf8').split(/\n---\n\n/)) {
      const header = /^## (\d{4}-\d\d-\d\d \d\d:\d\d) · [^\n]+? · ([^\n]+)\nsession `([^`\n]{1,8})`\n\n/m.exec(block);
      if (!header) continue;
      const key = minute(Date.parse(header[1].replace(' ', 'T')));
      if (!wanted.has(key)) continue;
      const words = normalize(block.slice(header.index + header[0].length));
      if (!index.has(key)) index.set(key, []);
      const digest = createHash('sha256').update(block.slice(header.index).trim()).digest('hex');
      const row = origins.get(digest);
      const origin = row?.session.slice(0, 8) === header[3] ? row : null;
      const folder = typeof origin?.folder === 'string' && isAbsolute(origin.folder) ? origin.folder : undefined;
      index.get(key).push({ session: origin?.session || header[3], legacy: !origin, project: header[2], words, folder });
    }
  } catch { /* Older installations have no local transcript export. */ }
  return index;
}
