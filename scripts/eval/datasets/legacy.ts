import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EvalDataset, EvalDocument, EvalQuery } from '../lib/arm.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// LOCOMO session dates read like "1:56 pm on 8 May, 2023".
function parseLocomoDate(text: string): number {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm) on (\d{1,2}) (\w+),? (\d{4})$/i.exec(text.trim());
  if (!m) throw new Error(`unparsed LOCOMO date: ${text}`);
  const month = MONTHS.indexOf(m[5].slice(0, 3).toLowerCase());
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  return Date.UTC(Number(m[6]), month, Number(m[4]), hour, Number(m[2]));
}

export function loadLocomo(dir: string): EvalDataset {
  const samples = JSON.parse(readFileSync(join(dir, 'locomo10.json'), 'utf8'));
  const docs: EvalDocument[] = [];
  const queries: EvalQuery[] = [];
  samples.forEach((sample: any, index: number) => {
    const project = `locomo-${index}`;
    const conv = sample.conversation;
    for (let s = 1; conv[`session_${s}`]; s++) {
      const date = conv[`session_${s}_date_time`] ?? '';
      const start = parseLocomoDate(date);
      conv[`session_${s}`].forEach((turn: any, t: number) => {
        const text = turn.blip_caption ? `${turn.text} [shares ${turn.blip_caption}]` : turn.text;
        docs.push({
          key: `${project}:${turn.dia_id}`, project,
          title: `${turn.speaker} on ${date}`, narrative: `${turn.speaker}: ${text}`,
          createdAt: start + t * 1000,
        });
      });
    }
    for (const [qaIndex, qa] of sample.qa.entries()) {
      if (![1, 2, 3, 4].includes(qa.category) || !qa.evidence?.length) continue;
      queries.push({
        key: `${project}:${qaIndex}`, project, text: qa.question, group: `locomo-cat${qa.category}`,
        relevant: qa.evidence.flatMap((e: string) => e.split(/[;,\s]+/)).filter(Boolean).map((e: string) => `${project}:${e}`),
      });
    }
  });
  return { docs, queries };
}

// Identifier lookups: every merged claude-mem PR is one observation (title,
// body as narrative); a query is a code identifier quoted in backticks in at
// most five PRs, and the PRs whose text contains it are the relevant set.
export function loadPrs(dir: string): EvalDataset {
  const prs = JSON.parse(readFileSync(join(dir, 'prs.json'), 'utf8'));
  const project = 'claude-mem-prs';
  const docs: EvalDocument[] = prs.map((pr: any) => ({
    key: `pr-${pr.number}`, project, title: pr.title, narrative: pr.body?.trim() || null,
    createdAt: Date.parse(pr.mergedAt),
  }));
  const textOf = (doc: EvalDocument) => `${doc.title}\n${doc.narrative ?? ''}`;
  const identifiers = new Set<string>();
  for (const doc of docs) {
    for (const match of textOf(doc).matchAll(/`([A-Za-z_][A-Za-z0-9_.]{5,40})`/g)) {
      const id = match[1];
      if (/[a-z][A-Z]|_|\./.test(id) && !/^\d/.test(id)) identifiers.add(id);
    }
  }
  const queries: EvalQuery[] = [];
  for (const id of [...identifiers].sort()) {
    const relevant = docs.filter(doc => textOf(doc).includes(id)).map(doc => doc.key);
    if (relevant.length >= 1 && relevant.length <= 5) queries.push({ key: id, project, text: id, relevant, group: 'pr-identifier' });
  }
  // A fixed, seeded sample keeps runs comparable.
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const sampled = queries.map(q => ({ q, r: rand() })).sort((a, b) => a.r - b.r).slice(0, 600).map(x => x.q);
  return { docs, queries: sampled };
}
