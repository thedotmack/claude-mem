import { GROK_BUILD_PLATFORM_SOURCE } from '../../shared/platform-source.js';
import { workerHttpRequest } from '../../shared/worker-utils.js';
import { reportGrokBotStatus } from '../../npx-cli/commands/grok-bot-status.js';
import {
  grokBuildContextStatus,
  grokRulesFile,
  installGrokBuildContext,
  refreshGrokBuildContext,
  uninstallGrokBuildContext,
} from './GrokBuildRules.js';

async function latestRecord(
  route: '/api/prompts' | '/api/summaries',
  project: string,
  platformSource?: string,
): Promise<{ id: number; created_at_epoch: number } | null> {
  const params = new URLSearchParams({ project, limit: '1' });
  if (platformSource) params.set('platformSource', platformSource);
  const response = await workerHttpRequest(`${route}?${params}`, { timeoutMs: 2000 });
  if (!response.ok) throw new Error(`Worker returned ${response.status}`);
  const result = await response.json() as { items?: Array<{ id: number; created_at_epoch: number }> };
  if (!Array.isArray(result.items)) throw new Error('Unexpected worker response');
  return result.items[0] ?? null;
}

/**
 * `claude-mem grok install|status|uninstall`: the terminal side of the Grok
 * Build integration. Kept apart from GrokBuildRules.ts, which the worker also
 * runs after each summary and which must log through the logger, not the console.
 */
export async function handleGrokCommand(subcommand: string | undefined, rest: string[] = []): Promise<number> {
  const cwd = process.cwd();
  // `grok uninstall --help` must print usage, never run the uninstall.
  const wantsHelp = [subcommand, ...rest].some(arg => arg === '--help' || arg === '-h');
  switch (wantsHelp ? undefined : subcommand) {
    case 'install': {
      const result = installGrokBuildContext(cwd);
      if (!result.ok) {
        console.error(result.message);
        return 1;
      }
      const filled = await refreshGrokBuildContext(cwd);
      console.log(filled
        ? `Wrote ${grokRulesFile(cwd)}`
        : `Set up ${grokRulesFile(cwd)} without fresh notes (no notes yet, or the worker did not answer). It fills in after your next session summary.`);
      console.log(result.excluded
        ? 'Added it to .git/info/exclude so it stays out of git status.'
        : 'Not a git repo (or git is missing): nothing was added to .git/info/exclude.');
      console.log('Grok reads project rules only for trusted folders (grok --trust, or grant it when asked).');
      console.log('Context loads when a session starts. Check grok inspect to confirm Grok loaded the rule.');
      return 0;
    }
    case 'uninstall':
      uninstallGrokBuildContext(cwd);
      console.log('Removed the claude-mem rules file, registry entry and exclude line for this folder (if it was installed).');
      return 0;
    case 'bot-status':
      return reportGrokBotStatus(rest);
    case 'status': {
      const s = grokBuildContextStatus(cwd);
      console.log(`${s.installed ? 'Installed' : 'Not installed'}: ${s.file}${s.registered ? ' (registered for refresh)' : ''}`);
      if (s.staleProject) {
        console.log(`Refreshes are keyed to project "${s.staleProject.stored ?? '(none)'}", but this folder is now "${s.staleProject.current}", so the file is no longer refreshed. Run: claude-mem grok install`);
      }
      if (s.rulesWrittenAt !== null) {
        console.log(`Rules file last written: ${new Date(s.rulesWrittenAt).toISOString()}`);
        console.log('Run grok inspect in this trusted folder to confirm Grok loaded the rule.');
      }
      const checkFreshness = s.rulesWrittenAt !== null && s.registered && !s.staleProject;
      const [capture, summary] = await Promise.allSettled([
        latestRecord('/api/prompts', s.project, GROK_BUILD_PLATFORM_SOURCE),
        checkFreshness ? latestRecord('/api/summaries', s.project) : Promise.resolve(null),
      ]);
      if (capture.status === 'rejected') console.log('Could not verify Grok Build capture through the worker.');
      else if (capture.value) console.log(`Latest Grok Build prompt in this project: #${capture.value.id}.`);
      else console.log('No Grok Build prompt found for this project. Check that Grok loaded the Claude-Mem plugin and send a test prompt.');
      if (summary.status === 'rejected') console.log('Could not compare the rules file with the latest session summary.');
      else if (summary.value && s.rulesWrittenAt !== null && summary.value.created_at_epoch > s.rulesWrittenAt) {
        console.log(`Session summary #${summary.value.id} is newer than the rules file. If it stays stale, run claude-mem grok install to refresh the file.`);
      }
      return 0;
    }
    default:
      console.log(`Claude-Mem Grok Build context

Usage: claude-mem grok <install|status|uninstall>   (Grok Build, current folder)
       claude-mem grok bot-status [--agent <bot-id>] [--config <path>]

Writes .grok/rules/claude-mem-context.md so Grok Build starts sessions with recalled memory.
Grok Build captures through the Claude plugin. The rules file adds context at session start.
Grok Bot uses a transcript watch. bot-status checks that connection separately.`);
      return 0;
  }
}
