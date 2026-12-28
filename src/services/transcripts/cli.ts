import { existsSync } from 'fs';
import { cliFlagValue } from '../../shared/cli-flag-value.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_STATE_PATH,
  expandHomePath,
  loadTranscriptWatchConfig,
  scopeNativeHookBackedCodexWatches,
  writeSampleConfig,
} from './config.js';
import { TranscriptWatcher } from './watcher.js';

const TRANSCRIPT_USAGE = 'Usage: claude-mem transcript <init|watch|validate> [--config <path>]';

type ParsedTranscriptArgs =
  | { ok: true; configPath: string }
  | { ok: false; error: string };

function parseTranscriptArgs(args: string[]): ParsedTranscriptArgs {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--config') {
      const next = args[index + 1];
      if (!next || next.startsWith('--') || next.trim().length === 0) {
        return { ok: false, error: '--config requires a value' };
      }
      index += 1;
      continue;
    }
    if (arg.startsWith('--config=')) {
      const value = arg.slice('--config='.length);
      if (value.trim().length === 0) {
        return { ok: false, error: '--config requires a value' };
      }
      continue;
    }
    return { ok: false, error: `Unknown argument: ${arg}` };
  }

  const configPath = cliFlagValue(args, '--config');
  if (configPath === null) {
    return { ok: false, error: '--config requires a value' };
  }
  return { ok: true, configPath: configPath ?? DEFAULT_CONFIG_PATH };
}

/**
 * Only a missing config gets the sample. This checks the file itself, never
 * the error text: a validation message quotes the config's own keys and path,
 * so matching "not found" in it could overwrite a real config.
 */
function writeSampleConfigIfMissing(configPath: string): void {
  if (existsSync(expandHomePath(configPath))) return;
  writeSampleConfig(configPath);
  console.log(`Created sample config: ${expandHomePath(configPath)}`);
}

export async function runTranscriptCommand(subcommand: string | undefined, args: string[]): Promise<number> {
  if (subcommand !== 'init' && subcommand !== 'watch' && subcommand !== 'validate') {
    console.log(TRANSCRIPT_USAGE);
    return 1;
  }

  const parsed = parseTranscriptArgs(args);
  if (!parsed.ok) {
    console.error(parsed.error);
    console.error(TRANSCRIPT_USAGE);
    return 1;
  }

  const { configPath } = parsed;
  switch (subcommand) {
    case 'init': {
      writeSampleConfig(configPath);
      console.log(`Created sample config: ${expandHomePath(configPath)}`);
      return 0;
    }
    case 'watch': {
      writeSampleConfigIfMissing(configPath);
      // The worker's default-off Codex gate applies here too: native hooks
      // capture top-level Codex sessions, and capturing subagent rollouts (an
      // observer request per tool call) is opt-in.
      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
      const { config, scoped, removed } = scopeNativeHookBackedCodexWatches(loadTranscriptWatchConfig(configPath), settings);
      if (scoped > 0) {
        console.log(`Scoped ${scoped} Codex transcript watch(es) to subagent sessions (CLAUDE_MEM_CODEX_SUBAGENT_INGESTION=true); native hooks capture top-level sessions.`);
      }
      if (removed > 0) {
        console.log(`Skipped ${removed} Codex transcript watch(es): native hooks capture top-level Codex sessions, and subagent capture is opt-in (CLAUDE_MEM_CODEX_SUBAGENT_INGESTION=true).`);
      }
      if (config.watches.length === 0) {
        console.log(`No active transcript watches in ${expandHomePath(configPath)}; nothing to watch.`);
        return 1;
      }
      const statePath = expandHomePath(config.stateFile ?? DEFAULT_STATE_PATH);
      // No in-process worker here: observations and summaries go through the
      // durable hook spool, which the worker drains.
      const watcher = new TranscriptWatcher(config, statePath, 'spool');
      await watcher.start();
      console.log('Transcript watcher running. Press Ctrl+C to stop.');

      const shutdown = () => {
        watcher.stop();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return await new Promise(() => undefined);
    }
    case 'validate': {
      writeSampleConfigIfMissing(configPath);
      loadTranscriptWatchConfig(configPath);
      console.log(`Config OK: ${expandHomePath(configPath)}`);
      return 0;
    }
  }
}
