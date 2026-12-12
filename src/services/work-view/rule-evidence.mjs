import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';

// Enrich the local review screen only. Never write paths or conversation IDs
// into synced rules, the Markdown prompt, or model input. Use already bounded
// activity records, excluding prompts identified as agent-authored.
const minute = epoch => Math.floor(epoch / 60_000);
const normalize = value => value.replace(/\s+/g, ' ').trim();

export function attachRuleEvidence(rules, records, excludedPromptIds, ledgerDir) {
  const wanted = new Set();
  for (const rule of rules) for (const quote of rule.quotes) {
    const epoch = Date.parse(quote.at ?? '');
    if (Number.isFinite(epoch)) wanted.add(minute(epoch));
  }
  if (!wanted.size) return;
  let archive;
  const sessions = new Map(records.sessions.map(session => [session.id, session]));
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
      inScope(session.storedProject || session.project) && prompt.includes(words));
    // Rows written to My Rules retain minutes, original reviews can have ms.
    // Do not guess a folder from a project name, nearby timestamp or model text.
    const exact = candidates.filter(item => item.prompt.created_at_epoch === epoch);
    const matches = epoch % 60_000 === 0 ? candidates : exact;
    if (matches.length <= 1 && !matches[0]?.session.cwd && ledgerDir && Number.isFinite(epoch)) {
      archive ??= exportedPrompts(ledgerDir, wanted);
      const sources = (archive.get(minute(epoch)) ?? []).filter(item => inScope(item.project)
        && item.words.includes(words) && (!matches.length || item.session === matches[0].session.content_session_id));
      if (sources.length === 1) {
        quote.conversationId = sources[0].session;
        if (sources[0].folder) quote.folder = sources[0].folder;
        if (sources[0].project !== '?') quote.project = sources[0].project;
      }
    }
    if (matches.length !== 1) continue;
    const { session, prompt } = matches[0];
    quote.promptId = prompt.id;
    quote.conversationId = session.content_session_id;
    if (session.cwd) quote.folder = session.cwd;
    if (session.storedProject || session.project) quote.project = session.storedProject || session.project;
  }
}

// Older exports contain only a label and a short ID. Do not reconstruct a
// path from either. A new scan can add the original location retrospectively.
function originIndex(folder) {
  const index = new Map();
  try {
    const path = join(folder, 'owner-prompt-origins.json');
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 4 * 1024 * 1024) return index;
    for (const row of JSON.parse(readFileSync(path, 'utf8'))) {
      if (typeof row?.digest !== 'string' || typeof row.session !== 'string') continue;
      index.set(row.digest, index.has(row.digest) ? null : row);
    }
  } catch { return new Map(); }
  return index;
}

function exportedPrompts(ledgerDir, wanted) {
  const index = new Map();
  try {
    const root = join(ledgerDir, 'owner-goals');
    const days = readdirSync(root, { withFileTypes: true })
      .filter(item => item.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(item.name))
      .map(item => item.name).sort().reverse();
    for (const day of days.slice(0, 3)) {
      const file = join(root, day, 'owner-prompts.md');
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 4 * 1024 * 1024) continue;
      const origins = originIndex(join(root, day));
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
        index.get(key).push({ session: origin?.session || header[3], project: header[2], words, folder });
      }
      break;
    }
  } catch { /* Older installations have no local transcript export. */ }
  return index;
}
