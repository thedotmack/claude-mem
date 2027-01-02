import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('snap and flatpak writes', () => {
  it.each([
    'snap install code',
    'snap install code --classic',
    'snap remove code',
    'snap refresh',
    'snap refresh code --channel=beta',
    'snap revert code',
    'snap switch code --channel=stable',
    'sudo snap install code',
    'flatpak install flathub org.gimp.GIMP',
    'flatpak uninstall org.gimp.GIMP',
    'flatpak update',
    'flatpak upgrade',
    'flatpak remote-add flathub https://flathub.org/repo/flathub.flatpakrepo',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'snap list',
    'snap find code',
    'snap info code',
    'snap changes',
    'snap connections code',
    'flatpak list',
    'flatpak search gimp',
    'flatpak info org.gimp.GIMP',
    'flatpak remotes',
    'flatpak run org.gimp.GIMP',
    'flatpak remote-list',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
