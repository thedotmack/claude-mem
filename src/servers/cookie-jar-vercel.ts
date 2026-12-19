// Use the local Vercel CLI's own account, never a project link from the current checkout.
// Only this module chooses the executable, options and fields released to Cookie Jar.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { parse } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

export const vercelSlug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const deploymentHost = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app)$/;
const list = z.object({
  contextName: z.string(),
  deployments: z.array(z.object({
    name: z.string(),
    state: z.literal('READY'),
    // Vercel represents the default preview environment with a null or absent target.
    target: z.literal('preview').nullish(),
    customEnvironment: z.null().optional(),
    url: z.string(),
  })).max(1),
});

type Run = (args: string[], signal?: AbortSignal) => Promise<string>;
const execute = promisify(execFile);
const cli: Run = async (args, signal) => {
  const { stdout } = await execute('vercel', args, {
    cwd: parse(homedir()).root,
    encoding: 'utf8', signal, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true,
    env: {
      PATH: process.env.PATH, HOME: homedir(), XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, SYSTEMROOT: process.env.SYSTEMROOT,
      CI: '1', VERCEL_TELEMETRY_DISABLED: '1',
    },
  });
  return stdout;
};

export function createVercelReader(run: Run) {
  const flags = ['--non-interactive', '--no-color'];
  async function vercelUser(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    try {
      const user = (await run(['whoami', ...flags], signal)).trim();
      if (vercelSlug.test(user)) return user;
    } catch { /* Never propagate CLI output. */ }
    throw new Error('Check that Vercel CLI is installed and signed in.');
  }

  async function findPreview(team: string, project: string, signal?: AbortSignal): Promise<{ url: string | null }> {
    if (!vercelSlug.test(team) || !vercelSlug.test(project)) throw new Error('Invalid Vercel team or project.');
    signal?.throwIfAborted();
    try {
      // The API filters before pagination and lists most recent first.
      const raw = await run(['list', project, '--scope', team, '--environment', 'preview',
        '--status', 'READY', '--limit', '1', '--json', ...flags], signal);
      const { contextName, deployments: [deployment] } = list.parse(JSON.parse(raw));
      if (contextName === team) {
        if (!deployment) return { url: null };
        const host = deploymentHost.exec(deployment.url)?.[1];
        if (host && deployment.name === project) return { url: 'https://' + host };
      }
    } catch { /* A malformed or unverified result must not disclose the CLI response. */ }
    throw new Error('Vercel could not confirm the requested preview.');
  }
  return { vercelUser, findPreview };
}

export const { vercelUser, findPreview } = createVercelReader(cli);
