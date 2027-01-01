// The Cowork shim (cowork/scripts/cmem-hook.mjs) is Cowork's only capture path
// to cmem.ai, and it keeps its own copy of the worker's secret table because it
// has to stay dependency-free. Each time the worker learned a new key shape the
// copy fell behind, and keys the local worker redacts reached cmem.ai and the
// retry spool verbatim (#5483, #5543). This test holds one sample per worker
// built-in pattern: every sample must be redacted by the worker AND by the real
// shim, and a new worker pattern fails here until it gets a sample, so it
// cannot ship without the shim learning it too.
// HOME is a project-local .scratch directory, never the system temp directory.
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_REDACTION_PATTERNS, redactSensitive, type RedactionConfig } from '../../src/utils/redaction.js';

const ROOT = join(import.meta.dir, '../..');
const HOOK = join(ROOT, 'cowork/scripts/cmem-hook.mjs');
const SCRATCH = join(ROOT, '.scratch');

const rep = (char: string, count: number) => char.repeat(count);

// `text` is what a tool prints; `secret` is the part that must not leave the
// machine (the whole text when omitted).
interface Sample { text: string; secret?: string }

const SAMPLES: Record<string, Sample[]> = {
  cookie_header: [
    { text: 'Cookie: sessionid=abc123def456ghi789', secret: 'abc123def456ghi789' },
    { text: 'set-cookie: sid=Zx9Yw8Vu7Ts6Rq5Po4Nn3Mm2', secret: 'Zx9Yw8Vu7Ts6Rq5Po4Nn3Mm2' },
  ],
  curl_cookie: [{ text: "curl -b 'sid=Bb1Cc2Dd3Ee4Ff5Gg6Hh7' https://example.com", secret: 'Bb1Cc2Dd3Ee4Ff5Gg6Hh7' }],
  url_credentials: [{ text: 'postgres://app:hunter2parity@db.internal/prod', secret: 'hunter2parity' }],
  aws_access_key: [{ text: 'AKIA' + rep('Q', 16) }],
  aws_bedrock_key: [{ text: 'AB' + 'SK' + rep('B', 120) + '=' }, { text: 'bedrock-api' + '-key-YmVkcm9jay5hbWF6b25hd3MuY29t' + rep('b', 200) }],
  aws_secret_key: [
    { text: 'AWS_SECRET_ACCESS_KEY=' + rep('w', 40), secret: rep('w', 40) },
    { text: 'aws configure set aws_secret_access_key ' + rep('v', 40), secret: rep('v', 40) },
  ],
  posthog_key: [{ text: 'ph' + 'x_' + rep('h', 47) }],
  aws_session_token: [
    { text: 'AWS_SESSION_TOKEN=' + rep('t', 120), secret: rep('t', 120) },
    { text: 'aws configure set aws_session_token ' + rep('u', 120), secret: rep('u', 120) },
  ],
  azure_connection_key: [
    { text: 'AccountName=acme;AccountKey=' + rep('k', 86) + '==', secret: rep('k', 86) },
    { text: 'SharedAccessKey=' + rep('K', 43) + '=', secret: rep('K', 43) },
  ],
  azure_sas_signature: [{ text: 'https://acme.blob.core.windows.net/c/f?sp=r&sig=' + rep('g', 41) + '%2B' + 'g%3D', secret: rep('g', 41) }, { text: 'https://prod-12.westus.logic.azure.com/workflows/0a/triggers/manual/paths/invoke?sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=' + rep('l', 43), secret: rep('l', 43) }],
  readme_key: [{ text: 'rd' + 'me_' + rep('r', 70) }],
  github_pat: [{ text: 'ghp_' + rep('G', 36) }, { text: 'ghs_1234567_eyJ' + rep('h', 33) + '.eyJ' + rep('p', 120) + '.' + rep('i', 300) }],
  azure_client_secret: [{ text: 'abC8' + 'Q~' + rep('q', 34) }],
  openai_key: [{ text: 'sk-proj' + rep('O', 30) }],
  resend_key: [{ text: 'r' + 'e_' + rep('R', 8) + '_' + rep('s', 24) }],
  anthropic_key: [{ text: 'sk-ant-api03-' + rep('N', 30) }],
  slack_token: [{ text: 'xoxb-' + rep('1', 12) + '-' + rep('s', 12) }, { text: 'xoxe-1-' + rep('E', 20) }, { text: 'xapp-1-' + rep('P', 20) }, { text: 'xoxc-' + rep('2', 12) + '-' + rep('c', 64) }, { text: 'xoxd-' + rep('d', 40) + '%2B' + rep('D', 40) + '%3D' }],
  sourcegraph_token: [{ text: 'sg' + 'p_' + rep('a', 16) + '_' + rep('b', 40) }, { text: 'sg' + 'p_local_' + rep('c', 40) }, { text: 'sg' + 'p_' + rep('d', 40) }, { text: 'sl' + 'k_' + rep('e', 64) }],
  telegram_bot_token: [{ text: '123456789:A' + rep('u', 34) }, { text: 'https://api.telegram.org/bot987654321:A' + rep('U', 34) + '/getMe', secret: rep('U', 34) }],
  jwt: [{ text: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + rep('j', 20) }],
  langsmith_key: [{ text: 'ls' + 'v2_pt_' + rep('a', 32) + '_' + rep('b', 10) }, { text: 'ls' + 'v2_sk_' + rep('c', 32) + '_' + rep('d', 10) }],
  private_key_pem: [
    { text: '-----BEGIN RSA PRIVATE KEY-----\nMIIEparityRsaBody\n-----END RSA PRIVATE KEY-----', secret: 'MIIEparityRsaBody' },
    { text: '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYparityPgpBody\n-----END PGP PRIVATE KEY BLOCK-----', secret: 'lQOYparityPgpBody' },
    // Cut before its END line.
    { text: '-----BEGIN PRIVATE KEY-----\n' + rep('K', 64), secret: rep('K', 64) },
  ],
  stripe_key: [{ text: 'sk_live_' + rep('S', 24) }, { text: 'whsec_' + rep('W', 32) }],
  shippo_token: [{ text: 'ship' + 'po_live_' + rep('a', 40) }, { text: 'ship' + 'po_test_' + rep('B', 40) }],
  square_token: [{ text: 'EAAA' + rep('q', 60) }, { text: 'sq0atp-' + rep('a', 22) }, { text: 'sq0csp-' + rep('c', 43) }],
  google_api_key: [{ text: 'AIza' + rep('g', 35) }, { text: 'AQ.Ab8RN6' + rep('g', 44) }],
  pinecone_key: [{ text: 'pc' + 'sk_' + rep('p', 6) + '_' + rep('Q', 63) }],
  google_oauth_token: [{ text: 'ya29.' + rep('y', 30) }],
  google_oauth_secret: [{ text: 'GOCSPX-' + rep('q', 28) }],
  duffel_token: [{ text: 'duf' + 'fel_test_' + rep('d', 43) }, { text: 'duf' + 'fel_live_' + rep('D', 43) }],
  mapbox_token: [{ text: 'sk' + '.eyJ' + rep('m', 40) + '.' + rep('S', 22) }, { text: 'tk' + '.eyJ' + rep('t', 40) + '.' + rep('T', 22) }],
  mailgun_key: [{ text: 'ke' + 'y-' + rep('a', 32) }, { text: "curl --user 'api:ke" + 'y-' + rep('0', 32) + "'", secret: 'ke' + 'y-' + rep('0', 32) }],
  gitlab_token: [{ text: 'glpat-' + rep('L', 20) }, { text: 'gldt-' + rep('D', 20) }, { text: 'glcbt-64_' + rep('J', 20) }],
  huggingface_token: [{ text: 'hf_' + rep('H', 34) }],
  apify_token: [{ text: 'apify' + '_api_' + rep('A', 36) }],
  replicate_token: [{ text: 'r8_' + rep('R', 37) }],
  planetscale_token: [{ text: 'pscale_tkn_' + rep('t', 43) }, { text: 'mysql -ppscale_pw_' + rep('w', 43), secret: 'pscale_pw_' + rep('w', 43) }],
  contentful_token: [{ text: 'CF' + 'PAT-' + rep('C', 43) }],
  npm_token: [{ text: 'npm_' + rep('n', 36) }],
  npmrc_auth_token: [{ text: '//registry.npmjs.org/:_auth' + 'Token=fake-registry-token-' + 'a'.repeat(16), secret: 'fake-registry-token-' + 'a'.repeat(16) }],
  npmrc_password: [{ text: '//npm.acme.example/:_pass' + 'word=' + 'aHVudGVyMmh1bnRlcjI=', secret: 'aHVudGVyMmh1bnRlcjI=' }],
  docker_pat: [{ text: 'dckr_pat_' + rep('k', 27) }, { text: 'dckr_oat_' + rep('k', 27) }],
  onepassword_token: [{ text: 'op' + 's_eyJ' + rep('o', 250) }, { text: 'A' + '3-' + rep('A', 6) + '-' + rep('B', 11) + '-' + rep('C', 5) + '-' + rep('D', 5) + '-' + rep('E', 5) }, { text: 'A' + '3-' + rep('A', 6) + '-' + rep('B', 6) + '-' + rep('C', 5) + '-' + rep('D', 5) + '-' + rep('E', 5) + '-' + rep('F', 5) }],
  linear_key: [{ text: 'lin_api_' + rep('l', 40) }],
  notion_token: [{ text: 'ntn_' + rep('T', 46) }],
  buildkite_token: [{ text: 'bk' + 'ua_' + rep('k', 40) }],
  docker_config_auth: [{ text: '{"auths":{"ghcr.io":{"auth":"' + 'dXNlcjpodW50ZXIy' + '"}}}', secret: 'dXNlcjpodW50ZXIy' }],
  sendgrid_key: [{ text: 'SG.' + rep('x', 22) + '.' + rep('z', 43) }],
  brevo_key: [{ text: 'xkeysib-' + rep('e', 64) + '-' + rep('V', 16) }],
  age_secret_key: [{ text: 'AGE-SECRET-' + 'KEY-1' + rep('Q', 58) }],
  digitalocean_token: [{ text: 'dop_v1_' + rep('d', 64) }],
  shopify_token: [{ text: 'shpat_' + rep('f', 32) }],
  circleci_token: [{ text: 'CCI' + 'PAT_' + rep('c', 22) + '_' + rep('a', 40) }],
  pypi_token: [{ text: 'pypi-AgE' + rep('p', 50) }],
  crates_io_token: [{ text: 'ci' + 'o1' + rep('c', 31) }],
  nuget_key: [{ text: 'oy' + '2' + rep('n', 43) }],
  rubygems_key: [{ text: 'rubygems_' + rep('c', 48) }],
  frameio_token: [{ text: 'fio' + '-u-' + rep('f', 64) }],
  openshift_token: [{ text: 'sha' + '256~' + rep('o', 43) }],
  databricks_token: [{ text: 'dapi' + rep('b', 32) }],
  clojars_token: [{ text: 'CLOJ' + 'ARS_' + rep('c', 60) }],
  private_key_base64: [{ text: 'LS0tLS1CRUdJTi' + 'BSU0EgUFJJVkFURSBL' + rep('k', 80) }],
  vault_token: [{ text: 'hvs.' + rep('V', 90) }],
  terraform_cloud_token: [{ text: rep('t', 14) + '.atl' + 'asv1.' + rep('F', 67) }],
  nvidia_nim_key: [{ text: 'nvapi-' + rep('v', 32) }],
  runcrate_key: [{ text: 'rc_live_' + rep('r', 24) }],
  infracost_key: [{ text: 'ic' + 'o-' + rep('i', 32) }],
  cloudflare_token: [{ text: 'cfut_' + rep('u', 48) }, { text: 'cfat_' + rep('o', 48) }],
  netlify_token: [{ text: 'nfp_' + rep('t', 35) + '1' }],
  vercel_token: [{ text: 'vcp_' + rep('V', 24) }],
  tailscale_key: [{ text: 'tskey-auth-' + rep('i', 12) + '-' + rep('s', 32) }],
  fly_token: [{ text: 'fo1_' + rep('f', 43) }, { text: 'FlyV1 fm2_' + rep('L', 120), secret: 'fm2_' + rep('L', 120) }],
  groq_key: [{ text: 'gsk_' + rep('q', 52) }],
  xai_key: [{ text: 'xai-' + rep('X', 80) }],
  together_key: [{ text: 'tg' + 'p_v1_' + rep('t', 43) }],
  jina_key: [{ text: 'ji' + 'na_' + rep('j', 60) }],
  cursor_key: [{ text: 'ke' + 'y_' + rep('c', 64) }],
  voyage_key: [{ text: 'p' + 'a-V1' + rep('v', 41) }],
  wandb_key: [{ text: 'wan' + 'db_v1_' + rep('w', 77) }],
  perplexity_key: [{ text: 'pplx-' + rep('P', 48) }],
  neon_api_key: [{ text: 'na' + 'pi_' + rep('N', 64) }],
  supabase_token: [{ text: 'sbp_' + rep('e', 40) }, { text: 'sb_secret_' + rep('F', 31) }],
  sentry_token: [{ text: 'sntryu_' + rep('c', 64) }],
  grafana_token: [{ text: 'glsa_' + rep('G', 32) + '_' + rep('a', 8) }, { text: 'glc_' + rep('Q', 40) + '==' }],
  postman_key: [{ text: 'PMAK-' + rep('b', 24) + '-' + rep('c', 34) }],
  sonar_token: [{ text: 'sq' + 'u_' + rep('a', 40) }, { text: 'sq' + 'co_' + rep('S', 59) }],
  dynatrace_token: [{ text: 'dt' + '0c01.' + rep('D', 24) + '.' + rep('T', 64) }],
  harness_token: [{ text: 'pa' + 't.' + rep('h', 22) + '.' + rep('a', 24) + '.' + rep('n', 20) }],
  easypost_key: [{ text: 'EZ' + 'AK' + rep('e', 54) }],
  flutterwave_key: [{ text: 'FLW' + 'SECK-' + rep('f', 32) + '-X' }],
  new_relic_key: [{ text: 'NRAK-' + rep('N', 27) }],
  figma_token: [{ text: 'figd_' + rep('f', 40) }],
  scalingo_token: [{ text: 'tk' + '-us-' + rep('s', 48) }],
  airtable_token: [{ text: 'pat' + rep('A', 14) + '.' + rep('b', 64) }],
  pulumi_token: [{ text: 'pul-' + rep('d', 40) }],
  infisical_token: [{ text: 's' + 't.' + rep('a', 8) + '-' + rep('b', 4) + '-' + rep('c', 4) + '-' + rep('d', 4) + '-' + rep('e', 12) + '.' + rep('f', 32) }],
  doppler_token: [{ text: 'dp.pt.' + rep('D', 43) }, { text: 'dp.st.dev.' + rep('E', 43) }],
  heroku_key: [{ text: 'HRKU-AA' + rep('h', 58) }],
  prefect_key: [{ text: 'pn' + 'u_' + rep('n', 36) }],
  launchdarkly_key: [{ text: 'sd' + 'k-' + rep('a', 8) + '-' + rep('b', 4) + '-4' + rep('c', 3) + '-' + rep('d', 4) + '-' + rep('e', 12) }, { text: 'ap' + 'i-' + rep('a', 8) + '-' + rep('b', 4) + '-4' + rep('c', 3) + '-' + rep('d', 4) + '-' + rep('e', 12) }],
  meta_token: [{ text: 'EA' + 'AC' + rep('m', 120) }],
  plaid_token: [{ text: 'acc' + 'ess-production-' + rep('a', 8) + '-' + rep('b', 4) + '-4' + rep('c', 3) + '-' + rep('d', 4) + '-' + rep('e', 12) }],
  octopus_key: [{ text: 'AP' + 'I-7' + rep('Z', 25) }],
  segment_token: [{ text: 'sg' + 'p_' + rep('S', 64) }],
  kong_token: [{ text: 'kp' + 'at_' + rep('K', 49) }, { text: 'sp' + 'at_' + rep('K', 49) }],
  bitbucket_token: [{ text: 'AT' + 'CTT3' + rep('t', 180) + '=1234ABCD' }, { text: 'AT' + 'BB' + rep('p', 32) }],
  atlassian_token: [{ text: 'ATATT3' + rep('A', 186) }],
  elevenlabs_key: [{ text: 's' + 'k_' + rep('e', 48) }],
  fireworks_key: [{ text: 'f' + 'w_' + rep('F', 24) }],
  tavily_key: [{ text: 'tv' + 'ly-dev-' + rep('T', 32) }],
  firecrawl_key: [{ text: 'f' + 'c-' + rep('c', 32) }],
  hubspot_token: [{ text: 'pa' + 't-na1-' + rep('a', 8) + '-' + rep('b', 4) + '-' + rep('c', 4) + '-' + rep('d', 4) + '-' + rep('e', 12) }],
  vercel_blob_token: [{ text: 'vercel' + '_blob_rw_' + rep('s', 16) + '_' + rep('B', 30) }],
  dropbox_token: [{ text: 's' + 'l.u.' + rep('d', 140) }],
  typeform_token: [{ text: 'tf' + 'p_' + rep('t', 59) }],
  jfrog_token: [{ text: 'AK' + 'Cp' + rep('J', 69) }],
  mailchimp_key: [{ text: rep('a', 32) + '-u' + 's12' }],
  chat_webhook: [{ text: 'https://hooks.zapier.com/hooks/catch/1234567/abc12de/', secret: 'abc12de' }, { text: 'https://open.feishu.cn/open-apis/bot/v2/hook/' + rep('f', 36), secret: rep('f', 36) }],
  slack_webhook: [{ text: 'https://hooks.slack.com/services/T0000000/B0000000/' + rep('K', 24), secret: rep('K', 24) }],
  discord_webhook: [{ text: 'https://discord.com/api/webhooks/12345678901234567/' + rep('C', 60), secret: rep('C', 60) }],
  claude_mem_key: [{ text: 'cmem_' + rep('M', 32) }, { text: 'cm_pro_' + rep('m', 16) }],
};

