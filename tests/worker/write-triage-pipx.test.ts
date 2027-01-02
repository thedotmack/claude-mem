import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('pipx package writes', () => {
  it.each([
    'pipx install ruff',
    'pipx install --python python3.12 poetry',
    'pipx upgrade ruff',
    'pipx upgrade-all',
    'pipx uninstall black',
    'pipx uninstall-all',
    'pipx inject ruff black',
    'pipx uninject ruff black',
    'pipx reinstall ruff',
    'sudo pipx install gh-copilot',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'pipx list',
    'pipx list --short',
    'pipx run cowsay hi',
    'pipx runpip ruff freeze',
    'pipx environment',
    'pipx ensurepath',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
