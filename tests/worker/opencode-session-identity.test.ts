import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

for (const { version, flags, name } of [
  { version: 'v1', flags: [], name: 'keeps a resumed v1 native session together across plugin processes' },
  { version: 'v2', flags: [], name: 'keeps a resumed v2 native session together across plugin processes' },
  { version: 'v1', flags: ['--repeat'], name: 'keeps repeated v1 prompts distinct through tool capture and transcript import' },
  { version: 'v2', flags: ['--repeat'], name: 'keeps repeated v2 prompts distinct through tool capture and transcript import' },
  { version: 'v1', flags: ['--attachment'], name: 'stores only the typed OpenCode v1 prompt when it references a file' },
  { version: 'v1', flags: ['--comment'], name: 'stores an OpenCode v1 comment-only submission as the next prompt' },
  { version: 'v1', flags: ['--attachment', '--comment'], name: 'stores the OpenCode v1 typed prompt and comment without expanded file contents' },
]) {
  it(name, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'owned-opencode-resume-'));
    const child = Bun.spawn([
      process.execPath, 'tests/fixtures/opencode/session-identity.ts', 'check', version,
      ...flags,
    ], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe',
    });
    try {
      const exit = await child.exited;
      const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
      expect(exit, output).toBe(0);
    } finally { if (child.exitCode === null) { child.kill(); await child.exited; } rmSync(dataDir, { recursive: true, force: true }); }
  }, 15_000);
}
