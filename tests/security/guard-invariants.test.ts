import { describe, expect, it } from 'bun:test';
import {
  decideLocalApiAccess,
  extractLocalApiToken,
  LOCAL_API_TOKEN_HEADER,
  localApiTokenHeadersFor,
  normalizeLocalApiToken,
  safeEqualSecret,
} from '../../src/shared/local-api-token.js';
import {
  buildWorkerOriginPolicy,
  isLocalhostOrigin,
  isOwnPageOrigin,
  isTrustedWorkerHost,
  parseAllowedOriginsSetting,
  trustedWorkerHostnames,
} from '../../src/services/worker/http/middleware.js';
import { isSameHostOrigin } from '../../src/services/worker/http/origin-policy.js';
import {
  isForeignBrowserRead,
  isForeignLoopbackBrowserWrite,
} from '../../src/services/worker/http/routes/SettingsRoutes.js';
import {
  capListingPage,
  LISTING_OFFSET_CAP_MESSAGE,
  listingOffsetCapMessage,
  MAX_LISTING_OFFSET,
} from '../../src/shared/listing-offset-cap.js';
import {
  logSafeToolSummary,
  stripMemoryTags,
  stripMemoryTagsFromJsonStrings,
  stripSystemReminderBlocks,
  stripTags,
} from '../../src/utils/tag-stripping.js';

// The worker's guards are pure functions spread across four modules, and each was
// added or fixed by its own PR: the local API token policy, the Host/CORS/origin
// checks, the listing offset cap, and the tag stripper every capture path funnels
// through. Nothing pinned them together, so a new route or a refactor could drop
// one without a single test noticing. These cases are the invariants themselves,
// not a route table.

describe('the local API token fails closed', () => {
  const request = { method: 'GET', path: '/api/memories', presentedToken: 'presented', expectedToken: 'expected' };

  it('denies everything when no token is configured, because the guard is only mounted with one', () => {
    expect(decideLocalApiAccess({ ...request, presentedToken: null, expectedToken: '' })).toEqual({ allow: false, reason: 'token' });
    expect(decideLocalApiAccess({ ...request, expectedToken: '' })).toEqual({ allow: false, reason: 'token' });
  });

  it('allows exactly the presented token', () => {
    expect(decideLocalApiAccess({ ...request, presentedToken: 'expected' })).toEqual({ allow: true });
  });

  it('denies a wrong token, an empty token and no token', () => {
    expect(decideLocalApiAccess(request).allow).toBe(false);
    expect(decideLocalApiAccess({ ...request, presentedToken: '' }).allow).toBe(false);
    expect(decideLocalApiAccess({ ...request, presentedToken: null }).allow).toBe(false);
  });

  it('opens GET /api/health only, so the readiness probe works before a client has the token', () => {
    expect(decideLocalApiAccess({ ...request, path: '/api/health', presentedToken: null }).allow).toBe(true);
    expect(decideLocalApiAccess({ ...request, method: 'POST', path: '/api/health', presentedToken: null }).allow).toBe(false);
    expect(decideLocalApiAccess({ ...request, path: '/api/health/extra', presentedToken: null }).allow).toBe(false);
    expect(decideLocalApiAccess({ ...request, path: '/api/spool/ingest', presentedToken: null }).allow).toBe(false);
  });

  it('treats a whitespace-only configured token as unset', () => {
    expect(normalizeLocalApiToken('   ')).toBe('');
    expect(normalizeLocalApiToken(undefined)).toBe('');
    expect(normalizeLocalApiToken(' token ')).toBe('token');
  });

  it('compares secrets without leaking length and without throwing', () => {
    expect(safeEqualSecret('token', 'token')).toBe(true);
    expect(safeEqualSecret('token', 'tokeN')).toBe(false);
    expect(safeEqualSecret('token', 'token-longer')).toBe(false);
    expect(safeEqualSecret('', '')).toBe(true);
  });

  it('reads the token from the dedicated header or a bearer, header first', () => {
    expect(extractLocalApiToken({ 'x-claude-mem-token': ' dedicated ' })).toBe('dedicated');
    expect(extractLocalApiToken({ authorization: 'Bearer bearer-token' })).toBe('bearer-token');
    expect(extractLocalApiToken({ 'x-claude-mem-token': 'dedicated', authorization: 'Bearer bearer-token' })).toBe('dedicated');
    expect(extractLocalApiToken({ 'x-claude-mem-token': '   ', authorization: 'Bearer bearer-token' })).toBe('bearer-token');
    expect(extractLocalApiToken({})).toBeNull();
  });
});

