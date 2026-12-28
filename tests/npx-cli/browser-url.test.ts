import { describe, expect, it } from 'bun:test';
import { browserOpenCommand, isSafeBrowserUrl } from '../../src/npx-cli/utils/browser-url.js';

// Same shape as the installer's sign-in link: a query whose value is an
// encoded path that itself carries ?, = and &.
const SIGN_IN_URL = `https://cmem.ai/login?next=${encodeURIComponent('/api/pro/trial/claim?pairing=abc123&setup_flow_id=def456&login_only=1')}`;
const CHECKOUT_URL = 'https://cmem.ai/api/pro/trial/claim?pairing=abc123&offer=cloud_sync_monthly';

describe('isSafeBrowserUrl', () => {
  it('accepts http and https urls', () => {
    expect(isSafeBrowserUrl('https://cmem.ai/cloud-sync')).toBe(true);
    expect(isSafeBrowserUrl('http://127.0.0.1:37777/viewer?token=abc')).toBe(true);
  });

  it('rejects non-http schemes and malformed values', () => {
    for (const url of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'not a url',
      '',
    ]) {
      expect(isSafeBrowserUrl(url)).toBe(false);
    }
  });
});

describe('browserOpenCommand', () => {
  it('opens Windows links through url.dll, never explorer.exe or a cmd shell', () => {
    for (const url of [SIGN_IN_URL, CHECKOUT_URL]) {
      const opener = browserOpenCommand(url, 'win32');
      expect(opener).toEqual({ command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] });
      expect(opener?.command).not.toMatch(/explorer|cmd/i);
    }
  });

  it('passes the URL unchanged as one argument on every platform', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const opener = browserOpenCommand(SIGN_IN_URL, platform);
      expect(opener?.args.at(-1)).toBe(SIGN_IN_URL);
      expect(opener?.args.filter(arg => arg.includes('cmem.ai'))).toHaveLength(1);
    }
  });

  it('keeps the macOS and Linux openers', () => {
    expect(browserOpenCommand(SIGN_IN_URL, 'darwin')).toEqual({ command: 'open', args: [SIGN_IN_URL] });
    expect(browserOpenCommand(SIGN_IN_URL, 'linux')).toEqual({ command: 'xdg-open', args: [SIGN_IN_URL] });
  });

  it('opens nothing for a URL isSafeBrowserUrl refuses', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      expect(browserOpenCommand('javascript:alert(1)', platform)).toBeNull();
      expect(browserOpenCommand('file:///C:/Windows/System32/calc.exe', platform)).toBeNull();
    }
  });
});
