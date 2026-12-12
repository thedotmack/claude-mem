/**
 * Evaluates the Bash result preview (CLAUDE_MEM_TOOL_RESULT_PREVIEW_ENABLED)
 * on synthetic logs, as asked for in #7142. Deterministic; no model, network
 * or database. Run: bun scripts/evaluate-tool-result-preview.ts
 *
 * Every log exits 0, opens with "Import completed." and hides one failure.
 * A view misses it when the failure's text is not in the view. Tokens are
 * characters / 4, an estimate.
 *
 * Views compared
 *   full       the whole log in context
 *   host       what Claude Code 2.1.346 shows for a saved result: path + first 2,000 characters
 *   head+tail  the path and the two ends, at the preview's size
 *   preview    src/cli/tool-result-preview.ts
 *
 * Follow-up reads are charged only when the view misses the failure:
 *   paging     Read from the top, 2,000 lines or 25,000 tokens a page (the Read
 *              tool's own limits), until the page that holds it
 *   search     one grep for common failure words first (30,000 characters come
 *              back, as for any Bash result), then paging if that misses too
 */
import {
  buildToolResultPreview,
  TOOL_RESULT_PREVIEW_CHARACTER_LIMIT,
  TOOL_RESULT_PREVIEW_LINE_CHARACTER_LIMIT,
} from '../src/cli/tool-result-preview.js';

const FULL_OUTPUT_PATH = '/home/someone/.claude/projects/-home-someone-shop/0b9f2c1e-5a7d-4f7e-9a53-6f1f0f7d2b11/tool-results/bk3x9qz1a.txt';
const READ_PAGE_LINES = 2_000;
const READ_PAGE_CHARACTERS = 25_000 * 4;
const BASH_RESULT_CHARACTERS = 30_000;
const SEARCH_PATTERN = /error|fail|exception|warn/i;

const areas = ['cart', 'checkout', 'catalog', 'search', 'invoice', 'shipping', 'refund', 'login', 'profile', 'stock', 'coupon', 'report', 'export'];
const parts = ['errors', 'failure', 'timeout', 'retry', 'warnings', 'exception', 'denied', 'fallback', 'abort', 'mismatch', 'panic'];
const verbs = ['handles', 'reports', 'logs', 'wraps', 'ignores', 'counts', 'renders', 'clears', 'sorts', 'stores', 'formats', 'merges', 'splits', 'sends', 'groups', 'hides', 'closes'];
// 13 x 11 x 17 wordings, so these lines do not repeat one message.
const wording = (i: number) => ({ area: areas[i % 13], part: parts[i % 11], verb: verbs[i % 17] });
const noises: Record<string, { command: string; line: (i: number) => string }> = {
  'plain progress': { command: 'npm run import', line: i => `progress ${i}: imported batch ${i} successfully` },
  'passing tests': { command: 'npm test', line: i => `  ✓ ${wording(i).area} > ${wording(i).verb} the ${wording(i).part} case ${i} (${i % 9} ms)` },
  'error in file names': { command: 'make all', line: i => `[${i}] compiled src/${wording(i).area}/${wording(i).part}/${wording(i).verb}_error.ts` },
  'many warnings': { command: 'npm run build', line: i => i % 4 === 0 ? `warning: module-${i} uses a deprecated field` : `bundled module-${i}` },
  'failures that recovered': { command: './sync.sh', line: i => i % 10 === 0 ? `ERROR ${wording(i).area} shard ${i} timed out while it ${wording(i).verb} a batch, retrying` : `synced record ${i}` },
  'long JSON lines': { command: 'node export.js', line: i => JSON.stringify({ record: i, name: `item ${i}`, note: 'lorem ipsum dolor sit amet '.repeat(40) }) },
};
const failures: Record<string, { text: string; named: boolean }> = {
  mismatch: { text: 'reconciliation mismatch: expected total 48210 but found 48190', named: true },
  assertion: { text: 'AssertionError: page 88 has 11 rows, not 12', named: true },
  compiler: { text: "src/cart.ts(212,9): error TS2322: Type 'string' is not assignable to type 'number'.", named: true },
  'long message': { text: "src/order.ts(88,5): error TS2345: Argument of type '{ id: string; lines: { sku: string; count: number; }[]; note: string | undefined; }' is not assignable to parameter of type 'Order'. Property 'customer' is missing but required in type 'Order'.", named: true },
  permission: { text: 'open /srv/export/prices.csv: permission denied', named: true },
  // Worded without any word the rules look for.
  'kept old price': { text: 'row 4812 kept its old price', named: false },
  'changed total': { text: 'grand total is 48190, was 48210 before the import', named: false },
  'skipped invoices': { text: 'left out 14 invoices that have no customer id', named: false },
};
const positions = [0.1, 0.5, 0.9];
const lineCounts = [1_000, 5_000, 10_000];

