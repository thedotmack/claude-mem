import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
// See worker-utils-timeout.test.ts: eagerly freeze paths.ts on the stable
// per-run temp dir before any per-test env override poisons a later import.
import '../../src/shared/paths.js';

describe('getViewerBaseUrl', () => {
  let tempDir: string;
  let settingsPath: string;
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  const originalPublicUrl = process.env.CLAUDE_MEM_PUBLIC_URL;

  beforeEach(() => {
    tempDir = join(tmpdir(), `worker-viewer-url-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    settingsPath = join(tempDir, 'settings.json');
    process.env.CLAUDE_MEM_DATA_DIR = tempDir;
    delete process.env.CLAUDE_MEM_PUBLIC_URL;
    mock.restore();
  });

  afterEach(async () => {
    mock.restore();
    // Drop the URL this test cached, or later test files in the same run read it.
    (await import('../../src/shared/worker-utils.js')).clearPortCache();
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    if (originalPublicUrl === undefined) delete process.env.CLAUDE_MEM_PUBLIC_URL;
    else process.env.CLAUDE_MEM_PUBLIC_URL = originalPublicUrl;
    rmSync(tempDir, { recursive: true, force: true });
  });

  function writeSettings(publicUrl: string): void {
    const settings = SettingsDefaultsManager.getAllDefaults();
    settings.CLAUDE_MEM_DATA_DIR = tempDir;
    settings.CLAUDE_MEM_PUBLIC_URL = publicUrl;
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  }

  it('uses the settings.json value when no env override is present', async () => {
    writeSettings('https://37700.host.alice.example');

    const workerUtils = await import('../../src/shared/worker-utils.js');
    workerUtils.clearPortCache();

    expect(workerUtils.getViewerBaseUrl(37700)).toBe('https://37700.host.alice.example');
  });
});
