import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { collectDiagnostics } from '../../scripts/bug-report/collector.js';

describe('bug-report versions', () => {
  const path = process.env.PATH;
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'bug-report-versions-'));
    for (const [name, version] of [['claude', '2.1.0 (Claude Code)'], ['bun', '1.4.4']]) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${version}"\n`);
      chmodSync(join(bin, name), 0o755);
      writeFileSync(join(bin, `${name}.cmd`), `@echo ${version}\r\n`);
    }
    process.env.PATH = `${bin}${delimiter}${path}`;
  });

  afterEach(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  });

  it('names the installed Claude Code, Bun and operating system', async () => {
    const { versions, platform } = await collectDiagnostics();

    expect(versions.claudeCode).toBe('2.1.0 (Claude Code)');
    expect(versions.bun).toContain('1.4.4');
    expect(platform.osVersion).not.toBe('unknown');
    if (process.platform === 'linux') expect(platform.osVersion).toContain(release());
  });
});