interface Log { noise: string; failure: string | null; named: boolean; command: string; text: string; failureText: string; failureLine: number }
function makeLog(noise: string, failure: string | null, position: number, lineCount: number): Log {
  const { command, line } = noises[noise];
  const lines = ['Import completed.', ...Array.from({ length: lineCount }, (_, i) => line(i + 1)), 'Done in 48.2s'];
  const failureLine = Math.round(position * lineCount);
  const failureText = failure ? failures[failure].text : '';
  if (failure) lines[failureLine] = noise === 'long JSON lines'
    ? `${lines[failureLine].slice(0, 700)} ${failureText} ${lines[failureLine].slice(700)}`
    : failureText;
  return { noise, failure, named: failure ? failures[failure].named : false, command, text: lines.join('\n') + '\n', failureText, failureLine };
}
const logs: Log[] = [];
for (const noise of Object.keys(noises)) for (const lineCount of lineCounts) {
  for (const failure of Object.keys(failures)) for (const position of positions) logs.push(makeLog(noise, failure, position, lineCount));
}
// Claude Code saves a result, and the preview runs, only above this size.
const saved = logs.filter(log => log.text.length > BASH_RESULT_CHARACTERS);
const cleanLogs = Object.keys(noises).flatMap(noise => lineCounts.map(lineCount => makeLog(noise, null, 0, lineCount)))
  .filter(log => log.text.length > BASH_RESULT_CHARACTERS);

const pathLine = `Full output saved to: ${FULL_OUTPUT_PATH}\n`;
type View = (log: Log) => string;
const hostView: View = log => `<persisted-output>\nOutput too large. ${pathLine}\nPreview (first 2KB):\n${log.text.slice(0, 2_000)}\n...\n</persisted-output>`;
const headTailView = (characterLimit: number): View => log => {
  const half = Math.floor((characterLimit - pathLine.length) / 2);
  return `${pathLine}${log.text.slice(0, half)}\n[...]\n${log.text.slice(-half)}`;
};
const previewView = (characterLimit: number, lineCharacterLimit: number): View => log =>
  buildToolResultPreview({ fullOutput: log.text, fullOutputPath: FULL_OUTPUT_PATH, characterLimit, lineCharacterLimit });

const pagingCost = new Map<Log, number>();
const searchCost = new Map<Log, number>();
function once(costs: Map<Log, number>, log: Log, compute: (log: Log) => number): number {
  if (!costs.has(log)) costs.set(log, compute(log));
  return costs.get(log)!;
}
function pagingCharacters(log: Log): number {
  let total = 0, pageLines = 0, pageCharacters = 0;
  for (const [index, line] of log.text.split('\n').entries()) {
    if (pageLines === READ_PAGE_LINES || pageCharacters + line.length > READ_PAGE_CHARACTERS) {
      if (index > log.failureLine) return total;
      pageLines = 0; pageCharacters = 0;
    }
    pageLines++; pageCharacters += line.length + 1; total += line.length + 1;
  }
  return total;
}
function searchCharacters(log: Log): number {
  const found = log.text.split('\n').filter(line => SEARCH_PATTERN.test(line)).join('\n');
  // Above the Bash limit this result is itself saved to a file and cut to 2 KB.
  const returned = found.length > BASH_RESULT_CHARACTERS ? found.slice(0, 2_000) : found;
  return returned.length + (returned.includes(log.failureText) ? 0 : pagingCharacters(log));
}