describe('the token only travels where the user named it', () => {
  const base = {
    token: 'token',
    workerOrigin: 'http://127.0.0.1:37777',
    localOrigin: 'http://127.0.0.1:37777',
    configuredHost: '127.0.0.1',
    remoteTokenHost: '',
  };

  it('sends the token to this machine\'s own worker origin', () => {
    expect(localApiTokenHeadersFor(base)).toEqual({ [LOCAL_API_TOKEN_HEADER]: 'token' });
  });

  it('keeps the token away from another loopback port, which may be an SSH forward', () => {
    expect(localApiTokenHeadersFor({ ...base, workerOrigin: 'http://127.0.0.1:37778' })).toEqual({});
  });

  it('keeps the token away from a remote host until the opt-in names it', () => {
    const remote = {
      ...base,
      workerOrigin: 'https://worker.example.test',
      localOrigin: 'https://worker.example.test',
      configuredHost: 'worker.example.test',
    };
    expect(localApiTokenHeadersFor(remote)).toEqual({});
    expect(localApiTokenHeadersFor({ ...remote, remoteTokenHost: 'other.example.test' })).toEqual({});
    // The opt-in also has to name the host CLAUDE_MEM_WORKER_HOST already names.
    expect(localApiTokenHeadersFor({ ...remote, configuredHost: 'other.example.test', remoteTokenHost: 'worker.example.test' })).toEqual({});
    expect(localApiTokenHeadersFor({ ...remote, remoteTokenHost: 'worker.example.test' })).toEqual({ [LOCAL_API_TOKEN_HEADER]: 'token' });
  });

  it('refuses a non-http origin and an unset token', () => {
    expect(localApiTokenHeadersFor({ ...base, workerOrigin: 'file:///tmp/worker' })).toEqual({});
    expect(localApiTokenHeadersFor({ ...base, token: '' })).toEqual({});
  });
});

describe('the Host check refuses a DNS-rebinding page', () => {
  const policy = buildWorkerOriginPolicy({
    CLAUDE_MEM_ALLOWED_ORIGINS: 'https://Allowed.test/, ,https://second.test',
    CLAUDE_MEM_WORKER_HOST: 'my-host.local',
  });

  it('parses the allowlist: trimmed, lowercased, empty entries dropped', () => {
    expect(parseAllowedOriginsSetting('https://Allowed.test/, ,https://second.test')).toEqual(['https://allowed.test', 'https://second.test']);
    expect(policy.allowedOrigins).toEqual(['https://allowed.test', 'https://second.test']);
  });

  it('trusts loopback names, IPs, .localhost and the names the operator gave', () => {
    const trusted = trustedWorkerHostnames(policy);
    expect(trusted.has('localhost')).toBe(true);
    expect(trusted.has('host.docker.internal')).toBe(true);
    expect(trusted.has('my-host.local')).toBe(true);
    expect(trusted.has('allowed.test')).toBe(true);

    for (const host of ['localhost:37777', '127.0.0.1:37777', '192.0.2.10:43100', 'foo.localhost', 'my-host.local:37777']) {
      expect(isTrustedWorkerHost(host, trusted)).toBe(true);
    }
  });

  it('refuses a DNS name the operator did not name', () => {
    const trusted = trustedWorkerHostnames(policy);
    expect(isTrustedWorkerHost('evil.example', trusted)).toBe(false);
    expect(isTrustedWorkerHost('evil.example:37777', trusted)).toBe(false);
  });

  it('serves an HTTP/1.0 client that sends no Host at all', () => {
    expect(isTrustedWorkerHost(undefined, trustedWorkerHostnames(policy))).toBe(true);
    expect(isTrustedWorkerHost('', trustedWorkerHostnames(policy))).toBe(true);
  });

  it('adds the published viewer origin from CLAUDE_MEM_PUBLIC_URL', () => {
    const published = buildWorkerOriginPolicy({ CLAUDE_MEM_PUBLIC_URL: 'https://viewer.example.test/viewer.html' });
    expect(published.allowedOrigins).toEqual(['https://viewer.example.test']);
    expect(buildWorkerOriginPolicy({ CLAUDE_MEM_PUBLIC_URL: 'not a url' }).allowedOrigins).toEqual([]);
  });
});

