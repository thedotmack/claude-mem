import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const repoRoot = join(import.meta.dir, '..', '..');

/** Writes a plugin to `directory` that holds claude-mem's hooks module (src/mods/hooks-module.ts) and nothing else. */
export async function buildHooksModulePlugin(directory: string): Promise<void> {
  mkdirSync(join(directory, '.claude-plugin'));
  mkdirSync(join(directory, 'hooks'));
  writeFileSync(join(directory, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'hooks-module-engine-test', version: '0.0.0', description: 'claude-mem hooks module engine checks', author: { name: 'claude-mem' }, license: 'Apache-2.0',
  }));
  writeFileSync(join(directory, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./hooks-module.js'] }));
  await build({
    entryPoints: [join(repoRoot, 'src', 'mods', 'hooks-module.ts')],
    bundle: true,
    platform: 'neutral',
    target: 'es2022',
    format: 'esm',
    outfile: join(directory, 'hooks', 'hooks-module.js'),
    logLevel: 'error',
  });
}
