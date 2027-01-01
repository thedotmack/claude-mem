import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const readRepoFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const compose = Bun.YAML.parse(readRepoFile('docker-compose.yml')) as {
  services: Record<string, { environment: Record<string, string | null> }>;
};

/** Every environment variable that heads a row of a settings table in the hosted server docs. */
const documentedSettings = [...readRepoFile('docs/public/hosted-server.mdx')
  .matchAll(/^\| `((?:CLAUDE_MEM|OPENAI)_[A-Z_]+)(?:=1)?` \|/gm)].map(match => match[1]);

describe('docker-compose.yml', () => {
  it('passes every setting in the hosted server docs to the server or the worker', () => {
    const passed = new Set([
      ...Object.keys(compose.services['claude-mem-server'].environment),
      ...Object.keys(compose.services['claude-mem-worker'].environment),
    ]);

    expect(documentedSettings.length).toBeGreaterThan(10);
    expect(documentedSettings.filter(name => !passed.has(name))).toEqual([]);
  });

  it('meters tokens in the worker that generates them when a token cap is set', () => {
    expect(compose.services['claude-mem-worker'].environment).toHaveProperty('CLAUDE_MEM_MONTHLY_TOKEN_CAP');
  });
});
