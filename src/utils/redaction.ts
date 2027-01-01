import { existsSync, readFileSync } from 'fs';
import { logger } from './logger.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../shared/paths.js';
import { stripUtf8Bom } from '../shared/atomic-json.js';

export interface RedactionPattern {
  name: string;
  regex: RegExp;
}

interface CompiledRedactionPattern extends RedactionPattern {
  /** Fast necessary-condition check; false guarantees `regex` cannot match. */
  prefilter?: (text: string) => boolean;
}

export interface RedactionConfig {
  enabled: boolean;
  disabledBuiltinPatterns?: string[];
  customPatterns?: { name: string; regex: string }[];
  logMatches?: boolean;
  /** CLAUDE_MEM_REDACT_GENERIC_ENABLED: also run GENERIC_REDACTION_PATTERNS. Off by default. */
  genericEnabled?: boolean;
}

export interface RedactionResult {
  redacted: string;
  counts: Record<string, number>;
  /** The input was over the size cap, so it was scanned in overlapping windows. saveMemory refuses such a note. */
  oversize: boolean;
}

// The value shape shared by the generic built-ins below (issue #4745): a
// lookahead demands 8 value-class chars, then the match itself demands at
// least one letter — so purely numeric values (`max_tokens=4096`) and shorter
// strings never redact. The class holds only bytes found in real secrets and
// stops at whitespace/quotes/angle brackets, so `<redacted …/>` markers can
// never re-match and a value never swallows surrounding shell/JSON syntax.
const GENERIC_VALUE_CLASS = String.raw`[A-Za-z0-9_.\-+/=~@#$%^*!?]`;
const GENERIC_VALUE = `(?=${GENERIC_VALUE_CLASS}{8})${GENERIC_VALUE_CLASS}*[A-Za-z]${GENERIC_VALUE_CLASS}*`;

// An optional quote, possibly JSON-escaped: the worker scans
// `JSON.stringify(toolInput)`, where `DB_PASSWORD="x"` arrives as
// `DB_PASSWORD=\"x\"`. The backslash stays out of GENERIC_VALUE_CLASS, so a
// value still ends at the escaped closing quote.
const OPTIONAL_QUOTE = String.raw`(?:\\{0,3}["'])?`;
// Bounded on purpose: an unbounded `\s*` inside a lookbehind re-scans the
// whole whitespace run at every position in it, which is quadratic and
// stalled the synchronous capture path for seconds on padded output.
const BOUNDED_SPACE = String.raw`\s{0,8}`;

function genericBuiltinRegex(lookbehind: string): RegExp {
  // 'i' because the key spellings above are lowercase while captured keys are
  // not (`db_password:`, `authorization:`); every entry stays disable-able by
  // name via CLAUDE_MEM_REDACT_DISABLED_BUILTINS like the vendor built-ins.
  return new RegExp(`${lookbehind}${GENERIC_VALUE}`, 'gi');
}

// A webhook host, matched in any letter case (DNS names are case-insensitive)
// and only where a host can start: after `//`, after userinfo `@`, or after a
// character that cannot be part of a URL path. `host` is a regex source whose
// letters are made case-insensitive one by one, so the rest of the pattern
// keeps its case-sensitive path checks.
function webhookHost(host: string): string {
  const ci = host.replace(/\\.|[a-z]/g, (c) => (c.length === 1 ? `[${c}${c.toUpperCase()}]` : c));
  return String.raw`(?:^|\/\/|@|[^\w.\/@%-])${ci}`;
}

/** `key=value`, `key: value`, `"key": "value"`, with JSON-escaped quotes too. */
function keyedLookbehind(key: string): string {
  return `(?<=${key}${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}${OPTIONAL_QUOTE})`;
}

// The AWS key names are also given as an argument with the value after them:
// `aws configure set aws_secret_access_key …`, `setx AWS_SECRET_ACCESS_KEY "…"`,
// `set -gx AWS_SECRET_ACCESS_KEY …` in fish, `ENV AWS_SECRET_ACCESS_KEY …` in a
// Dockerfile, `SetEnvironmentVariable('AWS_SECRET_ACCESS_KEY', '…')`. In JSON
// text a tab between them is the two characters `\t`.
function awsKeyLookbehind(key: string): string {
  return `(?<=${key}${OPTIONAL_QUOTE}(?:${BOUNDED_SPACE}[=:,]${BOUNDED_SPACE}|(?:[ \\t]|\\\\{1,3}t){1,8})${OPTIONAL_QUOTE})`;
}

// generic_token takes any `*_TOKEN` / `*_SECRET` / `*_API_KEY` key in every
// keyed style. The bare names (`token`, `secret`, `api_key`), the same keys
// GENERIC_TOKEN_KEY pairs in structured payloads, are also ordinary
// identifiers in source code (`const token = getToken();`, `token: TokenType;`),
// so in text they count only in config-shaped positions:
// - a quoted key with a quoted value (`"secret": "…"`, JSON-escaped too);
// - an env/shell or query assignment with no spaces around `=`, at the start
//   or after whitespace, `?` or `&` (`api_key=…`, `export secret=…`,
//   `?token=…`), whose value is not a call (`token=getAuthToken()`);
// - a CLI flag (`--token=…`, `--api-key …`), prefixed ones too
//   (`--auth-token …`, `--client-secret=…`, `--hf-token …`);
// - a yaml line (`token: …` at a line start, raw or JSON-escaped `\n`) whose
//   value runs to the end of the line, which a typed field (`token: T;`) doesn't.
// The worker scans tool output as `JSON.stringify(response)`, so a JSON
// string's own quotes count as the start and end of its text, and escaped
// whitespace (`\n`, `\t`) as whitespace.
const BARE_TOKEN_KEY = String.raw`(?:token|secret|api_key)`;
const ESCAPED_QUOTE = String.raw`\\{0,3}["']`;
const STRING_EDGE = String.raw`(?<!\\)"`;
const ASSIGNMENT_START = String.raw`(?:^|[\s?&]|\\[nrt]|${STRING_EDGE})`;
const LINE_START = String.raw`(?:^|\n|\\n|${STRING_EDGE})[ \t]{0,8}(?:-[ \t]{1,8})?`;
const LINE_END = String.raw`(?:${ESCAPED_QUOTE})?[ \t]{0,8}(?:$|\r?\n|\\{1,3}[rn]|#|${STRING_EDGE})`;
const GENERIC_TOKEN_REGEX = new RegExp([
  `${keyedLookbehind(String.raw`\b\w*_(?:${BARE_TOKEN_KEY}|apikey)`)}${GENERIC_VALUE}`,
  `(?<=${ESCAPED_QUOTE}${BARE_TOKEN_KEY}${ESCAPED_QUOTE}${BOUNDED_SPACE}:${BOUNDED_SPACE}${ESCAPED_QUOTE})${GENERIC_VALUE}`,
  `${keyedLookbehind(String.raw`\bxi?-api-key`)}${GENERIC_VALUE}`,
  `(?<=${ASSIGNMENT_START}${BARE_TOKEN_KEY}=${OPTIONAL_QUOTE})${GENERIC_VALUE}(?!\\(|${GENERIC_VALUE_CLASS})`,
  String.raw`(?<=--(?:[a-z0-9]+[-_])*(?:token|secret|api[-_]key)(?:=|[ \t]{1,8})${OPTIONAL_QUOTE})${GENERIC_VALUE}`,
  `(?<=${LINE_START}${BARE_TOKEN_KEY}:[ \\t]{1,8}${OPTIONAL_QUOTE})${GENERIC_VALUE}(?=${LINE_END})`,
].join('|'), 'gi');
// The same keys in camelCase (`apiKey`, `accessToken`, `clientSecret`), case-sensitive
// so that `csrftoken` or `nosecret` don't count. These names are as common in
// code as in config, so the value has to be a quoted string (`"accessToken": "…"`,
// `apiKey: '…'`, `const clientSecret = "…"`) or an assignment with no spaces
// around `=` whose value is not a call.
const CAMEL_TOKEN_KEY = String.raw`(?<![A-Za-z0-9_])(?:[A-Za-z][A-Za-z0-9]{0,40}(?:Token|Secret|A(?:pi|PI)Key)|api[Kk]ey)`;
const GENERIC_CAMEL_TOKEN_REGEX = new RegExp([
  `(?<=${CAMEL_TOKEN_KEY}${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}${ESCAPED_QUOTE})${GENERIC_VALUE}(?=${ESCAPED_QUOTE})`,
  `(?<=${ASSIGNMENT_START}${CAMEL_TOKEN_KEY}=${OPTIONAL_QUOTE})${GENERIC_VALUE}(?!\\(|${GENERIC_VALUE_CLASS})`,
].join('|'), 'g');