describe('the CORS and origin checks admit only the worker\'s own page', () => {
  const policy = buildWorkerOriginPolicy({ CLAUDE_MEM_ALLOWED_ORIGINS: 'https://allowed.test' });
  const host = '127.0.0.1:37777';

  it('treats any localhost page as CORS-readable and only http as a localhost origin', () => {
    expect(isLocalhostOrigin('http://localhost:3000')).toBe(true);
    expect(isLocalhostOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isLocalhostOrigin('https://localhost:3000')).toBe(false);
    expect(isLocalhostOrigin('http://localhost.evil.test')).toBe(false);
  });

  it('calls the host and port the request was sent to its own page', () => {
    expect(isSameHostOrigin('http://192.0.2.10:43100', '192.0.2.10:43100')).toBe(true);
    expect(isSameHostOrigin('http://192.0.2.10:43100', '192.0.2.10:9999')).toBe(false);
    expect(isSameHostOrigin('not a url', '192.0.2.10:43100')).toBe(false);
    expect(isSameHostOrigin('http://192.0.2.10:43100', undefined)).toBe(false);
  });

  it('recognizes the viewer, the allowlist and another loopback name on the same port', () => {
    expect(isOwnPageOrigin('http://127.0.0.1:37777', host, policy)).toBe(true);
    expect(isOwnPageOrigin('http://localhost:37777', host, policy)).toBe(true);
    expect(isOwnPageOrigin('https://allowed.test', host, policy)).toBe(true);
  });

  it('refuses another localhost port, another machine name and a non-http scheme', () => {
    expect(isOwnPageOrigin('http://localhost:3000', host, policy)).toBe(false);
    expect(isOwnPageOrigin('http://127.0.0.1:37778', host, policy)).toBe(false);
    expect(isOwnPageOrigin('https://evil.example', host, policy)).toBe(false);
    expect(isOwnPageOrigin('file:///tmp/x', host, policy)).toBe(false);
    expect(isOwnPageOrigin('http://127.0.0.1:37777', undefined, policy)).toBe(false);
  });
});

describe('a write from a browser page that is not ours is refused', () => {
  const host = '127.0.0.1:37777';

  it('admits a caller with no Origin: hooks, the CLI and the MCP tool', () => {
    expect(isForeignLoopbackBrowserWrite({ headers: { host } })).toBe(false);
  });

  it('admits the viewer on the same host and port', () => {
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://127.0.0.1:37777', host } })).toBe(false);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://localhost:37777', host } })).toBe(false);
  });

  it('refuses another port, a non-loopback origin, a non-http scheme and a repeated header', () => {
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://localhost:3000', host } })).toBe(true);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'https://evil.example', host } })).toBe(true);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'file:///tmp/x', host } })).toBe(true);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: ['http://a.test', 'http://b.test'], host } })).toBe(true);
  });

  it('refuses when the Host is not loopback, or is missing, alongside a loopback Origin', () => {
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://localhost:3000', host: 'evil.example' } })).toBe(true);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://localhost:3000' } })).toBe(true);
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'http://localhost:3000', host: ['a', 'b'] } })).toBe(true);
  });

  it('treats a malformed Origin as foreign', () => {
    expect(isForeignLoopbackBrowserWrite({ headers: { origin: 'localhost:3000', host } })).toBe(true);
  });
});

