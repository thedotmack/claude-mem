import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRepositoryPilot } from '../../src/npx-cli/install/repository-pilot';

test.skipIf(process.platform === 'win32')('repository discovery requires an explicit fresh install and a ready worker', async () => {
  const events: string[] = [];
  const options = {
    workerAlive: true, interactive: true,
    confirm: async () => { throw Error('Unexpected prompt'); },
    warn: () => events.push('warn'), info: () => events.push('started'),
  };
  const env = { CLAUDE_MEM_REPO_LAB: '/missing/run' };
  await startRepositoryPilot(options, {});
  await startRepositoryPilot({ ...options, update: true }, env);
  await startRepositoryPilot({ ...options, workerAlive: false }, env);
  expect(events).toEqual([]);
  await startRepositoryPilot(options, { CLAUDE_MEM_REPO_LAB: './run' });
  await startRepositoryPilot(options, env);
  expect(events).toEqual(['warn', 'warn']);
});

for (const [interactive, consent] of [[false, true], [true, false], [true, true]] as const) {
  test.skipIf(process.platform === 'win32')(`GitHub opt-in interactive=${interactive} consent=${consent}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'repository pilot '));
    const lab = join(dir, 'stub');
    try {
      writeFileSync(lab, '#!/bin/sh\necho "$*" > "$0.$1"\n', { mode: 0o700 });
      let prompts = 0;
      await startRepositoryPilot({
        workerAlive: true, interactive,
        confirm: async () => { prompts++; return consent; },
        warn: message => { throw Error(message); }, info: () => {},
      }, { CLAUDE_MEM_REPO_LAB: lab, CMEM_GITHUB_CLIENT_ID: 'fixture', CMEM_GITHUB_APP_SLUG: 'fixture' });
      expect(existsSync(lab + '.deepwiki')).toBe(interactive);
      if (interactive) expect(readFileSync(lab + '.deepwiki', 'utf8').trim()).toBe('deepwiki setup');
      expect(prompts).toBe(Number(interactive));
      expect(existsSync(lab + '.github')).toBe(interactive && consent);
      if (interactive && consent) expect(readFileSync(lab + '.github', 'utf8').trim()).toBe('github connect');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
