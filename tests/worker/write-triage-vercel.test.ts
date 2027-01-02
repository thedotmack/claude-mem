import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('vercel writes', () => {
  it.each([
    'vercel deploy --prod',
    'vercel remove my-app',
    'vercel rm my-app',
    'vercel rollback my-app',
    'vercel teardown',
    'vercel link',
    'vercel domains add example.com',
    'vercel domains rm example.com',
    'vercel alias set my-app example.com',
    'vercel env add DATABASE_URL production',
    'vercel env rm DATABASE_URL production',
    'vercel env pull .env.local',
    'vercel project add my-app',
    'vercel teams invite dev@example.com',
    'vercel dns add example.com A 1.2.3.4',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'vercel ls',
    'vercel list',
    'vercel logs my-app',
    'vercel inspect my-app',
    'vercel status',
    'vercel whoami',
    'vercel domains ls',
    'vercel env ls production',
    'vercel alias ls',
    'vercel project ls',
    'vercel open',
    'vercel dev',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
