import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { npmPackagePluginDirectory } from '../utils/paths.js';

const help = `Usage: npx claude-mem@latest 2026 [--no-open] [--with-titles] | 2026 --dismiss | 2026 --menu

Watch your 2026 recap and share a card from the final scene.
Requires Bun and a local Claude-Mem history. No sign-in or running worker needed.
  --menu         Open keyboard controls for the launch thread, recap and dismissal.
  --dismiss      Stop Wrapped invitations on this profile without opening a review.
  --no-open      Write the HTML and print its link without opening a browser.
  --with-titles  Include saved titles in the HTML. Shared PNGs omit titles.`;

// --no-open travels in the environment. The skill accepts one optional flag.
export function yearReviewScriptArgs(args: string[]): string[] {
  return [...new Set(args.filter(arg => arg !== '--no-open'))];
}

/** Run the packaged skill, never a script resolved from the current project. */
export function runYearReview(args: string[]): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return 0;
  }
  const dismiss = args.length === 1 && args[0] === '--dismiss';
  const menu = args.length === 1 && args[0] === '--menu';
  if (!menu && !dismiss && args.some(arg => arg !== '--no-open' && arg !== '--with-titles')) {
    console.error(help);
    return 2;
  }
  const script = join(npmPackagePluginDirectory(), 'skills', '2026', 'scripts', 'open.cjs');
  const result = spawnSync(process.execPath, [script, ...yearReviewScriptArgs(args)], {
    env: sanitizeEnv({
      ...process.env, CMEM_REVIEW_SOURCE: 'cli',
      ...(args.includes('--no-open') ? { CMEM_REVIEW_NO_OPEN: '1' } : {}),
    }),
    stdio: [menu ? 'inherit' : 'ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });
  if (result.error || result.signal) console.error('The review could not finish. Check Node and Bun, then retry.');
  return result.status ?? 1;
}