// The worker scans tool I/O as JSON.stringify(...) (worker/http/shared.ts), so a
// newline, tab or carriage return right before a key arrives as the two
// characters `\n`, `\t` or `\r`. The letter is a word character, so a pattern
// that starts with `\b` can't match there, and a key printed at the start of a
// line was stored verbatim. Every `\b` that opens a pattern or one of its
// alternatives also accepts that escaped pair, the way ASSIGNMENT_START does
// for the generic patterns.
const ESCAPED_WHITESPACE_OR_WORD_BOUNDARY = String.raw`(?:(?<=\\[nrt])|\b)`;
function matchAfterEscapedWhitespace<T extends RedactionPattern>(pattern: T): T {
  const source = pattern.regex.source.replace(/(^|\||\(\?:|\(\?<=)\\b/g, `$1${ESCAPED_WHITESPACE_OR_WORD_BOUNDARY}`);
  return { ...pattern, regex: new RegExp(source, pattern.regex.flags) };
}

// A Cookie/Set-Cookie header value runs to a line end, a quote, a backtick, a
// backslash (an escaped `\n` or `\"` in JSON text) or a `<` (a marker).
const COOKIE_VALUE_CHAR = String.raw`[^\\\n\r"'\`<]`;
// What follows `cookie:` or `cookie =` is often code or prose instead: `const
// cookie = parse(header)`, `"cookie": "^1.0.2"`, `fix the cookie: it expires too
// early`. So the value has to look like a cookie, in one of three ways.
// It starts with a `name=`, after any cookies that have no name (`foo; sid=…`).
// A name can hold one `:` (`koa:sess`). With more, text that repeats `cookie:`
// would be read to its end again from each one.
const COOKIE_NAME_CHAR = String.raw`[^\s=:;,/"'\`\\<>(){}]`;
const COOKIE_NAME = String.raw`(?:${COOKIE_NAME_CHAR}*;[ \t]?)*${COOKIE_NAME_CHAR}+(?::${COOKIE_NAME_CHAR}+)?=`;
// Or it holds an id: 12 or more hex, base64 or URL-encoded characters with a digit
// among them. This finds a value that has no name (`COOKIE=53616c74…` in a .env
// file) or sits in a printed object (`Cookie: {JSESSIONID=…}`). Shorter ones are
// often names in code (`response1`, `Uint8Array`). Only the first 200 characters
// are searched, which keeps text that repeats `cookie:` cheap. That is enough for
// a Roblox cookie, whose id follows a warning of 115 characters.
const COOKIE_ID = String.raw`${COOKIE_VALUE_CHAR}{0,200}?(?<![\w%+/-])(?=[\w%+/-]*\d)[\w%+/-]{12}`;
// Or it is one word assigned without spaces, as in a .env file (`COOKIE=hunter2`,
// `COOKIE="hunter2"`). The word has to end its line or string, so `cookie=header)`
// and `document.cookie=name+value;` are left alone.
const COOKIE_ENV_VALUE = String.raw`(?<=cookie=${OPTIONAL_QUOTE})[\w%/.~|-]{4,}[ \t]*(?:$|[\\\n\r"'\`])`;

// Cookies given to curl as an option: `--cookie`, or `-b` alone or at the end of
// combined flags (`-sSLb`). DevTools' "Copy as cURL" writes them this way. curl
// reads a value without a `=` as a file name, so only `name=value` counts. `-b`
// means other things to other programs, so it has to be in the curl command
// itself: the search back goes over whole quoted strings and stops at an unquoted
// `;`, `|`, `&` or line break. A line break after `\`, `^` (cmd) or a backtick
// (PowerShell) continues the command. In JSON text a line break or tab is an
// escaped pair such as `\t`.
// curl takes what follows the first `b` as the value, so no `b` comes before it.
const WHITESPACE_CHAR = String.raw`(?:\s|\\{1,3}[nrt])`;
const FLAG_B = '-[A-Zac-z]{0,8}b';
// A continued line: `\` in sh, `^` in cmd or a backtick in PowerShell before the line break.
const LINE_CONTINUATION = String.raw`(?:\\{1,2}|[\^\`])(?:\r?\n|(?:\\r)?\\n)`;
const OPTION_GAP = String.raw`(?:[ \t]|\\{1,3}t|${LINE_CONTINUATION})`;
// The quote that closes a quoted path to curl (`"/usr/bin/curl" -b …`).
const CURL_PATH_END = String.raw`(?:(?<=[\\/].{4})(?:\.[Ee][Xx][Ee])?\\{0,3}["'](?=${WHITESPACE_CHAR}))?`;
const COMMAND_END = String.raw`(?:(?<![\\^])[;|&]|(?<![\\^\`](?:\\r|\r)?)(?:\\n|\n))`;
// A `'` after a backslash is an escaped one (`'it'\''s'`, `$'it\'s'`), unless
// whitespace follows: then it closes a string that ends in a backslash. Inside
// `$'…'`, bash's string with escapes, one backslash always escapes it. Two are an
// escaped backslash in a command but `\'` in JSON text (`$'users\\' choices'`), so
// there it closes the string only when an option, a quote, a URL or one word and
// then an option (`example.com -b`) follows.
const ESCAPED_SINGLE_QUOTE = String.raw`(?<=\\)'(?!${WHITESPACE_CHAR})`;
const SINGLE_QUOTE = String.raw`(?:(?<!\\)'|(?<=\\)'(?=${WHITESPACE_CHAR}))`;
const NOT_FLAG_B = `(?!${WHITESPACE_CHAR}${FLAG_B})`;
const ESCAPES_STRING_END = String.raw`(?<=\\\\)'(?=${WHITESPACE_CHAR}(?:[-\\$'"]|https?:|[^\s'"\\]+${WHITESPACE_CHAR}-))`;
const ESCAPES_STRING = String.raw`\$'(?:${NOT_FLAG_B}(?:[^']|(?<=\\)(?!${ESCAPES_STRING_END})'))*(?:(?<!\\)'|${ESCAPES_STRING_END})`;
const QUOTED_WORD = String.raw`(?:${ESCAPES_STRING}|(?<!\$)${SINGLE_QUOTE}(?:${NOT_FLAG_B}(?:[^']|${ESCAPED_SINGLE_QUOTE}))*${SINGLE_QUOTE}|"(?:${NOT_FLAG_B}[^"])*")`;
const CURL_WORDS = String.raw`(?:${NOT_FLAG_B}(?!${COMMAND_END})(?:[^'"]|${ESCAPED_SINGLE_QUOTE}|${QUOTED_WORD}))*`;
// The search back passes at most 2 earlier `-b` options: a real command has one, or
// one for a cookie file and one for a cookie. Without a limit, text that repeats
// `-b a=b` is read again from the start for each one; with it, the slowest 1 MB
// input found takes about 1.7 s in JavaScriptCore, the engine Bun uses. That engine
// also gives up on a search back over more than about 65 KB of one command.
const CURL_COOKIE_FLAG = String.raw`\b[Cc][Uu][Rr][Ll]\b${CURL_PATH_END}${CURL_WORDS}(?:${WHITESPACE_CHAR}(?=${FLAG_B})${CURL_WORDS}){0,2}${WHITESPACE_CHAR}${FLAG_B}${OPTION_GAP}{0,8}`;
const COOKIE_LONG_OPTION = String.raw`--cookie(?:=|${OPTION_GAP}{1,8})`;
const COOKIE_OPTION = `(?:${CURL_COOKIE_FLAG}|${COOKIE_LONG_OPTION})`;
// An unquoted value ends where the command does. cmd passes `;` on to curl, so
// `;` belongs to the value while another `name=` follows without a space.
const UNQUOTED_COOKIE_CHAR = String.raw`(?:[^\\\s"'\`<;&|]|(?<=\^)[;&|]|(?:;+[^\s=;&|"'\\<]+)+=)`;
// Each alternative starts with a short check, so the search back runs only right
// after an option.
const CURL_COOKIE_REGEX = new RegExp([
  String.raw`(?<=["'])(?=[^\s=;"'\\<]+=)(?<=${COOKIE_OPTION}[$^]?\\{0,3}["'])${COOKIE_VALUE_CHAR}{4,}`,
  String.raw`(?<=${FLAG_B}${OPTION_GAP}{0,8}|${COOKIE_LONG_OPTION})(?=[^\s=;"'\\<$^])(?<=${COOKIE_OPTION})(?=[^\s=;"'\\<$^]+=)${UNQUOTED_COOKIE_CHAR}{4,}`,
].join('|'), 'g');

const PREFILTER_COOKIE = /cookie/i;
const PREFILTER_CURL_COOKIE = /curl|--cookie/i;
const PREFILTER_AWS_SECRET = /aws_secret_access_key|secretaccesskey/i;
const PREFILTER_AWS_SESSION = /aws_session_token|sessiontoken/i;
const PREFILTER_AZURE_KEY = /accountkey|sharedaccesskey/i;
const PREFILTER_GITHUB_PAT =/gh[oprsu]_|github_pat_/;
const PREFILTER_GITLAB = /gl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-/;
const PREFILTER_INFISICAL = /st\.[0-9a-f]{8}-[0-9a-f]{4}-/;
const PREFILTER_SLACK_WEBHOOK = /hooks\.slack\.com/i;
const PREFILTER_DISCORD_WEBHOOK = /discord(?:app)?\.com/i;
const PREFILTER_GENERIC_PASSWORD = /passw|_pwd/i;
const PREFILTER_GENERIC_TOKEN = /token|secret|api[_-]?key/i;
const PREFILTER_AUTHORIZATION = /authorization/i;
const PREFILTER_BEARER = /bearer/i;
const PREFILTER_BASIC = /basic/i;
const PREFILTER_RESEND = /re_[1-9A-HJ-NP-Za-km-z]{8}_/;

// Necessary-condition guards for each built-in and generic pattern. Returning
// false proves the full regex cannot match; omitting a key fails safe by always
// running the regex.
const REDACTION_PREFILTERS: Record<string, (text: string) => boolean> = {
  cookie_header: (t) => PREFILTER_COOKIE.test(t),
  curl_cookie: (t) => PREFILTER_CURL_COOKIE.test(t),
  url_credentials: (t) => t.includes('://') && t.includes('@'),
  aws_access_key: (t) => t.includes('AKIA') || t.includes('ASIA'),
  aws_secret_key: (t) => PREFILTER_AWS_SECRET.test(t),
  aws_bedrock_key: (t) => t.includes('ABSK') || t.includes('bedrock-api-key-'),
  posthog_key: (t) => t.includes('phx_'),
  aws_session_token: (t) => PREFILTER_AWS_SESSION.test(t),
  azure_connection_key: (t) => PREFILTER_AZURE_KEY.test(t),
  azure_sas_signature: (t) => t.includes('sig='),
  readme_key: (t) => t.includes('rdme_'),
  azure_client_secret: (t) => t.includes('Q~'),
  github_pat: (t) => t.includes('_') && PREFILTER_GITHUB_PAT.test(t),
  openai_key: (t) => t.includes('sk-'),
  resend_key: (t) => PREFILTER_RESEND.test(t),
  anthropic_key: (t) => t.includes('sk-ant-'),
  slack_token: (t) => t.includes('xox') || t.includes('xapp-'),
  sourcegraph_token: (t) => t.includes('sgp_') || t.includes('slk_'),
  telegram_bot_token: (t) => t.includes(':A'),
  jwt: (t) =>t.includes('eyJ'),
  langsmith_key: (t) => t.includes('lsv2_'),
  private_key_pem: (t) => t.includes('PRIVATE KEY'),
  stripe_key: (t) => t.includes('_live_') || t.includes('_test_') || t.includes('whsec_'),
  shippo_token: (t) => t.includes('shippo_'),
  square_token: (t) => t.includes('EAAA') || t.includes('sq0'),
  google_api_key: (t) => t.includes('AIza') || t.includes('AQ.Ab'),
  pinecone_key: (t) => t.includes('pcsk_'),
  google_oauth_token: (t) => t.includes('ya29.'),
  google_oauth_secret: (t) => t.includes('GOCSPX-'),
  duffel_token: (t) => t.includes('duffel_'),
  mapbox_token: (t) => t.includes('sk.eyJ') || t.includes('tk.eyJ'),
  mailgun_key: (t) => t.includes('key-'),
  gitlab_token: (t) => PREFILTER_GITLAB.test(t),
  huggingface_token: (t) => t.includes('hf_'),
  apify_token: (t) => t.includes('apify_api_'),
  replicate_token: (t) => t.includes('r8_'),
  planetscale_token: (t) => t.includes('pscale_'),
  contentful_token: (t) => t.includes('CFPAT-'),
  npm_token: (t) => t.includes('npm_'),
  npmrc_auth_token: (t) => t.includes(':_authToken'),
  docker_pat: (t) => t.includes('dckr_'),
  npmrc_password: (t) => t.includes('_password') || t.includes('_auth'),
  onepassword_token: (t) => t.includes('ops_eyJ') || t.includes('A3-'),
  linear_key: (t) => t.includes('lin_api_'),
  notion_token: (t) => t.includes('ntn_') || t.includes('secret_'),
  buildkite_token: (t) => t.includes('bkua_'),
  sendgrid_key: (t) => t.includes('SG.'),
  docker_config_auth: (t) => t.includes('auth'),
  brevo_key: (t) => t.includes('sib-'),
  age_secret_key: (t) => t.includes('AGE-SECRET-KEY-1'),
  digitalocean_token: (t) => t.includes('_v1_'),
  shopify_token: (t) => t.includes('shp') && t.includes('_'),
  circleci_token: (t) => t.includes('CCIPAT_'),
  pypi_token: (t) => t.includes('pypi-AgE'),
  rubygems_key: (t) => t.includes('rubygems_'),
  crates_io_token: (t) => t.includes('cio'),
  nuget_key: (t) => t.includes('oy2'),
  frameio_token: (t) => t.includes('fio-u-'),
  databricks_token: (t) => t.includes('dapi'),
  openshift_token: (t) => t.includes('sha256~'),
  clojars_token: (t) => t.includes('CLOJARS_'),
  vault_token: (t) => t.includes('hvs.') || t.includes('hvb.'),
  private_key_base64: (t) => t.includes('LS0tLS1CRUdJTi'),
  terraform_cloud_token: (t) => t.includes('.atlasv1.'),
  nvidia_nim_key: (t) => t.includes('nvapi-'),
  runcrate_key: (t) => t.includes('rc_live_'),
  infracost_key: (t) => t.includes('ico-'),
  cloudflare_token: (t) => t.includes('cfk_') || t.includes('cfut_') || t.includes('cfat_'),
  netlify_token: (t) => t.includes('nfp_') || t.includes('nfc_') || t.includes('nfo_'),
  vercel_token: (t) => t.includes('vc') && t.includes('_'),
  tailscale_key: (t) => t.includes('tskey-'),
  fly_token: (t) => t.includes('fo1_') || t.includes('fm1') || t.includes('fm2_'),
  groq_key: (t) => t.includes('gsk_'),
  xai_key: (t) => t.includes('xai-'),
  perplexity_key: (t) => t.includes('pplx-'),
  together_key: (t) => t.includes('tgp_v1_'),
  jina_key: (t) => t.includes('jina_'),
  cursor_key: (t) => t.includes('key_'),
  voyage_key: (t) => t.includes('pa-'),
  wandb_key: (t) => t.includes('wandb_v1_'),
  neon_api_key: (t) => t.includes('napi_'),
  supabase_token: (t) => t.includes('sbp_') || t.includes('sb_secret_'),
  sentry_token: (t) => t.includes('sntry'),
  grafana_token: (t) => t.includes('glsa_') || t.includes('glc_'),
  postman_key: (t) => t.includes('PMAK-'),
  sonar_token: (t) => t.includes('sqa_') || t.includes('sqp_') || t.includes('squ_') || t.includes('sqco_'),
  new_relic_key: (t) => t.includes('NRAK-'),
  dynatrace_token: (t) => t.includes('dt0'),
  harness_token: (t) => t.includes('pat.'),
  easypost_key: (t) => t.includes('EZAK') || t.includes('EZTK'),
  flutterwave_key: (t) => t.includes('FLWSECK'),
  figma_token: (t) => t.includes('figd_'),
  scalingo_token: (t) => t.includes('tk-us-'),
  airtable_token: (t) => t.includes('pat'),
  pulumi_token: (t) => t.includes('pul-'),
  infisical_token: (t) => PREFILTER_INFISICAL.test(t),
  doppler_token: (t) => t.includes('dp.'),
  heroku_key: (t) => t.includes('HRKU-AA'),
  prefect_key: (t) => t.includes('pnu_'),
  launchdarkly_key: (t) => t.includes('sdk-') || t.includes('api-'),
  meta_token: (t) => t.includes('EAAC') || t.includes('EAAM'),
  plaid_token: (t) => t.includes('access-'),
  octopus_key: (t) => t.includes('API-'),
  segment_token: (t) => t.includes('sgp_'),
  kong_token: (t) => t.includes('pat_'),
  atlassian_token: (t) => t.includes('ATATT3'),
  bitbucket_token: (t) => t.includes('ATCTT3') || t.includes('ATBB'),
  elevenlabs_key: (t) => t.includes('sk_'),
  fireworks_key: (t) => t.includes('fw_'),
  tavily_key: (t) => t.includes('tvly-'),
  firecrawl_key: (t) => t.includes('fc-'),
  hubspot_token: (t) => t.includes('pat-'),
  vercel_blob_token: (t) => t.includes('vercel_blob_rw_'),
  dropbox_token: (t) => t.includes('sl.'),
  typeform_token: (t) => t.includes('tfp_'),
  jfrog_token: (t) => t.includes('AKCp') || t.includes('cmVmdGtu'),
  mailchimp_key: (t) => t.includes('-us'),
  slack_webhook: (t) => PREFILTER_SLACK_WEBHOOK.test(t),
  chat_webhook: (t) => /hooks\.zapier\.com|feishu\.cn|larksuite\.com|chat\.googleapis\.com|oapi\.dingtalk\.com|qyapi\.weixin\.qq\.com/i.test(t),
  discord_webhook: (t) => PREFILTER_DISCORD_WEBHOOK.test(t),
  claude_mem_key: (t) => t.includes('cmem_') || t.includes('cm_pro_'),
  generic_password: (t) => PREFILTER_GENERIC_PASSWORD.test(t),
  generic_token: (t) => PREFILTER_GENERIC_TOKEN.test(t),
  bearer_token: (t) => PREFILTER_AUTHORIZATION.test(t) && PREFILTER_BEARER.test(t),
  basic_auth: (t) => PREFILTER_AUTHORIZATION.test(t) && PREFILTER_BASIC.test(t),
};

export const BUILTIN_REDACTION_PATTERNS: RedactionPattern[] = [
  // A `Cookie`/`Set-Cookie` header value is a session credential whatever the
  // cookie is named (`Cookie: sessionid=...`, `set-cookie: sid=...`), as printed
  // by `curl -v`, a proxy log or a captured response dump. Only the value is
  // replaced, so the key stays readable. The Cowork shim has redacted these
  // since the plugin landed (its COOKIE_RE, #3733), so the same session text
  // was redacted on the way to cmem.ai and stored verbatim by the local worker.
  // keyedLookbehind takes JSON-escaped keys (`\"Cookie\":\"…\"`); an optional
  // `[` takes the first entry of Node's `"set-cookie": ["…"]` array. The value
  // stops at a line end, a quote or a backslash, so in `JSON.stringify` text it
  // ends before an escaped `\n` or `\"` and leaves the rest of the payload and
  // its JSON intact, and at `<`, so it never re-redacts its own marker. The
  // 4-char floor keeps a bare `Cookie: a=b` placeholder out. First in the list:
  // the whole header value goes before a vendor pattern can split it with its
  // marker and leave a later cookie in the same header readable.
  { name: 'cookie_header',   regex: new RegExp(`(?<=(?:\\b(?:set-)?cookie)${OPTIONAL_QUOTE}${BOUNDED_SPACE}[=:]${BOUNDED_SPACE}(?:\\[${BOUNDED_SPACE})?${OPTIONAL_QUOTE})(?![ \\t])(?=${COOKIE_NAME}|${COOKIE_ID}|${COOKIE_ENV_VALUE})${COOKIE_VALUE_CHAR}{4,}`, 'gi') },
  // Its own pattern because `-b` is case-sensitive: curl's `-B` is `--use-ascii`.
  { name: 'curl_cookie',     regex: CURL_COOKIE_REGEX },
  // The password in a URL's userinfo: `postgres://app:hunter2@db/prod`,
  // `redis://:hunter2@cache:6379/0`, `https://user:pass@host/repo.git` (what
  // `git remote -v` and a DATABASE_URL print). Only the password is replaced,
  // so the scheme, user and host stay readable. The value stops at `/`,
  // whitespace and quotes. An unescaped `@` in it (`app:p@ss@db`) belongs to the
  // password, as URL parsers read it: the last `@` before the host's end starts
  // the host. A `<` start keeps an earlier marker and a `$`/`{`
  // start keeps a `${DB_PASS}` placeholder from being taken for a secret.
  // First in the list, so the whole password goes before a vendor pattern can
  // split it with its marker and leave the rest of it behind.
  { name: 'url_credentials', regex: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"<>]*:)(?![${<])(?:[^\s\/@'"<>]+(?:@[^\s\/@?#\\'"<>]*)*|(?:@[^\s\/@?#\\'"<>]*)+)(?=@)/gi },
  // `AKIA` is a long-term access key ID; `ASIA` is the temporary one that STS,
  // SSO and instance roles hand out (`aws sts assume-role`, `aws configure
  // export-credentials`), printed next to its secret and session token.
  { name: 'aws_access_key',  regex: /(?:AKIA|ASIA)[0-9A-Z]{16}/g },
  // Anchored to its key names: `AWS_SECRET_ACCESS_KEY=…` in env output,
  // `aws_secret_access_key = …` in ~/.aws/credentials and SDK arguments (any
  // letter case), and `"SecretAccessKey": "…"` in `aws sts` / `aws configure
  // export-credentials` JSON, which prints it beside the ASIA key ID and the
  // session token. awsKeyLookbehind also takes JSON-style `"KEY": "val"`.
  { name: 'aws_secret_key',  regex: new RegExp(`${awsKeyLookbehind(String.raw`(?:aws_secret_access_key|\bSecretAccessKey)`)}[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  // Amazon Bedrock API keys: long-term ones (`ABSK` + base64) and short-term ones
  // (`bedrock-api-key-` + a base64 presigned URL for bedrock.amazonaws.com), the
  // formats in Gitleaks, which AWS_BEARER_TOKEN_BEDROCK lines print.
  { name: 'aws_bedrock_key', regex: /\b(?:ABSK[A-Za-z0-9+\/]{109,269}={0,2}|bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29t[A-Za-z0-9+\/=_-]*)(?![\w+\/=-])/g },
  // PostHog personal API keys (`phx_` + 43-48 characters, the format TruffleHog's
  // posthog detector matches), which POSTHOG_PERSONAL_API_KEY / POSTHOG_CLI_API_KEY
  // lines, `personalApiKey` SDK options and `Authorization: Bearer` headers print.
  // `phc_` project keys are public and stay readable.
  { name: 'posthog_key',     regex: /\bphx_[A-Za-z0-9_]{43,48}(?!\w)/g },
  // The session token of temporary credentials (STS, SSO, `aws configure
  // export-credentials`) grants access together with the key pair, so it is
  // anchored to its key names the same way: `AWS_SESSION_TOKEN=…` in env
  // output, `aws_session_token = …` in ~/.aws/credentials and
  // `"SessionToken": "…"` in `aws sts` JSON. Real tokens run to hundreds of
  // base64 characters; the 100-char floor keeps short placeholders out.
  { name: 'aws_session_token', regex: new RegExp(`${awsKeyLookbehind(String.raw`\b(?:aws_session_token|SessionToken)`)}[A-Za-z0-9/+=]{100,}(?![A-Za-z0-9/+=_-]|[.][A-Za-z0-9])`, 'gi') },
  // The key inside an Azure connection string: `AccountKey=…` for Storage and
  // Cosmos DB (64 bytes in base64), `SharedAccessKey=…` for Service Bus, Event
  // Hubs and IoT Hub (32 bytes). The account and endpoint around it stay readable
  // (https://learn.microsoft.com/azure/storage/common/storage-configure-connection-string).
  { name: 'azure_connection_key', regex: new RegExp(`${keyedLookbehind(String.raw`\b(?:AccountKey|SharedAccessKey)`)}(?:[A-Za-z0-9+/]{86}==|[A-Za-z0-9+/]{43}=)(?![A-Za-z0-9+/=])`, 'gi') },
  // The signature of an Azure shared access signature (SAS): `sig=` in a Blob,
  // Queue, Service Bus or Logic Apps URL is a base64 HMAC-SHA256, usually
  // percent-encoded, and anyone holding the URL can use it. The rest of the URL
  // stays readable (https://learn.microsoft.com/azure/storage/common/storage-sas-overview).
  // A Logic Apps or Power Automate trigger URL (what a Teams workflow webhook is)
  // signs with `sv=1.0&sig=` and unpadded base64url.
  { name: 'azure_sas_signature', regex: /(?<=(?:[?&;]|\\{1,3}u0026|[ \"']|^)sig=)(?:[A-Za-z0-9+\/]|%2[BbFf]){43}(?:=|%3[Dd])|(?<=(?:[?&]|\\{1,3}u0026|&amp;)sv=1\.0(?:&|\\{1,3}u0026|&amp;)sig=)[A-Za-z0-9_-]{43}(?![\w-])/g },
  // ReadMe API keys (`rdme_` + 70 lowercase letters or digits, the shape in
  // Gitleaks `readme-api-token` and TruffleHog's `readme` detector), which
  // README_API_KEY lines, `rdme … --key` and `curl -u <key>:` commands print.
  { name: 'readme_key', regex: /\brdme_[a-z0-9]{70}(?!\w)/g },
  // Microsoft Entra ID (Azure AD) client secrets: three characters, a digit, `Q~`
  // and 31-34 more, the format in Gitleaks, which AZURE_CLIENT_SECRET lines and
  // `az ad sp create-for-rbac` print.
  { name: 'azure_client_secret', regex: /(?:(?<=\\[nrt])|(?<![\w~.-]))[A-Za-z0-9_~.]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![\w~.-])/g },
  // GitHub tokens. A GitHub App refresh token (`ghr_`) has 76 characters after
  // its prefix in GitHub's documentation, the others 36, so the length is a
  // minimum: with exactly 36 the longer token was stored verbatim.
  { name: 'github_pat',      regex: /\bgh[oprsu]_[A-Za-z0-9]{36,255}\b|\bghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  // openai_key, anthropic_key, slack_token, jwt and google_api_key end in a
  // class that includes `-`. A closing `\b` after a `-` needs a word character
  // to follow, so a Google key ending in `-` was not redacted at all and the
  // others left their final `-` in the stored text. `(?!\w)` is the same
  // "the token ends here" check without that gap.
  { name: 'openai_key',      regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Resend API keys (`re_` + 8 base58 characters + `_` + 24, the format
  // TruffleHog's resend detector matches), which RESEND_API_KEY lines,
  // `resend … --api-key` commands, `new Resend('…')` calls and
  // `Authorization: Bearer` headers print.
  { name: 'resend_key',      regex: /\bre_[1-9A-HJ-NP-Za-km-z]{8}_[1-9A-HJ-NP-Za-km-z]{24}(?!\w)/g },
  { name: 'anthropic_key',   regex: /\bsk-ant-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Slack bot/user/legacy tokens (`xoxb-`, `xoxp-`, …), refresh tokens from
  // token rotation (`xoxe-`) and app-level Socket Mode tokens (`xapp-`).
  { name: 'slack_token',     regex: /\b(?:xox[abceprs]|xapp)-[A-Za-z0-9-]{10,}(?!\w)|\bxoxd-[A-Za-z0-9%+\/=_-]{10,}/g },
  // Sourcegraph access tokens (`sgp_` + 40 hex, optionally with a 16-hex or
  // `local` instance part) and Cody Gateway keys (`slk_` + 64 hex), per Gitleaks
  // and TruffleHog, which SRC_ACCESS_TOKEN lines and `Authorization: token`
  // headers print. Bare 40-hex legacy tokens look like git SHAs and are kept.
  { name: 'sourcegraph_token', regex: /\b(?:sgp_(?:[a-fA-F0-9]{16}|local)_[a-fA-F0-9]{40}|sgp_[a-fA-F0-9]{40}|slk_[a-f0-9]{64})(?!\w)/g },
  // Telegram bot tokens (`<bot id>:A` + 34 characters), which
  // CLAUDE_MEM_TELEGRAM_BOT_TOKEN lines and `api.telegram.org/bot<token>/…`
  // URLs print; the `bot` in the URL is kept.
  { name: 'telegram_bot_token', regex: /(?<=\b|\bbot)[0-9]{6,16}:A[A-Za-z0-9_-]{34}(?![\w-])/g },
  { name: 'jwt',            regex: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?!\w)/g },
  // LangSmith personal access tokens (`lsv2_pt_`) and service keys (`lsv2_sk_`),
  // 32 hex + `_` + 10 hex (the format TruffleHog's langsmith detector matches),
  // which LANGSMITH_API_KEY / LANGCHAIN_API_KEY lines, `--api-key` flags,
  // `Client(api_key=…)` calls and `x-api-key` headers print.
  { name: 'langsmith_key',   regex: /\blsv2_(?:pt|sk)_[a-f0-9]{32}_[a-f0-9]{10}(?!\w)/g },
  // A PGP secret key is armored as `PRIVATE KEY BLOCK`, and an encrypted
  // PKCS#8 key as `ENCRYPTED PRIVATE KEY`, a cosign key as `ENCRYPTED SIGSTORE
  // PRIVATE KEY` (`COSIGN` before v2). Output cut before the END line (`head
  // -5 key.pem`, a tool's own limit) still holds key material, so without an END
  // line the header lines and the full base64 lines after BEGIN go, plus a last line
  // cut short at the end of the text. Each part is a whole line, so later text stays.
  { name: 'private_key_pem', regex: /-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN )[\s\S])*?-----END (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----|(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z-]+: [^\r\n\\]*)*(?:(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{60,}={0,2}(?=[\s"'\\]|$))+(?:(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$)))?|(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n)+[A-Za-z0-9+\/]{16,}={0,2}(?=(?:(?:\\{1,3}r)?\\{1,3}n|\r?\n){0,4}(?:\\{0,3}["']|$))))/g },
  // API keys (`sk_`/`pk_`/`rk_`) and webhook signing secrets (`whsec_`, what
  // `stripe listen` prints and STRIPE_WEBHOOK_SECRET holds), which forge events.
  { name: 'stripe_key',      regex: /\b(?:(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{24,}|whsec_[A-Za-z0-9]{32,})\b/g },
  // Shippo API tokens (`shippo_live_` / `shippo_test_` + 40 hex, the shape in
  // Gitleaks `shippo-api-token`), which SHIPPO_API_TOKEN lines and
  // `Authorization: ShippoToken` headers print.
  { name: 'shippo_token', regex: /\bshippo_(?:live|test)_[a-fA-F0-9]{40}(?!\w)/g },
  // Square access tokens (`EAAA…`, older ones `sq0atp-…`) and OAuth application
  // secrets (`sq0csp-…`, `sandbox-sq0csb-…`), with the lengths Gitleaks and
  // TruffleHog use. `sq0idp-…` application IDs are public and stay. A `+`, `/` or
  // `=` next to an `EAAA…` run means it is part of a longer base64 text.
  { name: 'square_token',    regex: /(?<![+/])\bEAAA[A-Za-z0-9_-]{60}(?![\w+/=-])|\bsq0(?:atp-[A-Za-z0-9_-]{22}|cs[bp]-[A-Za-z0-9_-]{43})(?![\w-])/g },
  { name: 'google_api_key',  regex: /\b(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})(?!\w)/g },
  // Pinecone API keys (`pcsk_` + 5-6 characters + `_` + 63, the format
  // TruffleHog's pinecone detector matches), which PINECONE_API_KEY lines,
  // `pc auth configure --api-key` commands, `Pinecone(api_key=…)` calls and
  // `Api-Key` headers print.
  { name: 'pinecone_key',    regex: /\bpcsk_[A-Za-z0-9]{5,6}_[A-Za-z0-9]{63}(?!\w)/g },
  // Google OAuth 2.0 access tokens: `ya29.` + a base64url body, plus the
  // `ya29.c.` form the GCE metadata server hands out. `gcloud auth
  // print-access-token`, `curl -H "Authorization: Bearer …"` lines and token
  // JSON print them; each grants an hour of the account's API access.
  { name: 'google_oauth_token', regex: /\bya29\.(?:c\.)?[0-9A-Za-z_-]{20,}(?!\w)/g },
  // Google OAuth client secrets (`GOCSPX-` + 28 base64url chars), which
  // `client_secret_*.json` files, `.env` lines and token requests print.
  { name: 'google_oauth_secret', regex: /\bGOCSPX-[A-Za-z0-9_-]{28}(?![\w-])/g },
  // Duffel API tokens (`duffel_test_` / `duffel_live_` + 43 characters, the shape
  // in Gitleaks `duffel-api-token`), which DUFFEL_ACCESS_TOKEN lines and
  // `Authorization: Bearer` headers print.
  { name: 'duffel_token', regex: /\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}(?![\w=-])/g },
  // Mapbox secret (`sk.`) and temporary (`tk.`) access tokens: a base64url JSON
  // payload starting `eyJ`, a `.`, and a signature. MAPBOX_ACCESS_TOKEN lines,
  // `mapboxgl.accessToken` and `?access_token=` URLs print them. Public `pk.`
  // tokens are meant to ship in browser code, so they stay readable.
  { name: 'mapbox_token',    regex: /\b(?:sk|tk)\.eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,}(?![\w.-])/g },
  // Mailgun private API keys (`key-` + 32 lowercase hex characters, the shape in
  // Gitleaks `mailgun-private-api-token`), which MAILGUN_API_KEY lines and
  // `curl --user 'api:key-…'` commands print.
  { name: 'mailgun_key',     regex: /\bkey-[0-9a-f]{32}(?![\w-])/g },
  // GitLab personal/project/group access tokens (`glpat-`), deploy tokens (`gldt-`),
  // and runner authentication tokens (`glrt-` + 20 chars; newer routable tokens
  // add dot-separated segments), CI/CD job tokens (`glcbt-`), trigger tokens
  // (`glptt-`) and the other prefixes https://docs.gitlab.com/security/tokens/
  // lists, Hugging Face user access tokens (`hf_` + 34 chars),
  // npm access tokens (`npm_` + 36 chars) and Docker Hub personal and organization
  // access tokens (`dckr_pat_` and `dckr_oat_` + 27 chars): credentials printed in config files, CLI commands
  // (`glab`, `huggingface-cli`, `npm`, `docker login`), and env dumps.
  { name: 'gitlab_token',    regex: /\bgl(?:pat|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat|oas)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*(?!\w)/g },
  { name: 'huggingface_token', regex: /\bhf_[A-Za-z0-9]{30,}\b/g },
  // Apify API tokens (`apify_api_` + 36 alphanumerics, the length TruffleHog
  // uses), which APIFY_TOKEN lines, `apify login -t …`, Apify MCP server
  // configs and `?token=` API URLs print.
  { name: 'apify_token',     regex: /\bapify_api_[A-Za-z0-9]{36}(?!\w)/g },
  // Replicate API tokens (`r8_`, 40 characters in all;
  // https://replicate.com/docs/topics/security/api-tokens), which
  // REPLICATE_API_TOKEN lines and `curl -H "Authorization: …"` commands print.
  { name: 'replicate_token', regex: /\br8_[A-Za-z0-9_-]{37}(?![\w-])/g },
  // PlanetScale service tokens (`pscale_tkn_`), OAuth tokens (`pscale_oauth_`)
  // and database passwords (`pscale_pw_`), which `pscale … --service-token` and
  // `mysql -p…` commands take as an argument with no key name next to them. mysql
  // wants its password joined to `-p`, where there is no word boundary.
  { name: 'planetscale_token', regex: /(?<=\b|-p)pscale_(?:tkn|oauth|pw)_[A-Za-z0-9_.=-]{32,}(?!\w)/g },
  // Contentful personal access tokens (`CFPAT-` + 43 characters, the format
  // TruffleHog's contentfulpersonalaccesstoken detector matches), which
  // CONTENTFUL_MANAGEMENT_TOKEN lines, `contentful … --management-token`
  // commands, SDK `accessToken` options and `Authorization: Bearer` headers print.
  { name: 'contentful_token', regex: /\bCFPAT-[A-Za-z0-9_-]{43}(?![\w-])/g },
  { name: 'npm_token',       regex: /\bnpm_[A-Za-z0-9]{36}\b/g },
  // The token of a registry line in .npmrc (`//registry.example.com/:_authToken=…`).
  // Tokens npm issued before `npm_` and those of private registries (Verdaccio,
  // Nexus, Azure Artifacts) have no prefix. A `${NPM_TOKEN}` reference stays.
  { name: 'npmrc_auth_token', regex: /(?<=:_authToken\s{0,8}=\s{0,8}(?:\\{0,3}[\"'])?)[A-Za-z0-9_.+\/=-]{16,}/g },
  { name: 'docker_pat',     regex: /\bdckr_[po]at_[A-Za-z0-9_-]{27,}(?!\w)/g },
  // The other two logins an .npmrc holds (Artifactory, Nexus, Azure Artifacts):
  // `_password=` is the password in base64, `_auth=` is `user:password` in base64.
  // A digit, `=` or length tells it from a code line such as `_auth = undefined`.
  { name: 'npmrc_password', regex: /(?<=(?:^|\\[nr]|\/:)_(?:password|auth)\s{0,8}=\s{0,8}(?:\\{0,3}["\'])?)(?=[A-Za-z0-9+\/]*[0-9=]|[A-Za-z+\/]{24})[A-Za-z0-9+\/]{8,}={0,2}(?=\s*(?:\\|["\']|$))/gm },
  // 1Password service account tokens (`ops_` + base64 JSON, so `ops_eyJ…`) and
  // account Secret Keys (`A3-…`), per Gitleaks `1password-service-account-token`
  // and `1password-secret-key`, which OP_SERVICE_ACCOUNT_TOKEN lines and
  // `op account add --secret-key` print.
  { name: 'onepassword_token', regex: /\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}(?![\w+/=])|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}(?![\w-])/g },
  // Linear personal API keys (`lin_api_` + 40 alphanumerics) and Notion
  // integration tokens (`ntn_` + 46 alphanumerics, and the older `secret_` +
  // 43): what `LINEAR_API_KEY=…` / `NOTION_TOKEN=…` lines, MCP server configs
  // and `curl -H "Authorization: …"` commands print. Fixed lengths keep
  // `secret_` words and short look-alikes out.
  { name: 'linear_key',      regex: /\blin_api_[A-Za-z0-9]{40}(?!\w)/g },
  { name: 'notion_token',    regex: /\b(?:ntn_[A-Za-z0-9]{46}|secret_[A-Za-z0-9]{43})(?!\w)/g },
  // Buildkite API access tokens (`bkua_` + 40 characters, the format TruffleHog's
  // buildkite v2 detector matches), which BUILDKITE_API_TOKEN lines,
  // `bk configure … --token` commands, MCP server configs and
  // `Authorization: Bearer` headers print.
  { name: 'buildkite_token', regex: /\bbkua_[a-z0-9]{40}(?!\w)/g },
  // Brevo (formerly Sendinblue) API keys (`xkeysib-`) and SMTP keys
  // (`xsmtpsib-`), both + 64 hex + `-` + 16 alphanumerics, which BREVO_API_KEY
  // lines, mailer configs and `curl -H 'api-key: …'` commands print.
  { name: 'brevo_key',       regex: /\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}(?!\w)/g },
  // age secret keys (`AGE-SECRET-KEY-1` + 58 Bech32 characters, the shape in
  // Gitleaks `age-secret-key`), which `age-keygen`, `cat keys.txt` and
  // SOPS_AGE_KEY lines print. Public `age1…` recipients are kept.
  { name: 'age_secret_key', regex: /\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}(?![\w-])/g },
  // SendGrid API keys (`SG.` + 22 + `.` + 43 base64url chars), DigitalOcean
  // personal access, OAuth and refresh tokens (`dop_v1_`/`doo_v1_`/`dor_v1_` +
  // 64 hex) and Shopify Admin API, app and shared-secret tokens (`shpat_`,
  // `shpca_`, `shppa_`, `shpss_` + 32 hex): what `doctl`, the Shopify CLI and
  // `.env` dumps print.
  { name: 'sendgrid_key',    regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Registry logins in `~/.docker/config.json`: `"auth"` holds `user:password` in
  // base64. That has a digit or `=`, or is long; a word such as
  // `"auth": "serviceAccount"` does not.
  { name: 'docker_config_auth', regex: /(?<=\\{0,3}"auth\\{0,3}"\s{0,8}:\s{0,8}\\{0,3}")(?=[A-Za-z0-9+\/]*[0-9=]|[A-Za-z+\/]{24})[A-Za-z0-9+\/]{12,}={0,2}(?=\\{0,3}")/g },
  { name: 'digitalocean_token', regex: /\bdo[opr]_v1_[a-f0-9]{64}\b/g },
  { name: 'shopify_token',   regex: /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g },
  // CircleCI personal API tokens (`CCIPAT_` + 22 characters + `_` + 40 hex, the
  // format TruffleHog's circleci v2 detector matches), which CIRCLECI_CLI_TOKEN
  // lines, `circleci setup --no-prompt --host https://circleci.com --token …` commands,
  // MCP server configs and `Circle-Token` headers print.
  { name: 'circleci_token',  regex: /\bCCIPAT_[A-Za-z0-9]{22}_[a-fA-F0-9]{40}(?!\w)/g },
  // PyPI API tokens: `pypi-` + a base64url macaroon whose header always
  // starts `AgE` (pypi.org and test.pypi.org alike), printed by `twine`,
  // `uv publish` and `~/.pypirc` dumps. Real tokens run past 150 characters.
  { name: 'pypi_token',      regex: /\bpypi-AgE[A-Za-z0-9_-]{50,}(?!\w)/g },
  // RubyGems API keys (`rubygems_` + 48 hex, as rubygems.org generates them),
  // which GEM_HOST_API_KEY lines and `~/.gem/credentials` dumps print.
  { name: 'rubygems_key',    regex: /\brubygems_[a-f0-9]{48}(?!\w)/g },
  // crates.io API tokens (`cio` + 32, from the crates.io source), which `cargo login`
  // and `~/.cargo/credentials.toml` hold. The digit keeps out long words.
  { name: 'crates_io_token', regex: /\bcio(?=[A-Za-z]{0,31}\d)[A-Za-z0-9]{32}(?!\w)/g },
  // NuGet API keys (`oy2` + 43, the format in Nosey Parker), which `dotnet nuget
  // push --api-key …` prints.
  { name: 'nuget_key', regex: /\boy2[a-z0-9]{43}(?!\w)/g },
  // Frame.io developer tokens (`fio-u-` + 64 characters, the shape in Gitleaks
  // `frameio-api-token` and TruffleHog's `frameio` detector), which
  // FRAMEIO_TOKEN lines and `Authorization: Bearer` headers print.
  { name: 'frameio_token', regex: /\bfio-u-[A-Za-z0-9_=-]{64}(?![\w=-])/g },
  // Databricks personal access tokens (`dapi` + 32 hex, sometimes with a
  // `-<digit>` suffix) that DATABRICKS_TOKEN, `~/.databrickscfg` and
  // `databricks tokens create` print, and HashiCorp Vault service and batch
  // tokens (`hvs.` + 90-120 and `hvb.` + 138-300 base64url chars) that
  // VAULT_TOKEN, `~/.vault-token` and `vault login` / `vault token create`
  // print.
  { name: 'databricks_token', regex: /\bdapi[a-f0-9]{32}(?:-\d)?(?!\w)/g },
  // OpenShift OAuth access tokens (`sha256~` + 43, the format in Gitleaks), which
  // `oc whoami -t`, `oc login --token=…` and kubeconfig files print.
  { name: 'openshift_token', regex: /\bsha256~[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Clojars deploy tokens (`CLOJARS_` + 60 alphanumerics, the shape in Gitleaks
  // `clojars-api-token`), which CLOJARS_PASSWORD lines, Leiningen credentials
  // and Maven settings.xml print.
  { name: 'clojars_token', regex: /\bCLOJARS_[A-Za-z0-9]{60}(?!\w)/g },
  { name: 'vault_token',     regex: /\b(?:hvs\.[\w-]{90,120}|hvb\.[\w-]{138,300})(?![\w-])/g },
  // A PEM private key in base64, which starts as `-----BEGIN … PRIVATE KEY` encodes:
  // `client-key-data` in a kubeconfig, `tls.key` in a Kubernetes Secret, and keys
  // kept in CI variables. A certificate encodes differently and stays.
  { name: 'private_key_base64', regex: /\bLS0tLS1CRUdJTi(?:BQUklWQVRFIEtF|BSU0EgUFJJVkFURSBL|BFQyBQUklWQVRFIEtF|BPUEVOU1NIIFBSSVZBVEUgS0VZ|BFTkNSWVBURUQgUFJJVkFURSBL)[A-Za-z0-9+\/]{40,}={0,2}/g },
  // HCP Terraform / Terraform Cloud API tokens (14 characters + `.atlasv1.` + 67,
  // the format TruffleHog's terraformcloudpersonaltoken detector matches), which
  // TF_TOKEN_app_terraform_io lines, `credentials.tfrc.json` dumps, `token = …`
  // CLI config and `Authorization: Bearer` headers print.
  { name: 'terraform_cloud_token', regex: /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{67}(?!\w)/g },
  // Two OpenAI-compatible providers this project onboards users for
  // (src/shared/openai-compat-presets.ts): NVIDIA NIM issues `nvapi-` keys and
  // Runcrate issues `rc_live_` keys. Both presets tell the user the prefix in
  // their installer hint, and neither was claimed by openai_key (`sk-`), so a
  // key pasted into a session (or printed by a `curl`/`.env` dump) was stored
  // verbatim. 32+ trailing chars keeps short placeholders out.
  { name: 'nvidia_nim_key',  regex: /\bnvapi-[A-Za-z0-9_-]{32,}(?!\w)/g },
  { name: 'runcrate_key',    regex: /\brc_live_[A-Za-z0-9_-]{24,}(?!\w)/g },
  // Infracost API keys (`ico-` + 32 alphanumerics, the shape in Gitleaks
  // `infracost-api-token`), which INFRACOST_API_KEY lines, `infracost configure
  // get api_key` and ~/.config/infracost/credentials.yml print.
  { name: 'infracost_key', regex: /\bico-[A-Za-z0-9]{32}(?![\w-])/g },
  // Cloudflare global API keys (`cfk_`), user API tokens (`cfut_`) and account
  // API tokens (`cfat_`): 40 characters plus a checksum
  // (https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/),
  // which CLOUDFLARE_API_TOKEN lines and `curl` commands print.
  { name: 'cloudflare_token', regex: /\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Netlify personal access, CLI and OAuth tokens (`nfp_`, `nfc_`, `nfo_` + 36
  // characters; https://answers.netlify.com/t/change-to-the-netlify-authentication-token-format/106146),
  // which NETLIFY_AUTH_TOKEN lines and `netlify deploy --auth …` commands print.
  // The digit keeps out long snake_case names such as `nfc_…` kernel functions.
  { name: 'netlify_token', regex: /\bnf[cop]_(?=[A-Za-z_]{0,35}\d)[A-Za-z0-9_]{36}(?!\w)/g },
  // Vercel personal access, integration, app access, app refresh and AI Gateway
  // tokens (`vcp_`, `vci_`, `vca_`, `vcr_`, `vck_`;
  // https://vercel.com/changelog/new-token-formats-and-secret-scanning), which
  // VERCEL_TOKEN lines and `vercel --token …` commands print. Vercel gives no
  // length, so the floor is the 24 characters its tokens without a prefix have.
  { name: 'vercel_token', regex: /\bvc[ipark]_[A-Za-z0-9]{24,}(?!\w)/g },
  // Tailscale keys: the type, an id and the secret, as in
  // `tskey-auth-<id>-<secret>`
  // (https://tailscale.com/docs/reference/key-prefixes), which `tailscale up
  // --auth-key=…` commands, TS_AUTHKEY lines and Compose files print.
  { name: 'tailscale_key', regex: /\btskey-[a-z]+-[A-Za-z0-9]{6,}-[A-Za-z0-9]{16,}(?!\w)/g },
  // Fly.io tokens: the older `fo1_` + 43 characters, and the macaroon tokens that
  // `fly tokens create` and `fly auth token` print, `fm1a_`, `fm1r_` or `fm2_` and
  // 100+ base64 characters, usually after `FlyV1 ` and joined by commas
  // (`FlyV1 fm2_…,fm2_…`). The space after `FlyV1` ends generic_token's value, so a
  // FLY_API_TOKEN line was stored verbatim. Each macaroon is replaced on its own,
  // so `FlyV1` and the commas stay readable.
  { name: 'fly_token',       regex: /\b(?:fo1_[A-Za-z0-9_-]{43}|fm(?:1[ar]|2)_[A-Za-z0-9+\/]{100,}={0,3})(?![A-Za-z0-9+\/=_-])/g },
  // Groq API keys (`gsk_` + 52 alphanumerics) and xAI API keys (`xai-` + 80
  // chars): LLM provider keys that `.env` files, `export GROQ_API_KEY=…` /
  // `XAI_API_KEY=…` lines and `curl -H "Authorization: Bearer …"` commands
  // print. Neither prefix is claimed by openai_key, so they stayed in the text.
  { name: 'groq_key',        regex: /\bgsk_[A-Za-z0-9]{52}(?!\w)/g },
  { name: 'xai_key',         regex: /\bxai-[A-Za-z0-9_]{80}(?!\w)/g },
  // Perplexity API keys (`pplx-` + 48 alphanumerics): an LLM provider key
  // that `.env` files, `export PERPLEXITY_API_KEY=…` lines and `curl -H
  // "Authorization: Bearer …"` commands print. The prefix is not claimed by
  // openai_key, and Perplexity model ids share it (`pplx-embed-v1-4b`), so
  // the fixed 48-char alphanumeric body keeps the model ids out.
  { name: 'perplexity_key',  regex: /\bpplx-[A-Za-z0-9]{48}(?!\w)/g },
  // Together AI API keys (`tgp_v1_` + 43), which TOGETHER_API_KEY lines print.
  { name: 'together_key', regex: /\btgp_v1_[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Jina AI API keys (`jina_` + 60), which JINA_API_KEY lines and MCP configs print.
  { name: 'jina_key', regex: /\bjina_[A-Za-z0-9]{60}(?!\w)/g },
  // Cursor API keys (`key_` + 64 hex), which CURSOR_API_KEY lines print.
  { name: 'cursor_key', regex: /\bkey_[0-9a-f]{64}(?!\w)/g },
  // Voyage AI API keys (`pa-` + 43), which VOYAGE_API_KEY lines print. A digit and a
  // capital keep out long kebab-case names.
  { name: 'voyage_key', regex: /\bpa-(?=[A-Za-z_-]{0,42}\d)(?=[a-z0-9_-]{0,42}[A-Z])[A-Za-z0-9_-]{43}(?![\w-])/g },
  // Weights & Biases API keys (`wandb_v1_` + 40 or more), which WANDB_API_KEY lines
  // and `wandb login` commands print. The older bare 40-hex keys look like git SHAs.
  { name: 'wandb_key', regex: /\bwandb_v1_[A-Za-z0-9_]{40,200}(?!\w)/g },
  // Neon API keys (`napi_` + 64 characters, the format
  // https://neon.com/docs/manage/api-keys documents), which NEON_API_KEY lines,
  // `neonctl … --api-key`, Neon MCP server configs and `Authorization: Bearer`
  // headers print.
  { name: 'neon_api_key',    regex: /\bnapi_[A-Za-z0-9]{64}(?!\w)/g },
  // Supabase personal access tokens (`sbp_` + 40 hex, what `supabase login`
  // stores and SUPABASE_ACCESS_TOKEN holds), Supabase project secret keys
  // (`sb_secret_`, which replace the service_role JWT; `sb_publishable_` keys
  // are public and stay readable) and Sentry auth tokens: personal ones (`sntryu_` + 64 hex) and organization ones (`sntrys_` + a base64
  // payload + `_` + a 43-char base64 secret), which SENTRY_AUTH_TOKEN lines,
  // `.sentryclirc` dumps and source-map upload commands print.
  { name: 'supabase_token',  regex: /\b(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,})(?!\w)/g },
  { name: 'sentry_token',    regex: /\b(?:sntryu_[a-f0-9]{64}(?!\w)|sntrys_[A-Za-z0-9+\/]{20,}={0,2}_[A-Za-z0-9+\/]{43}(?![\w+\/]))/g },
  // Grafana tokens: service account tokens (`glsa_` + 32 alphanumerics + `_`
  // + an 8-hex checksum) and Grafana Cloud access policy / API tokens (`glc_`
  // + a base64 payload), which GRAFANA_TOKEN / GRAFANA_SERVICE_ACCOUNT_TOKEN
  // lines, Terraform provider configs and `curl -H "Authorization: Bearer …"`
  // commands print. Postman API keys (`PMAK-` + 24 hex + `-` + 34 hex), which
  // POSTMAN_API_KEY lines and `newman` / `postman` CLI commands print.
  { name: 'grafana_token',   regex: /\b(?:glsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}(?!\w)|glc_[A-Za-z0-9+\/]{32,400}={0,2}(?![\w+\/=]))/g },
  { name: 'postman_key',     regex: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}(?!\w)/g },
  // SonarQube tokens (`squ_` user, `sqa_` global and `sqp_` project analysis,
  // + 40 hex) and SonarCloud `sqco_` tokens (+ 59 characters), the formats
  // TruffleHog's sonarqube and sonarcloud v2 detectors match, which SONAR_TOKEN
  // lines, `-Dsonar.token=…` scanner flags and `curl -u <token>:` commands print.
  { name: 'sonar_token',     regex: /\b(?:sq[apu]_[0-9a-f]{40}|sqco_[A-Za-z0-9]{59})(?!\w)/g },
  // New Relic user API keys (`NRAK-` + 27 characters), which `newrelic profile
  // add --apiKey …` and `curl -H 'Api-Key: …'` commands print.
  { name: 'new_relic_key', regex: /\bNRAK-[A-Za-z0-9]{27}(?!\w)/g },
  // Dynatrace API tokens (`dt0c01.` + 24 + `.` + 64, the format Dynatrace documents),
  // which DT_API_TOKEN lines and `Authorization: Api-Token` headers print.
  { name: 'dynatrace_token', regex: /\bdt0[a-z]\d{2}\.[A-Z0-9]{24}\.[A-Z0-9]{64}(?!\w)/g },
  // Harness personal access tokens, which HARNESS_API_KEY lines and `x-api-key` headers print.
  { name: 'harness_token', regex: /\bpat\.[A-Za-z0-9_-]{22}\.[0-9a-f]{24}\.[A-Za-z0-9]{20}(?!\w)/g },
  // EasyPost production (`EZAK`) and test (`EZTK`) API keys, which EASYPOST_API_KEY lines print.
  { name: 'easypost_key', regex: /\bEZ[AT]K[A-Za-z0-9]{54}(?!\w)/g },
  // Flutterwave secret keys (`FLWSECK-…-X`, with `_TEST` in test mode), which
  // FLW_SECRET_KEY lines print. Public `FLWPUBK` keys stay readable.
  { name: 'flutterwave_key', regex: /\bFLWSECK(?:_TEST)?-[0-9a-z]{32}-X(?!\w)/g },
  // Figma personal access tokens (`figd_` + 40 or more chars), which
  // FIGMA_API_KEY lines, Figma MCP server configs and `X-Figma-Token`
  // headers print.
  { name: 'figma_token', regex: /\bfigd_[A-Za-z0-9_-]{40,}(?!\w)/g },
  // Scalingo API tokens (`tk-us-` + 48 characters, the shape in Gitleaks
  // `scalingo-api-token`), which SCALINGO_API_TOKEN lines and
  // `scalingo login --api-token` print.
  { name: 'scalingo_token', regex: /\btk-us-[\w-]{48}(?![\w-])/g },
  // Airtable personal access tokens (`pat` + 14 alphanumerics + `.` + 64 hex),
  // which AIRTABLE_API_KEY lines and Airtable MCP server configs print.
  { name: 'airtable_token', regex: /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}(?!\w)/g },
  // Pulumi access tokens (`pul-` + 40 hex), which PULUMI_ACCESS_TOKEN lines,
  // `pulumi login` output and CI configs print. Doppler tokens, which
  // DOPPLER_TOKEN lines and `doppler configure` dumps print, in the formats
  // https://docs.doppler.com/reference/auth-token-formats lists; a service
  // token (`dp.st.`) can name its config before the body.
  { name: 'pulumi_token',    regex: /\bpul-[a-f0-9]{40}(?!\w)/g },
  // Infisical service tokens (`st.` + a UUID + `.` + 32 hex, often followed by
  // another `.` + 32 hex; the format TruffleHog's infisical detector matches),
  // which INFISICAL_TOKEN lines, `infisical run --token=…` commands, SDK configs
  // and `Authorization: Bearer` headers print.
  { name: 'infisical_token', regex: /\bst\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[0-9a-f]{32}(?:\.[0-9a-f]{32})?(?!\w|\.\w)/g },
  { name: 'doppler_token',   regex: /\bdp\.(?:(?:pt|ct|sa|said|scim|audit)\.|st\.(?:[a-z0-9_-]{2,35}\.)?)[A-Za-z0-9]{40,44}(?!\w)/g },
  // Heroku API keys in the current format (`HRKU-AA` + 58 characters), which
  // HEROKU_API_KEY lines, `heroku auth:token` output and ~/.netrc dumps print.
  // Atlassian API tokens (`ATATT3` + 186 characters), which JIRA_API_TOKEN /
  // CONFLUENCE_API_TOKEN lines and `acli` / `curl -u user:token` commands print.
  { name: 'heroku_key',      regex: /\bHRKU-AA[0-9A-Za-z_-]{58}(?![\w-])/g },
  // Prefect Cloud API keys (`pnu_` + 36 alphanumerics, the format Gitleaks'
  // prefect-api-token rule and TruffleHog's prefect detector match), which
  // PREFECT_API_KEY lines, `prefect cloud login -k` commands, profiles.toml
  // dumps and `Authorization: Bearer` headers print.
  { name: 'prefect_key',     regex: /\bpnu_[A-Za-z0-9]{36}(?!\w)/g },
  // LaunchDarkly server-side SDK keys (`sdk-` + a UUID) and API access tokens
  // (`api-` + a UUID), which LAUNCHDARKLY_SDK_KEY lines print. Mobile keys and
  // client-side IDs are public and stay readable.
  { name: 'launchdarkly_key', regex: /\b(?<![\w-]-)(?:sdk|api)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/g },
  // Meta Graph API tokens of a page, user or system user (`EAAC` or `EAAM` + 100 or
  // more, Gitleaks' format), which Facebook, Instagram and WhatsApp apps use.
  { name: 'meta_token', regex: /(?<![+\/])\bEAA[CM][A-Za-z0-9]{100,}(?![\w+\/=-])/g },
  // Plaid access tokens (`access-<environment>-` + a UUID), one per linked bank login.
  { name: 'plaid_token', regex: /\baccess-(?:sandbox|development|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/g },
  // Octopus Deploy API keys (`API-` + 26-34 capitals and digits), which OCTOPUS_API_KEY
  // lines and `octopus … --api-key` commands print.
  { name: 'octopus_key', regex: /\bAPI-(?=[A-Z]{0,33}\d)[A-Z0-9]{26,34}(?![\w-])/g },
  // Segment Public API tokens (`sgp_` + 64). Sourcegraph's `sgp_` tokens are shorter.
  { name: 'segment_token', regex: /\bsgp_[A-Za-z0-9]{64}(?!\w)/g },
  // Kong Konnect personal (`kpat_`) and system account (`spat_`) access tokens.
  { name: 'kong_token', regex: /\b[ks]pat_[A-Za-z0-9]{49}(?!\w)/g },
  { name: 'atlassian_token', regex: /\bATATT3[A-Za-z0-9_=-]{186}(?![\w=-])/g },
  // Bitbucket repository, project and workspace access tokens (`ATCTT3…`) and app
  // passwords (`ATBB` + 32), in the formats TruffleHog and Nosey Parker use.
  { name: 'bitbucket_token', regex: /\b(?:ATCTT3[A-Za-z0-9_=-]{100,}|ATBB[A-Za-z0-9]{32})(?![\w=-])/g },
  // ElevenLabs API keys (`sk_` + 48 hex, TruffleHog's elevenlabs detector), which
  // ELEVENLABS_API_KEY lines, MCP server configs and `xi-api-key` headers print.
  { name: 'elevenlabs_key', regex: /\bsk_[a-f0-9]{48}(?!\w)/g },
  // Fireworks AI API keys (`fw_` + 20-40 characters, TruffleHog's fireworks
  // detector), which FIREWORKS_API_KEY lines print.
  { name: 'fireworks_key', regex: /\bfw_[A-Za-z0-9]{20,40}(?!\w)/g },
  // Tavily API keys (`tvly-`, also `tvly-dev-` and `tvly-prod-`), which
  // TAVILY_API_KEY lines and Tavily MCP server configs print. Tavily documents
  // the prefix but no length; 20 keeps placeholders such as `tvly-YOUR_API_KEY`.
  { name: 'tavily_key', regex: /\btvly-[A-Za-z0-9_-]{20,}(?!\w)/g },
  // Firecrawl API keys (`fc-` + 32 hex), which FIRECRAWL_API_KEY lines and
  // Firecrawl MCP server configs print.
  { name: 'firecrawl_key', regex: /\bfc-[a-f0-9]{32}(?![\w-])/g },
  // HubSpot private app access tokens (`pat-na1-` or another region + a UUID,
  // TruffleHog's hubspot detector), which HUBSPOT_ACCESS_TOKEN lines print.
  { name: 'hubspot_token', regex: /\bpat-(?:na|eu|ap)[0-9]-[A-Za-z0-9]{8}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{12}(?![\w-])/g },
  // Vercel Blob read-write tokens (`vercel_blob_rw_` + the store id + `_` + the
  // secret), which BLOB_READ_WRITE_TOKEN lines from `vercel env pull` print.
  { name: 'vercel_blob_token', regex: /\bvercel_blob_rw_[A-Za-z0-9]+_[A-Za-z0-9]{20,}(?!\w)/g },
  // Dropbox access tokens (`sl.` or `sl.u.` + 130 or more characters,
  // TruffleHog's dropbox detector), which DROPBOX_ACCESS_TOKEN lines print.
  { name: 'dropbox_token', regex: /\bsl\.(?:u\.)?[A-Za-z0-9_-]{130,}(?!\w)/g },
  // Typeform personal access tokens (`tfp_` + 40-59 characters, TruffleHog's
  // typeform detector), which TYPEFORM_TOKEN lines print.
  { name: 'typeform_token', regex: /\btfp_[A-Za-z0-9_]{40,59}(?!\w)/g },
  // JFrog Artifactory API keys (`AKCp` + 69) and reference tokens (`cmVmdGtu` +
  // 56), Gitleaks' and TruffleHog's formats, which `jf config` dumps, .npmrc
  // files and `curl -H "X-JFrog-Art-Api: …"` commands print.
  { name: 'jfrog_token', regex: /\b(?:AKCp[A-Za-z0-9]{69}|cmVmdGtu[A-Za-z0-9]{56})(?!\w)/g },
  // Mailchimp Marketing API keys (32 hex + `-us` + the data center number, the
  // format in Gitleaks and TruffleHog), which MAILCHIMP_API_KEY lines print.
  { name: 'mailchimp_key', regex: /\b[0-9a-f]{32}-us[0-9]{1,2}(?![\w-])/g },
  // Incoming webhook URLs carry their secret in the path, so anyone holding
  // one can post to the channel: Slack (`hooks.slack.com/services/T…/B…/…`,
  // plus workflow and trigger URLs) and Discord (`discord.com/api/webhooks/
  // <id>/<token>`, discordapp.com and the ptb/canary hosts too), as printed by
  // `.env` dumps, CI configs and `curl -X POST` commands. Only the last path
  // segment is replaced, so the host and the workspace/channel ids stay
  // readable. The host must start the URL's host part (after `//`, `@`, or a
  // non-URL character), so `example.com/hooks.slack.com/…` keeps its path, and
  // it matches in any letter case, as DNS does; the path stays case-sensitive.
  { name: 'slack_webhook',   regex: new RegExp(String.raw`(?<=${webhookHost(String.raw`hooks\.slack\.com`)}\/(?:services|workflows|triggers)\/T[A-Z0-9]+\/[A-Z0-9]+\/(?:[0-9]+\/)?)[A-Za-z0-9]{20,}(?!\w)`, 'g') },
  // Other webhook URLs where whoever holds the URL can post: Zapier, Feishu and
  // Lark bots, Google Chat, DingTalk and WeCom. Only the secret part goes.
  { name: 'chat_webhook', regex: new RegExp(String.raw`(?<=${webhookHost(String.raw`hooks\.zapier\.com`)}\/hooks\/catch\/[0-9]+\/|${webhookHost(String.raw`open\.(?:feishu\.cn|larksuite\.com)`)}\/open-apis\/bot\/(?:v2\/)?hook\/|${webhookHost(String.raw`chat\.googleapis\.com`)}\/v1\/spaces\/[\w-]+\/messages\?(?:key=[^&\\]{1,80}(?:&|\\{1,3}u0026))?token=|${webhookHost(String.raw`oapi\.dingtalk\.com`)}\/robot\/send\?access_token=|${webhookHost(String.raw`qyapi\.weixin\.qq\.com`)}\/cgi-bin\/webhook\/send\?key=)[A-Za-z0-9_-]{5,}(?:%3[Dd])*`, 'g') },
  { name: 'discord_webhook', regex: new RegExp(String.raw`(?<=${webhookHost(String.raw`(?:(?:ptb|canary)\.)?discord(?:app)?\.com`)}\/api\/(?:v\d+\/)?webhooks\/[0-9]{17,20}\/)[A-Za-z0-9_-]{60,}(?![\w-])`, 'g') },
  // claude-mem's own credentials: server API keys (`cmem_` + 43 base64url
  // chars, server-bootstrap.ts createRawApiKey) and cmem.ai Pro memory keys.
  { name: 'claude_mem_key',  regex: /\bcmem_[A-Za-z0-9_-]{32,}|\bcm_pro_[A-Za-z0-9_-]{8,}/g },
].map(matchAfterEscapedWhitespace);

// Generic, lower-confidence built-ins (issue #4745): credentials that carry no
// vendor prefix. Opt-in on top of redaction (CLAUDE_MEM_REDACT_GENERIC_ENABLED,
// default off), and run LAST so a vendor-shaped value is claimed by its
// specific pattern above and keeps that marker; GENERIC_VALUE bounds false
// positives. Each can still be turned off by name via
// CLAUDE_MEM_REDACT_DISABLED_BUILTINS.
export const GENERIC_REDACTION_PATTERNS: RedactionPattern[] = [
  // `pwd` only as a suffix (`DB_PWD`, `MYSQL_PWD`): the bare `PWD` and
  // `OLDPWD` environment variables hold a working directory, not a secret.
  { name: 'generic_password', regex: genericBuiltinRegex(keyedLookbehind(String.raw`\b(?:\w*_?(?:password|passwd)|\w+_pwd)`)) },
  { name: 'generic_token',    regex: GENERIC_TOKEN_REGEX },
  { name: 'generic_token',    regex: GENERIC_CAMEL_TOKEN_REGEX },
  { name: 'bearer_token',     regex: genericBuiltinRegex(`(?<=\\bAuthorization${OPTIONAL_QUOTE}${BOUNDED_SPACE}:${BOUNDED_SPACE}${OPTIONAL_QUOTE}Bearer${BOUNDED_SPACE})`) },
  // `Authorization: Basic …` carries base64(user:password), a password anyone
  // can decode, as in `curl -H "Authorization: Basic dXNlcjpodW50ZXIy"`.
  { name: 'basic_auth',       regex: genericBuiltinRegex(`(?<=\\bAuthorization${OPTIONAL_QUOTE}${BOUNDED_SPACE}:${BOUNDED_SPACE}${OPTIONAL_QUOTE}Basic${BOUNDED_SPACE})`) },
].map(matchAfterEscapedWhitespace);

const BUILTIN_COMPILED_PATTERNS: CompiledRedactionPattern[] = BUILTIN_REDACTION_PATTERNS.map((pattern) => ({
  ...pattern,
  prefilter: REDACTION_PREFILTERS[pattern.name],
}));

const GENERIC_COMPILED_PATTERNS: CompiledRedactionPattern[] = GENERIC_REDACTION_PATTERNS.map((pattern) => ({
  ...pattern,
  prefilter: REDACTION_PREFILTERS[pattern.name],
}));

// Commands that print a credential as a bare value with no key name, so no
// text pattern above can see it: the output of `gh auth token` is just the
// token. When a captured shell command matches, the whole tool response is
// replaced by CREDENTIAL_READER_MARKER (see redactCredentialReaderResponse).
// SEGMENT stays inside one command (`[^|;&\n]`) and is capped, so a long
// command line cannot make the scan expensive.
export const CREDENTIAL_READER_PATTERN_NAME = 'credential_reader_output';
export const CREDENTIAL_READER_MARKER = `<redacted type='${CREDENTIAL_READER_PATTERN_NAME}'/>`;
const SEGMENT = String.raw`[^|;&\n]{0,500}`;
const GAP = String.raw`[ \t]+`;
// Options before the subcommand, each with an optional value: `op --account work read`.
// At most 20, more than any of these programs has: without a limit, a line that
// repeats the program name rescans the rest each time (0.8 s for 120 KB).
const OPTIONS = String.raw`(?:${GAP}-[^\s|;&]+(?:${GAP}[^\s|;&-][^\s|;&]*)?){0,20}`;
/** `program` run by name or path, in any letter case (Windows ignores case), then `rest`. */
function reader(program: string, rest: string): RegExp {
  return new RegExp(String.raw`(?<![\w.-])${program}(?:\.exe)?${rest}`, 'i');
}
const CREDENTIAL_READER_COMMANDS: RegExp[] = [
  // `-w` prints only the password, `-g` prints it to stderr.
  reader('security', String.raw`${OPTIONS}${GAP}find-(?:generic|internet)-password\b(?=${SEGMENT}\s-[a-z]*[wg]\b)`),
  reader('gh', String.raw`${OPTIONS}${GAP}auth${GAP}token\b`),
  reader('aws', String.raw`\s${SEGMENT}\bsecretsmanager${GAP}get-secret-value\b`),
  reader('aws', String.raw`\s${SEGMENT}\bssm${GAP}get-parameters?(?:-by-path)?\b(?=${SEGMENT}--with-decryption\b)`),
  // The access key id is no secret and `aws_access_key` covers it.
  reader('aws', String.raw`\s${SEGMENT}\bconfigure${GAP}get\b${SEGMENT}aws_(?:secret_access_key|session_token)\b`),
  reader('aws', String.raw`\s${SEGMENT}\becr(?:-public)?${GAP}get-(?:login-password|authorization-token)\b`),
  reader('aws', String.raw`\s${SEGMENT}\bcodeartifact${GAP}get-authorization-token\b`),
  reader('gcloud', String.raw`\s${SEGMENT}\bsecrets${GAP}versions${GAP}access\b`),
  reader('az', String.raw`\s${SEGMENT}\bkeyvault${GAP}secret${GAP}show\b`),
  // Access keys of storage, Cosmos DB, Redis, Service Bus, … accounts, and the
  // admin password of a container registry.
  reader('az', String.raw`\s${SEGMENT}(?<![\w-])(?:keys${GAP}list|list-keys|show-connection-string|acr${GAP}credential${GAP}show)(?![\w-])`),
  reader('op', String.raw`${OPTIONS}${GAP}read\b`),
  // Without `--reveal` a password field prints as a placeholder.
  reader('op', String.raw`${OPTIONS}${GAP}item${GAP}get\b(?=${SEGMENT}\s--reveal\b)`),
  reader('bw', String.raw`${OPTIONS}${GAP}get${GAP}(?:item|notes|password|totp)\b`),
  reader('doppler', String.raw`${OPTIONS}${GAP}secrets${GAP}(?:get\b|download\b(?=${SEGMENT}--no-file\b))`),
  reader('secret-tool', String.raw`${GAP}lookup\b`),
  reader('vault', String.raw`${OPTIONS}${GAP}(?:read|kv${OPTIONS}${GAP}get)\b`),
  reader('(?:kubectl|oc)', String.raw`\s${SEGMENT}\bget\s${SEGMENT}(?<![\w-])secrets?(?![\w-])`),
  // `config view` prints REDACTED for keys and tokens unless `--raw` is given.
  reader('(?:kubectl|oc)', String.raw`${OPTIONS}${GAP}config${GAP}view\b(?=${SEGMENT}\s--raw\b)`),
  reader('sops', String.raw`(?:\s${SEGMENT})?\s(?:decrypt|--decrypt|-d)(?![\w-])`),
  reader('ansible-vault', String.raw`${GAP}view\b`),
  reader('(?:go|l)?pass', String.raw`${GAP}show\b`),
  // `git credential fill` and a helper's own `get`, such as `git credential-osxkeychain get`.
  reader('git', String.raw`${OPTIONS}${GAP}credential(?:${GAP}fill|-[\w-]+${GAP}get)\b`),
  reader('heroku', String.raw`${GAP}config(?::get)?(?![\w:.-])`),
  // Without a subcommand, `infisical secrets` and `railway variables` list every value.
  reader('infisical', String.raw`${OPTIONS}${GAP}(?:export\b|secrets(?:${GAP}get\b|(?=${OPTIONS}[ \t]*(?:$|[\n|;&>]))))`),
  reader('railway', String.raw`${OPTIONS}${GAP}var(?:s|iables?)?(?:${GAP}(?:list|ls)\b|(?=${OPTIONS}[ \t]*(?:$|[\n|;&>]))(?!${SEGMENT}\s--(?:set|delete)\b))`),
  reader('(?:netlify|ntl)', String.raw`${OPTIONS}${GAP}env:(?:get\b|list\b(?=${SEGMENT}\s--(?:plain|json)\b))`),
  reader('firebase', String.raw`${OPTIONS}${GAP}functions:secrets:access\b`),
  reader('chamber', String.raw`${OPTIONS}${GAP}(?:read|export|env)\b`),
  reader('dotenvx', String.raw`${OPTIONS}${GAP}get\b`),
  reader('pulumi', String.raw`\s(?=${SEGMENT}--show-secrets\b)`),
  reader('(?:keyring|rbw)', String.raw`${OPTIONS}${GAP}get\b`),
];

/** True when the shell command prints a credential that no text pattern can recognize. */
export function isCredentialReaderCommand(command: string): boolean {
  // A continued line (`\` in Bash, a backtick in PowerShell, `^` in cmd) is one command.
  const line = command.replace(/[\\`^]\r?\n/g, ' ');
  // Quotes can hold a command (`sh -c "gh auth token"`) or one value with
  // spaces (`op --account "My Team" read`), so both readings are checked.
  const quotedAsCommand = line.replace(/["']/g, '');
  const quotedAsValue = line.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => (a ?? b).replace(/[\s|;&]/g, '_'));
  return CREDENTIAL_READER_COMMANDS.some((pattern) => pattern.test(quotedAsCommand) || pattern.test(quotedAsValue));
}

/**
 * The marker standing in for the whole response of a credential-reader
 * command, or null when the command is not one, redaction is off, or the
 * `credential_reader_output` built-in is disabled by name.
 */
export function redactCredentialReaderResponse(command: string, config: RedactionConfig): string | null {
  if (!config.enabled || config.disabledBuiltinPatterns?.includes(CREDENTIAL_READER_PATTERN_NAME)) return null;
  return isCredentialReaderCommand(command) ? CREDENTIAL_READER_MARKER : null;
}

// Measured in UTF-16 code units (string.length). Bounds the text one regex pass
// sees: a longer field is scanned in overlapping windows of this size (see the
// "Limits" section of docs/public/usage/auto-redaction.mdx).
const MAX_INPUT_CHARS = 1024 * 1024;

// How far each window reaches back into the one before it. Far longer than any
// fixed-length built-in match (the longest is the 400-character Grafana Cloud
// token), so a secret cut by one window's end is whole in the next.
const OVERLAP_CHARS = 64 * 1024;

// Room for the key name or URL a lookbehind needs before a match. The
// built-ins' key names and spacing stay under about 100 characters.
const MATCH_CONTEXT_CHARS = 1024;

/** One match in an oversize field. A lower priority wins the marker name on overlap. */
interface MatchSpan {
  start: number;
  end: number;
  name: string;
  priority: number;
}

// redactSensitive runs once per captured field (the tag-stripping choke
// point) and once per string in a structured payload, so custom patterns are
// compiled once per regex source rather than on every call, and a pattern
// that does not compile (or has no name) warns once instead of on every field
// until settings.json is fixed. Same approach as CLAUDE_MEM_SKIP_BASH_PATTERNS
// (src/shared/shell-command-skip.ts). A cached `null` marks an invalid regex.
// Entries are added only per distinct pattern source written into settings.
const customPatternCache = new Map<string, RegExp | null>();
const warnedCustomPatterns = new Set<string>();

function warnCustomPatternOnce(key: string, warn: () => void): void {
  if (warnedCustomPatterns.has(key)) return;
  warnedCustomPatterns.add(key);
  warn();
}

function compileCustomPattern(name: string, source: string): RegExp | null {
  const cached = customPatternCache.get(source);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null = null;
  try {
    compiled = new RegExp(source, 'g');
  } catch (error) {
    warnCustomPatternOnce(`invalid\0${source}`, () =>
      logger.warn('REDACT', `custom pattern "${name}" is not a valid regex, so nothing is being redacted for it`, { name },
        error instanceof Error ? error : new Error(String(error))));
  }
  customPatternCache.set(source, compiled);
  return compiled;
}

/** The patterns this configuration runs, in order: custom, vendor built-ins, then generic. */
function activePatterns(config: RedactionConfig): CompiledRedactionPattern[] {
  const patterns: CompiledRedactionPattern[] = [];
  for (const cp of config.customPatterns ?? []) {
    if (!cp.name || cp.name.length === 0) {
      warnCustomPatternOnce(`nameless\0${cp.regex}`, () =>
        logger.warn('REDACT', 'custom pattern has no name, so nothing is being redacted for it', undefined, { pattern: cp }));
      continue;
    }
    const regex = compileCustomPattern(cp.name, cp.regex);
    if (regex) patterns.push({ name: cp.name, regex });
  }
  patterns.push(...BUILTIN_COMPILED_PATTERNS);
  if (config.genericEnabled) patterns.push(...GENERIC_COMPILED_PATTERNS);
  const disabled = new Set(config.disabledBuiltinPatterns ?? []);
  return disabled.size > 0 ? patterns.filter((pattern) => !disabled.has(pattern.name)) : patterns;
}

export function redactSensitive(input: string, config: RedactionConfig): RedactionResult {
  if (!config.enabled || input.length === 0) {
    return { redacted: input, counts: {}, oversize: false };
  }

  const patterns = activePatterns(config);
  const oversize = input.length > MAX_INPUT_CHARS;
  const counts: Record<string, number> = {};
  const marker = (name: string): string => {
    counts[name] = (counts[name] ?? 0) + 1;
    return `<redacted type='${name}'/>`;
  };

  // Every match is redacted: there is no match cap, so a field with many
  // secrets never lets the tail through.
  let redacted = input;
  const coloredSpans = collectColoredSpans(input, (text) => collectSpans(text, patterns));
  if (oversize) {
    redacted = replaceSpans(input, [...collectOversizeSpans(input, patterns), ...coloredSpans], marker);
  } else {
    if (coloredSpans.length > 0) {
      // Together with the plain matches, so one that only partly overlaps goes whole.
      redacted = replaceSpans(input, [...collectSpans(input, patterns), ...coloredSpans], marker);
    }
    for (const pattern of patterns) {
      if (pattern.prefilter && !pattern.prefilter(redacted)) continue;
      pattern.regex.lastIndex = 0;
      redacted = redacted.replace(pattern.regex, () => marker(pattern.name));
    }
  }

  if (config.logMatches && Object.keys(counts).length > 0) {
    logger.debug('REDACT', 'patterns matched', undefined, { counts });
  }

  return { redacted, counts, oversize };
}

// Terminal color and erase codes, raw or as JSON.stringify writes them (`\u001b[32m`,
// with more backslashes when JSON is nested).
export const COLOR_CODE = /(?:\x1b|(?<!\\)\\+u001[bB])\[[0-9;:]*[mK]/g;

/**
 * What `find` misses in colored text, at its place in `input`. A code ends in a
 * letter, so a key printed right after one has no word boundary: look with each
 * code read as `<`, which no key contains. `grep --color=always` also puts codes
 * inside a key or its name: look in the text without them too, as it reads on screen.
 */
export function collectColoredSpans<Span extends { start: number; end: number }>(
  input: string,
  find: (text: string) => Span[],
): Span[] {
  const separated = input.replace(COLOR_CODE, (code) => '<'.repeat(code.length));
  if (separated === input) return [];
  let visible = '';
  const positions: number[] = [];
  let cursor = 0;
  const keepUntil = (end: number): void => {
    visible += input.slice(cursor, end);
    for (; cursor < end; cursor++) positions.push(cursor);
  };
  for (const code of input.matchAll(COLOR_CODE)) {
    keepUntil(code.index);
    cursor += code[0].length;
  }
  keepUntil(input.length);
  return [
    ...find(separated),
    ...find(visible).map((span) => (
      { ...span, start: positions[span.start], end: positions[span.end - 1] + 1 })),
  ];
}

/** Every match in `input`, whatever its size. */
function collectSpans(input: string, patterns: readonly CompiledRedactionPattern[]): MatchSpan[] {
  if (input.length > MAX_INPUT_CHARS) return collectOversizeSpans(input, patterns);
  return patterns.flatMap((pattern, priority) => pattern.prefilter && !pattern.prefilter(input) ? []
    : Array.from(input.matchAll(pattern.regex), (match) => (
      { start: match.index, end: match.index + match[0].length, name: pattern.name, priority }))
      .filter((span) => span.end > span.start));
}

/**
 * Every match in a field over the cap, at its position in the whole field.
 * Nothing is written until all windows are scanned, so no window edge can cut a
 * secret in two.
 */
function collectOversizeSpans(input: string, patterns: readonly CompiledRedactionPattern[]): MatchSpan[] {
  const spans: MatchSpan[] = [];
  const pemPriority = patterns.findIndex((pattern) => pattern.name === 'private_key_pem');
  if (pemPriority !== -1) spans.push(...findPemSpans(input, pemPriority));

  const step = MAX_INPUT_CHARS - OVERLAP_CHARS;
  for (let offset = 0; ; offset += step) {
    const windowText = input.slice(offset, offset + MAX_INPUT_CHARS);
    const isLastWindow = offset + MAX_INPUT_CHARS >= input.length;
    patterns.forEach((pattern, priority) => {
      if (pattern.prefilter && !pattern.prefilter(windowText)) return;
      // matchAll copies the regex and steps past empty matches by itself.
      for (const match of windowText.matchAll(pattern.regex)) {
        if (match[0].length === 0) continue;
        const start = offset + match.index;
        let end = start + match[0].length;
        // A match cut by the window's end that is too long for the next window
        // to see whole (a giant cookie header). Fail closed: take the rest of
        // its line.
        if (!isLastWindow && match.index + match[0].length === windowText.length && match.index < step + MATCH_CONTEXT_CHARS) {
          const lineEnd = input.indexOf('\n', end);
          end = lineEnd === -1 ? input.length : lineEnd;
        }
        spans.push({ start, end, name: pattern.name, priority });
      }
    });
    if (isLastWindow) return spans;
  }
}

/**
 * Private-key blocks in an oversize field, which can be longer than a window.
 * A header with no END redacts to the end of the field.
 */
function findPemSpans(input: string, priority: number): MatchSpan[] {
  const spans: MatchSpan[] = [];
  const label = '(?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED (?:SIGSTORE |COSIGN )?)?PRIVATE KEY(?: BLOCK)?-----';
  const header = new RegExp(`-----BEGIN ${label}`, 'g');
  const footer = new RegExp(`-----END ${label}`, 'g');
  for (let begin = header.exec(input); begin; begin = header.exec(input)) {
    footer.lastIndex = header.lastIndex;
    const end = footer.exec(input) ? footer.lastIndex : input.length;
    spans.push({ start: begin.index, end, name: 'private_key_pem', priority });
    header.lastIndex = end;
  }
  return spans;
}

/** Write one marker per group of overlapping spans, keeping the text between them. */
function replaceSpans(input: string, spans: MatchSpan[], marker: (name: string) => string): string {
  spans.sort((a, b) => a.start - b.start);
  const merged: MatchSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }
    last.end = Math.max(last.end, span.end);
    if (span.priority < last.priority) {
      last.name = span.name;
      last.priority = span.priority;
    }
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const span of merged) {
    parts.push(input.slice(cursor, span.start), marker(span.name));
    cursor = span.end;
  }
  parts.push(input.slice(cursor));
  return parts.join('');
}

/**
 * Told to the observer only when a payload actually carries a marker, so
 * prompts cost nothing extra while redaction is off or found nothing.
 */
export const REDACTION_MARKER_HINT =
  `If you see a "<redacted type='...'/>" marker, that field was a recognized secret pattern and was removed before storage. Treat it as a placeholder; do not infer the literal value or copy the marker itself into generated memory content.`;

/** True when text carries a redaction marker, raw or XML-escaped. */
export function hasRedactionMarker(text: string): boolean {
  return text.includes("<redacted type='") || text.includes('&lt;redacted type=');
}

interface RedactionSettings {
  CLAUDE_MEM_REDACT_ENABLED: string;
  CLAUDE_MEM_REDACT_DISABLED_BUILTINS: string;
  CLAUDE_MEM_REDACT_CUSTOM_PATTERNS: string;
  CLAUDE_MEM_REDACT_LOG_MATCHES: string;
  CLAUDE_MEM_REDACT_GENERIC_ENABLED: string;
  [key: string]: string;
}

// settings.json is hand-edited JSON, so the patterns may be saved as a JSON
// array as well as the JSON text of one (an env override is always text).
function safeParseCustomPatterns(raw: unknown): { name: string; regex: string }[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return [];
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      logger.warn('REDACT', 'failed to parse CLAUDE_MEM_REDACT_CUSTOM_PATTERNS as JSON',
        undefined, error instanceof Error ? error : new Error(String(error)));
      return [];
    }
  }
  if (!Array.isArray(parsed)) {
    logger.warn('REDACT', 'CLAUDE_MEM_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring');
    return [];
  }
  return parsed.filter((p) => p && typeof p.name === 'string' && typeof p.regex === 'string');
}

export function loadRedactionConfig(settings: Partial<RedactionSettings>): RedactionConfig {
  // Defensive: every field is read with a `?? ''` fallback so a settings
  // file written before Task 6 registered the defaults (or hand-edited to
  // drop a key) cannot crash the worker. The shipped default (on) comes from
  // SettingsDefaultsManager, which fills a missing key before this runs.
  return {
    enabled: settings.CLAUDE_MEM_REDACT_ENABLED === 'true',
    disabledBuiltinPatterns: (settings.CLAUDE_MEM_REDACT_DISABLED_BUILTINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    customPatterns: safeParseCustomPatterns(settings.CLAUDE_MEM_REDACT_CUSTOM_PATTERNS ?? '[]'),
    logMatches: settings.CLAUDE_MEM_REDACT_LOG_MATCHES === 'true',
    genericEnabled: settings.CLAUDE_MEM_REDACT_GENERIC_ENABLED === 'true',
  };
}

// Cached config for the tag-stripping choke point, which runs on every
// captured field — avoids re-reading settings.json each time. A 5 s TTL lets
// settings.json edits propagate within one hook cycle without a restart.
let cachedConfig: RedactionConfig | null = null;
let cacheStamp = 0;
const CACHE_TTL_MS = 5000;
// The last configuration read from a settings.json that parsed, kept so a
// file that later becomes unreadable cannot quietly turn redaction off.
let lastLoadedConfig: RedactionConfig | null = null;
let warnedUnreadableSettings = false;

const BUILTINS_ONLY: RedactionConfig = { enabled: true, disabledBuiltinPatterns: [], customPatterns: [], logMatches: false };
// How a settings.json that no longer parses can still show it asked for redaction.
const REDACTION_REQUESTED_IN_RAW = /"CLAUDE_MEM_REDACT_ENABLED"\s*:\s*"true"/;

function readSettingsText(settingsPath: string): string | null {
  if (!existsSync(settingsPath)) return null;
  try {
    return readFileSync(settingsPath, 'utf-8');
  } catch {
    // [ANTI-PATTERN IGNORED]: an unreadable file is exactly the case the caller
    // handles (it falls back toward redacting); there is nothing else to report.
    return '';
  }
}

/** True when settings.json exists but is not a JSON object, so every reader fell back to defaults. */
function isUnreadableSettings(text: string | null): text is string {
  if (text === null) return false;
  try {
    const parsed: unknown = JSON.parse(stripUtf8Bom(text));
    return parsed === null || typeof parsed !== 'object' || Array.isArray(parsed);
  } catch {
    // [ANTI-PATTERN IGNORED]: a parse failure is the signal being tested for.
    return true;
  }
}

/**
 * A settings.json that does not parse makes every reader fall back to the
 * defaults, which redact with the built-in patterns only. When the user had
 * asked for redaction (the last configuration that loaded, or the broken
 * file's own text), keep that last configuration, custom patterns included.
 * An explicit CLAUDE_MEM_REDACT_ENABLED=false in the environment still wins.
 */
function configForUnreadableSettings(settingsPath: string, text: string, loaded: RedactionConfig): RedactionConfig {
  if (process.env.CLAUDE_MEM_REDACT_ENABLED === 'false') return loaded;
  const requested = lastLoadedConfig?.enabled === true || REDACTION_REQUESTED_IN_RAW.test(text);
  if (!requested) return loaded;
  if (!warnedUnreadableSettings) {
    warnedUnreadableSettings = true;
    logger.warn('REDACT', 'settings.json could not be read; secret redaction stays on until it is repaired', {
      settingsPath,
      using: lastLoadedConfig?.enabled ? 'the last configuration that loaded' : 'the built-in patterns',
    });
  }
  return lastLoadedConfig?.enabled ? lastLoadedConfig : BUILTINS_ONLY;
}

export function getRedactionConfig(settingsPath: string = USER_SETTINGS_PATH): RedactionConfig {
  const now = Date.now();
  if (cachedConfig && now - cacheStamp < CACHE_TTL_MS) {
    return cachedConfig;
  }
  // The same settings source as every other reader (data dir resolved by
  // paths.ts, env overrides applied by SettingsDefaultsManager).
  // TODO(server-beta config scope): source tenant-scoped settings once
  // multi-tenant deployments have them.
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const loaded = loadRedactionConfig(settings as unknown as Partial<RedactionSettings>);
  const text = readSettingsText(settingsPath);
  if (isUnreadableSettings(text)) {
    cachedConfig = configForUnreadableSettings(settingsPath, text, loaded);
  } else {
    cachedConfig = loaded;
    lastLoadedConfig = loaded;
  }
  cacheStamp = now;
  return cachedConfig;
}

/** A log line with every recognized secret replaced, while redaction is on. */
export function redactForLog(text: string): string {
  return redactSensitive(text, getRedactionConfig()).redacted;
}

/** The start of `text` for a log line. Redacted before the cut, so a secret that crosses it is still recognized. */
export function redactedLogPreview(text: string, maxCharacters: number): string {
  const safeText = redactForLog(text);
  return safeText.length > maxCharacters ? `${safeText.substring(0, maxCharacters)}...` : safeText;
}

// A structured payload holds the key and the value apart
// (`{client_secret: "…"}`), so the text patterns, which anchor on `key=`,
// never see them together; this pairs them again for the generic group.
// The password keys follow the generic_password text pattern: any key ending
// in `password`/`passwd` (`dbPassword`, `PGPASSWORD`) and `pwd` only as a
// suffix (`MYSQL_PWD`), so `{"MYSQL_PWD": "…"}` is caught like `MYSQL_PWD=…`.
const GENERIC_PASSWORD_KEY = /(?:password|passwd)$|\w_pwd$/i;
const GENERIC_TOKEN_KEY = /(?:^|_)(?:secret|token|api_?key)$|^xi?-api-key$/i;
// The same names in camelCase (`accessToken`, `clientSecret`, `openaiApiKey`).
const GENERIC_CAMEL_TOKEN_KEY = /[A-Za-z0-9](?:Secret|Token|A(?:pi|PI)Key)$/;
const WHOLE_GENERIC_VALUE = new RegExp(`^${GENERIC_VALUE_CLASS}{8,}$`);

function genericMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (!config.genericEnabled) return null;
  const name = GENERIC_PASSWORD_KEY.test(key) ? 'generic_password'
    : GENERIC_TOKEN_KEY.test(key) || GENERIC_CAMEL_TOKEN_KEY.test(key) ? 'generic_token'
    : null;
  if (!name) return null;
  if (config.disabledBuiltinPatterns?.includes(name)) return null;
  if (!WHOLE_GENERIC_VALUE.test(value) || !/[A-Za-z]/.test(value)) return null;
  return `<redacted type='${name}'/>`;
}

// The bearer_token text pattern anchors on `Authorization: Bearer …`, so a
// header object like `{"headers": {"Authorization": "Bearer …"}}` needs the
// key paired with the value again. As in text, only the token after `Bearer`
// is replaced: the same spacing is accepted around `Bearer`, and whatever
// follows the token (trailing whitespace included) is kept, unanchored.
const AUTHORIZATION_KEY = /^(?:proxy-)?authorization$/i;
const KEYED_BEARER_VALUE = new RegExp(`^(${BOUNDED_SPACE}Bearer${BOUNDED_SPACE})${GENERIC_VALUE}`, 'i');

function bearerMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (!config.genericEnabled || config.disabledBuiltinPatterns?.includes('bearer_token')) return null;
  if (!AUTHORIZATION_KEY.test(key)) return null;
  const match = KEYED_BEARER_VALUE.exec(value);
  return match ? `${match[1]}<redacted type='bearer_token'/>${value.slice(match[0].length)}` : null;
}

// The same pairing for the credentials of `{"Authorization": "Basic …"}`.
const KEYED_BASIC_VALUE = new RegExp(`^(${BOUNDED_SPACE}Basic${BOUNDED_SPACE})${GENERIC_VALUE}`, 'i');

function basicMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (!config.genericEnabled || config.disabledBuiltinPatterns?.includes('basic_auth')) return null;
  if (!AUTHORIZATION_KEY.test(key)) return null;
  const match = KEYED_BASIC_VALUE.exec(value);
  return match ? `${match[1]}<redacted type='basic_auth'/>${value.slice(match[0].length)}` : null;
}

// The aws_session_token built-in anchors on `SessionToken: …`, so a payload
// like `{"Credentials": {"SessionToken": "…"}}` needs the key paired with the
// value again. Same key names and value floor as the text pattern; it is a
// built-in, so it applies whether or not the generic group is on.
const AWS_SESSION_TOKEN_KEY = /^(?:aws_session_token|SessionToken)$/i;
const WHOLE_AWS_SESSION_TOKEN_VALUE = /^[A-Za-z0-9/+=]{100,}$/;

function awsSessionTokenMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('aws_session_token')) return null;
  if (!AWS_SESSION_TOKEN_KEY.test(key) || !WHOLE_AWS_SESSION_TOKEN_VALUE.test(value)) return null;
  return "<redacted type='aws_session_token'/>";
}

// The same pairing for the secret key of `{"Credentials": {"SecretAccessKey": "…"}}`.
const AWS_SECRET_KEY_KEY = /^(?:aws_secret_access_key|SecretAccessKey)$/i;
const WHOLE_AWS_SECRET_KEY_VALUE = /^[A-Za-z0-9/+=]{40}$/;

function awsSecretKeyMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('aws_secret_key')) return null;
  if (!AWS_SECRET_KEY_KEY.test(key) || !WHOLE_AWS_SECRET_KEY_VALUE.test(value)) return null;
  return "<redacted type='aws_secret_key'/>";
}

// The cookie_header text pattern anchors on `Cookie: …`, so a header object
// like `{"headers": {"Cookie": "sessionid=…"}}` (or Node's `"set-cookie":
// [...]` array) needs the key paired with the value again. It is a built-in,
// so it applies whether or not the generic group is on, and it replaces the
// whole value even when a vendor pattern matched part of it, so a later cookie
// in the same header never stays readable.
const COOKIE_KEY = /^(?:set-)?cookie$/i;

function cookieMarkerForKeyedValue(key: string, value: string, config: RedactionConfig): string | null {
  if (config.disabledBuiltinPatterns?.includes('cookie_header')) return null;
  if (!COOKIE_KEY.test(key) || value.trim().length < 4) return null;
  return "<redacted type='cookie_header'/>";
}

/**
 * The value with every string in it (object values and array items, at any
 * depth) redacted, while redaction is on; the caller's value is not mutated.
 * For raw structured payloads that are stored as-is, such as server runtime
 * agent events.
 */
export function redactJsonStrings<T>(value: T, config: RedactionConfig = getRedactionConfig()): T {
  if (!config.enabled) return value;
  const walk = (node: unknown, key?: string): unknown => {
    if (typeof node === 'string') {
      const cookieMarker = key === undefined ? null : cookieMarkerForKeyedValue(key, node, config);
      if (cookieMarker) return cookieMarker;
      const result = redactSensitive(node, config);
      if (key === undefined || Object.keys(result.counts).length > 0) return result.redacted;
      return awsSessionTokenMarkerForKeyedValue(key, node, config)
        ?? awsSecretKeyMarkerForKeyedValue(key, node, config)
        ?? bearerMarkerForKeyedValue(key, node, config)
        ?? basicMarkerForKeyedValue(key, node, config)
        ?? genericMarkerForKeyedValue(key, node, config)
        ?? result.redacted;
    }
    // Array items carry no key of their own; only a cookie header's entries
    // (Node's `set-cookie` array) keep the parent key for the pairing above.
    if (Array.isArray(node)) return node.map((child) => walk(child, key !== undefined && COOKIE_KEY.test(key) ? key : undefined));
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([childKey, child]) => [childKey, walk(child, childKey)]));
    }
    return node;
  };
  return walk(value) as T;
}

// Test helper — resets the cache so unit tests can re-stub settings.
export function _resetRedactionConfigCache(): void {
  customPatternCache.clear();
  warnedCustomPatterns.clear();
  cachedConfig = null;
  cacheStamp = 0;
  lastLoadedConfig = null;
  warnedUnreadableSettings = false;
}

// ---------------------------------------------------------------------------
// Secret detectors with kinds (wire gateway, plan Phase 6 task 2)
//
// magpie's secret rules (internal/redact/redact.go:104-143, MIT, Copyright (c)
// 2026 yetone): API_KEY families, TOKEN (JWT), PRIVATE_KEY, the PASSWORD of
// scheme://user:password@, and SECRET name=value. Each finding keeps its kind,
// so a scrubbed copy reads `[REDACTED:KIND]` and the wire gateway's outbound
// redaction can make a `{{KIND_…}}` placeholder from the same finding.
//
// These are deliberately a list of their own, not entries in
// BUILTIN_REDACTION_PATTERNS: the wire gateway scrubs what it keeps always,
// while the hook path's opt-in redaction (CLAUDE_MEM_REDACT_ENABLED, its
// markers and its generic patterns) stays exactly as it is.
//
// Go's RE2 never backtracks; JavaScript's engine does. The patterns that
// would rescan the rest of the text from many starts (PASSWORD's scheme,
// SECRET's field name and value, PRIVATE_KEY's lazy body) are found from
// their fixed text ("://", the secret names, the BEGIN/END lines) instead,
// so every detector stays linear in the text.

/** One secret found in a text: `text.slice(start, end)` is the value, `kind` what it is. */
export interface SecretSpan {
  start: number;
  end: number;
  kind: string;
}

const ALPHANUMERIC_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const TOKEN_CHARACTERS = `${ALPHANUMERIC_CHARACTERS}_-`;
const IDENTIFIER_CHARACTERS = `${ALPHANUMERIC_CHARACTERS}_.-`;
/** A secret's value characters (magpie `secretCh`). */
const SECRET_VALUE_CLASS = String.raw`[A-Za-z0-9_\-./+=~!@#%^&*]`;
/** A field's or a value's quote, if it has one: " or ', or \" in JSON written inside a string (magpie `quote`). */
const FIELD_QUOTE = String.raw`(?:\\?["'])?`;
/** A secret field name is at most this long on each side of its secret word; past it nothing is found (RE2's unbounded run, bounded so JS stays linear). */
const SECRET_FIELD_NAME_MAX_SIDE_CHARACTERS = 256;

/** magpie `notAVariable`: what stands in for a value (${PASS}, <password>, ****) is no value. */
function isNotAVariable(value: string): boolean {
  if ('$%{<[*'.includes(value[0] ?? '')) return false;
  return value.replace(/^[*xX.]+|[*xX.]+$/g, '') !== '';
}

/** magpie `secretValue`: letters and digits both, and not a call, a reference or a placeholder of its own. */
function isSecretLookingValue(value: string): boolean {
  if (!isNotAVariable(value) || value.startsWith('process.env') || value.startsWith('os.')) return false;
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

interface PatternSecretDetector {
  kind: string;
  /** Global, with no capturing group: the whole match is the value. */
  pattern: RegExp;
  /** One of these is in any text the pattern can match. */
  markers: string[];
  /** Characters that may not touch the value on either side (a key inside a longer word is no key). */
  boundCharacters?: string;
  isValue?: (value: string) => boolean;
}

const PATTERN_SECRET_DETECTORS: PatternSecretDetector[] = [
  { kind: 'API_KEY', pattern: /sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, markers: ['sk-'], boundCharacters: TOKEN_CHARACTERS },
  // a gateway's or a relay's own: oc_sk_…, or_sk_…
  { kind: 'API_KEY', pattern: /[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}/g, markers: ['_sk_'], boundCharacters: TOKEN_CHARACTERS, isValue: isSecretLookingValue },
  { kind: 'API_KEY', pattern: /(?:ghs_[A-Za-z0-9._-]{35,}[A-Za-z0-9_-]|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})/g, markers: ['gh', 'github_pat_', 'glpat-'], boundCharacters: TOKEN_CHARACTERS },
  { kind: 'API_KEY', pattern: /(?:AIza[0-9A-Za-z_-]{35}|AQ\.Ab[0-9A-Za-z_-]{40,})/g, markers: ['AIza', 'AQ.Ab'], boundCharacters: TOKEN_CHARACTERS },
  { kind: 'API_KEY', pattern: /xox[abposr]-[0-9A-Za-z-]{10,}/g, markers: ['xox'], boundCharacters: TOKEN_CHARACTERS },
  { kind: 'API_KEY', pattern: /(?:sk|rk)_live_[0-9A-Za-z]{20,}/g, markers: ['_live_'], boundCharacters: TOKEN_CHARACTERS },
  { kind: 'API_KEY', pattern: /(?:AKIA|ASIA)[0-9A-Z]{16}/g, markers: ['AKIA', 'ASIA'], boundCharacters: ALPHANUMERIC_CHARACTERS },
  {
    kind: 'API_KEY',
    pattern: /(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9_]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})/g,
    markers: ['hf_', 'gsk_', 'xai-', 'npm_', 'pypi-', 'dop_v1_', 'SG.'],
    boundCharacters: TOKEN_CHARACTERS,
  },
  // claude-mem's own credentials (BUILTIN_REDACTION_PATTERNS claude_mem_key).
  { kind: 'API_KEY', pattern: /cmem_[A-Za-z0-9_-]{32,}|cm_pro_[A-Za-z0-9_-]{8,}/g, markers: ['cmem_', 'cm_pro_'], boundCharacters: TOKEN_CHARACTERS },
  { kind: 'TOKEN', pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, markers: ['eyJ'], boundCharacters: TOKEN_CHARACTERS },
];

/**
 * Keys of other services (Notion, Linear, Docker, Vault, …) in the hook's own
 * formats, so one list of them serves both. Left out is what the rules here find
 * in their own way, and cookies.
 */
const PATTERNS_WITH_OWN_RULE = new Set([
  'private_key_pem', 'jwt', 'url_credentials', 'cookie_header', 'curl_cookie', 'aws_access_key', 'openai_key', 'anthropic_key',
  'github_pat', 'google_api_key', 'huggingface_token', 'groq_key', 'xai_key', 'npm_token', 'pypi_token', 'sendgrid_key', 'claude_mem_key',
]);
const SERVICE_TOKEN_PATTERNS = BUILTIN_COMPILED_PATTERNS.filter(({ name }) => !PATTERNS_WITH_OWN_RULE.has(name));

function serviceTokenSpans(text: string, found: SecretSpan[]): void {
  for (const { regex, prefilter } of SERVICE_TOKEN_PATTERNS) {
    if (prefilter && !prefilter(text)) continue;
    for (const match of text.matchAll(regex)) found.push({ start: match.index, end: match.index + match[0].length, kind: 'API_KEY' });
  }
}

/** What a field holding a secret has in its name: DB_PASSWORD, apiKey, x-api-key, client_secret (magpie `secretNames`). */
const SECRET_NAME_WORDS = String.raw`password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential`;
const SECRET_NAME_WORD_PATTERN = new RegExp(SECRET_NAME_WORDS, 'gi');
/** After a secret field's name: `= value`, `: "value"`, `\": \"value` (magpie's SECRET rule from its `[:=]` on). */
const SECRET_ASSIGNMENT_AFTER_NAME = new RegExp(`${FIELD_QUOTE}[ \\t]*[:=][ \\t]*${FIELD_QUOTE}(${SECRET_VALUE_CLASS}{8,})`, 'y');
/**
 * A field called key and nothing more ("key": "oc_sk_…"). Only a long value of
 * letters and digits both, since code calls anything a key.
 */
const BARE_KEY_FIELD_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_.-])${FIELD_QUOTE}key${FIELD_QUOTE}[ \\t]*[:=][ \\t]*${FIELD_QUOTE}(${SECRET_VALUE_CLASS}{16,})`, 'gi');
/** The authority after "://": stops at whitespace, path/query/fragment, quotes or angle brackets. */
const URL_AUTHORITY_AFTER_SCHEME = /[^\s/?#"'<>]+/y;
/** Non-host delimiters or backslash after the first "@" end a password's "@"-extension before adjacent text/escapes. */
const URL_POST_AT_STOP_CHARACTERS = '\\,;|`()[]{}';
const URL_SCHEME_CHARACTERS = `${ALPHANUMERIC_CHARACTERS}+.-`;

/**
 * In JSON-escaped text, a newline/CR/tab before a key arrives as the two
 * characters `\n`, `\r` or `\t`. Its trailing letter is whitespace, not an
 * adjacent identifier character (same rule as matchAfterEscapedWhitespace).
 */
function isEscapedWhitespaceBefore(text: string, start: number): boolean {
  if (start < 2 || text[start - 2] !== '\\') return false;
  const escaped = text[start - 1];
  return escaped === 'n' || escaped === 'r' || escaped === 't';
}

function touchesBoundCharacter(text: string, start: number, end: number, boundCharacters: string | undefined): boolean {
  if (!boundCharacters) return false;
  const leftTouches = start > 0 && boundCharacters.includes(text[start - 1]) && !isEscapedWhitespaceBefore(text, start);
  const rightTouches = end < text.length && boundCharacters.includes(text[end]);
  return leftTouches || rightTouches;
}

function patternSecretSpans(text: string, detector: PatternSecretDetector, found: SecretSpan[]): void {
  if (!detector.markers.some(marker => text.includes(marker))) return;
  detector.pattern.lastIndex = 0;
  for (const match of text.matchAll(detector.pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (end <= start || touchesBoundCharacter(text, start, end, detector.boundCharacters)) continue;
    const value = text.slice(start, end);
    if (detector.isValue && !detector.isValue(value)) continue;
    found.push({ start, end, kind: detector.kind });
  }
}

/** A PEM private key's first and last lines (magpie's PRIVATE_KEY rule, split so its lazy body cannot rescan). */
const PRIVATE_KEY_BEGIN_LINE = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;
const CUT_PRIVATE_KEY = BUILTIN_REDACTION_PATTERNS.find(({ name }) => name === 'private_key_pem')!.regex;
/** What may be a line of key material: as short as the shortest line CUT_PRIVATE_KEY takes. */
const KEY_MATERIAL = /[A-Za-z0-9+/]{16,}/;
const PRIVATE_KEY_END_LINE = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g;

/**
 * PRIVATE_KEY: a BEGIN line through the first END line after it, with at
 * least one character between (the RE2 rule's `[\s\S]+?`) and no intervening
 * BEGIN line. When a BEGIN has no matching END before the next BEGIN (or end
 * of text), only cut-key base64 lines belonging to that BEGIN are scrubbed so
 * intervening prose or code before a later key stays intact. Key lines the
 * cut-key pattern does not know (indented, numbered) may be left over there:
 * then everything through the next END goes, since a leaked key is worse than
 * lost prose. Both BEGIN and END cursors only advance forward, keeping the scan
 * linear on hostile input.
 */
function privateKeySpans(text: string, found: SecretSpan[]): void {
  if (!text.includes('PRIVATE KEY')) return;
  PRIVATE_KEY_BEGIN_LINE.lastIndex = 0;
  let begin = PRIVATE_KEY_BEGIN_LINE.exec(text);
  let cachedEnd: RegExpExecArray | null = null;
  let noMoreEnds = false;

  while (begin) {
    const afterBegin = begin.index + begin[0].length;
    PRIVATE_KEY_BEGIN_LINE.lastIndex = afterBegin;
    const nextBegin = PRIVATE_KEY_BEGIN_LINE.exec(text);

    if (!noMoreEnds && (!cachedEnd || cachedEnd.index < afterBegin + 1)) {
      PRIVATE_KEY_END_LINE.lastIndex = afterBegin + 1;
      cachedEnd = PRIVATE_KEY_END_LINE.exec(text);
      if (!cachedEnd) noMoreEnds = true;
    }

    if (cachedEnd && (!nextBegin || cachedEnd.index < nextBegin.index)) {
      const spanEnd = cachedEnd.index + cachedEnd[0].length;
      found.push({ start: begin.index, end: spanEnd, kind: 'PRIVATE_KEY' });
      if (nextBegin && nextBegin.index >= spanEnd) {
        begin = nextBegin;
      } else {
        PRIVATE_KEY_BEGIN_LINE.lastIndex = spanEnd;
        begin = PRIVATE_KEY_BEGIN_LINE.exec(text);
      }
      continue;
    }

    const sliceEnd = nextBegin ? nextBegin.index : text.length;
    const slice = text.slice(begin.index, sliceEnd);
    const cuts = [...slice.matchAll(CUT_PRIVATE_KEY)].filter(cut => !cut[0].includes('-----END ')); // nothing between the lines
    if (cachedEnd && KEY_MATERIAL.test(slice.replace(CUT_PRIVATE_KEY, ''))) {
      const spanEnd = cachedEnd.index + cachedEnd[0].length;
      found.push({ start: begin.index, end: spanEnd, kind: 'PRIVATE_KEY' });
      PRIVATE_KEY_BEGIN_LINE.lastIndex = spanEnd;
      begin = PRIVATE_KEY_BEGIN_LINE.exec(text);
      continue;
    }
    for (const cut of cuts) {
      const start = begin.index + cut.index;
      found.push({ start, end: start + cut[0].length, kind: 'PRIVATE_KEY' });
    }
    begin = nextBegin;
  }
}

/** PASSWORD: scheme://[user]:password@, found from each "://" (a scheme is a letter, then letters, digits, + . -). */
function urlPasswordSpans(text: string, found: SecretSpan[]): void {
  let searchFrom = 0;
  for (;;) {
    const separator = text.indexOf('://', searchFrom);
    if (separator < 0) return;
    const authorityStart = separator + 3;
    searchFrom = authorityStart;
    // The scheme run before "://" needs a letter somewhere in it; stop at the first one.
    let schemeStart = separator;
    let schemeHasLetter = false;
    while (!schemeHasLetter && schemeStart > 0 && URL_SCHEME_CHARACTERS.includes(text[schemeStart - 1])) {
      schemeStart--;
      schemeHasLetter = /[A-Za-z]/.test(text[schemeStart]);
    }
    if (!schemeHasLetter) continue;
    URL_AUTHORITY_AFTER_SCHEME.lastIndex = authorityStart;
    const match = URL_AUTHORITY_AFTER_SCHEME.exec(text);
    if (!match) continue;
    const authority = match[0];
    const authorityEnd = authorityStart + authority.length;
    // Step back one character so another "://" starting at a trailing ":" is not skipped.
    searchFrom = authorityEnd - 1;
    const firstAt = authority.indexOf('@');
    if (firstAt < 0) continue;
    const colon = authority.indexOf(':');
    if (colon < 0 || colon >= firstAt) continue;
    let limit = firstAt + 1;
    while (limit < authority.length && !URL_POST_AT_STOP_CHARACTERS.includes(authority[limit])) limit++;
    const lastAt = authority.lastIndexOf('@', limit - 1);
    const passwordStart = authorityStart + colon + 1;
    const passwordEnd = authorityStart + lastAt;
    if (passwordEnd - passwordStart < 3) continue;
    if (isNotAVariable(authority.slice(colon + 1, lastAt))) {
      found.push({ start: passwordStart, end: passwordEnd, kind: 'PASSWORD' });
    }
  }
}

/** SECRET: a value assigned to a field whose name has a secret word in it (DB_PASSWORD=…, "apiKey": "…"). */
function secretAssignmentSpans(text: string, found: SecretSpan[]): void {
  SECRET_NAME_WORD_PATTERN.lastIndex = 0;
  // The end of the run of name characters the last secret word was in: every
  // secret word in one run (password_token, tokentoken…) ends its name there,
  // so the run is walked once, and looked at once.
  let identifierRunEnd = -1;
  let lastNameEnd = -1;
  for (;;) {
    const nameMatch = SECRET_NAME_WORD_PATTERN.exec(text);
    if (!nameMatch) return;
    const wordEnd = nameMatch.index + nameMatch[0].length;
    if (wordEnd > identifierRunEnd) {
      identifierRunEnd = wordEnd;
      while (identifierRunEnd < text.length && IDENTIFIER_CHARACTERS.includes(text[identifierRunEnd])) identifierRunEnd++;
    }
    const nameEnd = identifierRunEnd;
    if (nameEnd === lastNameEnd || nameEnd - wordEnd > SECRET_FIELD_NAME_MAX_SIDE_CHARACTERS) continue;
    lastNameEnd = nameEnd;
    SECRET_ASSIGNMENT_AFTER_NAME.lastIndex = nameEnd;
    const match = SECRET_ASSIGNMENT_AFTER_NAME.exec(text);
    if (!match) continue;
    const valueEnd = match.index + match[0].length;
    // RE2's matches never overlap: the next name is looked for after this value.
    SECRET_NAME_WORD_PATTERN.lastIndex = valueEnd;
    if (isSecretLookingValue(match[1])) found.push({ start: valueEnd - match[1].length, end: valueEnd, kind: 'SECRET' });
  }
}

function bareKeyFieldSpans(text: string, found: SecretSpan[]): void {
  if (!text.includes('key') && !text.includes('KEY') && !text.includes('Key')) return;
  BARE_KEY_FIELD_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(BARE_KEY_FIELD_PATTERN)) {
    if (!isSecretLookingValue(match[1])) continue;
    const valueEnd = (match.index ?? 0) + match[0].length;
    found.push({ start: valueEnd - match[1].length, end: valueEnd, kind: 'SECRET' });
  }
}

/**
 * Every secret the detectors find in `text`, in detector order, then those
 * color codes hid from them (overlaps are resolved by replaceSecretSpans).
 */
export function findSecretSpans(text: string): SecretSpan[] {
  return [...detectedSecretSpans(text), ...collectColoredSpans(text, detectedSecretSpans)];
}

function detectedSecretSpans(text: string): SecretSpan[] {
  const found: SecretSpan[] = [];
  if (text.length < 3) return found;
  privateKeySpans(text, found);
  for (const detector of PATTERN_SECRET_DETECTORS) patternSecretSpans(text, detector, found);
  serviceTokenSpans(text, found);
  urlPasswordSpans(text, found);
  secretAssignmentSpans(text, found);
  bareKeyFieldSpans(text, found);
  return found;
}

/** A placeholder as the wire gateway's outbound redaction writes it: {{KIND_<8 of base32>}} (magpie `placeholderRe`). */
const OUTBOUND_PLACEHOLDER = String.raw`\{\{[A-Z][A-Z0-9_]*_[a-z2-7]{8}\}\}`;
const OUTBOUND_PLACEHOLDER_PATTERN = new RegExp(OUTBOUND_PLACEHOLDER, 'g');
/** One placeholder and nothing else (a value that is one is not masked again). */
export const WHOLE_OUTBOUND_PLACEHOLDER_PATTERN = new RegExp(`^${OUTBOUND_PLACEHOLDER}$`);

/**
 * Swap each of `spans` in `text` for what `replacementFor` makes of its
 * value: the first to start, and of those the longest, wins where they
 * overlap; of two the same, the one found first; nothing inside a placeholder
 * already there (magpie `apply`). In colored text overlapping spans go as one:
 * a code inside a key can end one finding where another goes on. Returns the
 * text and how many were swapped.
 */
export function replaceSecretSpans(
  text: string,
  spans: SecretSpan[],
  replacementFor: (kind: string, value: string) => string,
): { text: string; replacedCount: number } {
  if (spans.length === 0) return { text, replacedCount: 0 };
  let candidates = spans;
  if (text.includes('{{')) {
    OUTBOUND_PLACEHOLDER_PATTERN.lastIndex = 0;
    for (const placeholder of text.matchAll(OUTBOUND_PLACEHOLDER_PATTERN)) {
      const placeholderStart = placeholder.index ?? 0;
      const placeholderEnd = placeholderStart + placeholder[0].length;
      candidates = candidates.filter(span => !(span.start < placeholderEnd && span.end > placeholderStart));
    }
    if (candidates.length === 0) return { text, replacedCount: 0 };
  }
  // Array.prototype.sort is stable, so equal spans keep the order they were found in.
  const ordered = [...candidates].sort((a, b) => (a.start !== b.start ? a.start - b.start : b.end - a.end));
  const isColored = text.search(COLOR_CODE) !== -1;
  const chosen: SecretSpan[] = [];
  for (const span of ordered) {
    const previous = chosen[chosen.length - 1];
    if (!previous || span.start >= previous.end) chosen.push({ ...span });
    else if (isColored) previous.end = Math.max(previous.end, span.end);
  }
  let replaced = '';
  let last = 0;
  for (const span of chosen) {
    replaced += text.slice(last, span.start) + replacementFor(span.kind, text.slice(span.start, span.end));
    last = span.end;
  }
  return { text: replaced + text.slice(last), replacedCount: chosen.length };
}

/** What a field or header named for a secret holds once scrubbed (magpie `Scrubbed`). */
export const SECRET_NAMED_FIELD_MARKER = '[REDACTED]';

/** Every secret the detectors find, replaced by `[REDACTED:KIND]` for good: nothing is held to put it back (magpie `Scrub`). */
export function scrubSecretsToKindMarkers(text: string): string {
  return replaceSecretSpans(text, findSecretSpans(text), kind => `[REDACTED:${kind}]`).text;
}

const SECRET_FIELD_NAME_PATTERN = new RegExp(`${SECRET_NAME_WORDS}|authori[sz]ation|cookie|^key$`);

/**
 * A field or header called `name` holds a secret: a token, key, password or
 * cookie, but not a count of tokens (max_tokens, input_tokens) (magpie `SecretName`).
 */
export function isSecretFieldName(name: string): boolean {
  const lowerName = name.toLowerCase();
  return SECRET_FIELD_NAME_PATTERN.test(lowerName) && !lowerName.endsWith('tokens') && !lowerName.endsWith('token_count');
}
