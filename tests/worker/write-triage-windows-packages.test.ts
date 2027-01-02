import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('Windows package manager writes', () => {
  it.each([
    'choco install nodejs',
    'choco install -y git python',
    'choco upgrade all',
    'choco uninstall nodejs',
    'choco pin remove git',
    'powershell -Command "choco install nodejs -y"',
    'scoop install fzf',
    'scoop update',
    'scoop update git',
    'scoop uninstall fzf',
    'scoop hold nodejs',
    'scoop unhold nodejs',
    'scoop reset nodejs-lts',
    'winget install Microsoft.PowerToys',
    'winget uninstall Microsoft.PowerToys',
    'winget upgrade --all',
    'winget get Git.Git',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'choco search nodejs',
    'choco outdated',
    'choco list --local-only',
    'choco info git',
    'scoop search fzf',
    'scoop list',
    'scoop info git',
    'scoop status',
    'winget search powershell',
    'winget show Microsoft.PowerToys',
    'winget list',
    'winget source list',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
