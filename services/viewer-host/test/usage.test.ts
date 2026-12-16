import { describe, expect, it } from 'bun:test';
import { createGate, SESSION_COOKIE } from '../src/gate.js';
import { signToken } from '../src/token.js';
import { hostedUsageEvent, tinybirdTarget } from '../src/usage.js';

const SECRET = 'x'.repeat(40);
const OWNER = 'user-owner';
const PUBLIC_ORIGIN = 'https://work.cmem.ai';
const now = () => 1_700_000_000;

function sessionCookie(): string {
  const token = signToken(SECRET, { sub: OWNER, aud: 'session', exp: now() + 3600 });
  return `${SESSION_COOKIE}=${token}`;
}

describe('hosted viewer usage', () => {
  it('reads the Tinybird token/host/datasource from env, with no fallback token', () => {
    expect(tinybirdTarget({}).token).toBe('');
    expect(tinybirdTarget({}).host).toBe('https://api.tinybird.co');
    expect(tinybirdTarget({}).datasource).toBe('claude_mem_events');
    const target = tinybirdTarget({
      CLAUDE_MEM_TINYBIRD_TOKEN: '  append-token  ',
      CLAUDE_MEM_TINYBIRD_HOST: 'https://api.us-east.tinybird.co/',
      CLAUDE_MEM_TINYBIRD_DATASOURCE: 'events',
    });
    expect(target.token).toBe('append-token');
    expect(target.host).toBe('https://api.us-east.tinybird.co');
    expect(target.datasource).toBe('events');
  });

  it('accepts only the pageview, open, and switch, with no person profile', () => {
    const page = 'https://work.cmem.ai/';
    expect(hostedUsageEvent({ event: 'pageview' }, 'work.cmem.ai', page)).toEqual({
      event: '$pageview',
      properties: {
        $process_person_profile: false,
        viewer_host: 'hosted',
        hostname: 'work.cmem.ai',
        $current_url: page,
      },
    });
    expect(hostedUsageEvent({ event: 'opened', view: 'work' }, 'work.cmem.ai', page)?.event).toBe('work_view_opened');
    expect(hostedUsageEvent({ event: 'switched', view: 'rules', previousView: 'work' }, 'work.cmem.ai', page)?.properties.previous_view).toBe('work');
    // The bar's places since the design pass Phase 3, Focus areas and Requests among them, are counted too.
    expect(hostedUsageEvent({ event: 'opened', view: 'requests' }, 'work.cmem.ai', page)?.properties.view).toBe('requests');
    expect(hostedUsageEvent({ event: 'switched', view: 'focus', previousView: 'review-stack' }, 'work.cmem.ai', page)?.event).toBe('work_view_switched');
    expect(hostedUsageEvent({ event: 'opened', view: 'timeline' }, 'work.cmem.ai', page)).toBeNull();
    expect(hostedUsageEvent({ event: 'opened', view: 'work', title: 'secret' }, 'work.cmem.ai', page)).toBeNull();
    expect(hostedUsageEvent({ event: 'pageview' }, 'work.cmem.ai', page)?.properties.$set).toBeUndefined();
  });

  it('posts the hosted events to Tinybird and not to the worker', async () => {
    const posts: { url: string; body: string }[] = [];
    const upstream: string[] = [];
    const gate = createGate({
      ownerUserId: OWNER,
      secret: SECRET,
      upstreamOrigin: 'http://127.0.0.1:9',
      publicOrigin: PUBLIC_ORIGIN,
      signInUrl: 'https://cmem.ai/work',
      now: () => now() * 1000,
      mintAnonymousId: () => '11111111-1111-4111-8111-111111111111',
      env: { CLAUDE_MEM_TINYBIRD_TOKEN: 'append-hosted' },
      fetchImpl: async (input) => {
        upstream.push(String(input));
        return new Response('nope', { status: 500 });
      },
      telemetryFetch: async (input, init) => {
        posts.push({ url: String(input), body: String(init?.body ?? '') });
        return new Response('ok', { status: 200 });
      },
    });

    const headers = {
      cookie: sessionCookie(),
      origin: PUBLIC_ORIGIN,
      host: 'work.cmem.ai',
      'content-type': 'application/json',
    };
    const opened = await gate(new Request(`${PUBLIC_ORIGIN}/api/viewer-usage`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ event: 'opened', view: 'work' }),
    }));
    expect(opened.status).toBe(204);
    expect(upstream).toHaveLength(0);
    expect(posts).toHaveLength(1);
    const payload = JSON.parse(posts[0].body) as { event: string; distinct_id: string; properties: string };
    const properties = JSON.parse(payload.properties) as Record<string, unknown>;
    expect(posts[0].url).toBe('https://api.tinybird.co/v0/events?name=claude_mem_events');
    expect(payload.event).toBe('work_view_opened');
    expect(payload.distinct_id).toBe('11111111-1111-4111-8111-111111111111');
    expect(properties.viewer_host).toBe('hosted');
    expect(properties.hostname).toBe('work.cmem.ai');
    expect(properties.$process_person_profile).toBe(false);
    expect(properties.$set).toBeUndefined();
    expect(opened.headers.get('set-cookie')).toContain('cmem_viewer_anon=11111111-1111-4111-8111-111111111111');

    const pageview = await gate(new Request(`${PUBLIC_ORIGIN}/api/viewer-usage`, {
      method: 'POST',
      headers: { ...headers, cookie: `${headers.cookie}; cmem_viewer_anon=${payload.distinct_id}` },
      body: JSON.stringify({ event: 'pageview' }),
    }));
    expect(pageview.status).toBe(204);
    expect(JSON.parse(posts[1].body).event).toBe('$pageview');
    expect(pageview.headers.get('set-cookie')).toBeNull();
  });

  it('mints a real anonymous id when none is injected', async () => {
    const posts: string[] = [];
    const gate = createGate({
      ownerUserId: OWNER,
      secret: SECRET,
      upstreamOrigin: 'http://127.0.0.1:9',
      publicOrigin: PUBLIC_ORIGIN,
      signInUrl: 'https://cmem.ai/work',
      now: () => now() * 1000,
      env: { CLAUDE_MEM_TINYBIRD_TOKEN: 'append-hosted' },
      telemetryFetch: async (_input, init) => {
        posts.push(String(init?.body ?? ''));
        return new Response('ok', { status: 200 });
      },
    });

    const response = await gate(new Request(`${PUBLIC_ORIGIN}/api/viewer-usage`, {
      method: 'POST',
      headers: { cookie: sessionCookie(), origin: PUBLIC_ORIGIN, host: 'work.cmem.ai', 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'pageview' }),
    }));
    expect(response.status).toBe(204);
    expect(posts).toHaveLength(1);
    const distinctId = (JSON.parse(posts[0]) as { distinct_id: string }).distinct_id;
    expect(distinctId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(response.headers.get('set-cookie')).toContain(`cmem_viewer_anon=${distinctId}`);
  });
});
