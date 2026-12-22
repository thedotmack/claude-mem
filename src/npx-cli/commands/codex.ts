import { spawnSync } from 'node:child_process';
import { sessionStartMark } from '../../mods/session-start-card/brand-mark.js';
import { resolveCodexCommand } from '../../services/integrations/CodexCliInstaller.js';
import { buildSpawnSyncInvocation } from '../../shared/spawn.js';

export function codexStartupCard(columns: number, rows: number, color: boolean): string {
  const mark = sessionStartMark(columns, rows);
  const lines: string[] = [];
  if (mark) {
    const bytes = Uint8Array.from(atob(mark.cells), character => character.charCodeAt(0));
    const cells = new DataView(bytes.buffer);
    for (let row = 0; row < mark.rows; row++) {
      let line = '';
      for (let col = 0; col < mark.columns; col++) {
        line += String.fromCodePoint(cells.getUint32((row * mark.columns + col) * 12, true));
      }
      lines.push(color ? `\x1b[38;2;216;100;65m${line}\x1b[0m` : line);
    }
  }
  lines.push('Claude-Mem');
  return lines.join('\n');
}

export function runCodexCommand(args: string[], resolveCommand: () => string = resolveCodexCommand): number {
  const preview = args.length === 1 && args[0] === '--brand-preview';
  const interactive = args.length === 0 && process.stdin.isTTY && process.stdout.isTTY
    && process.env.TERM !== 'dumb' && !process.env.CI && !process.env.CLAUDE_MEM_NO_BANNER;
  if (preview || interactive) {
    console.log(codexStartupCard(
      process.stdout.columns || 80,
      process.stdout.rows || 24,
      Boolean(process.stdout.isTTY && !process.env.NO_COLOR),
    ));
  }
  if (preview) return 0;

  const codexArgs = args[0] === 'desktop' ? ['app', ...args.slice(1)] : args;
  const invocation = buildSpawnSyncInvocation(resolveCommand(), codexArgs, { stdio: 'inherit', encoding: 'utf8' });
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  if (result.error) {
    console.error((result.error as NodeJS.ErrnoException).code === 'ENOENT'
      ? 'Codex could not be found. Install Codex, then run npx claude-mem install --ide codex-cli.'
      : `Could not launch Codex: ${result.error.message}`);
    return 1;
  }
  if (result.signal === 'SIGINT') return 130;
  if (result.signal === 'SIGTERM') return 143;
  return result.status ?? 1;
}
