import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingsFileCheck } from '../../src/npx-cli/commands/doctor.js';
import { CANONICAL_CLOUD_SYNC_HUB_URL } from '../../src/shared/SettingsDefaultsManager.js';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function tempSettings(content: string | null): string {
  const directory = mkdtempSync(join(tmpdir(), 'cmem-doctor-settings-'));
  directories.push(directory);
  const path = join(directory, 'settings.json');
  if (content !== null) writeFileSync(path, content);
  return path;
}

function sync(hubUrl: string, token = 'fixture-token', userId = 'fixture-user') {
  return { CLAUDE_MEM_CLOUD_SYNC_HUB_URL: hubUrl, CLAUDE_MEM_CLOUD_SYNC_TOKEN: token, CLAUDE_MEM_CLOUD_SYNC_USER_ID: userId };
}

describe('settingsFileCheck', () => {
  it('reports a missing settings file as a non-required warning', () => {
    const check = settingsFileCheck(tempSettings(null), sync(''));
    expect(check.status).toBe('warn');
    expect(check.required).toBe(false);
    expect(check.detail).toContain('not found');
  });

  it('reports valid JSON and the canonical hub as ok, with or without a trailing slash', () => {
    const path = tempSettings('{}');
    for (const hub of [CANONICAL_CLOUD_SYNC_HUB_URL, `${CANONICAL_CLOUD_SYNC_HUB_URL}/`]) {
      const check = settingsFileCheck(path, sync(hub));
      expect(check.status).toBe('ok');
      expect(check.required).toBe(false);
      expect(check.detail).toContain('canonical hub');
    }
  });

  it('treats a UTF-8 BOM as fine, because the loader strips it', () => {
    const check = settingsFileCheck(tempSettings('﻿{}'), sync(''));
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('Cloud Sync: off');
  });

  it('prints only the host of a custom hub', () => {
    const check = settingsFileCheck(tempSettings('{}'), sync('https://hub.example.test/sync/'));
    expect(check.status).toBe('ok');
    expect(check.detail).toContain('custom hub (hub.example.test)');
    expect(check.detail).not.toContain('/sync');
  });

  it('never prints credentials or a query from the hub URL', () => {
    for (const hub of ['https://user:hunter2@hub.example.test', 'https://hub.example.test/?token=hunter2']) {
      const check = settingsFileCheck(tempSettings('{}'), sync(hub));
      expect(check.status).toBe('warn');
      expect(check.detail).toContain('refused');
      expect(check.detail).not.toContain('hunter2');
    }
  });

  it('warns when the worker refuses plain http to a remote host', () => {
    const check = settingsFileCheck(tempSettings('{}'), sync('http://192.168.1.5:8787'));
    expect(check.status).toBe('warn');
    expect(check.detail).toContain('plain http to a non-loopback host');
  });

  it('reads sync as off when the hub is set but the token or user id is missing', () => {
    const path = tempSettings('{}');
    expect(settingsFileCheck(path, sync(CANONICAL_CLOUD_SYNC_HUB_URL, '')).detail).toContain('Cloud Sync: off (no token)');
    expect(settingsFileCheck(path, sync(CANONICAL_CLOUD_SYNC_HUB_URL, 'fixture-token', '')).detail).toContain('Cloud Sync: off (no user id)');
  });

  it('fails on invalid JSON without changing the exit code', () => {
    const check = settingsFileCheck(tempSettings('{not json'), sync(''));
    expect(check.status).toBe('fail');
    expect(check.required).toBe(false);
    expect(check.detail).toContain('not valid JSON');
  });

  it('fails on a non-object document without changing the exit code', () => {
    const check = settingsFileCheck(tempSettings('[]'), sync(''));
    expect(check.status).toBe('fail');
    expect(check.required).toBe(false);
    expect(check.detail).toContain('not a JSON object');
  });
});
