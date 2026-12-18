import { describe, expect, it } from 'bun:test';

import {
  parseBearerToken,
  isLocalhost,
  hasLoopbackHostHeader,
  parseHostWithoutPort,
  hasForwardedClientHeaders,
} from '../../../src/server/middleware/request-auth-helpers.js';

describe('request-auth-helpers', () => {
  describe('parseBearerToken', () => {
    it('parses Bearer <token>', () => {
      expect(parseBearerToken('Bearer abc123')).toBe('abc123');
    });
    it('is case-insensitive on Bearer', () => {
      expect(parseBearerToken('bearer abc123')).toBe('abc123');
    });
    it('returns null for non-Bearer', () => {
      expect(parseBearerToken('Basic abc123')).toBeNull();
      expect(parseBearerToken('')).toBeNull();
      expect(parseBearerToken('Bearer')).toBeNull();
    });
    it('trims whitespace', () => {
      expect(parseBearerToken('  Bearer  tok  ')).toBe('tok');
    });
  });

  describe('isLocalhost', () => {
    function req(ip: string | undefined, remoteAddress?: string) {
      return ({ ip, socket: { remoteAddress } } as unknown) as import('express').Request;
    }
    it('recognizes IPv4 loopback', () => expect(isLocalhost(req('127.0.0.1'))).toBe(true));
    it('recognizes IPv6 loopback', () => expect(isLocalhost(req('::1'))).toBe(true));
    it('recognizes IPv4-mapped IPv6 loopback', () => expect(isLocalhost(req('::ffff:127.0.0.1'))).toBe(true));
    it('rejects remote IPs', () => expect(isLocalhost(req('192.168.1.5'))).toBe(false));
    it('falls back to the socket address only when req.ip is missing', () => {
      expect(isLocalhost(req(undefined, '127.0.0.1'))).toBe(true);
      expect(isLocalhost(req(undefined, '192.168.1.5'))).toBe(false);
      // A proxied client: the peer is loopback, but the client Express resolved is not.
      expect(isLocalhost(req('192.168.1.5', '127.0.0.1'))).toBe(false);
    });
  });

  describe('hasLoopbackHostHeader', () => {
    function req(host: string) {
      return ({ header: (name: string) => name === 'host' ? host : undefined } as unknown) as import('express').Request;
    }
    it('recognizes loopback hosts', () => {
      expect(hasLoopbackHostHeader(req('127.0.0.1:3000'))).toBe(true);
      expect(hasLoopbackHostHeader(req('localhost'))).toBe(true);
      expect(hasLoopbackHostHeader(req('[::1]'))).toBe(true);
    });
    it('rejects remote hosts', () => expect(hasLoopbackHostHeader(req('192.168.1.5:3000'))).toBe(false));
  });

  describe('parseHostWithoutPort', () => {
    it('strips port', () => expect(parseHostWithoutPort('127.0.0.1:3000')).toBe('127.0.0.1'));
    it('keeps bare host', () => expect(parseHostWithoutPort('localhost')).toBe('localhost'));
    it('handles bracketed IPv6', () => expect(parseHostWithoutPort('[::1]:3000')).toBe('::1'));
    it('lowercases', () => expect(parseHostWithoutPort('EXAMPLE.COM')).toBe('example.com'));
  });

  describe('hasForwardedClientHeaders', () => {
    function req(headers: Record<string, string | undefined>) {
      return ({ header: (name: string) => headers[name] } as unknown) as import('express').Request;
    }
    it.each(['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip'])('detects %s on its own', name => {
      expect(hasForwardedClientHeaders(req({ [name]: '1.2.3.4' }))).toBe(true);
    });
    it('is false when none present', () => expect(hasForwardedClientHeaders(req({}))).toBe(false));
  });
});
