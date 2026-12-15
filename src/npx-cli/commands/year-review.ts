import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { npmPackagePluginDirectory } from '../utils/paths.js';

const help = `Usage: npx claude-mem@latest 2026 [--no-open] [--with-titles]

Open a private recap of eligible memories saved on this computer.
Requires Bun and a local Claude-Mem history. No sign-in or running worker needed.
  --no-open      Write the private HTML and print its link without opening a browser.
  --with-titles  Embed selected saved titles in the private HTML only. Share the PNG, never the HTML.`;

/** Run the packaged skill, never a script resolved from the current project. */
export function runYearReview(args: string[]): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return 0;
  }
  if (args.some(arg => arg !== '--no-open' && arg !== '--with-titles')) {
    console.error(help);
    return 2;
  }
  const script = join(npmPackagePluginDirectory(), 'skills', '2026', 'scripts', 'open.cjs');
  const result = spawnSync(process.execPath, [script, ...(args.includes('--with-titles') ? ['--with-titles'] : [])], {
    env: sanitizeEnv(args.includes('--no-open') ? { ...process.env, CMEM_REVIEW_NO_OPEN: '1' } : process.env),
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });
  if (result.error || result.signal) console.error('The review could not finish. Check Node and Bun, then retry.');
  return result.status ?? 1;
}
