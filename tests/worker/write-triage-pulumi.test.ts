import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('pulumi writes', () => {
  it.each([
    'pulumi up',
    'pulumi up --yes',
    'pulumi destroy',
    'pulumi destroy --stack prod',
    'pulumi refresh',
    'pulumi import aws:s3:Bucket site srcbucket',
    'pulumi config set aws:region us-east-1',
    'pulumi config rm stale_key',
    'pulumi --stack prod up',
    'pulumi -s prod up --yes',
    'pulumi up -y -f',
    'sudo pulumi up',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'pulumi preview',
    'pulumi stack ls',
    'pulumi stack select prod',
    'pulumi config',
    'pulumi config get aws:region',
    'pulumi stack output db_url',
    'pulumi whoami',
    'pulumi logs -f',
    'pulumi login',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
