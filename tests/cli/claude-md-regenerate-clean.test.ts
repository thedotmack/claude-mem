import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const block = '<claude-mem-context>\nGenerated memory\n</claude-mem-context>';
const examples = '    example command\n\nKeep `<claude-mem-context> ... </claude-mem-context>` here.\n\n'
  + '```md\n<claude-mem-context>\nExample only\n</claude-mem-context>\n```';

function fixture(content: string) {
  const root = mkdtempSync(join(tmpdir(), 'regenerate-clean-'));
  roots.push(root);
  const cwd = join(root, 'project');
  mkdirSync(cwd);
  const file = join(cwd, 'CLAUDE.md');
  writeFileSync(file, content);
  const script = join(import.meta.dir, '../../scripts/regenerate-claude-md.ts');
  const clean = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, script, '--clean', ...args], {
      cwd, env: { ...process.env, CLAUDE_MEM_DATA_DIR: join(root, 'data') },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString();
  };
  return { file, clean };
}

test('regenerate --clean leaves a file containing only examples byte-for-byte intact', () => {
  const original = examples + '\n';
  const { file, clean } = fixture(original);
  expect(clean('--dry-run')).not.toContain('Would clean: CLAUDE.md');
  clean();
  expect(readFileSync(file, 'utf8')).toBe(original);
}, 30_000);

test('regenerate --clean removes multiple managed blocks while preserving Markdown examples and indentation', () => {
  const original = examples + '\n\n' + block + '\n\n' + block + '\n';
  const { file, clean } = fixture(original);
  expect(clean('--dry-run')).toContain('Would clean: CLAUDE.md');
  expect(readFileSync(file, 'utf8')).toBe(original);
  clean();
  expect(readFileSync(file, 'utf8')).toBe(examples);
}, 30_000);

test('regenerate --clean deletes a generated-only file only outside dry-run', () => {
  const { file, clean } = fixture(block);
  clean('--dry-run');
  expect(existsSync(file)).toBe(true);
  clean();
  expect(existsSync(file)).toBe(false);
}, 30_000);
