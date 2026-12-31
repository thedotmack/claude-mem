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

  it('returns true for docker service names, Tailscale, and other private hosts', () => {
    const privateUrls = [
      'http://ollama:11434/v1',
      'http://host.docker.internal:11434/v1',
      'http://gpu-box.lan:8000/v1',
      'http://nas.home.arpa:8000/v1',
      'http://100.101.102.103:11434/v1',
      'http://[fc00::1]:11434/v1',
      'http://[fd7a:115c:a1e0::1]:11434/v1',
      'http://[fe80::1]:11434/v1',
      'http://[febf::1]:11434/v1',
    ];
    for (const url of privateUrls) {
      expect(isLocalEndpointUrl(url)).toBe(true);
    }
    expect(isLocalEndpointUrl('http://100.128.0.1/v1')).toBe(false);
    expect(isLocalEndpointUrl('file:///models')).toBe(false);
    for (const url of [
      'http://[fc::1]:11434/v1',
      'http://[fd1::1]:11434/v1',
      'http://[fe8::1]:11434/v1',
      'http://[fec0::1]:11434/v1',
    ]) {
      expect(isLocalEndpointUrl(url)).toBe(false);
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

  it('removes reasoning that has only its closing tag, draft observations included', () => {
    expect(stripLeadingThinkBlock(
      'Draft: <observation>guess</observation>\nNo, it was the cache.\n</think>\n\n<observation>x</observation>',
    )).toBe('<observation>x</observation>');
    expect(stripLeadingThinkBlock('weighing options\r\n</think>\r\n\r\n<summary>y</summary>'))
      .toBe('<summary>y</summary>');
    expect(stripLeadingThinkBlock('</think>\n\n<summary>y</summary>')).toBe('<summary>y</summary>');
    expect(stripLeadingThinkBlock('The edit strips the <think> block.\n</think>\n\n<observation>x</observation>'))
      .toBe('<observation>x</observation>');
  });

  it.each([
    '<observation>x</observation>',
    '<summary>y</summary>',
    '<skip_summary reason="nothing new" />',
  ])('removes reasoning whose closing tag is directly followed by %s', (answer) => {
    const reasoning = 'Draft: <observation>guess</observation>\nNo, it was the cache.';
    expect(stripLeadingThinkBlock(`${reasoning}</think>${answer}`)).toBe(answer);
    expect(stripLeadingThinkBlock(`${reasoning}</think>\n\n${answer}`)).toBe(answer);
    expect(stripLeadingThinkBlock(`</think>${answer}`)).toBe(answer);
  });

  it('leaves an answer that mentions the closing tag or quotes a whole block untouched', () => {
    const inlineMention = '<observation>the reply ended with </think> and no opening tag</observation>';
    expect(stripLeadingThinkBlock(inlineMention)).toBe(inlineMention);
    const quotedBlock = '<observation>Sample reply:\n<think>\nplan\n</think>\nanswer</observation>';
    expect(stripLeadingThinkBlock(quotedBlock)).toBe(quotedBlock);
  });
});
