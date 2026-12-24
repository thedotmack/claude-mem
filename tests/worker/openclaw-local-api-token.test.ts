import { expect, it } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Local API token mode (#5141): the worker refuses a request without the token.
it('OpenClaw sends the settings.json local API token to this machine\'s worker only', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'owned-openclaw-token-')));
  try {
    const child = Bun.spawn([process.execPath, 'tests/fixtures/openclaw/local-api-token.ts', home], {
      // The environment cannot replace the token the worker reads from its file.
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_MEM_LOCAL_API_TOKEN: 'from-the-environment' },
      stdout: 'pipe', stderr: 'pipe', timeout: 8000,
    });
    const [output, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect(exit, output).toBe(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 10000);
