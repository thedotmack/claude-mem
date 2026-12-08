import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

function read(relativePath: string): string {
  return readFileSync(path.join(projectRoot, relativePath), 'utf-8');
}

// Every resolved copy, nested ones (`"better-auth/zod": ["zod@..."`) included.
function resolvedVersions(lock: string, name: string): string[] {
  return [...lock.matchAll(new RegExp(`": \\["${name}@([^"]+)"`, 'g'))].map((m) => m[1]);
}

function allResolvedSatisfy(name: string, range: string): void {
  const versions = resolvedVersions(read('plugin/bun.lock'), name);
  expect(versions.length).toBeGreaterThan(0);
  for (const version of versions) {
    expect(Bun.semver.satisfies(version, range), `${name}@${version}`).toBe(true);
  }
}

// #6211: plugin runtime resolutions have High advisories (adm-zip 0.5.18 and
// zod 4.4.3). The server embedder now installs on demand, so its adm-zip
// override lives in plugin/package.json rather than in plugin/bun.lock.
describe('plugin runtime closure advisories', () => {
  it('pins the server-bound embedder and its adm-zip override', () => {
    const server = JSON.parse(read('plugin/server-runtime/package.json'));
    expect(server.optionalDependencies?.['@huggingface/transformers']).toBe('4.3.1');

    const manifest = JSON.parse(read('plugin/package.json'));
    expect(manifest.overrides?.['adm-zip']).toBe('^0.6.1');
  });

  it('resolves zod at 4.6.6 or later', () => {
    allResolvedSatisfy('zod', '>=4.6.6');
  });

  it('sees nested copies, not only the top-level entry', () => {
    const lock = [
      '"zod": ["zod@4.6.7", "", {}, "sha512-a"],',
      '"better-auth/zod": ["zod@4.4.3", "", {}, "sha512-b"],',
    ].join('\n');
    expect(resolvedVersions(lock, 'zod')).toEqual(['4.6.7', '4.4.3']);
  });

  it('keeps the adm-zip override and the zod floor in the generated manifest and its generator', () => {
    const manifest = JSON.parse(read('plugin/package.json'));
    expect(manifest.overrides?.['adm-zip']).toBe('^0.6.1');
    expect(manifest.dependencies?.zod).toBe('^4.6.6');

    const generator = read('scripts/build-hooks.js');
    expect(generator).toContain("'adm-zip': '^0.6.1'");
    expect(generator).toContain("'zod': '^4.6.6'");
  });
});
