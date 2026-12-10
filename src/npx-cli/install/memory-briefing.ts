/**
 * Plain-text memory briefing for the end of install.
 *
 * Reads the same snapshot fields as the setup reveal (setup-reveal.ts revealFromSnapshot
 * goals and setup.work, and reveal-screen.tsx PromptsOnly for scan agents). The installer
 * runs on Node and does not import My Work. It does not start a refresh or read the repo.
 */

const EMPTY_BRIEFING = [
  'Memory briefing',
  'Nothing recorded for this project yet. Memory builds from the next session. This installer does not read the repo.',
].join('\n');

const TAIL = 'Nothing else is known about this project yet. Memory builds from the next session. This installer does not read the repo.';

function oneLine(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\r\n]+/g, ' ').trim();
  if (!text) return null;
  return text.length > 200 ? text.slice(0, 200) : text;
}

function titles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => oneLine(item && typeof item === 'object' ? (item as { title?: unknown }).title : null))
    .filter((item): item is string => item !== null)
    .slice(0, 5);
}

/** Focus areas, recent work, and conversation counts already on this computer. */
export function formatMemoryBriefing(snapshot: unknown): string {
  if (!snapshot || typeof snapshot !== 'object') return EMPTY_BRIEFING;
  const record = snapshot as {
    goals?: { areas?: unknown };
    setup?: { work?: unknown; scan?: { agents?: unknown } | null } | null;
  };
  const areas = titles(record.goals?.areas);
  const work = titles(record.setup?.work);
  const agents = Array.isArray(record.setup?.scan?.agents) ? record.setup.scan.agents : [];
  const conversations = agents.map(agent => {
    if (!agent || typeof agent !== 'object') return null;
    const label = oneLine((agent as { label?: unknown }).label);
    const prompts = (agent as { prompts?: unknown }).prompts;
    const count = typeof prompts === 'number' && Number.isFinite(prompts) ? Math.max(0, Math.floor(prompts)) : 0;
    return label && count > 0 ? `${label}: ${count} messages` : null;
  }).filter((item): item is string => item !== null).slice(0, 5);

  if (areas.length === 0 && work.length === 0 && conversations.length === 0) return EMPTY_BRIEFING;
  const lines = ['Memory briefing'];
  if (areas.length > 0) lines.push('Focus areas', ...areas.map(item => `- ${item}`));
  if (work.length > 0) lines.push('Recent work', ...work.map(item => `- ${item}`));
  if (conversations.length > 0) lines.push('Conversations already on this computer', ...conversations.map(item => `- ${item}`));
  lines.push(TAIL);
  return lines.join('\n');
}

export async function loadMemoryBriefing(workerBaseUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const base = workerBaseUrl.replace(/\/+$/, '');
  try {
    const response = await fetchImpl(`${base}/api/work-view`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return formatMemoryBriefing(null);
    return formatMemoryBriefing(await response.json());
  } catch {
    return formatMemoryBriefing(null);
  }
}