describe('a read from a page that is not ours is refused too', () => {
  const host = '127.0.0.1:37777';

  it('admits callers with no browser headers at all', () => {
    expect(isForeignBrowserRead({ headers: { host } })).toBe(false);
  });

  it('admits the viewer\'s own same-origin fetch', () => {
    expect(isForeignBrowserRead({ headers: { origin: 'http://127.0.0.1:37777', host, 'sec-fetch-site': 'same-origin' } })).toBe(false);
    expect(isForeignBrowserRead({ headers: { host, 'sec-fetch-site': 'same-origin' } })).toBe(false);
  });

  it('refuses another page\'s Origin', () => {
    expect(isForeignBrowserRead({ headers: { origin: 'http://localhost:3000', host } })).toBe(true);
    expect(isForeignBrowserRead({ headers: { origin: 'https://evil.example', host } })).toBe(true);
  });

  it('refuses a no-cors read by its Referer or its fetch metadata alone', () => {
    expect(isForeignBrowserRead({ headers: { referer: 'http://localhost:3000/viewer.html', host } })).toBe(true);
    expect(isForeignBrowserRead({ headers: { referer: 'not a url', host } })).toBe(true);
    expect(isForeignBrowserRead({ headers: { 'sec-fetch-site': 'same-site', host } })).toBe(true);
    expect(isForeignBrowserRead({ headers: { 'sec-fetch-site': 'cross-site', host } })).toBe(true);
  });

  it('admits the viewer on the published origin through the own-origin callback', () => {
    const own = (origin: string): boolean => origin === 'https://viewer.example.test';
    expect(isForeignBrowserRead({ headers: { origin: 'https://viewer.example.test', host } }, own)).toBe(false);
    expect(isForeignBrowserRead({ headers: { origin: 'https://other.example.test', host } }, own)).toBe(true);
  });
});

describe('the listing offset cap', () => {
  it('serves an absent offset and the cap itself', () => {
    expect(listingOffsetCapMessage(undefined)).toBeNull();
    expect(listingOffsetCapMessage(0)).toBeNull();
    expect(listingOffsetCapMessage(MAX_LISTING_OFFSET)).toBeNull();
  });

  it('refuses one row past the cap with the shared message', () => {
    expect(listingOffsetCapMessage(MAX_LISTING_OFFSET + 1)).toBe(LISTING_OFFSET_CAP_MESSAGE);
    expect(listingOffsetCapMessage(5, 4)).toBe(LISTING_OFFSET_CAP_MESSAGE);
  });

  it('stops a page whose next offset would be refused', () => {
    expect(capListingPage({ hasMore: true }, MAX_LISTING_OFFSET - 5, 10)).toEqual({
      hasMore: false,
      offsetCapReached: true,
      maxOffset: MAX_LISTING_OFFSET,
    });
  });

  it('leaves a page below the cap, and a page that is already done, alone', () => {
    expect(capListingPage({ hasMore: true }, 0, 10)).toEqual({ hasMore: true });
    expect(capListingPage({ hasMore: false }, MAX_LISTING_OFFSET, 10)).toEqual({ hasMore: false });
  });
});

describe('the tag stripper is the choke point it claims to be', () => {
  it('removes a private block and reports the count', () => {
    expect(stripMemoryTags('before <private>secret</private> after')).toBe('before  after');
    expect(stripTags('a<private>x</private>b').counts.private).toBe(1);
  });

  it('drops the whole nested block, including the text between the inner close and the outer one', () => {
    const { stripped, counts } = stripTags('a<private>x<private>y</private>z</private>b');

    // `z` sits inside the outer block, so a stripper that stopped at the first
    // closing tag would leave it behind.
    expect(stripped).toBe('ab');
    expect(counts.private).toBe(2);
  });

  it('removes the memory-context block the system injects', () => {
    expect(stripMemoryTags('a<claude-mem-context>injected</claude-mem-context>b')).toBe('ab');
  });

  it('leaves an unclosed tag in ordinary prose alone', () => {
    expect(stripMemoryTags('explain how <private> works')).toBe('explain how <private> works');
  });

  it('strips every string in a structured payload without mutating the caller\'s value', () => {
    const payload = { note: 'a<private>s</private>b', list: ['x<claude-mem-context>c</claude-mem-context>'], nested: { deep: '<persisted-output>o</persisted-output>' } };
    const stripped = stripMemoryTagsFromJsonStrings(payload);

    expect(stripped).toEqual({ note: 'ab', list: ['x'], nested: { deep: '' } });
    expect(payload.note).toBe('a<private>s</private>b');
  });

  it('keeps a private block out of a tool log line', () => {
    const line = logSafeToolSummary('Bash', { command: 'echo <private>sk-private-token</private>' });

    expect(line).not.toContain('sk-private-token');
    expect(line.toLowerCase()).toContain('bash');
  });

  it('drops a system-reminder block', () => {
    expect(stripSystemReminderBlocks('a<system-reminder>noise</system-reminder>b')).toBe('ab');
  });
});
