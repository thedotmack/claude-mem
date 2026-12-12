/**
 * Plain-text memory briefing for the end of install.
 *
 * Reads the same snapshot fields as the setup reveal (setup-reveal.ts revealFromSnapshot
 * goals and setup.work, and reveal-screen.tsx PromptsOnly for scan agents). The installer
 * runs on Node and does not import My Work. It does not start a refresh or read the repo.
 */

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

function sessionCount(snapshot: unknown): number {
  if (!snapshot || typeof snapshot !== 'object') return 0;
  const agents = (snapshot as { agents?: unknown }).agents;
  if (!Array.isArray(agents)) return 0;
  const ids = new Set<string>();
  for (const agent of agents) {
    if (!agent || typeof agent !== 'object') continue;
    const record = agent as { isSubagent?: unknown; contentSessionId?: unknown; id?: unknown };
    if (record.isSubagent === true) continue;
    const sessionId = oneLine(record.contentSessionId) ?? oneLine(record.id);
    if (sessionId) ids.add(sessionId);
  }
  return ids.size;
}

function focusTitles(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const record = snapshot as { focusAreas?: unknown; goals?: { areas?: unknown } };
  const recorded = titles(record.focusAreas);
  return recorded.length > 0 ? recorded : titles(record.goals?.areas);
}

/** Sessions and focus areas already on the work-view snapshot. Nothing is invented. */
export function formatMemoryBriefing(snapshot: unknown): string {
  const sessions = sessionCount(snapshot);
  const areas = focusTitles(snapshot);
  const noun = sessions === 1 ? 'session' : 'sessions';
  const lines = [
    'Memory briefing',
    `claude-mem found ${sessions} past ${noun} for this project. Focus areas:`,
  ];
  if (areas.length === 0) lines.push('  none yet');
  else areas.forEach((title, index) => lines.push(`  (${index + 1}) ${title}`));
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
