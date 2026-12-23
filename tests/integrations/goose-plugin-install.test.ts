import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
  findGoosePluginSource,
  gooseUserPluginDirectory,
  includeInstalledGooseCapture,
  installGooseCapturePlugin,
  isOwnedGoosePlugin,
  uninstallGooseCapturePlugin,
} from '../../src/services/integrations/GoosePluginInstaller.js';

describe('Goose capture plugin install', () => {
  let tmp: string;
  let destination: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'goose-plugin-install-'));
    destination = path.join(tmp, '.agents', 'plugins', 'claude-mem');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('finds the plugin shipped beside the package root', () => {
    const source = findGoosePluginSource();
    expect(source).toBeTruthy();
    expect(existsSync(path.join(source!, 'scripts', 'hook-bridge.py'))).toBe(true);
    expect(existsSync(path.join(source!, 'hooks', 'hooks.json'))).toBe(true);
  });

  it('uses an absolute GOOSE_PATH_ROOT and ignores a relative one', () => {
    expect(gooseUserPluginDirectory({ GOOSE_PATH_ROOT: '/var/goose' }, '/home/a'))
      .toBe(path.join('/var/goose', '.agents', 'plugins', 'claude-mem'));
    expect(gooseUserPluginDirectory({ GOOSE_PATH_ROOT: 'relative' }, '/home/a'))
      .toBe(path.join('/home/a', '.agents', 'plugins', 'claude-mem'));
  });

  it('copies the plugin and leaves a foreign folder alone', () => {
    expect(installGooseCapturePlugin(destination)).toBe(0);
    expect(isOwnedGoosePlugin(destination)).toBe(true);
    expect(readFileSync(path.join(destination, 'hooks', 'hooks.json'), 'utf-8')).toContain('PostToolUseFailure');
    expect(existsSync(path.join(destination, 'tests', '__pycache__'))).toBe(false);

    const foreign = path.join(tmp, 'foreign');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(path.join(foreign, 'notes.txt'), 'keep me');
    expect(installGooseCapturePlugin(foreign)).toBe(1);
    expect(readFileSync(path.join(foreign, 'notes.txt'), 'utf-8')).toBe('keep me');
  });

  it('adds Goose to an update when capture is already installed', () => {
    expect(includeInstalledGooseCapture(['claude-code'], true)).toEqual(['claude-code', 'goose']);
    expect(includeInstalledGooseCapture(['goose'], true)).toEqual(['goose']);
    expect(includeInstalledGooseCapture(['claude-code'], false)).toEqual(['claude-code']);
  });

  it('removes only a plugin this installer owns', () => {
    expect(installGooseCapturePlugin(destination)).toBe(0);
    expect(uninstallGooseCapturePlugin(destination)).toBe(0);
    expect(existsSync(destination)).toBe(false);

    mkdirSync(destination, { recursive: true });
    writeFileSync(path.join(destination, 'notes.txt'), 'keep me');
    expect(uninstallGooseCapturePlugin(destination)).toBe(1);
    expect(readFileSync(path.join(destination, 'notes.txt'), 'utf-8')).toBe('keep me');
  });
});
