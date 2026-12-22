import { readdirSync, statSync } from 'fs';
import path from 'path';
import { expandHomePath } from '../transcripts/config.js';
import { type TranscriptWatchState } from '../transcripts/state.js';
import type { WatchTarget } from '../transcripts/types.js';

interface BotTranscriptStatus {
  agentId: string;
  directory: string;
  project?: string;
  count: number;
  latestWrite: string | null;
  checkpointCount: number;
  readable: boolean;
}

function inspectDirectory(directory: string, agentId: string, watch: WatchTarget, state: TranscriptWatchState): BotTranscriptStatus {
  const status: BotTranscriptStatus = {
    agentId, directory, project: watch.project, count: 0, latestWrite: null, checkpointCount: 0, readable: true,
  };
  let latest = -Infinity;
  try {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const file = path.join(directory, entry.name);
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      status.count++;
      latest = Math.max(latest, stat.mtimeMs);
      const offset = state.offsets[file];
      const identity = state.fileIdentities?.[file];
      if (offset !== undefined && offset <= stat.size && (!identity || identity === `${stat.dev}:${stat.ino}`)) {
        status.checkpointCount++;
      }
    }
  } catch {
    status.readable = false;
  }
  status.latestWrite = Number.isFinite(latest) ? new Date(latest).toISOString() : null;
  return status;
}

/** Inspect the generated Grok Bot layout without opening transcript contents. */
export function inspectGrokBotWatches(watches: WatchTarget[], state: TranscriptWatchState, agentId?: string): {
  bots: BotTranscriptStatus[];
  uninspectedWatches: string[];
} {
  const bots: BotTranscriptStatus[] = [];
  const seenDirectories = new Set<string>();
  const uninspectedWatches: string[] = [];
  for (const watch of watches) {
    const pattern = path.resolve(expandHomePath(watch.path));
    const directory = path.dirname(pattern);
    const root = path.dirname(directory);
    const seat = path.basename(directory);
    if (path.basename(pattern) !== '*.jsonl' || path.basename(root) !== 'agent-transcripts'
      || /[*?[\]{}()]/.test(root) || (seat !== '*' && /[*?[\]{}()]/.test(seat))) {
      uninspectedWatches.push(watch.path);
      continue;
    }

    let ids: string[];
    if (seat !== '*') {
      ids = agentId === undefined || agentId === (watch.agentId ?? seat) ? [seat] : [];
    } else if (agentId !== undefined) {
      ids = [agentId];
    } else {
      try {
        ids = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
      } catch {
        uninspectedWatches.push(watch.path);
        continue;
      }
    }

    for (const id of ids) {
      const agentDirectory = path.join(root, id);
      if (seenDirectories.has(agentDirectory)) continue;
      seenDirectories.add(agentDirectory);
      bots.push(inspectDirectory(agentDirectory, watch.agentId ?? id, watch, state));
    }
  }
  return { bots, uninspectedWatches };
}
