import { expect, it } from 'bun:test';
import { isCredentialReaderCommand } from '../../src/utils/redaction.js';

it.each([
  'infisical secrets get DB_PASS --plain --silent',
  'infisical secrets --env=prod',
  'infisical export --format=json | jq .',
  'railway variables',
  'railway variables --kv --service api',
  'railway variable list --json',
  'netlify env:get DATABASE_URL',
  'ntl env:list --plain --context production',
  'firebase functions:secrets:access STRIPE_KEY',
  'chamber read api db_password -q',
  'chamber export api --format dotenv',
  'dotenvx get DATABASE_URL -f .env.production',
  'pulumi config --show-secrets',
  'pulumi stack output dbPassword --show-secrets',
  'python -m keyring get pypi acme',
  'rbw get github.com',
])('matches %s', (command) => {
  expect(isCredentialReaderCommand(command)).toBe(true);
});

it.each([
  'infisical secrets set DB_PASS=x',
  'infisical run -- npm start',
  'railway variables --set PORT=3000',
  'railway variable set PORT=3000',
  'railway up',
  'netlify env:list',
  'netlify env:set PORT 3000',
  'firebase functions:secrets:set STRIPE_KEY',
  'chamber list api',
  'chamber exec api -- npm start',
  'dotenvx run -- node index.js',
  'pulumi stack output url',
  'pulumi up; echo --show-secrets',
  'keyring set pypi acme',
  'rbw list',
])('leaves %s alone', (command) => {
  expect(isCredentialReaderCommand(command)).toBe(false);
});

it('stays fast on a long line that repeats the program names', () => {
  const start = performance.now();
  for (const name of ['infisical secrets ', 'railway variables ', 'railway -a x ', 'pulumi ', 'netlify env:list ']) isCredentialReaderCommand(name.repeat(6000));
  expect(performance.now() - start).toBeLessThan(1000);
});
