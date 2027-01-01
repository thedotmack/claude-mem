import { describe, it, expect, spyOn } from 'bun:test';
import { redactSensitive, redactJsonStrings, loadRedactionConfig, hasRedactionMarker, isCredentialReaderCommand, redactCredentialReaderResponse, CREDENTIAL_READER_MARKER, _resetRedactionConfigCache, BUILTIN_REDACTION_PATTERNS, GENERIC_REDACTION_PATTERNS } from '../../src/utils/redaction.js';
import { logger } from '../../src/utils/logger.js';

describe('redactSensitive', () => {
  it('returns input unchanged when config.enabled is false', () => {
    const input = 'plain text AKIAIOSFODNN7EXAMPLE more text';
    const result = redactSensitive(input, { enabled: false });
    expect(result.redacted).toBe(input);
    expect(result.counts).toEqual({});
    expect(result.oversize).toBe(false);
  });

  it('returns empty string and empty counts for empty input', () => {
    const result = redactSensitive('', { enabled: true });
    expect(result.redacted).toBe('');
    expect(result.counts).toEqual({});
    expect(result.oversize).toBe(false);
  });
});

describe('redactSensitive built-in patterns', () => {
  const cfg = { enabled: true };

  it.each([
    ['aws_access_key',  'export X=AKIAIOSFODNN7EXAMPLE done',                                          "<redacted type='aws_access_key'/>"],
    ['aws_access_key',  'export AWS_ACCESS_KEY_ID=ASIAIOSFODNN7EXAMPLE done',                          "<redacted type='aws_access_key'/>"],
    ['github_pat',      'token: ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 trailing',                  "<redacted type='github_pat'/>"],
    ['github_pat',      'oauth: gho_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 tail',                      "<redacted type='github_pat'/>"],
    ['github_pat',      'refresh: ghr_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 tail',                    "<redacted type='github_pat'/>"],
    ['github_pat',      'app user: ghu_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 tail',                   "<redacted type='github_pat'/>"],
    ['openai_key',      'Authorization: Bearer sk-ABCDEFGHIJ1234567890abcdef',                        "<redacted type='openai_key'/>"],
    ['anthropic_key',   'key=sk-ant-api03-abcdef1234567890ABCDEF',                                    "<redacted type='anthropic_key'/>"],
    // Split string literals here and below so GitHub's secret-push-protection
    // scanner doesn't flag these fake test fixtures as real secrets.
    ['slack_token',     'Slack: ' + 'xox' + 'b-1234567890-0987654321-abcdefghijklmnop',             "<redacted type='slack_token'/>"],
    ['jwt',             'auth: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.AbCdEf0123456789',               "<redacted type='jwt'/>"],
    ['stripe_key',      'Stripe ' + 'sk' + '_live_abcdefghijklmnopqrstuvwx',                         "<redacted type='stripe_key'/>"],
    ['stripe_key',      'STRIPE_WEBHOOK_SECRET=' + 'wh' + 'sec_aBcDeFgHiJkLmNoPqRsTuVwXyZ012345 tail', "<redacted type='stripe_key'/>"],
    ['google_api_key',  'key=AIzaSyA-0123456789abcdefghijklmnopqrstu',                                "<redacted type='google_api_key'/>"],
  ])('redacts %s', (name, input, marker) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(marker);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it('redacts Resend API keys, and leaves key names and placeholders alone', () => {
    const key = 'r' + 'e_' + '12345678' + '_' + '9ABCDEFGHJKL' + 'MNPQRSTUVWXY';
    const marker = "<redacted type='resend_key'/>";
    for (const [input, expected] of [
      [`RESEND_API_KEY=${key} tail`, `RESEND_API_KEY=${marker} tail`],
      [`resend emails list --api-key ${key}`, `resend emails list --api-key ${marker}`],
      [`const resend = new Resend('${key}');`, `const resend = new Resend('${marker}');`],
      [`curl -H "Authorization: Bearer ${key}" https://api.resend.com/emails`, `curl -H "Authorization: Bearer ${marker}" https://api.resend.com/emails`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['r' + 'e_key: string', 'r' + 'e_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // A closing `\b` after a trailing `-` needs a word character to follow, so
  // these keys were missed entirely (Google) or kept their final `-`.
  it.each([
    ['google_api_key', 'key=AIzaSyA-0123456789abcdefghijklmnopqrst- tail', "<redacted type='google_api_key'/>"],
    ['google_api_key', '"AIzaSyA-0123456789abcdefghijklmnopqrst-"', "<redacted type='google_api_key'/>"],
    ['openai_key', 'key=sk-ABCDEFGHIJ1234567890abcdef- tail', "<redacted type='openai_key'/>"],
    ['anthropic_key', 'key=sk-ant-api03-abcdef1234567890ABCDEF- tail', "<redacted type='anthropic_key'/>"],
    ['slack_token', 'Slack: ' + 'xox' + 'b-1234567890-0987654321-abcdefghijklmnop- tail', "<redacted type='slack_token'/>"],
    ['jwt', 'auth: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.AbCdEf0123456789- tail', "<redacted type='jwt'/>"],
  ])('redacts a %s whose last character is a dash', (name, input, marker) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(marker);
    expect(result.redacted).not.toContain('-' + ' tail');
    expect(result.redacted).not.toMatch(/'\/>-/);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it('redacts LangSmith personal access tokens and service keys, and leaves key names and placeholders alone', () => {
    const key = 'ls' + 'v2_pt_' + '0123456789abcdef' + '0123456789abcdef' + '_' + '0123456789';
    const marker = "<redacted type='langsmith_key'/>";
    for (const [input, expected] of [
      [`LANGSMITH_API_KEY=${key} tail`, `LANGSMITH_API_KEY=${marker} tail`],
      [`langsmith --api-key ${key} project list`, `langsmith --api-key ${marker} project list`],
      [`client = Client(api_key="${key}")`, `client = Client(api_key="${marker}")`],
      [`curl -H "x-api-key: ${key}" https://api.smith.langchain.com/info`, `curl -H "x-api-key: ${marker}" https://api.smith.langchain.com/info`],
      [`LANGCHAIN_API_KEY=${key.replace('_pt_', '_sk_')} tail`, `LANGCHAIN_API_KEY=${marker} tail`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['ls' + 'v2_pt_key: string', 'ls' + 'v2_pt_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts a GitHub App refresh token at its documented length', () => {
    const token = 'gh' + 'r_' + '1B4a2e77838347a7E420'.repeat(3) + '1B4a2e77838347a7';
    expect(token).toHaveLength(80);
    const marker = "<redacted type='github_pat'/>";
    for (const [input, expected] of [
      [`GITHUB_REFRESH_TOKEN=${token} tail`, `GITHUB_REFRESH_TOKEN=${marker} tail`],
      [JSON.stringify({ stdout: `{"refresh_token":"${token}"}\n${token}\n` }), JSON.stringify({ stdout: `{"refresh_token":"${marker}"}\n${marker}\n` })],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    expect(redactSensitive('gh' + 'r_' + 'a'.repeat(35), cfg).redacted).toBe('gh' + 'r_' + 'a'.repeat(35));
  });

  it('redacts a GitHub App installation token in its JWT form, and leaves short names alone', () => {
    const token = 'gh' + 's_1234567_' + 'ey' + 'J' + 'hbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9' + '.' + 'ey' + 'J' + 'aB3_'.repeat(30) + '.' + 'cD5-'.repeat(85) + 'cD';
    const marker = "<redacted type='github_pat'/>";
    for (const [input, expected] of [
      [`GITHUB_TOKEN=${token} tail`, `GITHUB_TOKEN=${marker} tail`],
      [`{"token":"${token}"}`, `{"token":"${marker}"}`],
      [`The token is ${token}. It expires.`, `The token is ${marker}. It expires.`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    expect(redactSensitive('ghs_token_expires_at', cfg).redacted).toBe('ghs_token_expires_at');
  });

  // Slack also issues app-level tokens (`xapp-`, Socket Mode) and refresh
  // tokens (`xoxe-`, token rotation); both grant access like a bot token.
  it.each([
    ['app-level', 'SLACK_APP_TOKEN=' + 'xa' + 'pp-1-A0123456789-1234567890123-abcdef0123456789abcdef0123456789'],
    ['refresh', 'refresh_token: ' + 'xo' + 'xe-1-My0xLTEyMzQ1Njc4OTAtMTIzNDU2Nzg5MDEyMy1hYmNkZWY'],
  ])('redacts a Slack %s token', (_kind, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain("<redacted type='slack_token'/>");
    expect(result.redacted).not.toMatch(/x(?:app|oxe)-1-/);
    expect(Object.keys(result.counts)).toEqual(['slack_token']);
  });

  it('redacts the token and the cookie of a Slack browser session', () => {
    const token = 'xo' + 'xc-123456789012-123456789012-1234567890123-' + '0a1b2c3d'.repeat(8);
    const cookie = 'xo' + 'xd-' + 'Qm9iMTIz'.repeat(8) + '%2B' + 'aB3/'.repeat(8) + '%3D';
    const marker = "<redacted type='slack_token'/>";
    for (const [input, expected] of [
      [`SLACK_MCP_XOXC_TOKEN=${token} tail`, `SLACK_MCP_XOXC_TOKEN=${marker} tail`],
      [`SLACK_MCP_XOXD_TOKEN=${cookie} tail`, `SLACK_MCP_XOXD_TOKEN=${marker} tail`],
      [`{"xoxc":"${token}","xoxd":"${cookie}"}`, `{"xoxc":"${marker}","xoxd":"${marker}"}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['xoxc-token', 'xoxd-cookie']) expect(redactSensitive(text, cfg).redacted).toBe(text);
  });

  it('redacts a Telegram bot token on its own and in a Bot API URL', () => {
    const token = '123456789' + ':AA' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ-_01234';
    const marker = "<redacted type='telegram_bot_token'/>";
    expect(redactSensitive(`TELEGRAM_BOT_TOKEN=${token} tail`, cfg).redacted).toBe(`TELEGRAM_BOT_TOKEN=${marker} tail`);
    expect(redactSensitive(`curl https://api.telegram.org/bot${token}/getMe`, cfg).redacted)
      .toBe(`curl https://api.telegram.org/bot${marker}/getMe`);
  });

  it('redacts Sourcegraph access tokens and Cody keys, and leaves key names and placeholders alone', () => {
    const token = 'sg' + 'p_' + '0123456789abcdef' + '_' + '0123456789abcdef0123' + '456789abcdef01234567';
    const local = 'sg' + 'p_local_' + '0123456789abcdef0123' + '456789abcdef01234567';
    const cody = 'sl' + 'k_' + '0123456789abcdef'.repeat(4);
    const marker = "<redacted type='sourcegraph_token'/>";
    for (const [input, expected] of [
      [`SRC_ACCESS_TOKEN=${token} tail`, `SRC_ACCESS_TOKEN=${marker} tail`],
      [`src login --access-token=${local}`, `src login --access-token=${marker}`],
      [`{"cody.accessToken":"${cody}"}`, `{"cody.accessToken":"${marker}"}`],
      [`curl -H "Authorization: token ${token}" https://sourcegraph.com/.api/graphql`, `curl -H "Authorization: token ${marker}" https://sourcegraph.com/.api/graphql`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['sg' + 'p_token: string', 'sg' + 'p_example123', token + 'extra', cody + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Access tokens of the registries a coding agent talks to; fixtures are
  // split so push protection doesn't flag them.
  it.each([
    ['gitlab_token', 'GITLAB_TOKEN=' + 'glp' + 'at-aBcDeFgHiJkLmNoPqRsT tail'],
    ['gitlab_token', 'token ' + 'glp' + 'at-aBcDeFgHiJkLmNoPqRsT_-9.01.0abcdefgh1 tail'],
    ['gitlab_token', 'GITLAB_DEPLOY_TOKEN=' + 'gl' + 'dt-aBcDeFgHiJkLmNoPqRsT tail'],
    ['gitlab_token', 'GITLAB_RUNNER_TOKEN=' + 'gl' + 'rt-aBcDeFgHiJkLmNoPqRsT tail'],
    // Every other prefix in https://docs.gitlab.com/security/tokens/.
    ...['rtr', 'cbt', 'jsrt', 'ptt', 'ft', 'imt', 'agent', 'wt', 'soat', 'ffct', 'hcat', 'oas'].map(
      (kind) => ['gitlab_token', 'token ' + 'gl' + kind + '-aBcDeFgHiJkLmNoPqRsT tail']),
    ['huggingface_token', 'HF_TOKEN=' + 'h' + 'f_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 tail'],
    ['npm_token', '//registry.npmjs.org/:_authToken=' + 'np' + 'm_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 tail'],
    ['docker_pat', 'DOCKER_PAT=' + 'dckr_' + 'pat_aBcDeFgHiJkLmNoPqRsTuVwXyZ0 tail'],
    ['docker_pat', 'docker login -u user -p ' + 'dckr_' + 'pat_aBcDeFgHiJkLmNoPqRsTuVwXyZ0 tail'],
    ['docker_pat', 'docker login -u org -p ' + 'dckr_' + 'oat_aBcDeFgHiJkLmNoPqRsTuVwXyZ0 tail'],
  ])('redacts a %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/^.*'\/> tail$/);
    expect(result.redacted).not.toMatch(/gl(?:pat|dt|rt)-|hf_a|npm_a|dckr_pat_/);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it('redacts 1Password service account tokens and account secret keys, and leaves key names and placeholders alone', () => {
    const token = 'op' + 's_ey' + 'J' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ'.repeat(10) + '==';
    const secretKey = 'A' + '3-ABC123-DEFGHJ-KLMNP-QRSTV-WXYZ2-34567';
    const joined = 'A' + '3-ABC123-DEFGHJKLMNP-QRSTV-WXYZ2-34567';
    const marker = "<redacted type='onepassword_token'/>";
    for (const [input, expected] of [
      [`OP_SERVICE_ACCOUNT_TOKEN=${token} tail`, `OP_SERVICE_ACCOUNT_TOKEN=${marker} tail`],
      [`op account add --address acme.1password.com --secret-key ${secretKey}`, `op account add --address acme.1password.com --secret-key ${marker}`],
      [`{"secretKey":"${joined}"}`, `{"secretKey":"${marker}"}`],
      [`{"headers":{"Authorization":"Bearer ${token}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['op' + 's_token: string', 'op' + 's_eyJexample123', secretKey + 'extra', token + '_extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts a Replicate API token', () => {
    const token = 'r' + '8_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789a';
    expect(redactSensitive(`REPLICATE_API_TOKEN=${token} tail`, cfg).redacted)
      .toBe("REPLICATE_API_TOKEN=<redacted type='replicate_token'/> tail");
  });

  it('redacts Apify API tokens, and leaves key names and placeholders alone', () => {
    const token = 'apify' + '_api_' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5';
    const marker = "<redacted type='apify_token'/>";
    for (const [input, expected] of [
      [`APIFY_TOKEN=${token} tail`, `APIFY_TOKEN=${marker} tail`],
      [`apify login -t ${token}`, `apify login -t ${marker}`],
      [`new ApifyClient({ token: '${token}' })`, `new ApifyClient({ token: '${marker}' })`],
      [`curl "https://api.apify.com/v2/acts?token=${token}"`, `curl "https://api.apify.com/v2/acts?token=${marker}"`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['apify' + '_api_token: string', 'apify' + '_api_XXXXXXXX', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // A PyPI token is the macaroon after `pypi-`; split for push protection too.
  const pypiMacaroon = 'AgE' + 'IcHlwaS5vcmcCJGQ1ZjE2NzBkLTk0NWUtNGNhYS1iMDhkLTI5ZDc2ZTA1MWQ2YwACKlsz-_9';
  it.each([
    ['password = ' + 'pyp' + 'i-' + pypiMacaroon + ' tail'],
    ['UV_PUBLISH_TOKEN=' + 'pyp' + 'i-' + pypiMacaroon + ' tail'],
    ['twine upload -u __token__ -p ' + 'pyp' + 'i-' + pypiMacaroon + ' tail'],
  ])('redacts a pypi_token in %s', (input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain("<redacted type='pypi_token'/> tail");
    expect(result.redacted).not.toContain('AgEIcHlwaS5vcmc');
    expect(Object.keys(result.counts)).toEqual(['pypi_token']);
  });

  it('redacts a RubyGems API key', () => {
    const key = 'ruby' + 'gems_' + '0123456789abcdef'.repeat(3);
    expect(redactSensitive(`:rubygems_api_key: ${key} tail`, cfg).redacted)
      .toBe(":rubygems_api_key: <redacted type='rubygems_key'/> tail");
  });

  it('redacts Frame.io API tokens, and leaves key names and placeholders alone', () => {
    const token = 'fio' + '-u-' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345' + '6789_-=abcdefghijklmnopqrstuvwxy';
    const marker = "<redacted type='frameio_token'/>";
    for (const [input, expected] of [
      [`FRAMEIO_TOKEN=${token} tail`, `FRAMEIO_TOKEN=${marker} tail`],
      [`new FrameioClient('${token}')`, `new FrameioClient('${marker}')`],
      [`{"token":"${token}"}`, `{"token":"${marker}"}`],
      [`curl -H "Authorization: Bearer ${token}" https://api.frame.io/v2/me`, `curl -H "Authorization: Bearer ${marker}" https://api.frame.io/v2/me`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['fio' + '-u-token: string', 'fio' + '-u-example123', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Databricks PATs (`dapi` + 32 hex) and HashiCorp Vault service/batch
  // tokens (`hvs.` / `hvb.` + base64url). Fixtures are split for push
  // protection too.
  const DATABRICKS_HEX = '0123456789abcdef'.repeat(2);
  const VAULT_SERVICE_BODY = 'CAESIJ' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-'.repeat(2) + 'aBcDeFgHiJkLmNo';
  const VAULT_BATCH_BODY = 'AAAAAQ' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-'.repeat(4);
  it.each([
    ['databricks_token', 'DATABRICKS_TOKEN=' + 'da' + 'pi' + DATABRICKS_HEX + ' tail'],
    ['databricks_token', 'token = ' + 'da' + 'pi' + DATABRICKS_HEX + '-2 tail'],
    ['databricks_token', '{"token_value": "' + 'da' + 'pi' + DATABRICKS_HEX + '"} tail'],
    ['vault_token', 'VAULT_TOKEN=' + 'hv' + 's.' + VAULT_SERVICE_BODY + ' tail'],
    ['vault_token', 'token                  ' + 'hv' + 's.' + VAULT_SERVICE_BODY + ' tail'],
    ['vault_token', 'export VAULT_TOKEN=' + 'hv' + 'b.' + VAULT_BATCH_BODY + ' tail'],
  ])('redacts a %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/'\/>(?:"\})? tail$/);
    expect(result.redacted).not.toMatch(/dapi0123|hv[sb]\.[A-Z]/);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'dapi' + 'short',
    'the dapi' + 'deadbeef helper',
    'da' + 'pi' + DATABRICKS_HEX + 'ff',
    'hv' + 's.' + 'short',
    'hv' + 's.' + VAULT_SERVICE_BODY.repeat(2),
    'hv' + 'b.' + 'aBcDeFgHiJkLmNo',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts HCP Terraform / Terraform Cloud API tokens, and leaves key names and placeholders alone', () => {
    const key = 'aBcDeFg' + 'HiJkLmN' + '.atl' + 'asv1.' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456' + '789aBcDeFgHiJkLmNoPqRsTuVwXyZ01234';
    const marker = "<redacted type='terraform_cloud_token'/>";
    for (const [input, expected] of [
      [`TF_TOKEN_app_terraform_io=${key} tail`, `TF_TOKEN_app_terraform_io=${marker} tail`],
      [`{"credentials":{"app.terraform.io":{"token":"${key}"}}}`, `{"credentials":{"app.terraform.io":{"token":"${marker}"}}}`],
      [`credentials "app.terraform.io" { token = "${key}" }`, `credentials "app.terraform.io" { token = "${marker}" }`],
      [`curl -H "Authorization: Bearer ${key}" https://app.terraform.io/api/v2/account/details`, `curl -H "Authorization: Bearer ${marker}" https://app.terraform.io/api/v2/account/details`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['the .atl' + 'asv1. segment', 'abc.atl' + 'asv1.example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Clojars deploy tokens, and leaves key names and placeholders alone', () => {
    const token = 'CLOJ' + 'ARS_' + '0123456789abcdef'.repeat(3) + 'aBcDeFgHiJkL';
    const marker = "<redacted type='clojars_token'/>";
    for (const [input, expected] of [
      [`CLOJARS_PASSWORD=${token} tail`, `CLOJARS_PASSWORD=${marker} tail`],
      [`clojure -T:build deploy :password '"${token}"'`, `clojure -T:build deploy :password '"${marker}"'`],
      [`{:username "acme" :password "${token}"}`, `{:username "acme" :password "${marker}"}`],
      [`<password>${token}</password>`, `<password>${marker}</password>`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['CLOJ' + 'ARS_PASSWORD: string', 'CLOJ' + 'ARS_example123', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Two providers claude-mem's own OpenAI-compatible presets onboard users for
  // (src/shared/openai-compat-presets.ts): the NVIDIA NIM hint says the key
  // starts with `nvapi-`, Runcrate's says `rc_live_`. Neither prefix was
  // claimed by openai_key (`sk-`), so such a key pasted into a session was
  // stored verbatim. Fixtures are split for push protection too.
  const NVAPI_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ' + '0123456789aBcDeFgHiJkLmNoP';
  const RUNCRATE_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ' + '0123456789aBcDeF';
  it.each([
    ['nvidia_nim_key', 'CLAUDE_MEM_OPENAI_COMPAT_API_KEY=' + 'nva' + 'pi-' + NVAPI_BODY + ' tail'],
    ['nvidia_nim_key', 'curl -H "Authorization: Bearer ' + 'nva' + 'pi-' + NVAPI_BODY + '" tail'],
    ['runcrate_key', 'OPENAI_COMPAT_API_KEY=' + 'rc_' + 'live_' + RUNCRATE_BODY + ' tail'],
    ['runcrate_key', '{"apiKey":"' + 'rc_' + 'live_' + RUNCRATE_BODY + '"} tail'],
  ])('redacts a %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789');
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it('redacts Infracost API keys, and leaves key names and placeholders alone', () => {
    const key = 'ic' + 'o-' + 'aBcDeFgHiJkLmNoP' + 'qRsTuVwXyZ012345';
    const marker = "<redacted type='infracost_key'/>";
    for (const [input, expected] of [
      [`INFRACOST_API_KEY=${key} tail`, `INFRACOST_API_KEY=${marker} tail`],
      [`infracost configure set api_key ${key}`, `infracost configure set api_key ${marker}`],
      [`api_key: ${key}`, `api_key: ${marker}`],
      [`curl -H "X-Api-Key: ${key}" https://pricing.api.infracost.io/graphql`, `curl -H "X-Api-Key: ${marker}" https://pricing.api.infracost.io/graphql`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['ic' + 'o-key: string', 'ic' + 'o-example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts a New Relic user API key', () => {
    const key = 'NRAK-' + 'A1B2C3D4E5F6G7H8J9K0L1M2N3P';
    expect(redactSensitive(`newrelic profile add --apiKey ${key} --region us`, cfg).redacted)
      .toBe("newrelic profile add --apiKey <redacted type='new_relic_key'/> --region us");
  });

  it.each(['tkn', 'oauth', 'pw'])('redacts a PlanetScale pscale_%s_ secret', (kind) => {
    const secret = 'pscale_' + kind + '_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789-_aBcDe';
    expect(redactSensitive(`mysql -h db.example.com -p${secret} main`, cfg).redacted)
      .toBe("mysql -h db.example.com -p<redacted type='planetscale_token'/> main");
    expect(redactSensitive(`pscale branch list app --service-token ${secret} --org acme`, cfg).redacted)
      .toBe("pscale branch list app --service-token <redacted type='planetscale_token'/> --org acme");
  });

  it('redacts Contentful personal access tokens, and leaves key names and placeholders alone', () => {
    const key = 'CF' + 'PAT-' + 'aBcDeFgHiJkLmNoPqRsT' + 'uVwXyZ0123456789aBcDe' + '_-';
    const marker = "<redacted type='contentful_token'/>";
    for (const [input, expected] of [
      [`CONTENTFUL_MANAGEMENT_TOKEN=${key} tail`, `CONTENTFUL_MANAGEMENT_TOKEN=${marker} tail`],
      [`contentful space list --management-token ${key}`, `contentful space list --management-token ${marker}`],
      [`contentful.createClient({ accessToken: '${key}' })`, `contentful.createClient({ accessToken: '${marker}' })`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['CF' + 'PAT-key: string', 'CF' + 'PAT-example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it.each(['k', 'ut', 'at'])('redacts a Cloudflare cf%s_ token', (kind) => {
    const token = 'cf' + kind + '_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789aBcD' + '1a2b3c4d';
    expect(redactSensitive(`CLOUDFLARE_API_TOKEN=${token} tail`, cfg).redacted)
      .toBe("CLOUDFLARE_API_TOKEN=<redacted type='cloudflare_token'/> tail");
  });

  it.each(['p', 'c', 'o'])('redacts a Netlify nf%s_ token, and leaves a function name of the same length alone', (kind) => {
    const token = 'nf' + kind + '_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789';
    expect(redactSensitive(`NETLIFY_AUTH_TOKEN=${token} tail`, cfg).redacted)
      .toBe("NETLIFY_AUTH_TOKEN=<redacted type='netlify_token'/> tail");
    const name = 'nf' + kind + '_' + 'register_unregister_target_device_cb';
    expect(name).toHaveLength(token.length);
    expect(redactSensitive(name, cfg).redacted).toBe(name);
  });

  it.each(['p', 'i', 'a', 'r', 'k'])('redacts a Vercel vc%s_ token, and leaves a snake_case name alone', (kind) => {
    const token = 'vc' + kind + '_' + 'aBcDeFgHiJkLmNoPqRsTuVwX';
    expect(redactSensitive(`vercel deploy --token ${token} --prod`, cfg).redacted)
      .toBe("vercel deploy --token <redacted type='vercel_token'/> --prod");
    const name = 'vc' + kind + '_transport_recv_dgram_cb_register';
    expect(redactSensitive(name, cfg).redacted).toBe(name);
  });

  it('redacts Square tokens and secrets, and leaves application IDs and base64 text alone', () => {
    const body = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-'.repeat(2);
    const access = 'EA' + 'AA' + body.slice(0, 60);
    for (const secret of [access, 'sq0' + 'atp-' + body.slice(0, 22), 'sq0' + 'csp-' + body.slice(0, 43)]) {
      expect(redactSensitive(`SQUARE_KEY=${secret} tail`, cfg).redacted).toBe("SQUARE_KEY=<redacted type='square_token'/> tail");
    }
    for (const text of ['sq0idp-' + body.slice(0, 22), `iVBOR/${access}`, `${access}+Zm9v`]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Shippo API tokens, and leaves key names and placeholders alone', () => {
    const token = 'ship' + 'po_live_' + '0123456789abcdef0123' + '456789abcdef01234567';
    const marker = "<redacted type='shippo_token'/>";
    for (const [input, expected] of [
      [`SHIPPO_API_KEY=${token} tail`, `SHIPPO_API_KEY=${marker} tail`],
      [`curl -H "Authorization: ShippoToken ${token}" https://api.goshippo.com/shipments`, `curl -H "Authorization: ShippoToken ${marker}" https://api.goshippo.com/shipments`],
      [`new Shippo({ apiKeyHeader: "${token}" })`, `new Shippo({ apiKeyHeader: "${marker}" })`],
      [`SHIPPO_TOKEN=${token.replace('live', 'test')}`, `SHIPPO_TOKEN=${marker}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['ship' + 'po_token: string', 'ship' + 'po_example123', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Tailscale keys, and leaves placeholders alone', () => {
    const key = 'ts' + 'key-auth-k123456CNTRL-' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';
    expect(redactSensitive(`tailscale up --auth-key=${key} --ssh`, cfg).redacted)
      .toBe("tailscale up --auth-key=<redacted type='tailscale_key'/> --ssh");
    expect(redactSensitive('TS_AUTHKEY=tskey-auth-xxxxx', cfg).redacted).toBe('TS_AUTHKEY=tskey-auth-xxxxx');
  });

  it('redacts Fly.io tokens after FlyV1, in FLY_API_TOKEN lines and alone', () => {
    // Built from pieces so the sample is not a token shape on its own.
    const macaroon = 'fm' + '2_lJPECAAAAAAA' + 'Bc9dE8fG7hI6jK5lM4nO3pQ2rS1tU0vW+xY/z'.repeat(3);
    const other = 'fm' + '2_lJPETAAAAAAA' + 'Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe+Dc/b'.repeat(3) + '==';
    const marker = "<redacted type='fly_token'/>";
    expect(redactSensitive(`FlyV1 ${macaroon},${other}`, cfg).redacted).toBe(`FlyV1 ${marker},${marker}`);
    expect(redactSensitive(`FLY_API_TOKEN="FlyV1 ${macaroon}"`, cfg).redacted).toBe(`FLY_API_TOKEN="FlyV1 ${marker}"`);
    expect(redactSensitive(JSON.stringify({ stdout: `FlyV1 ${macaroon}\n` }), cfg).redacted)
      .toBe(JSON.stringify({ stdout: `FlyV1 ${marker}\n` }));
    const personal = 'fo' + '1_' + 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9d';
    expect(redactSensitive(`fly auth token\n${personal}`, cfg).redacted).toBe(`fly auth token\n${marker}`);
  });

  it('leaves short or prefix-only fm2_ text alone', () => {
    for (const text of ['FlyV1 fm2_xxxxx', 'fm2_' + 'a'.repeat(99), 'see fo1_ in the docs', 'perform2_' + 'a'.repeat(120)]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Linear and Notion keys; split for push protection too.
  const LINEAR_BODY = 'aBcDeFgHiJkLmNoPqRsT' + 'uVwXyZ0123456789aBcD';
  const NOTION_BODY = '1234567890aBcDeFgHiJkLmNoPqRsT' + 'uVwXyZ0123456789';
  const NOTION_LEGACY_BODY = 'aBcDeFgHiJkLmNoPqRsTuVw' + 'XyZ0123456789aBcDeFg';
  it.each([
    ['linear_key', 'export LINEAR_API_KEY=' + 'lin_' + 'api_' + LINEAR_BODY + ' tail', LINEAR_BODY],
    ['linear_key', 'curl -H "Authorization: ' + 'lin_' + 'api_' + LINEAR_BODY + '" tail', LINEAR_BODY],
    ['notion_token', 'NOTION_TOKEN=' + 'nt' + 'n_' + NOTION_BODY + ' tail', NOTION_BODY],
    ['notion_token', '{"OPENAPI_MCP_HEADERS":"Bearer ' + 'nt' + 'n_' + NOTION_BODY + '"} tail', NOTION_BODY],
    ['notion_token', 'NOTION_API_KEY=' + 'sec' + 'ret_' + NOTION_LEGACY_BODY + ' tail', NOTION_LEGACY_BODY],
  ])('redacts a %s in %s', (name, input, body) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain(body);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'lin_api_short',
    'ntn_short',
    'secret_sauce',
    'the secret_key_base setting',
    'lin_api_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts Buildkite API access tokens, and leaves key names and placeholders alone', () => {
    const key = 'bk' + 'ua_' + '0123456789abcdefghij' + 'klmnopqrstuvwxyz0123';
    const marker = "<redacted type='buildkite_token'/>";
    for (const [input, expected] of [
      [`BUILDKITE_API_TOKEN=${key} tail`, `BUILDKITE_API_TOKEN=${marker} tail`],
      [`bk configure --org my-org --token ${key}`, `bk configure --org my-org --token ${marker}`],
      [`{"env":{"BUILDKITE_API_TOKEN":"${key}"}}`, `{"env":{"BUILDKITE_API_TOKEN":"${marker}"}}`],
      [`curl -H "Authorization: Bearer ${key}" https://api.buildkite.com/v2/user`, `curl -H "Authorization: Bearer ${marker}" https://api.buildkite.com/v2/user`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['bk' + 'ua_key: string', 'bk' + 'ua_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Groq and xAI API keys; split for push protection too.
  const GROQ_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ' + '0123456789aBcDeFgHiJkLmNoP';
  const XAI_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789aBcD' + 'eFgHiJkLmNoPqRsTuVwXyZ0123456789aBcDeFgH';
  it.each([
    ['groq_key', 'export GROQ_API_KEY=' + 'gs' + 'k_' + GROQ_BODY + ' tail'],
    ['groq_key', 'curl -H "Authorization: Bearer ' + 'gs' + 'k_' + GROQ_BODY + '" tail'],
    ['xai_key', 'XAI_API_KEY=' + 'xa' + 'i-' + XAI_BODY + ' tail'],
    ['xai_key', '{"apiKey":"' + 'xa' + 'i-' + XAI_BODY + '"} tail'],
  ])('redacts a %s in %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789');
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'gsk_short',
    'xai-short',
    'the xai-sdk package',
    'gsk_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  // Perplexity API keys (`pplx-` + 48 alphanumerics); split for push
  // protection like the fixtures above.
  const PPLX_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789' + 'AbCdEfGhIjKl';
  it.each([
    ['perplexity_key', 'export PERPLEXITY_API_KEY=' + 'ppl' + 'x-' + PPLX_BODY + ' tail'],
    ['perplexity_key', 'curl -H "Authorization: Bearer ' + 'ppl' + 'x-' + PPLX_BODY + '" tail'],
    ['perplexity_key', '{"api_key":"' + 'ppl' + 'x-' + PPLX_BODY + '"} tail'],
  ])('redacts a %s in %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain('aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789');
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  // Every vendor key printed at the start of a line: the worker scans
  // JSON.stringify(toolResponse), where that newline (or a tab/CR) arrives as
  // the two characters `\n`, which a bare `\b` can't match after. Split
  // literals keep GitHub push protection off these fake fixtures.
  const A36 = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789';
  const HEX64 = '0123456789abcdef'.repeat(4);
  const AFTER_NEWLINE_KEYS: [string, string][] = [
    ['github_pat', 'gh' + 'p_' + A36],
    ['openai_key', 's' + 'k-ABCDEFGHIJ1234567890abcdef'],
    ['anthropic_key', 's' + 'k-ant-api03-abcdef1234567890ABCDEF'],
    ['slack_token', 'xox' + 'b-1234567890-0987654321-abcdefghijklmnop'],
    ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.AbCdEf0123456789'],
    ['stripe_key', 'sk' + '_live_abcdefghijklmnopqrstuvwx'],
    ['google_api_key', 'AI' + 'zaSyA-0123456789abcdefghijklmnopqrstu'],
    ['google_oauth_token', 'ya' + '29.' + A36],
    ['gitlab_token', 'gl' + 'pat-' + 'aBcDeFgHiJkLmNoPqRsT'],
    ['huggingface_token', 'h' + 'f_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ01234567'],
    ['npm_token', 'np' + 'm_' + A36],
    ['docker_pat', 'dckr' + '_pat_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0'],
    ['linear_key', 'lin_' + 'api_' + A36 + 'abcd'],
    ['notion_token', 'nt' + 'n_' + '1234567890' + A36],
    ['sendgrid_key', 'S' + 'G.' + 'aBcDeFgHiJkLmNoPqRsTuV' + '.' + A36 + 'aBcDeFg'],
    ['digitalocean_token', 'do' + 'p_v1_' + HEX64],
    ['shopify_token', 'shp' + 'at_' + HEX64.slice(0, 32)],
    ['pypi_token', 'py' + 'pi-AgE' + A36 + A36],
    ['databricks_token', 'da' + 'pi' + HEX64.slice(0, 32)],
    ['vault_token', 'hv' + 's.' + A36.repeat(3)],
    ['nvidia_nim_key', 'nv' + 'api-' + A36],
    ['runcrate_key', 'rc_' + 'live_' + A36],
    ['groq_key', 'gs' + 'k_' + A36 + 'aBcDeFgHiJkLmNoP'],
    ['xai_key', 'xa' + 'i-' + A36 + A36 + 'aBcDeFgH'],
    ['perplexity_key', 'ppl' + 'x-' + A36 + 'AbCdEfGhIjKl'],
    ['supabase_token', 'sb' + 'p_' + HEX64.slice(0, 40)],
    ['sentry_token', 'sntr' + 'yu_' + HEX64],
    ['claude_mem_key', 'cm' + 'em_' + A36 + 'abcdefg'],
  ];
  it.each(AFTER_NEWLINE_KEYS)('redacts a %s printed right after a newline, raw and JSON-escaped', (name, key) => {
    for (const separator of ['\n', '\t', '\r\n']) {
      const output = `Deployment ready.${separator}${key}`;
      for (const text of [output, JSON.stringify({ stdout: output })]) {
        const result = redactSensitive(text, cfg);
        expect(result.counts[name]).toBe(1);
        expect(result.redacted).not.toContain(key);
      }
      const stored = redactSensitive(JSON.stringify({ stdout: output }), cfg).redacted;
      expect(JSON.parse(stored).stdout).toBe(`Deployment ready.${separator}<redacted type='${name}'/>`);
    }
  });

  // `grep --color=always` and colored CLIs put `ESC[32m` or `ESC[K` right before a
  // key, or inside it. JSON.stringify writes ESC as `\u001b`, and once more
  // escaped when the output holds JSON of its own.
  const E = '\x1b';
  const grep = (text: string) => `${E}[01;31m${E}[K${text}${E}[m${E}[K`;
  it.each(AFTER_NEWLINE_KEYS)('redacts a %s in colored output, raw and JSON-escaped', (name, key) => {
    const marker = `<redacted type='${name}'/>`;
    for (const [shown, stored] of [
      [`${E}[32m${key}${E}[39m`, `${E}[32m${marker}${E}[39m`],
      [grep(key), grep(marker)],
      // grep matched only the first characters of the key, or only the last.
      [grep(key.slice(0, 3)) + key.slice(3), `${E}[01;31m${E}[K${marker}`],
      [key.slice(0, -4) + grep(key.slice(-4)), `${marker}${E}[m${E}[K`],
    ]) {
      const output = `Deployment ready: ${shown}\ndone`;
      const redacted = `Deployment ready: ${stored}\ndone`;
      expect(redactSensitive(output, cfg)).toEqual({ redacted, counts: { [name]: 1 }, oversize: false });
      const json = redactSensitive(JSON.stringify({ stdout: output }), cfg).redacted;
      expect(JSON.parse(json)).toEqual({ stdout: redacted });
      const nested = redactSensitive(JSON.stringify({ text: JSON.stringify({ stdout: output }) }), cfg).redacted;
      expect(JSON.parse(JSON.parse(nested).text)).toEqual({ stdout: redacted });
    }
  });

  it('redacts an AWS secret when grep colors part of its key name', () => {
    const line = `AWS_${grep('SECRET')}_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY12`;
    expect(redactSensitive(line, cfg).redacted).toBe(`AWS_${grep('SECRET')}_ACCESS_KEY=<redacted type='aws_secret_key'/>`);
  });

  it('redacts both keys when only a color code stands between them, as in git diff --color-words', () => {
    const [before, after] = ['np' + 'm_' + A36, 'np' + 'm_' + A36.toUpperCase()];
    const line = `NPM_TOKEN=${E}[31m${before}${E}[m${E}[32m${after}${E}[m`;
    const result = redactSensitive(line, cfg);
    expect(result.counts).toEqual({ npm_token: 2 });
    expect(result.redacted).toBe(`NPM_TOKEN=${E}[31m<redacted type='npm_token'/>${E}[m${E}[32m<redacted type='npm_token'/>${E}[m`);
  });

  it('still redacts a key that a color code separates from the next word', () => {
    const key = 'np' + 'm_' + A36;
    expect(redactSensitive(`${key}${E}[0mdone, then ${key}`, cfg).redacted)
      .toBe(`<redacted type='npm_token'/>${E}[0mdone, then <redacted type='npm_token'/>`);
  });

  it('redacts a colored key in a field over the size cap', () => {
    const key = 'gh' + 'p_' + A36;
    const result = redactSensitive(`${'x '.repeat(600_000)}${grep('ghp_')}${A36} ${E}[32m${key}${E}[0m`, cfg);
    expect(result.oversize).toBe(true);
    expect(result.counts).toEqual({ github_pat: 2 });
    expect(result.redacted).not.toContain(A36);
  });

  it('leaves color codes and colored text with no secret in it unchanged', () => {
    const output = `${E}[32mPASS${E}[0m tests/a.test.ts`;
    for (const text of [output, JSON.stringify({ stdout: output }), String.raw`const green = '\u001b[32m';`]) {
      expect(redactSensitive(text, cfg)).toEqual({ redacted: text, counts: {}, oversize: false });
    }
  });

  it('still leaves a key-shaped run inside a longer word alone', () => {
    const word = 'xgh' + 'p_' + A36;
    expect(redactSensitive(word, cfg).redacted).toBe(word);
    expect(redactSensitive(JSON.stringify({ stdout: `a ${word}` }), cfg).redacted).toBe(JSON.stringify({ stdout: `a ${word}` }));
  });

  // Perplexity model ids share the `pplx-` prefix; their `-`/`.` separators
  // and short bodies keep them out of the 48-alphanumeric key pattern.
  it.each([
    'pplx-embed-v1-4b',
    'pplx-decider-v1.2',
    'the pplx- prefix',
    'pplx_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789AbCdEfGhIjKl',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts Neon API keys, and leaves key names and placeholders alone', () => {
    const key = 'na' + 'pi_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345' + '6789abcdefghijklmnopqrstuvwxyz01';
    const marker = "<redacted type='neon_api_key'/>";
    for (const [input, expected] of [
      [`NEON_API_KEY=${key} tail`, `NEON_API_KEY=${marker} tail`],
      [`neonctl projects list --api-key ${key}`, `neonctl projects list --api-key ${marker}`],
      [`npx @neondatabase/mcp-server-neon start ${key}`, `npx @neondatabase/mcp-server-neon start ${marker}`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['na' + 'pi_key: string', 'na' + 'pi_examplekey123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Supabase and Sentry tokens; split for push protection too.
  const SUPABASE_BODY = '0123456789abcdef0123' + '456789abcdef01234567';
  const SENTRY_USER_BODY = '0123456789abcdef0123456789abcdef' + '0123456789abcdef0123456789abcdef';
  const SENTRY_ORG_PAYLOAD = 'eyJpYXQiOjE3MDAwMDAwMDAuMDAwMDAwLCJ1cmwiOiJodHRwczovL3NlbnRyeS5pbyIs' + 'Im9yZyI6ImV4YW1wbGUtb3JnIn0=';
  const SENTRY_ORG_SECRET = 'aBcDeFgHiJkLmNoPqRsTuVwXy' + 'Z0123456789+/aBcDe';
  it.each([
    ['supabase_token', 'export SUPABASE_ACCESS_TOKEN=' + 'sb' + 'p_' + SUPABASE_BODY + ' tail', SUPABASE_BODY],
    ['supabase_token', '{"env":{"SUPABASE_ACCESS_TOKEN":"' + 'sb' + 'p_' + SUPABASE_BODY + '"}} tail', SUPABASE_BODY],
    ['supabase_token', 'SUPABASE_SECRET_KEY=' + 'sb' + '_secret_' + 'aBcDeFgHiJkLmNoPqRsTuV_wXyZ0123' + ' tail', 'aBcDeFgHiJkLmNoPqRsTuV_wXyZ0123'],
    ['sentry_token', 'SENTRY_AUTH_TOKEN=' + 'sntr' + 'yu_' + SENTRY_USER_BODY + ' tail', SENTRY_USER_BODY],
    ['sentry_token', 'sentry-cli sourcemaps upload --auth-token ' + 'sntr' + 'ys_' + SENTRY_ORG_PAYLOAD + '_' + SENTRY_ORG_SECRET + ' tail', SENTRY_ORG_SECRET],
    ['sentry_token', '[auth]\ntoken=' + 'sntr' + 'ys_' + SENTRY_ORG_PAYLOAD + '_' + SENTRY_ORG_SECRET + ' tail', SENTRY_ORG_PAYLOAD],
  ])('redacts a %s in %s', (name, input, body) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain(body);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'sbp_short',
    'sb_secret_key_name',
    'sb_publishable_' + 'aBcDeFgHiJkLmNoPqRsTuV_wXyZ0123',
    'sntryu_short',
    'sntrys_short_token',
    'sbp_' + '0123456789abcdef0123456789abcdef',
    'sntryu_' + '0123456789abcdef0123456789abcdef',
    'the sntrys_ prefix',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  // Grafana service account / Cloud tokens and Postman API keys; split for
  // push protection too.
  const GRAFANA_SA_BODY = 'aBcDeFgHiJkLmNoP' + 'qRsTuVwXyZ012345';
  const GRAFANA_SA_CHECK = '0a1b' + '2c3d';
  const GRAFANA_CLOUD_BODY = 'eyJvIjoiMTIzNDU2IiwibiI6InN0YWNr' + 'LWRlcGxveSIsImsiOiJhQmNEZUZnSGlK' + 'a0xtTm9QcVJzVHUifQ==';
  const FIGMA_BODY = 'aBcDeFgHiJkLmNoPqRsT' + 'uVwXyZ0123456789_-aB';
  const POSTMAN_ID = '0123456789abcdef' + '01234567';
  const POSTMAN_SECRET = '0123456789abcdef0' + '123456789abcdef01';
  it.each([
    ['grafana_token', 'export GRAFANA_SERVICE_ACCOUNT_TOKEN=' + 'gl' + 'sa_' + GRAFANA_SA_BODY + '_' + GRAFANA_SA_CHECK + ' tail', GRAFANA_SA_BODY],
    ['grafana_token', 'curl -H "Authorization: Bearer ' + 'gl' + 'sa_' + GRAFANA_SA_BODY + '_' + GRAFANA_SA_CHECK + '" tail', GRAFANA_SA_BODY],
    ['grafana_token', 'GRAFANA_CLOUD_TOKEN=' + 'gl' + 'c_' + GRAFANA_CLOUD_BODY + ' tail', GRAFANA_CLOUD_BODY],
    ['postman_key', 'POSTMAN_API_KEY=' + 'PM' + 'AK-' + POSTMAN_ID + '-' + POSTMAN_SECRET + ' tail', POSTMAN_SECRET],
    ['figma_token', 'curl -H "X-Figma-Token: ' + 'fig' + 'd_' + FIGMA_BODY + '" tail', FIGMA_BODY],
    ['postman_key', '{"apiKey": "' + 'PM' + 'AK-' + POSTMAN_ID + '-' + POSTMAN_SECRET + '"} tail', POSTMAN_SECRET],
  ])('redacts a %s in %s', (name, input, body) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain(body);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'glsa_short',
    'gl' + 'sa_' + 'aBcDeFgHiJkLmNoP' + '_0a1b2c3d',
    'gl' + 'sa_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345' + '_nothexhex',
    'glc_short',
    'the glc_ prefix',
    'PMAK-short',
    'PM' + 'AK-' + '0123456789abcdef01234567' + '-0123',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts SonarQube / SonarCloud tokens, and leaves key names and placeholders alone', () => {
    const key = 'sq' + 'p_' + '0123456789abcdef0123' + '456789abcdef01234567';
    const marker = "<redacted type='sonar_token'/>";
    for (const [input, expected] of [
      [`SONAR_TOKEN=${key} tail`, `SONAR_TOKEN=${marker} tail`],
      [`sonar-scanner -Dsonar.token=${key}`, `sonar-scanner -Dsonar.token=${marker}`],
      [`curl -u ${key}: https://sonarcloud.io/api/authentication/validate`, `curl -u ${marker}: https://sonarcloud.io/api/authentication/validate`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
      [`SONAR_TOKEN=${key.replace('p_', 'u_')} tail`, `SONAR_TOKEN=${marker} tail`],
      [`SONAR_TOKEN=${key.replace('p_', 'a_')} tail`, `SONAR_TOKEN=${marker} tail`],
      [`SONAR_TOKEN=${'sq' + 'co_' + 'aB3dE9'.repeat(9) + 'aB3dE'} tail`, `SONAR_TOKEN=${marker} tail`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['sq' + 'p_key: string', 'sq' + 'p_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Scalingo API tokens, and leaves key names and placeholders alone', () => {
    const token = 'tk' + '-us-' + 'aBcDeFgHiJkLmNoPqRsTuVwX' + 'yZ0123456789_-abcdefghij';
    const marker = "<redacted type='scalingo_token'/>";
    for (const [input, expected] of [
      [`SCALINGO_API_TOKEN=${token} tail`, `SCALINGO_API_TOKEN=${marker} tail`],
      [`scalingo login --api-token ${token}`, `scalingo login --api-token ${marker}`],
      [`{"token":"${token}"}`, `{"token":"${marker}"}`],
      [`curl -u :${token} https://auth.scalingo.com/v1/tokens/exchange`, `curl -u :${marker} https://auth.scalingo.com/v1/tokens/exchange`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['tk' + '-us-token: string', 'tk' + '-us-example123', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts an Airtable personal access token', () => {
    const token = 'pa' + 'tAbCdEfGhIjK012' + '.' + '0123456789abcdef'.repeat(4);
    expect(redactSensitive(`AIRTABLE_API_KEY=${token} tail`, cfg).redacted)
      .toBe("AIRTABLE_API_KEY=<redacted type='airtable_token'/> tail");
  });

  // Pulumi access tokens and Doppler personal tokens; split for push
  // protection too.
  const PULUMI_BODY = '0123456789abcdef0123' + '456789abcdef01234567';
  const DOPPLER_BODY = 'aBcDeFgHiJkLmNoPqRsTu' + 'VwXyZ0123456789aBcDeFg';
  it.each([
    ['pulumi_token', 'export PULUMI_ACCESS_TOKEN=' + 'pu' + 'l-' + PULUMI_BODY + ' tail', PULUMI_BODY],
    ['pulumi_token', '{"accessToken": "' + 'pu' + 'l-' + PULUMI_BODY + '"} tail', PULUMI_BODY],
    ['doppler_token', 'DOPPLER_TOKEN=' + 'dp' + '.pt.' + DOPPLER_BODY + ' tail', DOPPLER_BODY],
    ['doppler_token', 'doppler configure set token ' + 'dp' + '.pt.' + DOPPLER_BODY + ' tail', DOPPLER_BODY],
    ...['ct', 'sa', 'said', 'scim', 'audit', 'st', 'st.dev_personal'].map(
      (kind) => ['doppler_token', 'DOPPLER_TOKEN=' + 'dp.' + kind + '.' + DOPPLER_BODY + ' tail', DOPPLER_BODY]),
  ])('redacts a %s in %s', (name, input, body) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain(body);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'pul-short',
    'pu' + 'l-' + '0123456789abcdef0123456789abcdef0123456G',
    'pu' + 'l-' + '0123456789abcdef0123456789abcdef012345678',
    'dp.pt.short',
    'dp' + '.pt.' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789aBc',
    'dp' + '.st.' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789aBc',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts Infisical service tokens, and leaves key names and placeholders alone', () => {
    const key = 's' + 't.' + '01234567-89ab-cdef-0123-456789abcdef' + '.' + '0123456789abcdef' + '0123456789abcdef' + '.' + '0123456789abcdef' + '0123456789abcdef';
    const marker = "<redacted type='infisical_token'/>";
    for (const [input, expected] of [
      [`INFISICAL_TOKEN=${key} tail`, `INFISICAL_TOKEN=${marker} tail`],
      [`infisical run --token=${key} -- npm start`, `infisical run --token=${marker} -- npm start`],
      [`{"serviceToken":"${key}"}`, `{"serviceToken":"${marker}"}`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
      [`INFISICAL_TOKEN=${key.slice(0, -33)} tail`, `INFISICAL_TOKEN=${marker} tail`],
      [`Use ${key.slice(0, -33)}.`, `Use ${marker}.`],
      [`Use ${key}.`, `Use ${marker}.`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['s' + 't.key: string', 's' + 't.example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Heroku API keys and Atlassian API tokens; split for push protection too.
  const HEROKU_BODY = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ01234' + '56789_-aBcDeFgHiJkLmNoPqRsS';
  const ATLASSIAN_BODY = ('xYz0123456789_-aBcDeFgHiJkLmNoPqRsTuVw' + 'XyZ0123456789').repeat(3) + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ=0A1B2C';
  it.each([
    ['heroku_key', 'export HEROKU_API_KEY=' + 'HR' + 'KU-AA' + HEROKU_BODY + ' tail', HEROKU_BODY],
    ['heroku_key', 'machine api.heroku.com login me@example.com password ' + 'HR' + 'KU-AA' + HEROKU_BODY + ' tail', HEROKU_BODY],
    ['atlassian_token', 'JIRA_API_TOKEN=' + 'ATA' + 'TT3' + ATLASSIAN_BODY + ' tail', ATLASSIAN_BODY],
    ['atlassian_token', 'curl -u me@example.com:' + 'ATA' + 'TT3' + ATLASSIAN_BODY + ' tail', ATLASSIAN_BODY],
  ])('redacts a %s in %s', (name, input, body) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toContain(body);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'HRKU-short',
    'HR' + 'KU-AA' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789',
    'HR' + 'KU-BB' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ01234' + '56789_-aBcDeFgHiJkLmNoPqRs',
    'ATATT3short',
    'ATA' + 'TT3' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it('redacts Prefect Cloud API keys, and leaves key names and placeholders alone', () => {
    const key = 'pn' + 'u_' + 'aBcDeFgHiJkLmNoPqR' + 'sTuVwXyZ0123456789';
    const marker = "<redacted type='prefect_key'/>";
    for (const [input, expected] of [
      [`PREFECT_API_KEY=${key} tail`, `PREFECT_API_KEY=${marker} tail`],
      [`prefect cloud login -k ${key}`, `prefect cloud login -k ${marker}`],
      [`[profiles.cloud]\nPREFECT_API_KEY = "${key}"`, `[profiles.cloud]\nPREFECT_API_KEY = "${marker}"`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['pn' + 'u_key: string', 'pn' + 'u_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it.each([
    'glpat-short',
    'gldt-short',
    'glrt-short',
    'hf_short',
    'npm_short',
    'dckr_pat_short',
    'the hf_transformers module',
    'npm_config_cache=/tmp/x',
    'pypi-AgEshort',
    'pypi-simple index',
  ])(
    'leaves %s alone',
    (input) => {
      expect(redactSensitive(input, cfg).redacted).toBe(input);
    },
  );

  // Provider API keys that CLIs and `.env` files print; fixtures are split so
  // push protection doesn't flag them.
  it.each([
    ['sendgrid_key', 'SENDGRID_API_KEY=' + 'S' + 'G.aBcDeFgHiJkLmNoPqRsTuV.aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_-aBcDe tail'],
    ['digitalocean_token', 'DIGITALOCEAN_TOKEN=' + 'do' + 'p_v1_' + '0123456789abcdef'.repeat(4) + ' tail'],
    ['digitalocean_token', 'refresh_token: ' + 'do' + 'r_v1_' + 'fedcba9876543210'.repeat(4) + ' tail'],
    ['shopify_token', 'SHOPIFY_ACCESS_TOKEN=' + 'sh' + 'pat_' + '0123456789abcdef'.repeat(2) + ' tail'],
    ['shopify_token', 'secret ' + 'sh' + 'pss_' + 'ABCDEF0123456789'.repeat(2) + ' tail'],
  ])('redacts a %s', (name, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain(`<redacted type='${name}'/>`);
    expect(result.redacted).toMatch(/^.*'\/> tail$/);
    expect(result.redacted).not.toMatch(/SG\.a|_v1_|shp(?:at|ss)_/);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it('redacts CircleCI personal API tokens, and leaves key names and placeholders alone', () => {
    const key = 'CCI' + 'PAT_' + 'aBcDeFgHiJk' + 'LmNoPqRsTuV' + '_' + '0123456789abcdef0123' + '456789abcdef01234567';
    const marker = "<redacted type='circleci_token'/>";
    for (const [input, expected] of [
      [`CIRCLECI_CLI_TOKEN=${key} tail`, `CIRCLECI_CLI_TOKEN=${marker} tail`],
      [`circleci setup --no-prompt --host https://circleci.com --token ${key}`, `circleci setup --no-prompt --host https://circleci.com --token ${marker}`],
      [`{"env":{"CIRCLECI_TOKEN":"${key}"}}`, `{"env":{"CIRCLECI_TOKEN":"${marker}"}}`],
      [`curl -H "Circle-Token: ${key}" https://circleci.com/api/v2/me`, `curl -H "Circle-Token: ${marker}" https://circleci.com/api/v2/me`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['CCI' + 'PAT_key: string', 'CCI' + 'PAT_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it.each(['key', 'smtp'])('redacts a Brevo x%ssib- key', (kind) => {
    const key = 'x' + kind + 'sib-' + '0123456789abcdef'.repeat(4) + '-' + 'aBcDeFgHiJkL0123';
    expect(redactSensitive(`BREVO_KEY=${key} tail`, cfg).redacted)
      .toBe("BREVO_KEY=<redacted type='brevo_key'/> tail");
  });

  it('redacts age encryption secret keys, and leaves key names and placeholders alone', () => {
    const key = 'AGE-SECRET-' + 'KEY-1' + 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L'.repeat(2).slice(0, 58);
    const marker = "<redacted type='age_secret_key'/>";
    for (const [input, expected] of [
      [`SOPS_AGE_KEY=${key} tail`, `SOPS_AGE_KEY=${marker} tail`],
      [`# public key: age1example\n${key}`, `# public key: age1example\n${marker}`],
      [`echo ${key} | age-keygen -y`, `echo ${marker} | age-keygen -y`],
      [`{"ageKey":"${key}"}`, `{"ageKey":"${marker}"}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['AGE-SECRET-' + 'KEY-1: string', 'AGE-SECRET-' + 'KEY-1EXAMPLE123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  // Google OAuth 2.0 access tokens (`ya29.`), what `gcloud auth
  // print-access-token` and the metadata server print. Split for push
  // protection like the fixtures above.
  it.each([
    ['$ gcloud auth print-access-token\n' + 'ya' + '29.a0AfB_byC1x2Y3z4-W5v6U7t8S9r0QpOnMlKjIhGfEdCbA tail'],
    ['curl -H "Authorization: Bearer ' + 'ya' + '29.a0AfB_byC1x2Y3z4-W5v6U7t8S9r0QpOnMlKjIhGfEdCbA" tail'],
    ['{"access_token":"' + 'ya' + '29.c.Elt0BxAbCdEfGhIjKlMnOpQrStUvWxYz0123456789","expires_in":3599} tail'],
  ])('redacts a google_oauth_token in %s', (input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain("<redacted type='google_oauth_token'/>");
    expect(result.redacted).toMatch(/ tail$/);
    expect(result.redacted).not.toMatch(/a0AfB_|Elt0Bx/);
    expect(Object.keys(result.counts)).toEqual(['google_oauth_token']);
  });

  it('redacts a Google OAuth client secret, also in JSON text after a line break', () => {
    const secret = 'GOC' + 'SPX-aBcDeFgHiJkLmNoPqRsTuVwX_Y-Z';
    const marker = "<redacted type='google_oauth_secret'/>";
    expect(redactSensitive(`gcloud login ${secret} tail`, cfg).redacted).toBe(`gcloud login ${marker} tail`);
    expect(redactSensitive(JSON.stringify(`id\n${secret}`), cfg).redacted).toBe(JSON.stringify(`id\n${marker}`));
    expect(redactSensitive('GOCSPX-your-client-secret', cfg).redacted).toBe('GOCSPX-your-client-secret');
  });

  it('redacts Gemini auth keys, and leaves short text alone', () => {
    const key = 'AQ' + '.Ab8RN6' + 'Kx9_mP-2'.repeat(5) + 'aB3d';
    const marker = "<redacted type='google_api_key'/>";
    for (const [input, expected] of [
      [`GEMINI_API_KEY=${key} tail`, `GEMINI_API_KEY=${marker} tail`],
      [`curl -H "x-goog-api-key: ${key}" https://generativelanguage.googleapis.com/v1beta/models`, `curl -H "x-goog-api-key: ${marker}" https://generativelanguage.googleapis.com/v1beta/models`],
      [`new GoogleGenAI({ apiKey: '${key}' })`, `new GoogleGenAI({ apiKey: '${marker}' })`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['AQ.Abstract', 'FAQ.About_the_project']) expect(redactSensitive(text, cfg).redacted).toBe(text);
  });

  it('redacts Duffel API tokens, and leaves key names and placeholders alone', () => {
    const token = 'duf' + 'fel_test_' + 'aBcDeFgHiJkLmNoPqRsTuV' + 'wXyZ0123456789_-aBcDe';
    const marker = "<redacted type='duffel_token'/>";
    for (const [input, expected] of [
      [`DUFFEL_ACCESS_TOKEN=${token} tail`, `DUFFEL_ACCESS_TOKEN=${marker} tail`],
      [`new Duffel({ token: '${token}' })`, `new Duffel({ token: '${marker}' })`],
      [`{"headers":{"Authorization":"Bearer ${token}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
      [`DUFFEL_TOKEN=${token.replace('test', 'live')}`, `DUFFEL_TOKEN=${marker}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['duf' + 'fel_token: string', 'duf' + 'fel_example123', token + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Mapbox secret and temporary tokens, and leaves public tokens and look-alikes alone', () => {
    const payload = 'eyJ1IjoiamFuZWRvZSIsImEiOiJjbHgxMjNhYmMwMDAwMDBxcjF6Z3d4eXp6In0';
    const token = 'sk' + '.' + payload + '.' + 'AbCdEfGhIjKlMnOpQrStUv';
    const marker = "<redacted type='mapbox_token'/>";
    for (const [input, expected] of [
      [`MAPBOX_ACCESS_TOKEN=${token} tail`, `MAPBOX_ACCESS_TOKEN=${marker} tail`],
      [`mapboxgl.accessToken = '${token}';`, `mapboxgl.accessToken = '${marker}';`],
      [`https://api.mapbox.com/tokens/v2/jane?access_token=${token}`, `https://api.mapbox.com/tokens/v2/jane?access_token=${marker}`],
      [JSON.stringify({ stdout: `${token.replace('sk.', 'tk.')}\n` }), JSON.stringify({ stdout: `${marker}\n` })],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['pk' + '.' + payload + '.' + 'AbCdEfGhIjKlMnOpQrStUv', 'sk' + '.eyJ' + 'short.sig', 'task.eyJ' + 'a'.repeat(40) + '.' + 'b'.repeat(22)]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it.each([
    ['elevenlabs_key', 's' + 'k_' + 'e'.repeat(48)],
    ['fireworks_key', 'f' + 'w_' + 'F'.repeat(24)],
    ['tavily_key', 'tv' + 'ly-dev-' + 'T'.repeat(32)],
    ['firecrawl_key', 'f' + 'c-' + 'c'.repeat(32)],
    ['hubspot_token', 'pa' + 't-na1-' + 'a'.repeat(8) + '-' + 'b'.repeat(4) + '-' + 'c'.repeat(4) + '-' + 'd'.repeat(4) + '-' + 'e'.repeat(12)],
    ['vercel_blob_token', 'vercel' + '_blob_rw_' + 's'.repeat(16) + '_' + 'B'.repeat(30)],
    ['dropbox_token', 's' + 'l.u.' + 'd'.repeat(140)],
    ['typeform_token', 'tf' + 'p_' + 't'.repeat(59)],
    ['jfrog_token', 'AK' + 'Cp' + 'J'.repeat(69)],
    ['mailchimp_key', 'a'.repeat(32) + '-u' + 's12'],
  ])('redacts a %s wherever tools print it, and not a longer run', (name, key) => {
    const marker = `<redacted type='${name}'/>`;
    for (const wrap of [
      (value: string) => `SERVICE_KEY=${value} tail`,
      (value: string) => `client({ key: '${value}' })`,
      (value: string) => `curl -H "Authorization: Bearer ${value}" https://api.example.com`,
      (value: string) => JSON.stringify({ stdout: `${value}\n` }),
    ]) {
      expect(redactSensitive(wrap(key), cfg).redacted).toBe(wrap(marker));
    }
    expect(redactSensitive(`x${key}`, cfg).redacted).toBe(`x${key}`);
  });

  it('leaves names and placeholders that share a provider prefix alone', () => {
    for (const text of [
      'tvly-YOUR_API_KEY', 'fc-YOUR_API_KEY', 'fw_update', 'sk_test', 'pat-na1-short', 'vercel_blob_rw_token',
      'sl.example', 'tfp_token', 'commit ' + 'a'.repeat(32), 'region a1-us12', 'sk_' + 'a'.repeat(47),
    ]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Mailgun private API keys, and leaves key names and look-alikes alone', () => {
    const key = 'ke' + 'y-' + '0f3a9c4e8b7d2a6f' + '1e5c9b3d7a1f4e8c';
    const marker = "<redacted type='mailgun_key'/>";
    for (const [input, expected] of [
      [`MAILGUN_API_KEY=${key} tail`, `MAILGUN_API_KEY=${marker} tail`],
      [`curl -s --user 'api:${key}' https://api.mailgun.net/v3/example.com/messages`, `curl -s --user 'api:${marker}' https://api.mailgun.net/v3/example.com/messages`],
      [`mailgun.client({ username: 'api', key: '${key}' })`, `mailgun.client({ username: 'api', key: '${marker}' })`],
      [JSON.stringify({ stdout: `${key}\n` }), JSON.stringify({ stdout: `${marker}\n` })],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['primary-key-' + 'a'.repeat(20), 'ke' + 'y-' + 'A'.repeat(32), 'ke' + 'y-' + 'a'.repeat(31), key + 'f', 'monkey-' + 'a'.repeat(32)]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts registry tokens in .npmrc that have no npm_ prefix', () => {
    const line = '//registry.example.com/:_auth' + 'Token=';
    const marker = "<redacted type='npmrc_auth_token'/>";
    for (const token of ['01234567-89ab-cdef-0123-456789abcdef', 'dGVzdHVzZXI6dGVzdHBhc3M=/+abc']) {
      expect(redactSensitive(`${line}${token}\nregistry=https://registry.example.com/`, cfg).redacted)
        .toBe(`${line}${marker}\nregistry=https://registry.example.com/`);
      expect(redactSensitive(JSON.stringify({ stdout: `${line}"${token}"\n` }), cfg).redacted)
        .toBe(JSON.stringify({ stdout: `${line}"MARKER"\n` }).replace('MARKER', marker));
    }
    expect(redactSensitive(line + 'np' + 'm_' + 'a'.repeat(36), cfg).redacted).toBe(`${line}<redacted type='npm_token'/>`);
    for (const text of [line + '${NPM_TOKEN}', 'the _authToken setting', line + '<your-token-goes-right-here>']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts Pinecone API keys, and leaves key names and placeholders alone', () => {
    const key = 'pc' + 'sk_' + 'aB3dE9' + '_' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ01234' + '56789aBcDeFgHiJkLmNoPqRsTuVwXyZ0';
    const marker = "<redacted type='pinecone_key'/>";
    for (const [input, expected] of [
      [`PINECONE_API_KEY=${key} tail`, `PINECONE_API_KEY=${marker} tail`],
      [`pc auth configure --api-key ${key}`, `pc auth configure --api-key ${marker}`],
      [`pc = Pinecone(api_key="${key}")`, `pc = Pinecone(api_key="${marker}")`],
      [`curl -H "Api-Key: ${key}" https://api.pinecone.io/indexes`, `curl -H "Api-Key: ${marker}" https://api.pinecone.io/indexes`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['pc' + 'sk_key: string', 'pc' + 'sk_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it.each(['ya29.short', 'the ya29. prefix'])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  it.each(['SG.short.key', 'dop_v1_short', 'shpat_short', 'the shpat_ prefix'])(
    'leaves %s alone',
    (input) => {
      expect(redactSensitive(input, cfg).redacted).toBe(input);
    },
  );

  // Incoming webhook URLs hold their secret in the last path segment; only
  // that segment is replaced. Fixtures are split so push protection doesn't
  // flag them.
  const SLACK_SECRET = 'aBcDeFgHiJkLmNoP' + 'qRsTuVwX';
  const DISCORD_TOKEN = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ' + '0123456789_-aBcDeFgHiJkLmNoPqRsTuVwXyZ01234';
  it.each([
    ['slack_webhook', 'SLACK_WEBHOOK_URL=https://' + 'hooks.slack' + '.com/services/T01ABCDEF/B02GHIJKL/' + SLACK_SECRET + ' tail',
      "SLACK_WEBHOOK_URL=https://hooks.slack.com/services/T01ABCDEF/B02GHIJKL/<redacted type='slack_webhook'/> tail"],
    ['slack_webhook', 'curl -X POST https://' + 'hooks.slack' + '.com/workflows/T01ABCDEF/A02GHIJKL/123456789012345678/' + SLACK_SECRET + ' tail',
      "curl -X POST https://hooks.slack.com/workflows/T01ABCDEF/A02GHIJKL/123456789012345678/<redacted type='slack_webhook'/> tail"],
    ['discord_webhook', '{"url":"https://' + 'discord' + '.com/api/webhooks/123456789012345678/' + DISCORD_TOKEN + '"} tail',
      `{"url":"https://discord.com/api/webhooks/123456789012345678/<redacted type='discord_webhook'/>"} tail`],
    ['discord_webhook', 'https://' + 'canary.discordapp' + '.com/api/v10/webhooks/123456789012345678/' + DISCORD_TOKEN + ' tail',
      "https://canary.discordapp.com/api/v10/webhooks/123456789012345678/<redacted type='discord_webhook'/> tail"],
    // DNS host names are case-insensitive, so an upper-case host still posts.
    ['slack_webhook', 'https://' + 'HOOKS.Slack' + '.COM/services/T01ABCDEF/B02GHIJKL/' + SLACK_SECRET,
      "https://HOOKS.Slack.COM/services/T01ABCDEF/B02GHIJKL/<redacted type='slack_webhook'/>"],
    ['discord_webhook', 'https://' + 'Discord' + '.com/api/webhooks/123456789012345678/' + DISCORD_TOKEN,
      "https://Discord.com/api/webhooks/123456789012345678/<redacted type='discord_webhook'/>"],
  ])('redacts the secret of a %s URL', (name, input, expected) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toBe(expected);
    expect(Object.keys(result.counts)).toEqual([name]);
  });

  it.each([
    'https://hooks.slack.com/services/T01ABCDEF/B02GHIJKL/short',
    'https://hooks.slack.com/services/',
    'https://discord.com/api/webhooks/123456789012345678/short',
    'https://discord.com/api/webhooks/123456789012345678',
    'https://example.com/services/T01ABCDEF/B02GHIJKL/' + 'aBcDeFgHiJkLmNoPqRsTuVwX',
    // The provider host inside another URL's path is not a webhook host.
    'https://example.com/' + 'hooks.slack' + '.com/services/T01ABCDEF/B02GHIJKL/' + 'aBcDeFgHiJkLmNoPqRsTuVwX',
    'https://example.com/proxy/' + 'discord' + '.com/api/webhooks/123456789012345678/' + 'aBcDeFgHiJkLmNoPqRsTuVwXyZ' + '0123456789_-aBcDeFgHiJkLmNoPqRsTuVwXyZ01234',
    'https://mirror.' + 'hooks.slack' + '.com.example.net/x',
  ])('leaves %s alone', (input) => {
    expect(redactSensitive(input, cfg).redacted).toBe(input);
  });

  // A password in a URL's userinfo is what `git remote -v` and a DATABASE_URL
  // print; only the password is replaced.
  it.each([
    ['postgres://app:hunter2pass@db.internal:5432/prod', "postgres://app:<redacted type='url_credentials'/>@db.internal:5432/prod"],
    ['origin https://alice:s3cr3t%21x@git.example.com/org/repo.git (fetch)', "origin https://alice:<redacted type='url_credentials'/>@git.example.com/org/repo.git (fetch)"],
    ['redis://:hunter2pass@localhost:6379/0', "redis://:<redacted type='url_credentials'/>@localhost:6379/0"],
    ['postgres://app:p@ss@w0rd@db.internal/prod', "postgres://app:<redacted type='url_credentials'/>@db.internal/prod"],
    ['postgres://app:@secret@db.internal/prod', "postgres://app:<redacted type='url_credentials'/>@db.internal/prod"],
    ['postgres://app:p@@ss@db.internal/prod', "postgres://app:<redacted type='url_credentials'/>@db.internal/prod"],
    // An `@` after the host is not part of the password.
    ['https://app:hunter2pass@example.com?email=me@example.com', "https://app:<redacted type='url_credentials'/>@example.com?email=me@example.com"],
    ['"redis://:hunter2pass@cache\\nme@example.com"', `"redis://:<redacted type='url_credentials'/>@cache\\nme@example.com"`],
    // A vendor-shaped start must not split the password and leave the rest visible.
    ['https://app:' + 'cm_' + 'pro_abcdefgh!suffix@host/repo', "https://app:<redacted type='url_credentials'/>@host/repo"],
    ['{"url":"mongodb+srv://u:p4ss.w0rd@c0.example.net/db"}', `{"url":"mongodb+srv://u:<redacted type='url_credentials'/>@c0.example.net/db"}`],
  ])('redacts only the password of %s', (input, expected) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toBe(expected);
    expect(Object.keys(result.counts)).toEqual(['url_credentials']);
  });

  it.each([
    'https://example.com:8080/path',
    'https://user@example.com/repo.git',
    'http://localhost:3000/@scope/pkg',
    'postgres://app:${DB_PASS}@db/prod',
    'postgres://app:<password>@db/prod',
  ])('leaves %s alone', (input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toBe(input);
    expect(result.counts.url_credentials).toBeUndefined();
  });

  it('still requires a Google key to end after its 35 characters', () => {
    const result = redactSensitive('AIzaSyA-0123456789abcdefghijklmnopqrstuv', cfg);
    expect(result.counts.google_api_key).toBeUndefined();
  });

  it('redacts a full PEM private key block', () => {
    const input = `text before
-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAxxxx
yyyy
-----END RSA PRIVATE KEY-----
text after`;
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain("<redacted type='private_key_pem'/>");
    expect(result.redacted).toContain('text before');
    expect(result.redacted).toContain('text after');
    expect(result.counts.private_key_pem).toBe(1);
  });

  it('redacts a private key that was cut before its END line', () => {
    const cut = `-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n${('A1b2+/'.repeat(10) + 'wxyz\n').repeat(3)}`;
    const text = `$ head -7 key.pem\n${cut}$ echo done`;
    const stored = "$ head -7 key.pem\n<redacted type='private_key_pem'/>\n$ echo done";
    expect(redactSensitive(text, cfg).redacted).toBe(stored);
    expect(JSON.parse(redactSensitive(JSON.stringify({ stdout: text }), cfg).redacted)).toEqual({ stdout: stored });
    // The last, shorter line of a key whose END line is missing.
    const noEnd = `${cut}A1b2+/A1b2+/A1b2+/==\n`;
    expect(redactSensitive(noEnd, cfg).redacted).toBe("<redacted type='private_key_pem'/>\n");
    expect(redactSensitive(JSON.stringify(noEnd), cfg).redacted).toBe("\"<redacted type='private_key_pem'/>\\n\"");
    // Later output that starts like base64 stays, and short odd input stays fast.
    const later = `${cut}/home/user/project/output.log`;
    expect(redactSensitive(later, cfg).redacted).toBe("<redacted type='private_key_pem'/>\n/home/user/project/output.log");
    const headers = `-----BEGIN PRIVATE KEY-----${' A: '.repeat(200)}!`;
    expect(redactSensitive(headers, cfg).redacted).toBe(headers);
    const prose = 'The file starts with -----BEGIN PRIVATE KEY----- and is read once.';
    expect(redactSensitive(prose, cfg).redacted).toBe(prose);
  });

  it('redacts a PGP private key block and an encrypted PKCS#8 key', () => {
    const pgp = '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBF8wP0sBCADH\n=abcd\n-----END PGP PRIVATE KEY BLOCK-----';
    const pkcs8 = '-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIFHDBOBgkqhkiG\n-----END ENCRYPTED PRIVATE KEY-----';
    for (const block of [pgp, pkcs8]) {
      const result = redactSensitive(`text before\n${block}\ntext after`, cfg);
      expect(result.redacted).toBe("text before\n<redacted type='private_key_pem'/>\ntext after");
      expect(result.counts.private_key_pem).toBe(1);
    }
  });

  it('redacts aws_secret_key only when anchored to AWS_SECRET_ACCESS_KEY', () => {
    const anchored = 'AWS_SECRET_ACCESS_KEY=abcdefghijklmnopqrstuvwxyz0123456789ABCD';
    const r1 = redactSensitive(anchored, cfg);
    expect(r1.counts.aws_secret_key).toBe(1);

    const standalone = 'random base64 abcdefghijklmnopqrstuvwxyz0123456789ABCD here';
    const r2 = redactSensitive(standalone, cfg);
    expect(r2.counts.aws_secret_key).toBeUndefined();
  });

  it('redacts AWS credentials passed as an argument after their key name', () => {
    const secret = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    const token = 'FwoGZXIvYXdzE'.repeat(10);
    for (const [prefix, value, suffix, type] of [
      ['aws configure set aws_secret_access_key ', secret, ' --profile dev', 'aws_secret_key'],
      ['setx AWS_SECRET_ACCESS_KEY "', secret, '"', 'aws_secret_key'],
      ["[Environment]::SetEnvironmentVariable('AWS_SECRET_ACCESS_KEY', '", secret, "', 'User')", 'aws_secret_key'],
      ['aws configure set aws_session_token ', token, '', 'aws_session_token'],
      ['aws configure set aws_secret_access_key\t', secret, '', 'aws_secret_key'],
      // A full stop after the value ends a sentence.
      ['Use AWS_SECRET_ACCESS_KEY=', secret, '.', 'aws_secret_key'],
      ['Use AWS_SESSION_TOKEN=', token, '. Then retry.', 'aws_session_token'],
    ]) {
      const command = prefix + value + suffix;
      const stored = `${prefix}<redacted type='${type}'/>${suffix}`;
      expect(redactSensitive(command, cfg).redacted).toBe(stored);
      expect(JSON.parse(redactSensitive(JSON.stringify({ command }), cfg).redacted)).toEqual({ command: stored });
    }
  });

  it('keeps a path or name typed after an AWS key name', () => {
    for (const command of [
      'grep -rn aws_secret_access_key src/services/worker/agents/providers/foo.ts',
      'grep -rn aws_session_token src/services/worker/agents/providers/session-token-refresh-handler/refresh-the-cached-credentials.ts',
      'rg SecretAccessKey packages/infrastructure-deployment/templates/stack-outputs.yaml',
    ]) {
      expect(redactSensitive(command, cfg).redacted).toBe(command);
      expect(JSON.parse(redactSensitive(JSON.stringify({ command }), cfg).redacted)).toEqual({ command });
    }
  });

  it('redacts aws_secret_key under the lowercase key of the AWS credentials file', () => {
    const credentials = '[default]\naws_access_key_id = AKIAIOSFODNN7EXAMPLE\naws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\n';
    const result = redactSensitive(credentials, cfg);
    expect(result.redacted).toBe("[default]\naws_access_key_id = <redacted type='aws_access_key'/>\naws_secret_access_key = <redacted type='aws_secret_key'/>\n");

    const sdkArgument = "boto3.client('s3', aws_secret_access_key='wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')";
    expect(redactSensitive(sdkArgument, cfg).counts.aws_secret_key).toBe(1);
  });

  it('redacts the SecretAccessKey of aws sts JSON output', () => {
    const marker = "<redacted type='aws_secret_key'/>";
    const stsJson = '{"Credentials": {"AccessKeyId": "ASIAIOSFODNN7EXAMPLE", "SecretAccessKey": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "Expiration": "2026-10-26T00:00:00Z"}}';
    const result = redactSensitive(stsJson, cfg);
    expect(result.redacted).toBe(`{"Credentials": {"AccessKeyId": "<redacted type='aws_access_key'/>", "SecretAccessKey": "${marker}", "Expiration": "2026-10-26T00:00:00Z"}}`);
    expect(result.counts.aws_secret_key).toBe(1);

    // JSON-escaped, as the worker scans JSON.stringify(toolInput), and the
    // env-style key written as a JSON property.
    expect(redactSensitive(JSON.stringify(stsJson), cfg).counts.aws_secret_key).toBe(1);
    expect(redactSensitive('{"AWS_SECRET_ACCESS_KEY": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}', cfg).redacted)
      .toBe(`{"AWS_SECRET_ACCESS_KEY": "${marker}"}`);
  });

  it('redacts a SecretAccessKey value stored apart from its key', () => {
    const secret = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    const marker = "<redacted type='aws_secret_key'/>";
    expect(redactJsonStrings({ Credentials: { SecretAccessKey: secret } }, cfg)).toEqual({ Credentials: { SecretAccessKey: marker } });
    expect(redactJsonStrings({ env: { AWS_SECRET_ACCESS_KEY: secret } }, cfg)).toEqual({ env: { AWS_SECRET_ACCESS_KEY: marker } });
    expect(redactJsonStrings({ SecretAccessKey: 'changeme' }, cfg)).toEqual({ SecretAccessKey: 'changeme' });
    const disabled = { enabled: true, disabledBuiltinPatterns: ['aws_secret_key'] };
    expect(redactJsonStrings({ SecretAccessKey: secret }, disabled)).toEqual({ SecretAccessKey: secret });
  });

  it('redacts PostHog personal API keys, and leaves key names and placeholders alone', () => {
    const key = 'ph' + 'x_' + 'aBcDeFgHiJkLmNoPqRsTuVw' + 'XyZ0123456789aBcDeFgHiJk';
    const marker = "<redacted type='posthog_key'/>";
    for (const [input, expected] of [
      [`POSTHOG_PERSONAL_API_KEY=${key} tail`, `POSTHOG_PERSONAL_API_KEY=${marker} tail`],
      [`POSTHOG_CLI_API_KEY=${key} posthog-cli sourcemap upload`, `POSTHOG_CLI_API_KEY=${marker} posthog-cli sourcemap upload`],
      [`new PostHog(token, { personalApiKey: '${key}' })`, `new PostHog(token, { personalApiKey: '${marker}' })`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['ph' + 'x_key: string', 'ph' + 'x_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts the AWS session token of temporary credentials', () => {
    const token = 'IQoJb3JpZ2luX2VjEJr//////////wEaCXVzLWVhc3QtMSJHMEUCIQDexample+sessiontokenvalue0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij==';
    const marker = "<redacted type='aws_session_token'/>";

    const env = `export AWS_SESSION_TOKEN=${token}\n`;
    expect(redactSensitive(env, cfg).redacted).toBe(`export AWS_SESSION_TOKEN=${marker}\n`);

    const credentials = `[default]\naws_session_token = ${token}\n`;
    expect(redactSensitive(credentials, cfg).redacted).toBe(`[default]\naws_session_token = ${marker}\n`);

    const stsJson = `{"Credentials": {"SessionToken": "${token}", "Expiration": "2026-10-26T00:00:00Z"}}`;
    const result = redactSensitive(stsJson, cfg);
    expect(result.redacted).toBe(`{"Credentials": {"SessionToken": "${marker}", "Expiration": "2026-10-26T00:00:00Z"}}`);
    expect(result.counts.aws_session_token).toBe(1);

    // JSON-escaped, as the worker scans JSON.stringify(toolInput).
    expect(redactSensitive(JSON.stringify(stsJson), cfg).counts.aws_session_token).toBe(1);
    for (const separator of ['\n', '\t', '\r\n']) {
      const credsOutput = `[default]${separator}aws_session_token = ${token}\n`;
      const credsResult = redactSensitive(JSON.stringify({ stdout: credsOutput }), cfg);
      expect(credsResult.counts.aws_session_token).toBe(1);
      expect(credsResult.redacted).not.toContain(token);
      expect(JSON.parse(credsResult.redacted).stdout).toBe(`[default]${separator}aws_session_token = ${marker}\n`);

      const namedOutput = `env${separator}SessionToken: ${token}\n`;
      const namedResult = redactSensitive(JSON.stringify({ stdout: namedOutput }), cfg);
      expect(namedResult.counts.aws_session_token).toBe(1);
      expect(JSON.parse(namedResult.redacted).stdout).toBe(`env${separator}SessionToken: ${marker}\n`);
    }

    // Short placeholders, unanchored base64, and word-internal lookalikes stay as written.
    expect(redactSensitive('AWS_SESSION_TOKEN=changeme', cfg).counts.aws_session_token).toBeUndefined();
    expect(redactSensitive(`random ${token} here`, cfg).counts.aws_session_token).toBeUndefined();
    expect(redactSensitive(JSON.stringify({ stdout: `myaws_session_token = ${token}` }), cfg).counts.aws_session_token).toBeUndefined();
  });

  it('redacts only the key of an Azure connection string', () => {
    const marker = "<redacted type='azure_connection_key'/>";
    const storage = (key: string) => `DefaultEndpointsProtocol=https;AccountName=acme;AccountKey=${key};EndpointSuffix=core.windows.net`;
    const bus = (key: string) => `Endpoint=sb://acme.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=${key}`;
    expect(redactSensitive(storage('aB3+/xYz'.repeat(10) + 'aB3+/x=='), cfg).redacted).toBe(storage(marker));
    expect(redactSensitive(bus('aB3+/xYz'.repeat(5) + 'aB3='), cfg).redacted).toBe(bus(marker));
    expect(redactSensitive(storage('myAccountKey'), cfg).redacted).toBe(storage('myAccountKey'));
  });

  it('redacts the signature of an Azure SAS URL and keeps the rest of it', () => {
    const marker = "<redacted type='azure_sas_signature'/>";
    const raw = 'aB3'.repeat(14) + '/';
    const encoded = 'aB3'.repeat(14) + '%2F';
    const url = 'https://acme.blob.core.windows.net/backups/db.bak?sv=2024-11-04&se=2027-01-01T00%3A00%3A00Z&sr=b&sp=r';
    for (const signature of [`${raw}=`, `${encoded}%3D`]) {
      for (const wrap of [
        (value: string) => `azcopy copy "${url}&sig=${value}" .`,
        (value: string) => `https://acme.blob.core.windows.net/c?sig=${value}&sp=r`,
        (value: string) => `{"url":"${url}\\u0026sig=${value}"}`,
        (value: string) => `SharedAccessSignature sr=acme.servicebus.windows.net&sig=${value}&se=1798761600&skn=send`,
      ]) {
        expect(redactSensitive(wrap(signature), cfg).redacted).toBe(wrap(marker));
      }
    }
    for (const text of ['sig=abc123', `&sig=${'a'.repeat(43)}`, `config=${raw}=`, `design?bigsig=${raw}=`]) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('redacts ReadMe API keys, and leaves key names and placeholders alone', () => {
    const key = 'rd' + 'me_' + 'abcdefghij0123456789'.repeat(3) + 'klmnopqrst';
    const marker = "<redacted type='readme_key'/>";
    for (const [input, expected] of [
      [`README_API_KEY=${key} tail`, `README_API_KEY=${marker} tail`],
      [`rdme openapi upload openapi.json --key=${key}`, `rdme openapi upload openapi.json --key=${marker}`],
      [`curl -u ${key}: https://dash.readme.com/api/v1`, `curl -u ${marker}: https://dash.readme.com/api/v1`],
      [`{"headers":{"Authorization":"Bearer ${key}"}}`, `{"headers":{"Authorization":"Bearer ${marker}"}}`],
    ]) {
      expect(redactSensitive(input, cfg).redacted).toBe(expected);
    }
    for (const text of ['rd' + 'me_key: string', 'rd' + 'me_example123', key + 'extra']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  describe('AWS session token in structured payloads (generic patterns off)', () => {
    const token = 'IQoJb3JpZ2luX2VjEJr//////////wEaCXVzLWVhc3QtMSJHMEUCIQDexample+sessiontokenvalue0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij==';
    const marker = "<redacted type='aws_session_token'/>";

    it('redacts a nested SessionToken value stored apart from its key', () => {
      const event = { Credentials: { AccessKeyId: 'not-a-key', SessionToken: token, Expiration: '2026-10-26T00:00:00Z' } };
      expect(redactJsonStrings(event, cfg)).toEqual({
        Credentials: { AccessKeyId: 'not-a-key', SessionToken: marker, Expiration: '2026-10-26T00:00:00Z' },
      });
    });

    it('redacts aws_session_token and AWS_SESSION_TOKEN keys', () => {
      expect(redactJsonStrings({ profile: { aws_session_token: token } }, cfg)).toEqual({ profile: { aws_session_token: marker } });
      expect(redactJsonStrings({ env: { AWS_SESSION_TOKEN: token } }, cfg)).toEqual({ env: { AWS_SESSION_TOKEN: marker } });
    });

    it('keeps a short value under the same key as written', () => {
      expect(redactJsonStrings({ SessionToken: 'changeme' }, cfg)).toEqual({ SessionToken: 'changeme' });
    });

    it('keeps the value as written when aws_session_token is a disabled built-in', () => {
      const disabled = { enabled: true, disabledBuiltinPatterns: ['aws_session_token'] };
      expect(redactJsonStrings({ SessionToken: token }, disabled)).toEqual({ SessionToken: token });
    });
  });

  it('does NOT match near-miss strings', () => {
    const negatives = [
      'sk-short',                                  // openai_key too short
      'AKIA12345',                                 // aws_access_key too short
      'ghp_short',                                 // github_pat too short
      'whsec_xxx',                                 // stripe_key webhook placeholder under the 32-char floor
      'eyJhbGciOiJIUzI1NiJ9 some text',            // jwt missing 2nd/3rd segment
      '-----BEGIN PUBLIC KEY-----\nfoo\n-----END PUBLIC KEY-----',  // PEM but not PRIVATE
    ];
    for (const input of negatives) {
      const result = redactSensitive(input, cfg);
      expect(Object.keys(result.counts)).toHaveLength(0);
    }
  });
});

// Issue #4745: the vendor-shaped built-ins missed generic credentials such as
// `password=…`, `*_TOKEN=…` / `*_SECRET=…` / `*_API_KEY=…` and
// `Authorization: Bearer …`. The generic built-ins run AFTER every vendor
// pattern, so a vendor-shaped value keeps its specific marker (pinned by the
// `Authorization: Bearer sk-…` case above).
describe('redactSensitive generic built-in patterns', () => {
  const cfg = { enabled: true, genericEnabled: true };

  it.each([
    ['shell assignment',      'login password=Hunter22Example done',        'Hunter22Example'],
    ['yaml value',            'db_password: hunter22Example',               'hunter22Example'],
    ['json style',            '{"password": "hunter22Example"}',            'hunter22Example'],
    ['quoted shell value',    "set DB_PASSWD='hunter22Example' here",       'hunter22Example'],
    ['uppercase key',         'DB_PASSWORD=Sup3rSecretValue',               'Sup3rSecretValue'],
  ])('generic_password redacts a %s', (_style, input, secret) => {
    const result = redactSensitive(input, cfg);
    expect(result.counts.generic_password).toBe(1);
    expect(result.redacted).not.toContain(secret);
  });

  it.each([
    ['json style',   '{"client_secret": "GOCSPXabc12345"}',   'GOCSPXabc12345'],
    ['shell export', 'export AUTH_TOKEN=abc12345defghi',      'abc12345defghi'],
    ['yaml value',   'MY_API_KEY: uvwxyz123456',              'uvwxyz123456'],
    // Bare key names, which redactJsonStrings already pairs as structured
    // keys, but only in config-shaped positions (see the code lookalikes below).
    ['bare api_key',           'api_key=uvwxyz123456',                        'uvwxyz123456'],
    ['bare export secret',     'export secret=uvwxyz123456',                  'uvwxyz123456'],
    ['bare query token',       'curl https://x.test/api?token=abc12345defghi', 'abc12345defghi'],
    ['bare json secret',       '{"secret": "GOCSPXabc12345"}',                'GOCSPXabc12345'],
    ['bare escaped json token', String.raw`{\"token\": \"abc12345defghi\"}`,  'abc12345defghi'],
    ['bare yaml token',        'token: abc12345defghi',                       'abc12345defghi'],
    ['bare nested yaml token', 'auth:\n  token: abc12345defghi\n  user: me',  'abc12345defghi'],
    ['bare escaped yaml token', String.raw`auth:\n  token: abc12345defghi\n`, 'abc12345defghi'],
    ['bare --token= flag',     'cli login --token=abc12345defghi',            'abc12345defghi'],
    ['bare --api-key flag',    'cli login --api-key abc12345defghi',          'abc12345defghi'],
    ['prefixed --auth-token flag',    'npm publish --auth-token abc12345defghi',  'abc12345defghi'],
    ['prefixed --client-secret= flag', 'az login --client-secret=abc12345defghi', 'abc12345defghi'],
    ['prefixed --hf-token flag',      'cli download --hf-token abc12345defghi',   'abc12345defghi'],
    ['camelCase json apiKey',         '{"apiKey": "abc12345defghi"}',             'abc12345defghi'],
    ['camelCase json accessToken',    '{"accessToken":"abc12345defghi"}',         'abc12345defghi'],
    ['camelCase quoted property',     "new Client({ clientSecret: 'abc12345defghi' })", 'abc12345defghi'],
    ['camelCase string constant',     'const openaiApiKey = "abc12345defghi";',   'abc12345defghi'],
    ['camelCase query token',         'https://x.test/api?accessToken=abc12345defghi', 'abc12345defghi'],
    ['run-together env key',          'export OPENAI_APIKEY=abc12345defghi',      'abc12345defghi'],
    ['X-Api-Key header',              'curl -H "X-Api-Key: abc12345defghi" https://x.test', 'abc12345defghi'],
  ])('generic_token redacts a %s', (_style, input, secret) => {
    // The worker scans tool output as JSON.stringify(response), so each
    // position must also hold as the start of a stringified value.
    for (const text of [input, JSON.stringify({ stdout: input })]) {
      const result = redactSensitive(text, cfg);
      expect(result.counts.generic_token).toBe(1);
      expect(result.redacted).not.toContain(secret);
    }
  });

  it.each([
    ['in a curl header', 'curl -H "Authorization: Bearer abc12345defghi" https://x', 'abc12345defghi'],
    ['lowercase header', 'authorization: bearer ABCDEFGH123456',                     'ABCDEFGH123456'],
  ])('bearer_token redacts a %s', (_style, input, secret) => {
    const result = redactSensitive(input, cfg);
    expect(result.counts.bearer_token).toBe(1);
    expect(result.redacted).not.toContain(secret);
  });

  it('bearer_token and basic_auth redact Authorization headers right after escaped whitespace in JSON tool output', () => {
    for (const separator of ['\n', '\t', '\r\n']) {
      const bearerRaw = `GET /api HTTP/1.1${separator}Authorization: Bearer abc12345defghi\n`;
      const bearerResult = redactSensitive(JSON.stringify({ stdout: bearerRaw }), cfg);
      expect(bearerResult.counts.bearer_token).toBe(1);
      expect(bearerResult.redacted).not.toContain('abc12345defghi');
      expect(JSON.parse(bearerResult.redacted).stdout).toBe(
        `GET /api HTTP/1.1${separator}Authorization: Bearer <redacted type='bearer_token'/>\n`,
      );

      const basicRaw = `GET /api HTTP/1.1${separator}Authorization: Basic dXNlcjpodW50ZXIy\n`;
      const basicResult = redactSensitive(JSON.stringify({ stdout: basicRaw }), cfg);
      expect(basicResult.counts.basic_auth).toBe(1);
      expect(basicResult.redacted).not.toContain('dXNlcjpodW50ZXIy');
      expect(JSON.parse(basicResult.redacted).stdout).toBe(
        `GET /api HTTP/1.1${separator}Authorization: Basic <redacted type='basic_auth'/>\n`,
      );
    }

    expect(redactSensitive(JSON.stringify({ stdout: 'myAuthorization: Bearer abc12345defghi' }), cfg).counts).toEqual({});
    expect(redactSensitive(JSON.stringify({ stdout: 'myAuthorization: Basic dXNlcjpodW50ZXIy' }), cfg).counts).toEqual({});
  });

  it.each([
    ['in a curl header', 'curl -H "Authorization: Basic dXNlcjpodW50ZXIy" https://x', 'dXNlcjpodW50ZXIy'],
    ['lowercase header', 'proxy-authorization: basic YWxhZGRpbjpvcGVuc2VzYW1l',     'YWxhZGRpbjpvcGVuc2VzYW1l'],
  ])('basic_auth redacts a %s', (_style, input, secret) => {
    for (const text of [input, JSON.stringify({ stdout: input })]) {
      const result = redactSensitive(text, cfg);
      expect(result.counts.basic_auth).toBe(1);
      expect(result.redacted).not.toContain(secret);
    }
  });

  it('basic_auth leaves prose and short or numeric values alone', () => {
    for (const text of ['Basic configuration is covered below', 'Authorization: Basic', 'Authorization: Basic 12345678']) {
      expect(redactSensitive(text, cfg).redacted).toBe(text);
    }
  });

  it('does NOT redact numeric, short or non-secret lookalikes', () => {
    const inputs = [
      'password=12345678',        // purely numeric
      'password=abc',             // under the 8-char minimum
      'max_tokens=4096',          // `_TOKENS`, not `*_TOKEN`
      'tokens=abcdefghij',        // `tokens`, not `token`
      'csrftoken=abcdefghij',     // no `_` before `token`, as for structured keys
      '--token-file /home/me/token.txt', // the flag names a file, not the token
      '--max-tokens abcdefghij',  // `tokens`, not `token`
      'nosecret=abcdefghij',
      // Source code that names a bare token/secret: only config-shaped
      // positions (quoted JSON keys, env assignments, flags, yaml lines)
      // count for the bare key names.
      'const token = getToken();',
      'token: TokenType;',
      'interface Auth {\n  token: TokenType;\n  secret: SecretValue;\n}',
      'secret = process.env.SECRET',
      'let token = req.headers.authorization',
      'the next token: undefined',
      'headers = {"token": api_token_value}',
      'if (x) token=getAuthToken()',
      'const accessToken = getAccessToken();',
      'apiKey: settings.apiKey,',
      'interface Auth {\n  accessToken: AccessToken;\n}',
      'if (x) accessToken=getAuthToken()',
      '"maxTokens": "abcdefghij"',
      'max_password_length=32',  // the key merely contains "password"
      'Bearer 12345678',          // numeric, and not anchored to Authorization
      'AUTH_TOKEN=short',         // under the minimum
      'PWD=/Users/x/project',     // the working directory, not a password
      'OLDPWD=/tmp/a',
      'declare -x PWD="/home/someone/projects/app"',
    ];
    for (const input of inputs.flatMap((raw) => [raw, JSON.stringify({ stdout: raw })])) {
      const result = redactSensitive(input, cfg);
      expect(result.redacted).toBe(input);
      expect(Object.keys(result.counts)).toHaveLength(0);
    }
  });

  it('still redacts a vendor-shaped value with only its specific marker', () => {
    const result = redactSensitive('Authorization: Bearer sk-ABCDEFGHIJ1234567890abcdef', cfg);
    expect(Object.keys(result.counts)).toEqual(['openai_key']);
  });

  it('lets a generic built-in be disabled by name while vendor patterns stay on', () => {
    const result = redactSensitive('password=Hunter22Example AKIAIOSFODNN7EXAMPLE', {
      enabled: true,
      genericEnabled: true,
      disabledBuiltinPatterns: ['generic_password'],
    });
    expect(result.redacted).toContain('Hunter22Example');
    expect(result.counts.generic_password).toBeUndefined();
    expect(result.counts.aws_access_key).toBe(1);
  });

  it('is idempotent on its own markers', () => {
    const r1 = redactSensitive('echo password=Hunter22Example', cfg);
    expect(r1.counts.generic_password).toBe(1);
    const r2 = redactSensitive(r1.redacted, cfg);
    expect(r2.redacted).toBe(r1.redacted);
    expect(r2.counts).toEqual({});
  });

  it('redacts generic credentials flowing through redactJsonStrings', () => {
    const payload = { tool_input: { command: 'echo password=Hunter22Example' } };
    const result = redactJsonStrings(payload, cfg);
    expect(JSON.stringify(result)).not.toContain('Hunter22Example');
  });

  it('redacts DB_PWD-style keys', () => {
    const result = redactSensitive('MYSQL_PWD=Hunter22Example mysql -u root', cfg);
    expect(result.counts.generic_password).toBe(1);
    expect(result.redacted).not.toContain('Hunter22Example');
  });

  // The worker scans stripMemoryTags(JSON.stringify(toolInput)), so quotes
  // inside a command arrive backslash-escaped.
  it.each([
    ['escaped shell quotes', { command: 'echo DB_PASSWORD="Sup3rSecretValue"' }, 'Sup3rSecretValue', 'generic_password'],
    ['escaped JSON body',    { command: `curl -d '{"password":"Hunter22Example"}'` }, 'Hunter22Example', 'generic_password'],
    ['escaped JSON token',   { command: `curl -d '{"client_secret": "GOCSPXabc12345"}'` }, 'GOCSPXabc12345', 'generic_token'],
    ['escaped bearer',       { headers: { Authorization: 'Bearer abc12345defghi' } }, 'abc12345defghi', 'bearer_token'],
  ])('redacts inside a JSON-stringified payload: %s', (_style, payload, secret, name) => {
    const serialized = JSON.stringify(payload);
    const result = redactSensitive(serialized, cfg);
    expect(result.counts[name]).toBe(1);
    expect(result.redacted).not.toContain(secret);
    expect(() => JSON.parse(result.redacted)).not.toThrow();
  });

  it('is off unless genericEnabled is set, while the vendor patterns stay on', () => {
    const input = 'password=Hunter22Example AUTH_TOKEN=abc12345defghi AKIAIOSFODNN7EXAMPLE';
    const result = redactSensitive(input, { enabled: true });
    expect(result.redacted).toContain('Hunter22Example');
    expect(result.redacted).toContain('abc12345defghi');
    expect(Object.keys(result.counts)).toEqual(['aws_access_key']);
    expect(JSON.stringify(redactJsonStrings({ client_secret: 'GOCSPXabc12345' }, { enabled: true })))
      .toContain('GOCSPXabc12345');
  });

  it('redacts a credential-named key whose value sits apart from it (structured events)', () => {
    const event = { client_secret: 'GOCSPXabc12345', nested: [{ db_password: 'Hunter22Example' }], token: 'abc12345defghi' };
    const result = redactJsonStrings(event, cfg) as typeof event;
    expect(result.client_secret).toBe("<redacted type='generic_token'/>");
    expect(result.nested[0].db_password).toBe("<redacted type='generic_password'/>");
    expect(result.token).toBe("<redacted type='generic_token'/>");
  });

  it('redacts camelCase and X-Api-Key credential keys (structured events)', () => {
    const marker = "<redacted type='generic_token'/>";
    const event = { apiKey: 'abc12345defghi', auth: { accessToken: 'abc12345defghi' }, headers: { 'X-Api-Key': 'abc12345defghi' }, csrftoken: 'abc12345defghi' };
    expect(redactJsonStrings(event, cfg)).toEqual({ apiKey: marker, auth: { accessToken: marker }, headers: { 'X-Api-Key': marker }, csrftoken: 'abc12345defghi' });
  });

  it('redacts the bearer token of an Authorization header object (structured events)', () => {
    const event = { request: { headers: { Authorization: 'Bearer abc12345defghi', accept: 'application/json' } }, authorization: 'bearer ABCDEFGH123456' };
    const result = redactJsonStrings(event, cfg) as typeof event;
    expect(result.request.headers.Authorization).toBe("Bearer <redacted type='bearer_token'/>");
    expect(result.request.headers.accept).toBe('application/json');
    expect(result.authorization).toBe("bearer <redacted type='bearer_token'/>");
  });

  it.each([
    ['trailing whitespace', 'Bearer abc12345defghi \n', "Bearer <redacted type='bearer_token'/> \n"],
    ['leading whitespace',  '  Bearer abc12345defghi',  "  Bearer <redacted type='bearer_token'/>"],
    ['text after the token', 'Bearer abc12345defghi, realm="api"', "Bearer <redacted type='bearer_token'/>, realm=\"api\""],
  ])('redacts an Authorization header object value with %s', (_style, value, expected) => {
    const result = redactJsonStrings({ headers: { Authorization: value } }, cfg) as { headers: { Authorization: string } };
    expect(result.headers.Authorization).toBe(expected);
    expect(redactSensitive(`Authorization: ${value}`, cfg).redacted).toBe(`Authorization: ${expected}`);
  });

  it('redacts the Basic credentials of an Authorization header object (structured events)', () => {
    const event = { headers: { Authorization: 'Basic dXNlcjpodW50ZXIy', accept: 'application/json' } };
    const result = redactJsonStrings(event, cfg) as typeof event;
    expect(result.headers.Authorization).toBe("Basic <redacted type='basic_auth'/>");
    expect(result.headers.accept).toBe('application/json');
    const off = { ...cfg, disabledBuiltinPatterns: ['basic_auth'] };
    expect(redactJsonStrings(event, off)).toEqual(event);
    expect(redactJsonStrings(event, { enabled: true })).toEqual(event);
  });

  it.each([
    ['Basic',  'Basic dXNlcjpodW50ZXIy',  "Basic <redacted type='basic_auth'/>"],
    ['Bearer', 'Bearer abc12345defghi',   "Bearer <redacted type='bearer_token'/>"],
  ])('redacts the %s credentials of a Proxy-Authorization header object (structured events)', (_scheme, value, expected) => {
    for (const key of ['Proxy-Authorization', 'proxy-authorization']) {
      expect(redactJsonStrings({ [key]: value }, cfg)).toEqual({ [key]: expected });
      expect(redactJsonStrings({ [key]: value }, { enabled: true })).toEqual({ [key]: value });
    }
  });

  it('leaves non-secret or opted-out Authorization header values alone', () => {
    expect(redactJsonStrings({ Authorization: 'Bearer 12345678' }, cfg)).toEqual({ Authorization: 'Bearer 12345678' });
    expect(redactJsonStrings({ Authorization: 'Basic' }, cfg)).toEqual({ Authorization: 'Basic' });
    expect(redactJsonStrings({ note: 'Bearer abc12345defghi' }, cfg)).toEqual({ note: 'Bearer abc12345defghi' });
    const off = { ...cfg, disabledBuiltinPatterns: ['bearer_token'] };
    expect(redactJsonStrings({ Authorization: 'Bearer abc12345defghi' }, off)).toEqual({ Authorization: 'Bearer abc12345defghi' });
    expect(redactJsonStrings({ Authorization: 'Bearer abc12345defghi' }, { enabled: true })).toEqual({ Authorization: 'Bearer abc12345defghi' });
    expect(redactJsonStrings({ Authorization: 'Bearer sk-ABCDEFGHIJ1234567890abcdef' }, cfg))
      .toEqual({ Authorization: "Bearer <redacted type='openai_key'/>" });
  });

  it('pairs the same password key spellings as the text pattern (structured events)', () => {
    const event = { env: { MYSQL_PWD: 'Hunter22Example', PGPASSWORD: 'Sup3rSecretValue' }, dbPassword: 'Hunter22Example', PWD: '/home/user/project' };
    const result = redactJsonStrings(event, cfg) as typeof event;
    expect(result.env.MYSQL_PWD).toBe("<redacted type='generic_password'/>");
    expect(result.env.PGPASSWORD).toBe("<redacted type='generic_password'/>");
    expect(result.dbPassword).toBe("<redacted type='generic_password'/>");
    expect(result.PWD).toBe('/home/user/project');
    for (const [key, value] of [['MYSQL_PWD', 'Hunter22Example'], ['PGPASSWORD', 'Sup3rSecretValue'], ['dbPassword', 'Hunter22Example']]) {
      expect(redactSensitive(`${key}=${value}`, cfg).counts.generic_password).toBe(1);
    }
  });

  it('leaves non-secret values under credential-named keys alone', () => {
    const event = { max_tokens: 'abcdefghij', password: '12345678', session_token: 'short', api_key: 'sk-ABCDEFGHIJ1234567890abcdef' };
    const result = redactJsonStrings(event, cfg) as typeof event;
    expect(result.max_tokens).toBe('abcdefghij');
    expect(result.password).toBe('12345678');
    expect(result.session_token).toBe('short');
    expect(result.api_key).toBe("<redacted type='openai_key'/>");
    const disabled = redactJsonStrings({ client_secret: 'GOCSPXabc12345' }, { ...cfg, disabledBuiltinPatterns: ['generic_token'] });
    expect(disabled.client_secret).toBe('GOCSPXabc12345');
  });

  it('stays linear on long whitespace runs (no quadratic lookbehind)', () => {
    const measure = (padding: number) => {
      const padded = `password=${' '.repeat(padding)}AWS_SECRET_ACCESS_KEY${' '.repeat(padding)}=x`;
      const started = performance.now();
      redactSensitive(padded, cfg);
      return performance.now() - started;
    };
    measure(2_500);
    const small: number[] = [];
    const large: number[] = [];
    for (let i = 0; i < 3; i++) {
      small.push(measure(12_500));
      large.push(measure(25_000));
    }
    expect(Math.min(...large) / Math.min(...small)).toBeLessThan(3);
  });

  it('stays linear on many BEGIN lines without an END line (grep output of key files)', () => {
    // Each BEGIN used to scan to the end of the text for an END line.
    const measure = (lines: number) => {
      const listing = 'keys/id.pem:1:-----BEGIN PRIVATE KEY-----\n'.repeat(lines);
      const started = performance.now();
      redactSensitive(listing, cfg);
      return performance.now() - started;
    };
    measure(1_000);
    const small: number[] = [];
    const large: number[] = [];
    for (let i = 0; i < 3; i++) {
      small.push(measure(4_000));
      large.push(measure(8_000));
    }
    expect(Math.min(...large) / Math.min(...small)).toBeLessThan(3);
  });
});

describe('redactSensitive custom patterns', () => {
  it('applies a valid custom pattern', () => {
    const result = redactSensitive(
      'reference: INTERNAL-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 done',
      {
        enabled: true,
        customPatterns: [
          { name: 'company_token', regex: 'INTERNAL-[A-Z0-9]{32}' },
        ],
      },
    );
    expect(result.redacted).toContain("<redacted type='company_token'/>");
    expect(result.counts.company_token).toBe(1);
  });

  it('runs custom patterns BEFORE built-ins (custom wins on overlap)', () => {
    // Custom pattern shadows the AKIA prefix
    const result = redactSensitive(
      'override AKIAIOSFODNN7EXAMPLE end',
      {
        enabled: true,
        customPatterns: [{ name: 'my_aws', regex: 'AKIA[0-9A-Z]{16}' }],
      },
    );
    expect(result.redacted).toContain("<redacted type='my_aws'/>");
    expect(result.counts.my_aws).toBe(1);
    expect(result.counts.aws_access_key).toBeUndefined();
  });

  it('skips a custom pattern with an invalid regex without throwing', () => {
    const result = redactSensitive(
      'AKIAIOSFODNN7EXAMPLE here',
      {
        enabled: true,
        customPatterns: [
          { name: 'broken', regex: '(unclosed[group' },
          { name: 'ok',     regex: 'here' },
        ],
      },
    );
    expect(result.redacted).toContain("<redacted type='ok'/>");
    expect(result.redacted).toContain("<redacted type='aws_access_key'/>");
    expect(result.counts.broken).toBeUndefined();
  });

  it('warns about an invalid custom regex once, not on every field', () => {
    _resetRedactionConfigCache();
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const config = {
        enabled: true,
        customPatterns: [
          { name: 'broken', regex: '(unclosed[group' },
          { name: '', regex: 'nameless' },
          { name: 'ok', regex: 'here' },
        ],
      };
      for (let i = 0; i < 50; i++) {
        expect(redactSensitive(`field ${i} here`, config).counts.ok).toBe(1);
      }
      const messages = warn.mock.calls.map(call => call[1]);
      expect(messages.filter(m => m === 'custom pattern "broken" is not a valid regex, so nothing is being redacted for it')).toHaveLength(1);
      expect(messages.filter(m => m === 'custom pattern has no name, so nothing is being redacted for it')).toHaveLength(1);
    } finally {
      warn.mockRestore();
      _resetRedactionConfigCache();
    }
  });

  it('reuses one compiled custom pattern across calls without carrying match state', () => {
    _resetRedactionConfigCache();
    const config = { enabled: true, customPatterns: [{ name: 'tok', regex: 'TOK-[0-9]{4}' }] };
    expect(redactSensitive('a TOK-1234 b TOK-5678', config).counts.tok).toBe(2);
    expect(redactSensitive('TOK-0000', config).redacted).toBe("<redacted type='tok'/>");
    _resetRedactionConfigCache();
  });

  it('skips a custom pattern with empty/missing name', () => {
    const result = redactSensitive(
      'AKIAIOSFODNN7EXAMPLE foo',
      {
        enabled: true,
        customPatterns: [{ name: '', regex: 'foo' }],
      },
    );
    expect(result.redacted).toContain("<redacted type='aws_access_key'/>");
    expect(result.redacted).toContain('foo'); // unredacted because pattern was skipped
  });
});

describe('redactSensitive robustness', () => {
  describe('fields over the 1M-char cap', () => {
    const CAP = 1024 * 1024;
    const KEY = 'AKIAIOSFODNN7EXAMPLE';
    const AWS_MARKER = "<redacted type='aws_access_key'/>";
    const PEM = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEsecretbody\n'.repeat(20)}-----END RSA PRIVATE KEY-----`;
    const PEM_MARKER = "<redacted type='private_key_pem'/>";

    it('redacts keys near both ends of a 5 MB single line, keeps the rest and sums the counts', () => {
      const filler = ' x'.repeat(2.5 * CAP);
      const result = redactSensitive(`${KEY}${filler} ${KEY}`, { enabled: true });
      expect(result.redacted === `${AWS_MARKER}${filler} ${AWS_MARKER}`).toBe(true);
      expect(result.counts).toEqual({ aws_access_key: 2 });
      expect(result.oversize).toBe(true);
    });

    it('redacts a key wherever a window edge falls in it, once', () => {
      for (const edge of [CAP, CAP - 64 * 1024]) {
        for (const shift of [0, 1, 10, 19, 20]) {
          const head = ' '.repeat(edge - shift);
          const tail = ' '.repeat(CAP);
          const result = redactSensitive(head + KEY + tail, { enabled: true });
          expect(result.redacted === head + AWS_MARKER + tail).toBe(true);
          expect(result.counts).toEqual({ aws_access_key: 1 });
        }
      }
    });

    it('redacts a multi-line private key whole, across a window edge too', () => {
      for (const at of [100, CAP - 50, CAP - 64 * 1024 - 50]) {
        const head = '\n'.repeat(at);
        const tail = '\n'.repeat(2 * CAP);
        const result = redactSensitive(head + PEM + tail, { enabled: true });
        expect(result.redacted === head + PEM_MARKER + tail).toBe(true);
        expect(result.counts).toEqual({ private_key_pem: 1 });
      }
    });

    it('redacts a private-key block longer than a window', () => {
      const block = `-----BEGIN PRIVATE KEY-----${'A'.repeat(2 * CAP)}-----END PRIVATE KEY-----`;
      expect(redactSensitive(`a ${block} b`, { enabled: true }).redacted).toBe(`a ${PEM_MARKER} b`);
    });

    it('redacts to the end of the field when a private key never closes', () => {
      const result = redactSensitive(`a -----BEGIN PRIVATE KEY-----${'A'.repeat(CAP)}`, { enabled: true });
      expect(result.redacted).toBe(`a ${PEM_MARKER}`);
    });

    it('leaves private keys alone when private_key_pem is disabled', () => {
      const input = PEM + ' '.repeat(CAP);
      expect(redactSensitive(input, { enabled: true, disabledBuiltinPatterns: ['private_key_pem'] }).redacted === input).toBe(true);
    });

    it('redacts the rest of a cookie header longer than the window overlap', () => {
      const result = redactSensitive(`Cookie: ${'sid=abc; '.repeat(CAP / 4)}\nnext line`, { enabled: true });
      expect(result.redacted).toBe("Cookie: <redacted type='cookie_header'/>\nnext line");
    });

    it('keeps the custom name when a custom pattern and a built-in match the same text', () => {
      const customPatterns = [{ name: 'my_aws', regex: 'AKIA[A-Z0-9]{16}' }];
      const result = redactSensitive(KEY + ' '.repeat(CAP), { enabled: true, customPatterns });
      expect(result.counts).toEqual({ my_aws: 1 });
    });

    it('finishes when a custom pattern matches the empty string', () => {
      const input = ' '.repeat(CAP + 1);
      const result = redactSensitive(input, { enabled: true, customPatterns: [{ name: 'empty', regex: '(?=INTERNAL-)|z*' }] });
      expect(result.redacted === input).toBe(true);
    });
  });

  it('redacts every match, with no cap that would let the tail through', () => {
    const oneKey = 'AKIAIOSFODNN7EXAMPLE ';
    const input = oneKey.repeat(500);
    const result = redactSensitive(input, { enabled: true });
    const placeholderCount = (result.redacted.match(/<redacted type='aws_access_key'\/>/g) ?? []).length;
    expect(placeholderCount).toBe(500);
    expect(result.redacted).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(result.counts.aws_access_key).toBe(500);
  });

  it("redacts claude-mem's own server and Pro keys", () => {
    const serverKey = 'cmem_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
    const input = `CLAUDE_MEM_SERVER_API_KEY=${serverKey} pro=cm_pro_abcDEF123456xyz`;
    const result = redactSensitive(input, { enabled: true });
    expect(result.redacted).toBe(
      "CLAUDE_MEM_SERVER_API_KEY=<redacted type='claude_mem_key'/> pro=<redacted type='claude_mem_key'/>",
    );
  });

  it('detects raw and XML-escaped markers so prompts explain them only when present', () => {
    expect(hasRedactionMarker("key <redacted type='jwt'/> here")).toBe(true);
    expect(hasRedactionMarker('key &lt;redacted type=&apos;jwt&apos;/&gt; here')).toBe(true);
    expect(hasRedactionMarker('nothing redacted')).toBe(false);
  });

  it('is idempotent: running twice produces the same output', () => {
    const input = 'a AKIAIOSFODNN7EXAMPLE b ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789 c';
    const r1 = redactSensitive(input, { enabled: true });
    const r2 = redactSensitive(r1.redacted, { enabled: true });
    expect(r2.redacted).toBe(r1.redacted);
    expect(r2.counts).toEqual({});
  });
});

describe('loadRedactionConfig', () => {
  function settingsFrom(overrides: Record<string, string>): any {
    return {
      CLAUDE_MEM_REDACT_ENABLED: 'false',
      CLAUDE_MEM_REDACT_DISABLED_BUILTINS: '',
      CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: '[]',
      CLAUDE_MEM_REDACT_LOG_MATCHES: 'false',
      ...overrides,
    };
  }

  it('parses enabled and logMatches as booleans', () => {
    const cfg = loadRedactionConfig(settingsFrom({
      CLAUDE_MEM_REDACT_ENABLED: 'true',
      CLAUDE_MEM_REDACT_LOG_MATCHES: 'true',
    }));
    expect(cfg.enabled).toBe(true);
    expect(cfg.logMatches).toBe(true);
  });

  it('keeps the generic group off by default and on with CLAUDE_MEM_REDACT_GENERIC_ENABLED=true', () => {
    expect(loadRedactionConfig(settingsFrom({ CLAUDE_MEM_REDACT_ENABLED: 'true' })).genericEnabled).toBe(false);
    expect(loadRedactionConfig(settingsFrom({ CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'true' })).genericEnabled).toBe(true);
  });

  it('splits CSV of disabled built-ins', () => {
    const cfg = loadRedactionConfig(settingsFrom({
      CLAUDE_MEM_REDACT_DISABLED_BUILTINS: 'jwt, slack_token ,  ',
    }));
    expect(cfg.disabledBuiltinPatterns).toEqual(['jwt', 'slack_token']);
  });

  it('parses customPatterns as JSON', () => {
    const cfg = loadRedactionConfig(settingsFrom({
      CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: '[{"name":"foo","regex":"bar"}]',
    }));
    expect(cfg.customPatterns).toEqual([{ name: 'foo', regex: 'bar' }]);
  });

  it('falls back to empty list on malformed customPatterns JSON', () => {
    const cfg = loadRedactionConfig(settingsFrom({
      CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: '{not valid json',
    }));
    expect(cfg.customPatterns).toEqual([]);
  });
});

// A Cookie/Set-Cookie header value is a session credential whatever the cookie
// is named. The Cowork shim has redacted these since the plugin landed
// (COOKIE_RE), so the same session text was redacted on its way to cmem.ai and
// stored verbatim by the local worker.
describe('cookie header values', () => {
  const cfg = { enabled: true };

  it.each([
    ['a Cookie header line',   'Cookie: sessionid=abc123def456ghi789'],
    ['a lowercase set-cookie', 'set-cookie: sid=Zx9Yw8Vu7Ts6Rq5Po4Nn3Mm2'],
    ['a JSON-escaped newline', '\\nCookie: sessionid=abc123def456ghi789'],
  ])('redacts %s', (_label, input) => {
    const result = redactSensitive(input, cfg);
    expect(result.redacted).toContain("<redacted type='cookie_header'/>");
    expect(result.redacted).not.toContain('abc123def456ghi789');
    expect(result.redacted).not.toContain('Zx9Yw8Vu7Ts6Rq5Po4Nn3Mm2');
    expect(Object.keys(result.counts)).toEqual(['cookie_header']);
  });

  it('redacts a JSON header object the same way', () => {
    const text = JSON.stringify({ headers: { Cookie: 'sessionid=abc123def456ghi789', accept: 'application/json' } });
    const result = redactSensitive(text, cfg);
    expect(result.redacted).toContain("<redacted type='cookie_header'/>");
    expect(result.redacted).not.toContain('abc123def456ghi789');
  });

  it('keeps the key readable and leaves prose about cookies alone', () => {
    const result = redactSensitive('Cookie: sessionid=abc123def456ghi789', cfg);
    expect(result.redacted).toBe("Cookie: <redacted type='cookie_header'/>");

    for (const prose of ['we send a cookie with every request', 'cookie: x', 'cookies: are tasty']) {
      expect(redactSensitive(prose, cfg).redacted).toBe(prose);
    }
  });

  // Often it is code, a package version or a sentence that follows `cookie:` or
  // `cookie =`, and what a marker replaces can't be recovered.
  it.each([
    'const cookie = parseCookies(req.headers.cookie);',
    'if (cookie === undefined) return null;',
    'let cookie = null;\ni=0;',
    'function setCookie(cookie: Cookie, value: string): void {',
    '  cookie: { secure: true, maxAge: 60_000 },',
    "  headers: { Cookie: response1.headers.get('set-cookie') },",
    'headers.push(`Set-Cookie: ${name}=${value}`);',
    "document.cookie = name + '=' + value + '; path=/';",
    'cookie = SimpleCookie(input=header)',
    'fetchPage(url, cookie=session_cookie)',
    'document.cookie=name+value;',
    '    "cookie": "^1.0.2",',
    'Fix the cookie: it expires after an hour instead of a week',
  ])('leaves %s alone', (text) => {
    expect(redactSensitive(text, cfg).redacted).toBe(text);
    const stringified = JSON.stringify({ content: `before\n${text}\nafter` });
    expect(redactSensitive(stringified, cfg).redacted).toBe(stringified);
  });

  const marker = "<redacted type='cookie_header'/>";
  // The shortest id, made of every character that an id can hold.
  const id = 'a/b+c%3d-e_f';
  // How a Roblox login cookie starts. Scripts keep it without its name.
  const robloxWarning = '_|WARNING:-DO-NOT-SHARE-THIS.--Sharing-this-will-allow-someone-to-log-in-as-you-and-to-steal-your-ROBUX-and-items.|';
  it.each([
    ['Cookie: __Host-next-auth.csrf-token=opaque; theme=dark', `Cookie: ${marker}`],
    ['Cookie: koa:sess=opaque; theme=dark', `Cookie: ${marker}`],
    ['Cookie: cart[0]=opaque; theme=dark', `Cookie: ${marker}`],
    ['Cookie: $Version=1; sid=opaque', `Cookie: ${marker}`],
    ['Cookie: foo; sid=opaque', `Cookie: ${marker}`],
    [`COOKIE=${id}`, `COOKIE=${marker}`],
    // An assignment without spaces is a .env line, so 4 characters are enough.
    ['COOKIE=hunter2', `COOKIE=${marker}`],
    ['export COOKIE=opaque.short.value', `export COOKIE=${marker}`],
    ['COOKIE="onlyletters"', `COOKIE="${marker}"`],
    [`const cookie = "${robloxWarning}${id}";`, `const cookie = "${marker}";`],
    [`Cookie: {JSESSIONID=${id}}`, `Cookie: ${marker}`],
    [`cookie: {Name:sid Value:${id} Path:/}`, `cookie: ${marker}`],
    [`Set-Cookie: my session=${id}; Path=/`, `Set-Cookie: ${marker}`],
  ])('redacts %s', (text, expected) => {
    expect(redactSensitive(text, cfg).redacted).toBe(expected);
    const stringified = JSON.stringify({ stdout: `before\n${text}\nafter` });
    expect(redactSensitive(stringified, cfg).redacted).toBe(JSON.stringify({ stdout: `before\n${expected}\nafter` }));
  });

  it('stays fast on text that repeats `cookie:`', () => {
    const started = performance.now();
    redactSensitive('cookie:'.repeat(20_000), cfg);
    redactSensitive('cookie:'.repeat(20) + 'x'.repeat(200_000), cfg);
    // About 50 ms. Reading on to the end from each `cookie:` takes 2 s or more.
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('can be turned off by name like every other built-in', () => {
    const result = redactSensitive('Cookie: sessionid=abc123def456ghi789', {
      enabled: true,
      disabledBuiltinPatterns: ['cookie_header'],
    });
    expect(result.redacted).toBe('Cookie: sessionid=abc123def456ghi789');
    expect(redactJsonStrings({ headers: { Cookie: 'sessionid=abc123def456ghi789' } }, {
      enabled: true,
      disabledBuiltinPatterns: ['cookie_header'],
    })).toEqual({ headers: { Cookie: 'sessionid=abc123def456ghi789' } });
  });

  // The worker scans tool output as JSON.stringify(...), where a line break is
  // the two characters `\n` and a quote is `\"`.
  it('stops at an escaped line break, so the rest of a stringified response survives', () => {
    const text = JSON.stringify('Set-Cookie: sid=abc123def\nContent-Type: text/plain\n\nBuild succeeded');
    const result = redactSensitive(text, cfg);
    expect(result.redacted).not.toContain('abc123def');
    expect(JSON.parse(result.redacted)).toBe("Set-Cookie: <redacted type='cookie_header'/>\nContent-Type: text/plain\n\nBuild succeeded");
  });

  it('redacts a header object that was stringified twice', () => {
    const text = JSON.stringify(JSON.stringify({ headers: { Cookie: 'sessionid=abc123def456ghi789' } }));
    const result = redactSensitive(text, cfg);
    expect(result.redacted).not.toContain('abc123def456ghi789');
    expect(JSON.parse(JSON.parse(result.redacted))).toEqual({ headers: { Cookie: "<redacted type='cookie_header'/>" } });
  });

  it('keeps a stringified curl command valid JSON', () => {
    const text = JSON.stringify('curl -H "Cookie: sessionid=abc123def456ghi789" https://example.com');
    const result = redactSensitive(text, cfg);
    expect(result.redacted).not.toContain('abc123def456ghi789');
    expect(JSON.parse(result.redacted)).toBe(`curl -H "Cookie: <redacted type='cookie_header'/>" https://example.com`);
  });

  it('pairs Cookie and Set-Cookie keys in structured payloads', () => {
    const redacted = redactJsonStrings({
      headers: {
        Cookie: 'sessionid=abc123def456ghi789',
        'Set-Cookie': 'sid=Zx9Yw8Vu7Ts6Rq5Po4Nn3Mm2',
        'set-cookie': ['sid=Aa1Bb2Cc3Dd4', 'csrftoken=Ee5Ff6Gg7Hh8'],
        accept: 'application/json',
      },
    }, { enabled: true });
    expect(redacted).toEqual({
      headers: {
        Cookie: "<redacted type='cookie_header'/>",
        'Set-Cookie': "<redacted type='cookie_header'/>",
        'set-cookie': ["<redacted type='cookie_header'/>", "<redacted type='cookie_header'/>"],
        accept: 'application/json',
      },
    });
  });

  it('redacts cookies passed to curl with -b or --cookie, and leaves file names and other -b options alone', () => {
    const marker = "<redacted type='curl_cookie'/>";
    for (const [command, stored] of [
      [`curl 'https://example.com/' \\\n  -H 'accept: */*' \\\n  -b 'sid=abc123def456; theme=dark' \\\n  -H 'dnt: 1'`, `curl 'https://example.com/' \\\n  -H 'accept: */*' \\\n  -b '${marker}' \\\n  -H 'dnt: 1'`],
      [`curl https://example.com \\\n\t-b 'sid=abc123def456'`, `curl https://example.com \\\n\t-b '${marker}'`],
      // More than 2,000 characters of headers before the cookie.
      [`curl https://example.com -H 'x-long: ${'v'.repeat(3000)}' -b 'sid=abc123def456'`, `curl https://example.com -H 'x-long: ${'v'.repeat(3000)}' -b '${marker}'`],
      [`curl -H 'X-Note: a | b' -b 'sid=abc123def456' https://example.com`, `curl -H 'X-Note: a | b' -b '${marker}' https://example.com`],
      [`curl\t-b\t'sid=abc123def456' https://example.com`, `curl\t-b\t'${marker}' https://example.com`],
      ['curl -sSLb "sid=abc123def456" https://example.com', `curl -sSLb "${marker}" https://example.com`],
      [`CURL.EXE -o 'out\\' -b 'sid=abc123def456' https://example.com`, `CURL.EXE -o 'out\\' -b '${marker}' https://example.com`],
      [`curl -H $'X-Note: users\\' choices' -b 'sid=abc123def456' https://example.com`, `curl -H $'X-Note: users\\' choices' -b '${marker}' https://example.com`],
      [`curl -o $'out\\\\' -b 'sid=abc123def456' https://example.com`, `curl -o $'out\\\\' -b '${marker}' https://example.com`],
      [`curl -o $'out\\\\' example.com -b 'sid=abc123def456'`, `curl -o $'out\\\\' example.com -b '${marker}'`],
      ['curl --cookie sid=abc123def456 https://example.com', `curl --cookie ${marker} https://example.com`],
    ]) {
      expect(redactSensitive(command, cfg).redacted).toBe(stored);
      expect(JSON.parse(redactSensitive(JSON.stringify({ command }), cfg).redacted)).toEqual({ command: stored });
    }
    for (const command of [
      'curl -b jar.txt -c jar.txt https://example.com',
      'curl -B "data=ascii" https://example.com',
      'curl https://example.com; git checkout -b "fix=login"',
      'curl https://example.com\nsort -b key=value',
      'curl https://example.com && python train.py -b batch=large',
    ]) {
      expect(redactSensitive(command, cfg).redacted).toBe(command);
      expect(JSON.parse(redactSensitive(JSON.stringify({ command }), cfg).redacted)).toEqual({ command });
    }
  });

  it('redacts curl cookies after a quoted path or a continued line, and keeps the command after an unquoted one', () => {
    const marker = "<redacted type='curl_cookie'/>";
    for (const [command, stored] of [
      ['"/usr/bin/curl" -b "sid=abc123def456" https://example.com', `"/usr/bin/curl" -b "${marker}" https://example.com`],
      [`& 'C:\\tools\\curl.exe' -b 'sid=abc123def456'`, `& 'C:\\tools\\curl.exe' -b '${marker}'`],
      [`curl -b \\\n  'sid=abc123def456' https://example.com`, `curl -b \\\n  '${marker}' https://example.com`],
      ['curl --cookie \\\r\n  sid=abc123def456 https://example.com', `curl --cookie \\\r\n  ${marker} https://example.com`],
      ['curl -b sid=abc123def456;echo build=ok', `curl -b ${marker};echo build=ok`],
      ['curl -b sid=abc123def456&&echo build=ok', `curl -b ${marker}&&echo build=ok`],
      ['curl.exe -b sid=abc123def456;;secure;csrf=def456abc789 https://example.com', `curl.exe -b ${marker} https://example.com`],
    ]) {
      expect(redactSensitive(command, cfg).redacted).toBe(stored);
      expect(JSON.parse(redactSensitive(JSON.stringify({ command }), cfg).redacted)).toEqual({ command: stored });
    }
  });

  it('looks for curl cookies in time that grows with the text, not faster', () => {
    const time = (size: number): number => Math.min(...[1, 2, 3].map(() => {
      const started = performance.now();
      for (const part of ['b', ' -b "a=b"', ' -bbbbbbbbb', " 'a\\\\' -b 'a=b'"]) {
        redactSensitive('curl ' + part.repeat(size / part.length), cfg);
      }
      return performance.now() - started;
    }));
    time(10_000);
    // JavaScriptCore turns about 10 times slower once a search back passes some
    // 20-80 KB, so both sizes are above that. Twice the text takes twice the time
    // when it grows with the text, and four times when it grows with its square.
    expect(time(160_000)).toBeLessThan(time(80_000) * 3 + 50);
    // Takes 3 s on an M-series Mac; Bun's default limit of 5 s is too close for CI.
  }, 30_000);

  it('leaves no cookie readable when a vendor token sits in the same header', () => {
    const ghToken = 'ghp_' + 'G'.repeat(36);
    const header = `Cookie: gh=${ghToken}; sessionid=abc123def456ghi789`;
    for (const redacted of [
      redactSensitive(header, cfg).redacted,
      JSON.stringify(redactJsonStrings({ Cookie: `gh=${ghToken}; sessionid=abc123def456ghi789` }, { enabled: true })),
    ]) {
      expect(redacted).not.toContain(ghToken);
      expect(redacted).not.toContain('abc123def456ghi789');
    }
  });

  it('is idempotent: a second pass leaves its own marker alone', () => {
    for (const input of [
      'Cookie: sessionid=abc123def456ghi789',
      JSON.stringify({ headers: { Cookie: 'sessionid=abc123def456ghi789' } }),
      JSON.stringify('curl -H "Cookie: sessionid=abc123def456ghi789" https://example.com'),
    ]) {
      const once = redactSensitive(input, cfg).redacted;
      const twice = redactSensitive(once, cfg);
      expect(twice.redacted).toBe(once);
      expect(twice.counts).toEqual({});
    }
  });
});

describe('prefilter parity with unconditional pattern execution', () => {
  const referenceRedact = (input: string, genericEnabled: boolean): { redacted: string; counts: Record<string, number> } => {
    const counts: Record<string, number> = {};
    let working = input;
    const patterns = genericEnabled
      ? [...BUILTIN_REDACTION_PATTERNS, ...GENERIC_REDACTION_PATTERNS]
      : BUILTIN_REDACTION_PATTERNS;
    for (const pattern of patterns) {
      pattern.regex.lastIndex = 0;
      working = working.replace(pattern.regex, () => {
        counts[pattern.name] = (counts[pattern.name] ?? 0) + 1;
        return `<redacted type='${pattern.name}'/>`;
      });
    }
    return { redacted: working, counts };
  };

  const samples: Array<{ name: string; input: string; generic?: boolean }> = [
    { name: 'cookie_header', input: 'SET-COOKIE: sid=abcd1234efgh5678' },
    { name: 'curl_cookie', input: 'curl -b sid=abcd1234efgh5678' },
    { name: 'url_credentials', input: 'POSTGRES://user:secretpass@db.example.com/app' },
    { name: 'aws_access_key', input: 'AKIA1234567890ABCDEF and ASIA1234567890ABCDEF' },
    { name: 'aws_secret_key', input: 'AWS_SECRET_ACCESS_KEY=' + 'A'.repeat(40) + ' SecretAccessKey="' + 'B'.repeat(40) + '"' },
    { name: 'aws_bedrock_key', input: 'AB' + 'SK' + 'B'.repeat(120) },
    { name: 'posthog_key', input: 'ph' + 'x_' + 'a'.repeat(47) },
    { name: 'aws_session_token', input: 'SESSIONTOKEN=' + 'A'.repeat(100) },
    { name: 'azure_connection_key', input: 'ACCOUNTKEY=' + 'a'.repeat(86) + '==;SharedAccessKey=' + 'b'.repeat(43) + '=' },
    { name: 'azure_sas_signature', input: 'https://acme.blob.core.windows.net/c/f?sp=r&sig=' + 'a'.repeat(43) + '%3D' },
    { name: 'readme_key', input: 'rd' + 'me_' + 'a'.repeat(70) },
    { name: 'azure_client_secret', input: 'abC8' + 'Q~' + 'a'.repeat(34) },
    { name: 'github_pat', input:'ghp_' + 'a'.repeat(36) + ' github_pat_' + 'b'.repeat(82) },
    { name: 'openai_key', input: 'sk-' + 'a'.repeat(24) },
    { name: 'resend_key', input: 'r' + 'e_' + 'a'.repeat(8) + '_' + 'b'.repeat(24) },
    { name: 'anthropic_key', input: 'sk-ant-' + 'a'.repeat(24) },
    { name: 'slack_token', input: 'xoxb-' + '1'.repeat(12) + ' xapp-' + '2'.repeat(12) },
    { name: 'sourcegraph_token', input: 'sg' + 'p_' + 'a'.repeat(40) + ' sl' + 'k_' + 'b'.repeat(64) },
    { name: 'telegram_bot_token', input: '123456789:A' + 'a'.repeat(34) },
    { name: 'jwt', input: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456' },
    { name: 'langsmith_key', input: 'ls' + 'v2_sk_' + 'a'.repeat(32) + '_' + 'b'.repeat(10) },
    { name: 'private_key_pem', input: '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----' },
    { name: 'stripe_key', input: 'sk_live_' + 'a'.repeat(24) + ' whsec_' + 'b'.repeat(32) },
    { name: 'shippo_token', input: 'ship' + 'po_live_' + 'a'.repeat(40) },
    { name: 'square_token', input: 'EAAA' + 'a'.repeat(60) + ' sq0csp-' + 'b'.repeat(43) },
    { name: 'google_api_key', input:'AIza' + 'a'.repeat(35) },
    { name: 'pinecone_key', input: 'pc' + 'sk_' + 'a'.repeat(5) + '_' + 'b'.repeat(63) },
    { name: 'google_oauth_token', input: 'ya29.' + 'a'.repeat(24) },
    { name: 'google_oauth_secret', input: 'GOCSPX-' + 'a'.repeat(28) },
    { name: 'duffel_token', input: 'duf' + 'fel_live_' + 'a'.repeat(43) },
    { name: 'mapbox_token', input: 'sk' + '.eyJ' + 'a'.repeat(40) + '.' + 'b'.repeat(22) },
    { name: 'mailgun_key', input: 'ke' + 'y-' + 'a'.repeat(32) },
    { name: 'gitlab_token', input: 'glpat-' + 'a'.repeat(24) + ' glrt-' + 'b'.repeat(24) },
    { name: 'huggingface_token', input: 'hf_' + 'a'.repeat(32) },
    { name: 'apify_token', input: 'apify' + '_api_' + 'a'.repeat(36) },
    { name: 'replicate_token', input: 'r8_' + 'a'.repeat(37) },
    { name: 'planetscale_token', input: 'pscale_tkn_' + 'a'.repeat(43) },
    { name: 'contentful_token', input: 'CF' + 'PAT-' + 'a'.repeat(43) },
    { name: 'npm_token', input: 'npm_' + 'a'.repeat(36) },
    { name: 'npmrc_auth_token', input: '//registry.npmjs.org/:_auth' + 'Token=' + 'fake-registry-token-' + 'a'.repeat(16) },
    { name: 'docker_pat', input: 'dckr_pat_' + 'a'.repeat(27) },
    { name: 'npmrc_password', input: '//npm.acme.example/:_pass' + 'word=' + 'aHVudGVyMmh1bnRlcjI=' },
    { name: 'onepassword_token', input: 'op' + 's_eyJ' + 'a'.repeat(250) + ' A' + '3-ABC123-DEFGHJKLMNP-QRSTV-WXYZ2-34567' },
    { name: 'linear_key', input: 'lin_api_' + 'a'.repeat(40) },
    { name: 'notion_token', input: 'ntn_' + 'a'.repeat(46) + ' secret_' + 'b'.repeat(43) },
    { name: 'buildkite_token', input: 'bk' + 'ua_' + 'a'.repeat(40) },
    { name: 'sendgrid_key', input: 'SG.' + 'a'.repeat(22) + '.' + 'b'.repeat(43) },
    { name: 'docker_config_auth', input: '{"auths":{"ghcr.io":{"auth":"' + 'dXNlcjpodW50ZXIy' + '"}}}' },
    { name: 'brevo_key', input: 'xkeysib-' + 'a'.repeat(64) + '-' + 'b'.repeat(16) },
    { name: 'age_secret_key', input: 'AGE-SECRET-' + 'KEY-1' + 'Q'.repeat(58) },
    { name: 'digitalocean_token', input: 'dop_v1_' + 'a'.repeat(64) },
    { name: 'shopify_token', input: 'shpat_' + 'a'.repeat(32) },
    { name: 'circleci_token', input: 'CCI' + 'PAT_' + 'a'.repeat(22) + '_' + 'b'.repeat(40) },
    { name: 'pypi_token', input: 'pypi-AgE' + 'a'.repeat(55) },
    { name: 'rubygems_key', input: 'rubygems_' + 'a'.repeat(48) },
    { name: 'crates_io_token', input: 'ci' + 'o1' + 'a'.repeat(31) },
    { name: 'nuget_key', input: 'oy' + '2' + 'a'.repeat(43) },
    { name: 'frameio_token', input: 'fio' + '-u-' + 'a'.repeat(64) },
    { name: 'databricks_token', input: 'dapi' + 'a'.repeat(32) },
    { name: 'openshift_token', input: 'sha' + '256~' + 'a'.repeat(43) },
    { name: 'clojars_token', input: 'CLOJ' + 'ARS_' + 'a'.repeat(60) },
    { name: 'vault_token', input: 'hvs.' + 'a'.repeat(95) + ' hvb.' + 'b'.repeat(145) },
    { name: 'private_key_base64', input: 'LS0tLS1CRUdJTi' + 'BSU0EgUFJJVkFURSBL' + 'a'.repeat(80) },
    { name: 'terraform_cloud_token', input: 'a'.repeat(14) + '.atl' + 'asv1.' + 'b'.repeat(67) },
    { name: 'nvidia_nim_key', input: 'nvapi-' + 'a'.repeat(32) },
    { name: 'runcrate_key', input: 'rc_live_' + 'a'.repeat(24) },
    { name: 'infracost_key', input: 'ic' + 'o-' + 'a'.repeat(32) },
    { name: 'cloudflare_token', input: 'cfut_' + 'a'.repeat(48) },
    { name: 'netlify_token', input: 'nfp_' + 'a1'.repeat(18) },
    { name: 'vercel_token', input: 'vcp_' + 'a'.repeat(24) },
    { name: 'tailscale_key', input:'tskey-auth-' + 'a'.repeat(12) + '-' + 'b'.repeat(32) },
    { name: 'fly_token', input: 'fm2_' + 'a'.repeat(120) },
    { name: 'groq_key', input: 'gsk_' + 'a'.repeat(52) },
    { name: 'xai_key', input: 'xai-' + 'a'.repeat(80) },
    { name: 'perplexity_key', input: 'pplx-' + 'a'.repeat(48) },
    { name: 'together_key', input: 'tg' + 'p_v1_' + 'a'.repeat(43) },
    { name: 'jina_key', input: 'ji' + 'na_' + 'a'.repeat(60) },
    { name: 'cursor_key', input: 'ke' + 'y_' + 'a'.repeat(64) },
    { name: 'voyage_key', input: 'p' + 'a-A1' + 'a'.repeat(41) },
    { name: 'wandb_key', input: 'wan' + 'db_v1_' + 'a'.repeat(77) },
    { name: 'neon_api_key', input: 'na' + 'pi_' + 'a'.repeat(64) },
    { name: 'supabase_token', input: 'sbp_' + 'a'.repeat(40) },
    { name: 'sentry_token', input: 'sntryu_' + 'a'.repeat(64) + ' sntrys_' + 'A'.repeat(24) + '_' + 'B'.repeat(43) },
    { name: 'grafana_token', input: 'glsa_' + 'a'.repeat(32) + '_1234abcd glc_' + 'A'.repeat(40) },
    { name: 'postman_key', input: 'PMAK-' + 'a'.repeat(24) + '-' + 'b'.repeat(34) },
    { name: 'sonar_token', input: 'sq' + 'a_' + 'a'.repeat(40) + ' sq' + 'p_' + 'b'.repeat(40) + ' sq' + 'u_' + 'c'.repeat(40) + ' sq' + 'co_' + 'd'.repeat(59) },
    { name: 'new_relic_key', input: 'NRAK-' + 'A'.repeat(27) },
    { name: 'dynatrace_token', input: 'dt' + '0c01.' + 'A'.repeat(24) + '.' + 'B'.repeat(64) },
    { name: 'harness_token', input: 'pa' + 't.' + 'a'.repeat(22) + '.' + 'b'.repeat(24) + '.' + 'c'.repeat(20) },
    { name: 'easypost_key', input: 'EZ' + 'AK' + 'a'.repeat(54) },
    { name: 'flutterwave_key', input: 'FLW' + 'SECK-' + 'a'.repeat(32) + '-X' },
    { name: 'figma_token', input: 'figd_' + 'a'.repeat(40) },
    { name: 'scalingo_token', input: 'tk' + '-us-' + 'a'.repeat(48) },
    { name: 'airtable_token', input: 'pat' + 'a'.repeat(14) + '.' + 'b'.repeat(64) },
    { name: 'pulumi_token', input: 'pul-' + 'a'.repeat(40) },
    { name: 'infisical_token', input: 's' + 't.' + '01234567-89ab-cdef-0123-456789abcdef' + '.' + 'a'.repeat(32) + '.' + 'b'.repeat(32) },
    { name: 'doppler_token', input: 'dp.pt.' + 'a'.repeat(43) },
    { name: 'heroku_key', input: 'HRKU-AA' + 'a'.repeat(58) },
    { name: 'prefect_key', input: 'pn' + 'u_' + 'a'.repeat(36) },
    { name: 'launchdarkly_key', input: 'sd' + 'k-' + 'a'.repeat(8) + '-aaaa-4aaa-aaaa-' + 'a'.repeat(12) + ' ap' + 'i-' + 'a'.repeat(8) + '-aaaa-4aaa-aaaa-' + 'a'.repeat(12) },
    { name: 'meta_token', input: 'EA' + 'AC' + 'a'.repeat(120) + ' EA' + 'AM' + 'b'.repeat(120) },
    { name: 'plaid_token', input: 'acc' + 'ess-sandbox-' + 'a'.repeat(8) + '-aaaa-4aaa-aaaa-' + 'a'.repeat(12) },
    { name: 'octopus_key', input: 'AP' + 'I-1' + 'A'.repeat(25) },
    { name: 'segment_token', input: 'sg' + 'p_' + 'a'.repeat(64) },
    { name: 'kong_token', input: 'kp' + 'at_' + 'a'.repeat(49) + ' sp' + 'at_' + 'b'.repeat(49) },
    { name: 'atlassian_token', input: 'ATATT3' + 'a'.repeat(186) },
    { name: 'bitbucket_token', input: 'AT' + 'CTT3' + 'a'.repeat(180) + '=1234ABCD AT' + 'BB' + 'b'.repeat(32) },
    { name: 'elevenlabs_key', input: 's' + 'k_' + 'e'.repeat(48) },
    { name: 'fireworks_key', input: 'f' + 'w_' + 'F'.repeat(24) },
    { name: 'tavily_key', input: 'tv' + 'ly-dev-' + 'T'.repeat(32) },
    { name: 'firecrawl_key', input: 'f' + 'c-' + 'c'.repeat(32) },
    { name: 'hubspot_token', input: 'pa' + 't-na1-' + 'a'.repeat(8) + '-' + 'b'.repeat(4) + '-' + 'c'.repeat(4) + '-' + 'd'.repeat(4) + '-' + 'e'.repeat(12) },
    { name: 'vercel_blob_token', input: 'vercel' + '_blob_rw_' + 's'.repeat(16) + '_' + 'B'.repeat(30) },
    { name: 'dropbox_token', input: 's' + 'l.u.' + 'd'.repeat(140) },
    { name: 'typeform_token', input: 'tf' + 'p_' + 't'.repeat(59) },
    { name: 'jfrog_token', input: 'AK' + 'Cp' + 'J'.repeat(69) },
    { name: 'mailchimp_key', input: 'a'.repeat(32) + '-u' + 's12' },
    { name: 'slack_webhook', input: 'https://HOOKS.SLACK.COM/services/T12345678/B12345678/' + 'a'.repeat(24) },
    { name: 'chat_webhook', input: 'https://hooks.zapier.com/hooks/catch/1234567/abc12de/' },
    { name: 'discord_webhook', input: 'https://PTB.DISCORDAPP.COM/api/webhooks/123456789012345678/' + 'a'.repeat(64) },
    { name: 'claude_mem_key', input: 'cmem_' + 'a'.repeat(32) + ' cm_pro_' + 'b'.repeat(12) },
    { name: 'generic_password', input: 'DB_PASSWORD=supersecret99 MYSQL_PWD=othersecret99', generic: true },
    { name: 'generic_token', input: 'MY_API_KEY=abcdefgh1234 --api-key=ijklmnop5678', generic: true },
    { name: 'bearer_token', input: 'AUTHORIZATION: BEARER mytokenvalue1234', generic: true },
    { name: 'basic_auth', input: 'AUTHORIZATION: BASIC dXNlcjpwYXNzd29yZA==', generic: true },
  ];

  it('covers every built-in and generic pattern and matches unconditional execution exactly', () => {
    const covered = new Set(samples.map((s) => s.name));
    for (const pattern of [...BUILTIN_REDACTION_PATTERNS, ...GENERIC_REDACTION_PATTERNS]) {
      expect(covered.has(pattern.name)).toBe(true);
    }
    for (const sample of samples) {
      const genericEnabled = sample.generic === true;
      const actual = redactSensitive(sample.input, { enabled: true, genericEnabled });
      const expected = referenceRedact(sample.input, genericEnabled);
      expect(actual.redacted).toBe(expected.redacted);
      expect(actual.counts).toEqual(expected.counts);
      expect(actual.counts[sample.name]).toBeGreaterThan(0);
    }
  });
});

describe('credential-reader commands', () => {
  const readers = [
    'security find-generic-password -s my-service -w',
    'security find-internet-password -a me -s example.com -g',
    'gh auth token',
    'cd repo && gh auth token | pbcopy',
    'aws secretsmanager get-secret-value --secret-id prod/db',
    'aws --profile dev secretsmanager get-secret-value --secret-id x',
    'aws ssm get-parameter --name /prod/key --with-decryption',
    'aws ssm get-parameters-by-path --path /prod --recursive --with-decryption',
    'op read op://vault/item/password',
    'vault read secret/data/app',
    'vault kv get -field=token secret/app',
    'kubectl get secret db-creds -o jsonpath={.data.password}',
    'kubectl -n prod get secrets -o yaml',
    '/usr/bin/security find-generic-password -s x -w',
    'pass show email/work',
    'gh.exe auth token',
    'GH.EXE Auth Token',
    '& "C:\\Program Files\\GitHub CLI\\gh.exe" auth token',
    'op --account work read op://vault/item/password',
    'op --account "My Team; EU" read op://vault/item/password',
    `op --account 'My Team' read op://vault/item/password`,
    'sh -c "gh auth token"',
    'op --debug read op://vault/item/password',
    'vault -address=https://vault.example.com kv get secret/app',
    'security -q find-generic-password -s x -w',
    'aws secretsmanager \\\n  get-secret-value --secret-id prod/db',
    'aws ssm get-parameter --name /prod/key `\r\n  --with-decryption',
    'kubectl get secret/db-creds -o yaml',
    'kubectl get pods,secrets -o yaml',
    'aws configure get aws_secret_access_key --profile dev',
    'aws configure get profile.dev.aws_session_token',
    'aws configure get --profile dev aws_secret_access_key',
    'gcloud secrets versions access latest --secret=db-pass',
    'gcloud --project prod secrets versions access 3 --secret db-pass',
    'az keyvault secret show --vault-name prod --name db-pass --query value -o tsv',
    'az storage account keys list --account-name acme',
    'az storage account show-connection-string -n acme -o tsv',
    'az cosmosdb keys list --name acme --resource-group prod',
    'az redis list-keys --name acme --resource-group prod',
    'az acr credential show --name acme',
    'bw get password github',
    'doppler secrets get DB_PASS --plain',
    'doppler secrets download --no-file --format env',
    'secret-tool lookup service github',
    'oc -n prod get secret db-creds -o yaml',
    'gopass show email/work',
    'lpass show --password github',
    'aws ecr get-login-password --region us-east-1',
    'aws --profile dev codeartifact get-authorization-token --domain acme --query authorizationToken --output text',
    'printf "protocol=https\\nhost=github.com\\n" | git credential fill',
    'git credential-osxkeychain get',
    'heroku config:get DATABASE_URL -a my-app',
    'heroku config --json',
    'sops -d secrets.enc.yaml',
    'sops --input-type yaml --decrypt secrets.enc',
    'sops decrypt secrets.enc.yaml',
    'ansible-vault view group_vars/all/vault.yml',
    'kubectl config view --minify --raw',
    'op item get github --fields password --reveal',
  ];
  const ordinary = [
    'sops -e -i secrets.yaml',
    'sops updatekeys secrets.enc.yaml',
    'ansible-vault encrypt vault.yml',
    'kubectl config view',
    'op item get github',
    'ls -la',
    'git status',
    'security find-generic-password -s my-service',
    'gh auth status',
    'gh pr list',
    'aws ssm get-parameter --name /prod/key',
    'aws s3 ls',
    'op item list',
    'op --version; read answer',
    'op item list | read answer',
    'kubectl get pods -n prod',
    'kubectl describe secret db-creds',
    'kubectl get pods -n secret-store',
    'bypass show me',
    'vault status',
    'aws configure get region',
    'gcloud secrets versions list db-pass',
    'az keyvault secret list --vault-name prod',
    'az keyvault key list --vault-name prod',
    'az storage account list',
    'bw list folders',
    'doppler secrets download app.json',
    'secret-tool store --label=x service github',
    'aws ecr describe-repositories',
    'git config credential.helper',
    'git credential approve',
    'heroku config:unset DATABASE_URL',
  ];

  it.each(readers)('matches %s', (command) => {
    expect(isCredentialReaderCommand(command)).toBe(true);
  });

  it.each(ordinary)('leaves %s alone', (command) => {
    expect(isCredentialReaderCommand(command)).toBe(false);
  });

  it('returns the marker only while redaction is on and the built-in is not disabled', () => {
    expect(redactCredentialReaderResponse('gh auth token', { enabled: true })).toBe(CREDENTIAL_READER_MARKER);
    expect(redactCredentialReaderResponse('gh auth token', { enabled: false })).toBeNull();
    expect(redactCredentialReaderResponse('gh auth token', { enabled: true, disabledBuiltinPatterns: ['credential_reader_output'] })).toBeNull();
    expect(redactCredentialReaderResponse('git status', { enabled: true })).toBeNull();
  });

  it('stays fast on a long chained command line', () => {
    const start = performance.now();
    isCredentialReaderCommand(`kubectl ${'x '.repeat(5000)}`);
    isCredentialReaderCommand('kubectl get '.repeat(1000));
    isCredentialReaderCommand(`op ${'-a x '.repeat(20000)}`);
    isCredentialReaderCommand('op -a '.repeat(20000));
    // CI takes 80 to 210 ms. Without the option cap or the segment cap this takes 3 s or more.
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
