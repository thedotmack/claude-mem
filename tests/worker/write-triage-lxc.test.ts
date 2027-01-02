import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('lxc and incus container writes', () => {
  it.each([
    'lxc launch ubuntu:22.04 web',
    'lxc create ubuntu:22.04 web',
    'lxc delete web',
    'lxc delete web --force',
    'lxc copy web web-backup',
    'lxc move web renamed',
    'lxc rename renamed web',
    'lxc stop web',
    'lxc start web',
    'lxc restart web',
    'lxc set web limits.cpu 4',
    'lxc unset web limits.cpu',
    'lxc publish web --alias web-image',
    'lxc export web backup.tar.gz',
    'lxc config set core.https_address :8443',
    'lxc profile set default limits.memory 2GiB',
    'lxc storage create local dir',
    'incus launch ubuntu:22.04 web',
    'incus delete web',
    'incus config set core.https_address :8443',
    'sudo lxc launch ubuntu:22.04 web',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'lxc list',
    'lxc ls',
    'lxc info web',
    'lxc exec web -- bash',
    'lxc console web',
    'lxc config show web',
    'lxc profile list',
    'lxc image list',
    'lxc storage list',
    'lxc network list',
    'lxc monitor',
    'incus list',
    'incus info web',
    'incus exec web -- uptime',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
