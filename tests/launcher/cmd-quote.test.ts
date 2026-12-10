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

  it('doubles a trailing run of backslashes so the closing quote is not escaped', () => {
    // The program cmd.exe starts parses its own arguments the way the CRT does:
    // a backslash immediately before a double quote escapes that quote. Left
    // undoubled, `C:\work\proj\` reaches the child as `C:\work\proj\"` — the
    // quote that should have closed the argument is swallowed into it.
    const bs = '\\';
    expect(quoteCmdArgument(`C:${bs}work${bs}proj${bs}`)).toBe(`"C:${bs}work${bs}proj${bs}${bs}"`);
    expect(quoteCmdArgument(`C:${bs}a b${bs}${bs}`)).toBe(`"C:${bs}a b${bs}${bs}${bs}${bs}"`);
    // A single backslash in the middle of an argument is data, not a prefix.
    expect(quoteCmdArgument(`C:${bs}work${bs}proj`)).toBe(`"C:${bs}work${bs}proj"`);
  });
});