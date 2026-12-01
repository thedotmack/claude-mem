import { describe, expect, it } from 'bun:test';
import { normalizeCloudSyncHubUrl } from '../../../src/services/sync/CloudSync.js';

describe('normalizeCloudSyncHubUrl', () => {
  it('keeps an https hub and strips trailing slashes', () => {
    expect(normalizeCloudSyncHubUrl(' https://sync.cmem.ai/// ')).toBe('https://sync.cmem.ai');
  });

  it('keeps a loopback http hub for local development', () => {
    expect(normalizeCloudSyncHubUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(normalizeCloudSyncHubUrl('http://localhost:8787/')).toBe('http://localhost:8787');
    expect(normalizeCloudSyncHubUrl('http://[::1]:8787')).toBe('http://[::1]:8787');
  });

  it('rejects plain http on a non-loopback host', () => {
    expect(normalizeCloudSyncHubUrl('http://hub.test')).toBe('');
    expect(normalizeCloudSyncHubUrl('http://sync.cmem.ai')).toBe('');
  });

  it('rejects non-http(s) schemes', () => {
    expect(normalizeCloudSyncHubUrl('file:///etc/passwd')).toBe('');
    expect(normalizeCloudSyncHubUrl('ftp://sync.cmem.ai')).toBe('');
  });

  it('rejects credentials, a query, or a fragment', () => {
    expect(normalizeCloudSyncHubUrl('https://user:pass@sync.cmem.ai')).toBe('');
    expect(normalizeCloudSyncHubUrl('https://sync.cmem.ai/?x=1')).toBe('');
    expect(normalizeCloudSyncHubUrl('https://sync.cmem.ai/#x')).toBe('');
  });

  it('treats empty and malformed values as unconfigured', () => {
    expect(normalizeCloudSyncHubUrl('')).toBe('');
    expect(normalizeCloudSyncHubUrl('   ')).toBe('');
    expect(normalizeCloudSyncHubUrl('not a url')).toBe('');
    expect(normalizeCloudSyncHubUrl(undefined)).toBe('');
  });
});