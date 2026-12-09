import { describe, it, expect } from 'bun:test';
import { buildCmdWrapperInvocation, quoteCmdArgument } from '../../src/launcher/cmd-quote.js';

describe('cmd.exe wrapper invocation for a .cmd/.bat bun shim', () => {
  it('quotes every argument and wraps the payload so cmd.exe keeps it intact', () => {
    const invocation = buildCmdWrapperInvocation('cmd.exe', 'C:\\tools\\bun.cmd', [
      'C:\\a b\\worker.js',
      '--flag',
      'a&b|(c)',
    ]);

    expect(invocation.command).toBe('cmd.exe');
    expect(invocation.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(invocation.windowsVerbatimArguments).toBe(true);

    const payload = invocation.args[3];
    expect(payload.startsWith('"')).toBe(true);
    expect(payload.endsWith('"')).toBe(true);
    // Each argument is individually quoted, so cmd.exe metacharacters stay data.
    expect(payload).toContain('"C:\\tools\\bun.cmd"');
    expect(payload).toContain('"C:\\a b\\worker.js"');
    expect(payload).toContain('"a&b|(c)"');
  });

  it('doubles embedded quotes per cmd.exe rules', () => {
    expect(quoteCmdArgument('he said "hi"')).toBe('"he said ""hi"""');
  });
});