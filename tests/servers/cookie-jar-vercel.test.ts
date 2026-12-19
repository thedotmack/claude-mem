import { describe, expect, it } from 'bun:test';
import { createVercelReader } from '../../src/servers/cookie-jar-vercel.js';

const team = 'paper-lantern', project = 'garden';
const preview = {
  state: 'READY', target: null, name: project, url: 'garden-1842-paper-lantern.vercel.app',
  creator: { username: 'not-for-the-agent' },
};
const list = (items: unknown[], contextName = team) => JSON.stringify({ contextName, deployments: items });
const lookup = (data: string) => createVercelReader(async () => data).findPreview(team, project);

describe('Cookie Jar Vercel preview', () => {
  it('uses the local CLI for only the account and latest ready preview and releases only the URL', async () => {
    const calls: string[][] = [];
    const signal = new AbortController().signal;
    const client = createVercelReader(async (args, received) => {
      expect(received).toBe(signal);
      calls.push(args);
      return args[0] === 'whoami' ? 'test-user\n' : list([preview]);
    });
    expect(await client.vercelUser(signal)).toBe('test-user');
    expect(await client.findPreview(team, project, signal)).toEqual({ url: 'https://' + preview.url });
    expect(calls).toEqual([
      ['whoami', '--non-interactive', '--no-color'],
      ['list', project, '--scope', team, '--environment', 'preview', '--status', 'READY', '--limit', '1',
        '--json', '--non-interactive', '--no-color'],
    ]);
  });

  it('distinguishes an empty result from an unverified scope or result', async () => {
    expect(await lookup(list([]))).toEqual({ url: null });
    for (const data of [list([], 'elsewhere'), list([preview], 'elsewhere'), list([preview, preview]), '{}',
      ...[{ state: 'ERROR' }, { target: 'production' }, { customEnvironment: { slug: 'stage' } },
        { name: 'other' }].map(change => list([{ ...preview, ...change }]))]) {
      await expect(lookup(data)).rejects.toThrow('could not confirm');
    }
  });

  it('rejects unsafe URLs and accepts only a generated Vercel host', async () => {
    expect(await lookup(list([{ ...preview, url: 'https://' + preview.url, target: 'preview' }]))).toEqual({
      url: 'https://' + preview.url,
    });
    for (const url of ['https://me@' + preview.url, 'a.vercel.app?a=b', 'a.vercel.app:443', 'a.vercel.app#x',
      'a.vercel.app/next', 'a.vercel.app.invalid', 'a.b.vercel.app', 'vercel.app', 'http://a.vercel.app']) {
      await expect(lookup(list([{ ...preview, url }]))).rejects.toThrow('could not confirm');
    }
  });

  it('refuses malformed identifiers and cancelled reads before launching the CLI', async () => {
    let calls = 0;
    const client = createVercelReader(async () => { calls++; return 'dev'; });
    for (const bad of ['--all', 'a/other', 'bad team', ' bad', 'a'.repeat(64), 'a.net', 'bad-', '']) {
      await expect(client.findPreview(team, bad)).rejects.toThrow();
      await expect(client.findPreview(bad, project)).rejects.toThrow();
    }
    await expect(client.findPreview(team, project, AbortSignal.abort())).rejects.toThrow();
    await expect(client.vercelUser(AbortSignal.abort())).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it('prevents CLI error details and unrecognized identities from reaching the caller', async () => {
    const client = createVercelReader(async () => { throw new Error('private details'); });
    await expect(client.vercelUser()).rejects.toThrow(/^Check that Vercel CLI is installed and signed in\.$/);
    await expect(client.findPreview(team, project)).rejects.toThrow(/^Vercel could not confirm the requested preview\.$/);
    await expect(createVercelReader(async () => 'dev\nother').vercelUser()).rejects.toThrow('signed in');
  });
});