const WORKER_CONFIG: RedactionConfig = { enabled: true, disabledBuiltinPatterns: [], customPatterns: [], logMatches: false, genericEnabled: false };

let ingested: string[] = [];
let server: ReturnType<typeof Bun.serve>;
let home: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.text();
      if (new URL(request.url).pathname === '/api/hooks/ingest') ingested.push(body);
      return Response.json({ accepted: 1 }, { status: 202 });
    },
  });
  mkdirSync(SCRATCH, { recursive: true });
  home = mkdtempSync(join(SCRATCH, 'cowork-redaction-parity-'));
});
afterAll(() => {
  server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

let toolUseCounter = 0;
function runShim(toolResponse: string): Promise<string> {
  const toolUseId = `tu_parity_${toolUseCounter++}`;
  ingested = [];
  return new Promise((resolve, reject) => {
    const child = execFile('node', [HOOK, 'observation'], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        CLAUDE_MEM_DATA_DIR: join(home, '.claude-mem'),
        CMEM_API_BASE: `http://127.0.0.1:${server.port}`,
        CMEM_API_KEY: 'test-key-1234',
        CMEM_USER_ID: 'test-user',
        CMEM_SYNC_HUB_URL: '',
        CLAUDE_MEM_WORKER_PORT: '1',
      },
      timeout: 20_000,
    }, (error, _stdout, stderr) => {
      if (error) { reject(Object.assign(error, { stderr })); return; }
      const body = ingested.join('\n');
      if (!body.includes(toolUseId)) { reject(new Error(`no ingest for ${toolUseId}; stderr: ${stderr}`)); return; }
      resolve(body);
    });
    child.stdin!.end(JSON.stringify({
      session_id: 's-parity',
      cwd: '/home/claude',
      tool_name: 'Bash',
      tool_use_id: toolUseId,
      tool_input: { command: 'cat .env' },
      tool_response: `printed: ${toolResponse}`,
    }));
  });
}

