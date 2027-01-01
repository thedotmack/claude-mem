import { afterEach, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCredential } from '../../src/shared/EnvManager.js';

// The observer reads these keys from ~/.claude-mem/.env and never from the shell,
// so each guide's example has to be a file it can load.
const GUIDES = {
  'docs/public/antigravity-cli/setup.mdx': 'ANTHROPIC_API_KEY',
  'docs/public/usage/gemini-provider.mdx': 'GEMINI_API_KEY',
  'docs/public/usage/openrouter-provider.mdx': 'OPENROUTER_API_KEY',
} as const;

const savedEnvFile = process.env.CLAUDE_MEM_ENV_FILE;
let dir = '';

afterEach(() => {
  if (savedEnvFile === undefined) delete process.env.CLAUDE_MEM_ENV_FILE;
  else process.env.CLAUDE_MEM_ENV_FILE = savedEnvFile;
  rmSync(dir, { recursive: true, force: true });
});

for (const [path, key] of Object.entries(GUIDES)) {
  it(`${path} puts ${key} where the observer reads it`, () => {
    dir = mkdtempSync(join(tmpdir(), 'api-key-guide-'));
    const source = readFileSync(path, 'utf8');
    const example = source.match(/^ *# ~\/\.claude-mem\/\.env\r?\n([\s\S]*?)```/m)?.[1] ?? '';
    const envFile = join(dir, '.env');
    writeFileSync(envFile, example);
    process.env.CLAUDE_MEM_ENV_FILE = envFile;

    expect(getCredential(key)).toContain('your-');
    expect(source).not.toContain(`export ${key}=`);
  });
}
