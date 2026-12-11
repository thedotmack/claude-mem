import { existsSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { DEFAULT_CONFIG_PATH, DEFAULT_STATE_PATH, expandHomePath, loadTranscriptWatchConfig } from '../transcripts/config.js';
import { loadWatchState, type TranscriptWatchState } from '../transcripts/state.js';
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

async function reportStoredToolEvidence(agentId: string, project?: string): Promise<void> {
  const params = new URLSearchParams({ platformSource: 'grok-bot', agentId, limit: '1' });
  if (project) params.set('project', project);
  try {
    const response = await workerHttpRequest(`/api/tool-uses?${params}`, { timeoutMs: 2000 });
    if (!response.ok) {
      console.log(`  Stored tool capture unavailable (worker HTTP ${response.status}).`);
      return;
    }
    const payload = await response.json() as { toolUses?: Array<{ id: number; created_at: string; agent_id: string; platform_source: string; project: string }> };
    if (!Array.isArray(payload.toolUses)) {
      console.log('  Stored tool capture unavailable (unexpected worker response).');
      return;
    }
    const receipt = payload.toolUses.find(row => row.agent_id === agentId && row.platform_source === 'grok-bot'
      && (!project || row.project === project));
    console.log(receipt
      ? `  Latest stored tool event: #${receipt.id}, ${receipt.created_at} (can predate this check).`
      : '  No stored tool event for this bot and project. A text-only turn may have no tool event.');
  } catch {
    console.log('  Stored tool capture unavailable (worker did not answer).');
  }
}

export async function reportGrokBotStatus(rest: string[]): Promise<number> {
  let configPath = DEFAULT_CONFIG_PATH;
  let agentId: string | undefined;
  for (let index = 0; index < rest.length; index += 2) {
    const option = rest[index];
    const value = rest[index + 1];
    if (!value || value.startsWith('-') || (option !== '--config' && option !== '--agent')) {
      console.error('Usage: claude-mem grok bot-status [--agent <bot-id>] [--config <path>]');
      return 1;
    }
    if (option === '--config') configPath = value;
    else if (value === '.' || value === '..' || /[:/\\*?[\]{}()]/.test(value)) {
      console.error('Use a bot ID, not a path or wildcard, with --agent.');
      return 1;
    } else {
      agentId = value;
    }
  }

  const resolvedPath = expandHomePath(configPath);
  if (!existsSync(resolvedPath)) {
    console.log(`No Grok Bot transcript watch configured at ${resolvedPath}. Run: npx claude-mem install --ide grok-bot`);
    return 0;
  }
  let config;
  try {
    config = loadTranscriptWatchConfig(resolvedPath);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const watches = config.watches.filter(watch => watch.name === 'grok-bot');
  if (watches.length === 0) {
    console.log(`No Grok Bot watches in ${resolvedPath}. Run: npx claude-mem install --ide grok-bot`);
    return 0;
  }

  console.log(`Grok Bot watches in ${resolvedPath}`);
  for (const watch of watches) console.log(`  ${watch.path}`);
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  if (settings.CLAUDE_MEM_TRANSCRIPTS_ENABLED === 'false') {
    console.log('Automatic transcript watching is disabled in Claude-Mem settings.');
  }

  const state = loadWatchState(expandHomePath(config.stateFile ?? DEFAULT_STATE_PATH));
  const { bots, uninspectedWatches } = inspectGrokBotWatches(watches, state, agentId);
  for (const watch of uninspectedWatches) console.log(`  Could not inspect transcript directory for ${watch}.`);
  for (const bot of bots) {
    console.log(`Bot ${bot.agentId}${bot.project ? ` · project ${bot.project}` : ''}`);
    console.log(`  Transcript directory: ${bot.directory}`);
    if (!bot.readable) console.log('  Transcript directory is missing or unreadable.');
    else console.log(`  Transcript files: ${bot.count} · latest write: ${bot.latestWrite ?? 'none'} · watcher checkpoints: ${bot.checkpointCount}`);
    if (agentId === bot.agentId) await reportStoredToolEvidence(agentId, bot.project);
  }

  console.log('A transcript write or watcher checkpoint alone does not confirm a saved memory.');
  if (!agentId && bots.length) console.log('Pass --agent <bot-id> to check for a stored tool event for that bot.');
  if (!bots.some(bot => bot.count > 0)) {
    console.log('Send a turn from the bot and check again. If the host never writes or exports its transcript here, this watcher cannot capture it. Use MCP search if the bot supports that connection.');
  }
  return 0;
}