describe('Cowork shim redacts every key shape the worker redacts', () => {
  it('has a sample for every worker built-in pattern', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(BUILTIN_REDACTION_PATTERNS.map((pattern) => pattern.name).sort());
  });

  for (const [name, samples] of Object.entries(SAMPLES)) {
    samples.forEach((sample, index) => {
      const secret = sample.secret ?? sample.text;
      it(`${name} sample ${index + 1}: the worker redacts it`, () => {
        const result = redactSensitive(`printed: ${sample.text}`, WORKER_CONFIG);
        expect(result.counts[name] ?? 0).toBeGreaterThan(0);
        expect(result.redacted).not.toContain(secret);
      });
    });
  }

  it('the Cowork shim redacts every sample in one response', async () => {
    const samples = Object.entries(SAMPLES).flatMap(([name, values]) =>
      values.map((sample, index) => ({ name: `${name} sample ${index + 1}`, ...sample })));
    const body = await runShim(samples.map(sample => sample.text).join('\n'));
    expect(samples.filter(sample => body.includes(sample.secret ?? sample.text)).map(sample => sample.name)).toEqual([]);
    expect(body).toContain('[cmem-redacted]');
  });

  // `grep --color=always` output: the color codes sit before the key, or inside it.
  it('the worker and the Cowork shim redact keys in colored output', async () => {
    const color = (text: string) => `\x1b[01;31m\x1b[K${text}\x1b[m\x1b[K`;
    const github = 'ghp_' + rep('G', 36);
    const aws = rep('w', 40);
    const output = [
      color(github), `GITHUB_TOKEN=${color(github)}`, `GITHUB_TOKEN=${color('ghp_')}${rep('G', 36)}`,
      `AWS_${color('SECRET')}_ACCESS_KEY=${aws}`,
      `token=${color('abc')} password="hunter2secret"`,
    ].join('\n');
    const worker = redactSensitive(JSON.stringify({ stdout: output }), WORKER_CONFIG);
    expect(worker.counts).toEqual({ github_pat: 3, aws_secret_key: 1 });
    const sent = await runShim(output);
    expect(sent).not.toContain('hunter2secret');
    for (const text of [worker.redacted, sent]) {
      expect(text).not.toContain(rep('G', 36));
      expect(text).not.toContain(aws);
    }
  });
});
