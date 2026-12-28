// npm and npx are .cmd shims on Windows, and Node refuses to start a .cmd file
// directly: `npx claude-mem imessage setup` stopped with `spawnSync npx.cmd EINVAL`.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as spawnModule from '../../src/shared/spawn.js';
import { npmToolInvocation } from '../../src/npx-cli/commands/imessage.js';

const COMSPEC = 'C:\\Windows\\System32\\cmd.exe';
const NPX = 'C:\\Program Files\\nodejs\\npx.cmd';

describe('npmToolInvocation', () => {
  const originalComSpec = process.env.ComSpec;
  let lookup: ReturnType<typeof spyOn>;

  beforeEach(() => {
    process.env.ComSpec = COMSPEC;
    lookup = spyOn(spawnModule, 'lookupWindowsCommand');
  });

  afterEach(() => {
    if (originalComSpec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = originalComSpec;
    lookup.mockRestore();
  });

  it('runs the .cmd shim from PATH through cmd.exe on Windows', () => {
    lookup.mockReturnValue(NPX);
    expect(npmToolInvocation('npx', ['--yes', 'some-cli@^1.0.0'], 'win32')).toEqual({
      command: COMSPEC,
      args: ['/d', '/s', '/c', `""${NPX}" "--yes" "some-cli@^1.0.0""`],
      windowsVerbatimArguments: true,
    });
  });

  it('falls back to the shim name when the lookup finds nothing', () => {
    lookup.mockReturnValue(null);
    expect(npmToolInvocation('npm', ['install'], 'win32').args.at(-1)).toBe('""npm.cmd" "install""');
  });

  it('starts npm directly elsewhere', () => {
    expect(npmToolInvocation('npm', ['install'], 'linux')).toEqual({
      command: 'npm',
      args: ['install'],
      windowsVerbatimArguments: false,
    });
    expect(lookup).not.toHaveBeenCalled();
  });
});
