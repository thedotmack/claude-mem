import { describe, expect, it } from 'bun:test';
import { isLocalEndpointUrl } from '../../src/shared/local-endpoint-url.js';
import { stripLeadingThinkBlock } from '../../src/shared/assistant-text.js';

describe('isLocalEndpointUrl', () => {
  it('returns true for loopback, mDNS, and RFC1918 local hosts', () => {
    const localUrls = [
      'http://localhost:11434/v1',
      'http://foo.localhost:8000/v1',
      'http://box.local:8000/v1',
      'http://127.0.0.1:20128/v1',
      'http://[::1]:1234/v1',
      'http://10.0.0.5:8000/v1',
      'http://192.168.1.10:8000/v1',
      'http://172.16.0.1/v1',
      'http://172.31.255.1/v1',
      'http://0.0.0.0:8000/v1',
    ];
    for (const url of localUrls) {
      expect(isLocalEndpointUrl(url)).toBe(true);
    }
  });

  it('returns false for remote hosts and invalid URLs', () => {
    const remoteOrInvalidUrls = [
      'https://integrate.api.nvidia.com/v1',
      'http://172.15.0.1/v1',
      'http://172.32.0.1/v1',
      'https://localhost.evil.example/v1',
      // Public DNS names that merely start like a private IPv4 address.
      'http://10.example.com/v1',
      'http://127.example.com/v1',
      'http://192.168.example.com/v1',
      'http://172.16.example.com/v1',
      'http://10.0.0.5.example.com/v1',
      'not-a-url',
      '',
    ];
    for (const url of remoteOrInvalidUrls) {
      expect(isLocalEndpointUrl(url)).toBe(false);
    }
  });
});

describe('stripLeadingThinkBlock', () => {
  it('trims a leading multiline <think> block and surrounding whitespace', () => {
    expect(stripLeadingThinkBlock('<think>\nweighing options\n</think>\n\n<observation>x</observation>'))
      .toBe('<observation>x</observation>');
  });

  it('matches <think> tags case-insensitively with leading whitespace', () => {
    expect(stripLeadingThinkBlock('  <THINK>a</THINK><summary>y</summary>'))
      .toBe('<summary>y</summary>');
  });

  it('leaves mid-text <think> mentions and unclosed blocks untouched', () => {
    expect(stripLeadingThinkBlock('<observation>uses <think> tags</think></observation>'))
      .toBe('<observation>uses <think> tags</think></observation>');
    expect(stripLeadingThinkBlock('<think>still thinking'))
      .toBe('<think>still thinking');
  });
});
