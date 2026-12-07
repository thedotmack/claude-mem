import { describe, it, expect } from 'bun:test';
import { isAcceptableRealtimeUrl } from '../../../src/services/sync/SyncClient.js';

describe('realtime grant URL policy', () => {
  it('accepts wss:// to any host', () => {
    expect(isAcceptableRealtimeUrl('wss://hub.example.com/realtime/v1/websocket')).toBe(true);
  });

  it('accepts ws:// only on a loopback host (the local test/dev server)', () => {
    expect(isAcceptableRealtimeUrl('ws://127.0.0.1:5432/realtime/v1/websocket')).toBe(true);
    expect(isAcceptableRealtimeUrl('ws://localhost:5432/realtime/v1/websocket')).toBe(true);
    expect(isAcceptableRealtimeUrl('ws://[::1]:5432/realtime/v1/websocket')).toBe(true);
  });

  it('rejects ws:// to a remote host, which would put the grant token on the wire in cleartext', () => {
    expect(isAcceptableRealtimeUrl('ws://hub.example.com/realtime/v1/websocket')).toBe(false);
    expect(isAcceptableRealtimeUrl('ws://10.0.0.5:8080/realtime/v1/websocket')).toBe(false);
  });

  it('rejects non-websocket schemes and unparseable input', () => {
    expect(isAcceptableRealtimeUrl('http://hub.example.com/realtime/v1/websocket')).toBe(false);
    expect(isAcceptableRealtimeUrl('wss/hub.example.com')).toBe(false);
    expect(isAcceptableRealtimeUrl('')).toBe(false);
  });
});