const tokens = (characters: number) => Math.round(characters / 4);
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
function measure(view: View, over: Log[]) {
  const rows = over.map(log => {
    const text = view(log);
    const missed = log.failure !== null && !text.includes(log.failureText);
    return { missed, size: text.length, paging: text.length + (missed ? once(pagingCost, log, pagingCharacters) : 0), search: text.length + (missed ? once(searchCost, log, searchCharacters) : 0) };
  });
  return {
    missed: rows.filter(row => row.missed).length, of: rows.length, largest: Math.max(...rows.map(row => row.size)),
    view: tokens(mean(rows.map(row => row.size))), paging: tokens(mean(rows.map(row => row.paging))), search: tokens(mean(rows.map(row => row.search))),
  };
}
function print(label: string, over: Log[], views: Record<string, View>): void {
  console.log(`\n${label} (${over.length} logs)\n| view | failures missed | tokens shown | + paging | + search |\n|---|---|---|---|---|`);
  for (const [name, view] of Object.entries(views)) {
    const result = measure(view, over);
    console.log(`| ${name} | ${result.missed} of ${result.of} | ${result.view} | ${result.paging} | ${result.search} |`);
  }
}

const views: Record<string, View> = {
  full: log => log.text,
  host: hostView,
  'head+tail': headTailView(TOOL_RESULT_PREVIEW_CHARACTER_LIMIT),
  preview: previewView(TOOL_RESULT_PREVIEW_CHARACTER_LIMIT, TOOL_RESULT_PREVIEW_LINE_CHARACTER_LIMIT),
};
const named = saved.filter(log => log.named);
const unnamed = saved.filter(log => !log.named);
print('Failure worded with a word the rules know', named, views);
print('Failure worded without one', unnamed, views);
print('All', saved, views);
for (const noise of Object.keys(noises)) print(`Named failures in: ${noise}`, named.filter(log => log.noise === noise), views);
console.log('\nLogs with no failure: tokens shown');
for (const [name, view] of Object.entries(views)) console.log(`  ${name}: ${measure(view, cleanLogs).view}`);

// Real messages of common tools. The first list was tried once, missed 16 of 30,
// and was then used to add words to the rules. The second missed 39 of 150 and
// was then used to keep half the room back for odd lines. The third was written
// after both and has changed nothing, so it is the fair number.
const toolFailuresUsedToTune = [
  'npm ERR! code ERESOLVE', 'ld: symbol(s) not found for architecture arm64', "ModuleNotFoundError: No module named 'yaml'",
  'E       assert 3 == 4', 'FAILED tests/test_cart.py::test_total', 'curl: (7) Failed to connect to localhost port 8080',
  'make: *** [all] Error 2', "main.o: undefined reference to `parse_row'", 'fatal: not a git repository', 'Segmentation fault (core dumped)',
  'java.lang.NullPointerException', "thread 'main' panicked at src/main.rs:4:5", '--- FAIL: TestTotals (0.00s)', 'not ok 4 - totals match',
  'deadlock detected', 'invalid input syntax for type integer: "x"', 'connection reset by peer', 'zsh: command not found: jq',
  'HTTP/1.1 500 Internal Server Error', 'GET /prices 404 Not Found', "SyntaxError: Unexpected token '}'", 'OOMKilled',
  'duplicate key value violates unique constraint "orders_pkey"', 'No space left on device', '5 rows rejected', 'ROLLBACK',
  'CONFLICT (content): Merge conflict in cart.ts', "cart.ts:12:3 - Property 'id' is missing in type 'Row'", 'Process exited with code 137', 'Expected 48210, received 48190',
];
const toolFailuresUsedToTuneRoom = [
  'E: Unable to locate package libfoo', 'Traceback (most recent call last):', 'KeyError: 48210', 'error[E0382]: borrow of moved value: `rows`',
  'Bus error: 10', 'psql: FATAL: role "shop" does not exist', 'relation "orders" does not exist', 'bash: ./run.sh: Permission denied',
  'npm WARN ERESOLVE overriding peer dependency', 'ECONNREFUSED 127.0.0.1:5432', 'ENOENT: no such file or directory, open cart.json', 'EADDRINUSE: address already in use :::3000',
  'git: merge is not possible because you have unmerged files.', 'Your branch has diverged from origin/main', '2 tests did not run', 'coverage 61% is below the 80% threshold',
  'lock wait exceeded; try restarting transaction', 'certificate has expired', 'HTTP 429 Too Many Requests', 'zsh: bus error  ./convert',
  'stack overflow in row 3', 'checksum does not match for prices.csv', '12 records skipped', 'Received: 48190', '-  total: 48210',
  'Killed: 9', 'JavaScript heap out of memory', 'quota exceeded for project shop', 'job 3 is still pending after 600s', 'rows in: 48210, rows out: 48190',
];
const toolFailuresHeldOut = [
  'terraform: Plan: 0 to add, 4 to destroy', 'ORA-01722: not a number', 'nginx: [emerg] bind() to 0.0.0.0:80', 'docker: Cannot connect to the Docker daemon', 'remote: Repository does not exist',
  'Type argument is out of date', 'ninja: build stopped: subcommand did not finish', 'xcodebuild: Signing requires a development team', 'go: downloading module took 900s', 'prisma: drift detected in table Order',
  'assertEquals at CartTest.java:41', 'E1101: Module has no member', 'redis: OOM command not allowed', 'replica lag 412s', 'token expired 3 days ago',
  'cart total off by 20', 'only 3 of 5 workers joined', 'fell back to stale prices', 'page 88 rendered blank', 'customer 12 charged twice',
];
const toolLogs = saved.filter(log => log.failure === 'mismatch' && log.failureLine === 2_500 && log.noise !== 'long JSON lines');
for (const [label, messages] of [['used to tune the words', toolFailuresUsedToTune], ['used to tune the room', toolFailuresUsedToTuneRoom], ['held out', toolFailuresHeldOut]] as const) {
  const missed = toolLogs.flatMap(log => messages.filter(message =>
    !views.preview({ ...log, text: log.text.replace(log.failureText, message) }).includes(message)).map(message => `${log.noise}: ${message}`));
  console.log(`\nCommon tool messages (${label}) missed in the middle of 5,000-line logs: ${missed.length} of ${messages.length * toolLogs.length}`);
  for (const line of missed) console.log(`  ${line}`);
}

// One failure is easy to fit. These hold 60, each in its own words, so the size decides how many are shown.
const manyFailures = [1_000, 5_000].map(lineCount => {
  const log = makeLog('plain progress', null, 0, lineCount);
  const lines = log.text.split('\n');
  const texts = Array.from({ length: 60 }, (_, i) => `✗ ${wording(i).area} > ${wording(i).verb} the ${wording(i).part} case: expected ${i * 7} rows but got ${i * 5}`);
  texts.forEach((text, i) => { lines[Math.round((i + 1) * lineCount / 62)] = text; });
  return { log: { ...log, text: lines.join('\n') }, texts };
});
const shareShown = (view: View) => mean(manyFailures.map(({ log, texts }) => { const text = view(log); return texts.filter(failure => text.includes(failure)).length; }));

// The sweeps leave out the 10,000-line logs to stay quick.
const sweepLogs = saved.filter(log => log.text.split('\n').length < 6_000);
const sweepNamed = sweepLogs.filter(log => log.named);
console.log('\n| preview size | named failures missed | all missed | of 60 failures shown | tokens shown |\n|---|---|---|---|---|');
for (const size of [1_500, 2_000, 3_000, 4_000, 6_000, 8_000]) {
  const view = previewView(size, TOOL_RESULT_PREVIEW_LINE_CHARACTER_LIMIT);
  const all = measure(view, sweepLogs);
  console.log(`| ${size} | ${measure(view, sweepNamed).missed} of ${sweepNamed.length} | ${all.missed} of ${all.of} | ${shareShown(view)} | ${all.view} |`);
}
console.log('\n| longest line | named failures missed | all missed |\n|---|---|---|');
for (const lineLimit of [100, 200, 300, 400, 800]) {
  const view = previewView(TOOL_RESULT_PREVIEW_CHARACTER_LIMIT, lineLimit);
  console.log(`| ${lineLimit} | ${measure(view, sweepNamed).missed} of ${sweepNamed.length} | ${measure(view, sweepLogs).missed} of ${sweepLogs.length} |`);
}
