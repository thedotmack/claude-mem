// Work product: the things a request produced that a person can open — a
// published artifact or page, a pull request, a deck, an image, a report.
// Every entry comes from a recorded source (a captured tool call, an observer's
// files_modified list, or a work-state field) and keeps a reference to it.
import { statSync } from 'node:fs';
import { basename, extname, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';

// Files a person opens, not source code. Anything else stays in the work history.
const FILE_KINDS = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image', '.gif': 'image', '.svg': 'image',
  '.mp4': 'video', '.mov': 'video', '.webm': 'video',
  '.pdf': 'document', '.docx': 'document',
  '.pptx': 'deck', '.key': 'deck',
  '.xlsx': 'spreadsheet', '.csv': 'spreadsheet',
  '.html': 'page',
};
export const FILE_CONTENT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.key': 'application/octet-stream',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.csv': 'text/csv; charset=utf-8',
};

// Tools whose recorded result is a published link to the thing they made.
const PUBLISHING_TOOLS = [
  { match: /^Artifact$/, kind: 'artifact' },
  { match: /notion-create-pages$/, kind: 'page' },
  { match: /Claude_Docs__(?:batch|create)$/, kind: 'document' },
  { match: /chatgpt_space__create_page$/, kind: 'page' },
  { match: /sites__save_version_and_deploy/, kind: 'deployment' },
];
// Shell tools by recorded name, each with the input field that holds its
// command, as in shellCommandOf (shared/shell-command-skip.ts). Most hosts
// record Bash, Claude Code on Windows PowerShell, Antigravity run_command and
// the Codex transcript watcher exec_command. Kiro on Windows records
// execute_pwsh, OpenClaw exec, Qwen Code run_shell_command and Hermes terminal.
const SHELL_COMMAND_FIELDS = {
  Bash: 'command', PowerShell: 'command', run_command: 'command', exec_command: 'cmd',
  execute_pwsh: 'command', exec: 'command', run_shell_command: 'command', terminal: 'command',
};
const POWERSHELL_TOOLS = new Set(['PowerShell', 'execute_pwsh']);
const GITHUB_PULL_REQUEST_TOOL = /(?:^|__)create_pull_request$/;
const GITHUB_CONNECTOR_PULL_REQUEST_TOOL = 'mcp__codex_apps__github_create_pull_request';
// Work-state fields that name work product directly. `work_product` is the
// field agents use to attach anything; *_url fields are read as links.
const WORK_PRODUCT_FIELDS = new Set(['work_product', 'work_products', 'deliverable', 'deliverables']);
const LEGACY_KINDS = { docs_url: 'documentation', documentation_url: 'documentation', promo_url: 'promotion', announcement_url: 'promotion', pr_url: 'pull-request', deck_url: 'deck', artifact_url: 'artifact' };

const MAX_TITLE = 140;
const short = (value) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return null;
  // Count and cut whole code points, as deliverables.ts cuts a bucket name: a
  // UTF-16 length counts an astral character twice, and a cut between its two
  // units stores half of one (a lone surrogate) as the last thing in the title.
  const codePoints = [...text];
  return codePoints.length > MAX_TITLE ? `${codePoints.slice(0, MAX_TITLE - 1).join('').trimEnd()}…` : text;
};

export function safeWebUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** An absolute path on this platform (`/…`, or `C:\…` / `C:/…` / `\\server\…` on Windows) with no `..` part. */
export function isLocalPath(value, isAbsolutePath = isAbsolute) {
  return typeof value === 'string' && isAbsolutePath(value) && !value.includes('\0') && !value.split(/[\\/]/).includes('..');
}

/** The kind of a local file a person would open, or null for code and data. */
export function fileKind(path) {
  return isLocalPath(path) ? FILE_KINDS[extname(path).toLowerCase()] ?? null : null;
}

function kindForUrl(url, fallback) {
  const { hostname, pathname } = new URL(url);
  if (hostname === 'github.com' && /\/pull\/\d+/.test(pathname)) return 'pull-request';
  if (/\.(?:vercel\.app|netlify\.app|pages\.dev)$/.test(hostname)) return 'deployment';
  const extension = FILE_KINDS[extname(pathname).toLowerCase()];
  return extension ?? fallback;
}

function parse(value) {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return null; }
}

function urlsIn(value, found = []) {
  // Captured JSON can be much deeper than the JavaScript call stack.
  const pending = [value];
  const visited = new WeakSet();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      const url = safeWebUrl(item);
      if (url) found.push(url);
    } else if (item && typeof item === 'object' && !visited.has(item)) {
      visited.add(item);
      const children = Array.isArray(item) ? item : Object.entries(item)
        .filter(([key, child]) => /url$/i.test(key) || typeof child === 'object')
        .map(([, child]) => child);
      // Reverse insertion preserves the previous depth-first source order.
      for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
    }
  }
  return found;
}

// A command runs a git subcommand itself only at the start of a shell
// statement (`git`, `rtk git`, `/usr/bin/git`, with known global options). A
// command that only mentions it (a search, a quoted string) made nothing.
// A block opens a statement too: Windows PowerShell has no `&&`, so a dependent
// command runs as `git add .; if ($?) { git commit -m "…" }`.
// A shell word may be quoted in part: `-c user.name="A B"`.
const GIT_OPTION_VALUE = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|()])+`;
const GIT_GLOBAL_OPTION = String.raw`(?:-[Cc]\s+${GIT_OPTION_VALUE}|--no-pager|-P|--no-optional-locks`
  + String.raw`|--(?:git-dir|work-tree)(?:=|\s+)${GIT_OPTION_VALUE}`
  // A shell may quote the entire --option=value word when a path has spaces.
  + String.raw`|"--(?:git-dir|work-tree)=(?:[^"\\]|\\[\s\S])*"|'--(?:git-dir|work-tree)=[^']*')`;
// `HUSKY=0 git commit`, `env GIT_AUTHOR_DATE="…" git commit`: variables set for this one command.
const COMMAND_ENV = String.raw`(?:env\s+)?(?:[A-Za-z_]\w*=(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|()])*\s+)*`;
// `; then git commit`, `; do git push`, `timeout 60 git push`: the command still runs git itself.
const COMMAND_START = String.raw`(?:^|[;&|({\n]|[;\n]\s*(?:then|else|do)\s)\s*${COMMAND_ENV}`
  + String.raw`(?:(?:time|timeout(?:\s+(?:-[ks]\s+[^\s-]\S*|-(?![ks]\s)\S+))*\s+[\d.]+[smhd]?)\s+)?`;
const GIT_PREFIX = String.raw`${COMMAND_START}(?:rtk\s+)?(?:\/usr\/bin\/)?git(?:\s+${GIT_GLOBAL_OPTION})*\s+`;
const gitPattern = (subcommand, flags = '') => new RegExp(GIT_PREFIX + subcommand, flags);
// Git's successful push output removes SSH usernames (for example, `To github.com:owner/repo.git`).
// Accept those recorded spellings as well as configured remotes and GitHub's documented SSH-over-443 endpoint.
const GITHUB_REMOTE = /^(?:https:\/\/github\.com\/|(?:git@)?github\.com:|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;
const SHA = '[0-9a-f]{7,40}';
const unquote = (token) => token.replace(/^(["'])(.*)\1$/, '$2');

// Git abbreviations are identities only when the recorded longer hashes agree.
// Keep ambiguous prefixes separate rather than choosing whichever commit was
// encountered last. Building the prefix index costs at most 40 steps per hash.
function commitShaResolver(shas) {
  const prefixes = new Map();
  for (const sha of shas) for (let length = 7; length <= sha.length; length++) {
    const prefix = sha.slice(0, length), known = prefixes.get(prefix);
    if (known === undefined || (known !== null && sha.startsWith(known))) prefixes.set(prefix, sha);
    else if (known !== null && !known.startsWith(sha)) prefixes.set(prefix, null);
  }
  return sha => prefixes.has(sha) ? prefixes.get(sha) : sha;
}

const matchingCommitSha = (left, right) => left.startsWith(right) || right.startsWith(left);

/** The GitHub `owner/repo` a remote URL names, or null for any other host. */
export function githubRepo(remote) {
  const match = typeof remote === 'string' ? remote.trim().match(GITHUB_REMOTE) : null;
  return match ? `${match[1]}/${match[2]}` : null;
}

function gitUrl(product) {
  if (!product.repo) return undefined;
  return product.kind === 'commit' ? `https://github.com/${product.repo}/commit/${product.sha}` : `https://github.com/${product.repo}/tree/${product.branch.split('/').map(encodeURIComponent).join('/')}`;
}

function outputText(call, response) {
  if (typeof response === 'string') return response;
  // Antigravity records a failed call as { is_error, error, result }; read those
  // too, so the failure message is part of what the call reported. Hermes names
  // the output `output` and Qwen Code `returnDisplay`.
  if (response && typeof response === 'object') return [response.stdout, response.stderr, response.output, response.returnDisplay, response.result, response.error].filter((part) => typeof part === 'string').join('\n');
  return typeof call.tool_response === 'string' ? call.tool_response : '';
}

// Inside bash double quotes a backslash escapes only $, `, " and \; any other
// backslash is literal and stays.
const BASH_DOUBLE_QUOTE_ESCAPE = /\\([$`"\\])/g;

const SHELL_WORD = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|()<>])+`;
/** The value of one bash word, which may be quoted in parts: `fix" the "'bug'`. */
const unquoteShellWord = (word) => word.replace(/"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|\\([\s\S])/g,
  (_, double, single, escaped) => double?.replace(BASH_DOUBLE_QUOTE_ESCAPE, '$1') ?? single ?? escaped);

// The subject line of the message each `git commit` in a command passes with
// -m or a heredoc, in order; null where the message comes from elsewhere.
function commitSubjects(command) {
  const starts = [...command.matchAll(gitPattern(String.raw`commit\b`, 'g'))].map((match) => match.index + match[0].length);
  return starts.map((start, index) => {
    const invocation = command.slice(start, starts[index + 1]);
    // Only options before this command's unquoted separator belong to it.
    // Keep the remainder available for a heredoc body, but never borrow a
    // later tag (or another command)'s message as the commit's subject.
    // Consume redirection operators first: their & or | does not end a command.
    const argumentEnd = invocation.match(/^(?:>[&|]|<&|&>>?|[^"'\\;&|\n]|\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'[^']*')*/)[0].length;
    const matchArgument = pattern => {
      const match = invocation.match(pattern);
      return match && match.index < argumentEnd ? match : null;
    };
    // -m "$(cat <<'EOF'\n<subject>\n...EOF\n)": the subject is the heredoc's first
    // line, read raw — quotes inside the substitution are literal, so the outer
    // "..." match below would stop at the first one.
    const substituted = matchArgument(/\s(?:-[a-zA-Z]*m\s+|--message(?:=|\s+))"\$\(\s*cat\s+<<-?\s*['"]?\w+['"]?[^\n]*\n([^\n]*)/);
    if (substituted) return short(substituted[1]);
    // Git also takes the value attached (`-m"…"`, `-mwip`) and a single word needs no quotes.
    // Only flags without a value may precede m: in `-Ssam@…` the rest is a signing key.
    // The whole shell word counts: `fix\ bug` and `fix" bug"` are not the subject `fix`.
    const inline = matchArgument(new RegExp(String.raw`\s(?:-[aeinopqsvz]*m\s*|--message(?:=|\s+))(?!-)(${SHELL_WORD})`));
    const heredoc = matchArgument(/\s-F\s+-\s*<<-?\s*['"]?\w+['"]?\n([^\n]*)/);
    const text = inline ? unquoteShellWord(inline[1]) : heredoc?.[1];
    return short(text?.split('\n')[0]);
  });
}

/** Commits a recorded command made, from git's `[<branch> <sha>] <subject>` line,
 * Claude Code's gitOperation, or (for quiet commits) the commit's own subject
 * printed back by a following `git log --oneline`. */
function commitsFrom(command, response, out) {
  const commits = new Map();
  const add = (sha, branch, subject) => {
    const known = commits.get(sha);
    commits.set(sha, { sha, branch: branch ?? known?.branch ?? null, subject: subject ?? known?.subject ?? null });
  };
  const recorded = response?.gitOperation?.commit;
  const subjects = commitSubjects(command);
  if (!subjects.length && !recorded?.sha) return [];
  for (const [, ref, sha, subject] of out.matchAll(new RegExp(String.raw`^\[(.+?)(?: \(root-commit\))? (${SHA})\] (.+)$`, 'gm'))) {
    add(sha, ref.startsWith('detached HEAD') ? null : ref, short(subject));
  }
  if (typeof recorded?.sha === 'string' && new RegExp(`^${SHA}$`).test(recorded.sha)) add(recorded.sha, typeof recorded.branch === 'string' ? recorded.branch : null, null);
  if (!commits.size) {
    // Quiet commits (-q) print nothing; rtk prints `ok <sha>` for a single one.
    const rtkSha = subjects.length === 1 ? out.match(new RegExp(`^ok (${SHA})$`, 'm'))?.[1] : null;
    if (rtkSha) add(rtkSha, null, subjects[0]);
    else {
      const printed = [...out.matchAll(new RegExp(`^(${SHA}) (.+)$`, 'gm'))].map(([, sha, subject]) => [sha, short(subject)]);
      for (const subject of subjects) {
        const match = subject && printed.find(([, printedSubject]) => printedSubject === subject);
        if (match) add(match[0], null, subject);
      }
    }
  }
  const resolveSha = commitShaResolver([...commits.keys()]);
  const unique = new Map();
  for (const commit of commits.values()) {
    const sha = resolveSha(commit.sha) ?? commit.sha, known = unique.get(sha);
    unique.set(sha, { ...commit, sha, branch: commit.branch ?? known?.branch ?? null, subject: commit.subject ?? known?.subject ?? null });
  }
  return [...unique.values()];
}

// Quoted text, comments and heredoc bodies are skipped: a commit message or a
// note may have a line that starts with "do". A line continuation is not an escape.
// A heredoc keeps the rest of its first line (group 3), which is still shell.
const SHELL_BLOCK_WORD = new RegExp([
  String.raw`(?<!<)<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=[\s)]|$)`,
  String.raw`"(?:[^"\\]|\\[\s\S])*"`, String.raw`'[^']*'`, String.raw`\\[^\n]`, String.raw`(?<=^|[\s;&|()])#[^\n]*`,
  String.raw`[;\n][ \t]*(then|do|elif|fi|done)\b`,
].join('|'), 'g');

/** How many `then` or `do` blocks are open at the end of the command text. */
function shellBlockDepth(text, depth = 0) {
  for (const { 3: restOfLine, 4: word } of text.matchAll(SHELL_BLOCK_WORD)) {
    if (restOfLine) depth = shellBlockDepth(restOfLine, depth);
    else if (word === 'then' || word === 'do') depth++;
    // `elif` ends the branch before it; its own `then` opens the next one.
    else if (word) depth = Math.max(0, depth - 1);
  }
  return depth;
}

/** Whether the command text ends inside an open `then` or `do` block. */
function endsInsideShellBlock(text) {
  return shellBlockDepth(text) > 0;
}

// `bash -lc "…"`, `ssh host '…'`, `bash <<EOF`: the text is itself run by a shell.
const RUNS_TEXT = /(?:^|[\s/\\(|])(?:eval|(?:ba|z|da|k|s)?sh|pwsh|powershell|cmd)(?:\.exe)?(?:\s|$)|\s-c\s+$/i;
// Commands that only print or save their text, whatever shell names it mentions.
const WRITES_TEXT = /^(?:echo|printf|print|cat|tee|Write-(?:Output|Host)|Set-Content|Add-Content|Out-File)(?:\.exe)?$/i;

/** Whether the command whose words end the shell text runs the quoted text that follows. */
function runsQuotedText(shellText) {
  const segment = shellText.split(/[;&|\n]/).at(-1);
  const receiver = segment.trim().split(/\s+/).find(word => !/^\w+=/.test(word))?.split(/[/\\]/).at(-1) ?? '';
  return !WRITES_TEXT.test(receiver) && RUNS_TEXT.test(segment);
}

/** End of the `$(…)` that opens at `from` (just past its `(`), or the text's end. */
function substitutionEnd(text, from) {
  let depth = 1;
  for (let at = from; at < text.length; at++) {
    const char = text[at];
    if (char === '\\') at++;
    else if (char === '"' || char === "'") {
      const close = text.indexOf(char, at + 1);
      if (close === -1) return text.length;
      at = close;
    } else if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return at;
  }
  return text.length;
}

/** Add `[start, end)` ranges of expanding text, minus the `$(…)` substitutions
 * in it, which run as shell. */
function addTextRanges(text, offset, ranges) {
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '\\') { at++; continue; }
    if (char !== '$' || text[at + 1] !== '(') continue;
    const inner = at + 2, close = substitutionEnd(text, inner);
    if (at > from) ranges.push([offset + from, offset + at]);
    addWrittenRanges(text.slice(inner, close), offset + inner, ranges);
    at = close;
    from = close + 1;
  }
  if (text.length > from) ranges.push([offset + from, offset + text.length]);
}

/** Add the sorted `[start, end)` ranges of a command that are only text: quoted,
 * in a comment, or in a heredoc body, unless a shell runs that text. */
function addWrittenRanges(command, offset = 0, ranges = []) {
  for (const { 0: span, 1: quote, 2: heredoc, 3: restOfLine, index: start } of command.matchAll(SHELL_BLOCK_WORD)) {
    if (heredoc) {
      const lineEnd = span.indexOf('\n');
      if (restOfLine) addWrittenRanges(restOfLine, offset + start + lineEnd - restOfLine.length, ranges);
      const body = span.slice(lineEnd + 1), bodyAt = offset + start + lineEnd + 1;
      if (runsQuotedText(command.slice(0, start))) addWrittenRanges(body, bodyAt, ranges);
      else if (quote) ranges.push([bodyAt, bodyAt + body.length]);
      else addTextRanges(body, bodyAt, ranges);
    } else if (span[0] === '#') ranges.push([offset + start, offset + start + span.length]);
    else if (span[0] === '"' || span[0] === "'") {
      const inner = span.slice(1, -1), innerAt = offset + start + 1;
      if (runsQuotedText(command.slice(0, start))) addWrittenRanges(inner, innerAt, ranges);
      else if (span[0] === '"') addTextRanges(inner, innerAt, ranges);
      else ranges.push([innerAt, innerAt + inner.length]);
    }
  }
  return ranges;
}

/** Whether an index falls in one of the sorted, disjoint ranges. */
function inRanges(ranges, index) {
  let low = 0, high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1, [start, end] = ranges[middle];
    if (index < start) high = middle - 1;
    else if (index >= end) low = middle + 1;
    else return true;
  }
  return false;
}

// The remote and destination branches named in each `git push` command.
function pushTargets(command) {
  const word = String.raw`(?:[^\s"'<>;&|()]+|"[^"]*"|'[^']*')+`;
  const redirection = String.raw`(?:\d*(?:>>?|<{1,3})&?|&>>?)`;
  // Consume a comment to end of line, including separators or command text. A
  // lone } closes the block the push ran in, so its arguments end there.
  const pattern = gitPattern(String.raw`push\b((?:[ \t]+(?:#[^\n]*)?|${redirection}|(?!\}(?:[\s;)]|$))${word})*)`, 'g');
  const redirect = new RegExp(`^${redirection}$`);
  const writtenRanges = addWrittenRanges(command);
  return [...command.matchAll(pattern)].map(({ 0: push, 1: args, index: start }) => {
    const before = command.slice(0, start + 1);
    const through = command.slice(0, start + push.length);
    const inBlock = before.split('{').length > before.split('}').length || endsInsideShellBlock(through);
    const written = inRanges(writtenRanges, start);
    const shellTokens = args.match(new RegExp(`${redirection}|${word}`, 'g')) ?? [];
    const tokens = [];
    for (let index = 0; index < shellTokens.length; index++) {
      // Only an unquoted # at the start of a shell word opens a comment.
      if (shellTokens[index].startsWith('#')) break;
      // Redirects may sit between Git arguments. Consume their file/fd target,
      // then keep scanning so a later --dry-run or --delete is still respected.
      if (redirect.test(shellTokens[index])) { index++; continue; }
      tokens.push(unquote(shellTokens[index]));
    }
    const positional = [];
    let dryRun = false, deleting = false, tags = false, repoOption;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token === '--') { positional.push(...tokens.slice(index + 1)); break; }
      if (token === '--repo') { repoOption = tokens[++index]; continue; }
      if (token.startsWith('--repo=')) { repoOption = token.slice('--repo='.length); continue; }
      // These options consume the next word; that value is neither a remote,
      // a refspec nor a flag, even when it is literally "--dry-run".
      if (/^--(?:push-option|receive-pack|exec|recurse-submodules)$/.test(token)) { index++; continue; }
      if (token.startsWith('--')) {
        if (token === '--dry-run' || token === '--no-dry-run') dryRun = token === '--dry-run';
        if (token === '--delete' || token === '--no-delete') deleting = token === '--delete';
        if (token === '--tags' || token === '--no-tags') tags = token === '--tags';
        continue; // --option=value carries its value in this same word.
      }
      if (token.startsWith('-')) {
        let flags = token.slice(1);
        const valueAt = flags.indexOf('o');
        if (valueAt !== -1) {
          if (valueAt === flags.length - 1) index++;
          flags = flags.slice(0, valueAt); // -qoVALUE: only q is a flag.
        }
        if (flags.includes('n')) dryRun = true;
        if (flags.includes('d')) deleting = true;
        continue;
      }
      positional.push(token);
    }
    const [remote, ...refspecs] = positional;
    const destinations = [];
    for (let index = 0; index < refspecs.length; index++) {
      const spec = refspecs[index];
      // Git's `tag <name>` shorthand expands to refs/tags/<name> on both ends.
      if (spec === 'tag') { tags = true; index++; continue; }
      destinations.push(spec.startsWith(':') ? '' : spec.replace(/^\+/, '').split(':').at(-1));
    }
    const branches = deleting ? [] : destinations.map(ref =>
      ref && ref !== 'HEAD' && (!ref.startsWith('refs/') || ref.startsWith('refs/heads/')) ? ref.replace(/^refs\/heads\//, '') : null);
    const deletesOrTags = deleting || tags || destinations.some(ref => ref.startsWith('refs/tags/'));
    // Git lets a positional repository override --repo, otherwise --repo wins.
    return { repo: githubRepo(remote ?? repoOption), branches, dryRun, deletesOrTags, inBlock, written };
  });
}

/** Changed remote branches, as reported by regular or --porcelain Git output. */
function pushesFrom(command, response, out) {
  const targets = pushTargets(command);
  const recorded = response?.gitOperation?.push?.branch;
  if (!targets.length && typeof recorded !== 'string') return [];
  let target = targets.length === 1 ? targets[0] : null;
  let index = 0;
  let repo = target?.repo ?? null;
  const pushes = new Map();
  const add = (branch, head) => {
    const key = JSON.stringify([repo, branch]);
    pushes.set(key, { branch, repo, heads: head ? [head] : [] });
  };
  // PowerShell cmdlets and Antigravity's terminal end lines with \r\n.
  const lines = out.split(/\r?\n/);
  const mixedSimulation = targets.some(t => t.dryRun) && targets.some(t => !t.dryRun);
  if (mixedSimulation) {
    const reportsPush = text => typeof text === 'string' && /^(?:To |Everything up-to-date$)/m.test(text);
    // Missing reports or reports split across streams cannot be paired with commands in order.
    if (lines.filter(reportsPush).length !== targets.length || (reportsPush(response?.stdout) && reportsPush(response?.stderr))) return [];
  }
  for (const line of lines) {
    if (line === 'Everything up-to-date') { index++; continue; }
    const remote = line.match(/^To (\S+)$/);
    if (remote) {
      target = targets[index++] ?? (targets.length === 1 ? targets[0] : null);
      repo = githubRepo(remote[1]) ?? target?.repo ?? null;
      continue;
    }
    if (target?.dryRun) continue;
    const porcelain = line.match(/^[ +*]\t[^:\t]*:refs\/heads\/([^\t]+)\t(.+)$/);
    if (porcelain) {
      add(porcelain[1], porcelain[2].match(new RegExp(String.raw`^${SHA}\.\.\.?(${SHA})`))?.[1]);
      continue;
    }
    const ref = line.match(new RegExp(String.raw`^\s*[ +*]?\s*(?:${SHA}\.\.\.?(${SHA})|\[new branch\])\s+(\S+)\s+->\s+(\S+)`));
    if (ref && !ref[3].startsWith('refs/tags/')) {
      const branch = ref[3].replace(/^refs\/heads\//, '');
      if (!target?.deletesOrTags || target.branches.includes(branch) || line.includes('[new branch]')) add(branch, ref[1]);
    }
  }
  // Without output, a skipped block or a push that is only quoted looks like a quiet push.
  const branch = recorded ?? (target?.inBlock || target?.written ? undefined : target?.branches.find(Boolean));
  // A call the host marked failed made only what its output confirms, so its
  // arguments alone never name a pushed branch.
  const failed = response?.isError === true || response?.is_error === true;
  if (!pushes.size && !failed && targets.length <= 1 && !target?.dryRun && branch
    && (!target?.deletesOrTags || target.branches.includes(branch))
    && !/Everything up-to-date|\[up to date\]|\[new tag\]|\[deleted\]|\[rejected\]|failed to push|^fatal:/m.test(out)) add(branch);
  return [...pushes.values()];
}

// Options before -b/-c; only --conflict takes its value as a separate word.
const BRANCH_OPTIONS = String.raw`(?:\s+(?:--conflict\s+\w+|(?!--conflict\s)-[-\w=]+))*?`;

/** Branches a recorded `git checkout -b` / `git switch -c` created. */
function createdBranchesFrom(command, out) {
  // A command can be skipped by a shell condition, refused with `error:` (dirty
  // worktree), or succeed before a later command fails. Credit each branch only
  // when Git confirms that particular creation/reset, regardless of later errors.
  const requested = [...new Set([...command.matchAll(gitPattern(String.raw`(?:checkout${BRANCH_OPTIONS}\s+-[bB]\s+|switch${BRANCH_OPTIONS}\s+(?:-[cC]\s+|--(?:force-)?create(?:\s+|=)))("[^"]+"|'[^']+'|[^\s;&|)]+)`, 'g'))].map((match) => unquote(match[1])))];
  const confirmed = new Set([...out.matchAll(/^(?:Switched to a new branch|Switched to and reset branch|Reset branch) '(.+)'\r?$/gm)].map((match) => match[1]));
  if (confirmed.size > 0 || /^(?:fatal:|error:|Already on ')/m.test(out)) {
    return requested.filter(branch => confirmed.has(branch)).map(branch => ({ branch, repo: null, heads: [] }));
  }
  // No English Git message at all: Git may be printing in another language (its
  // checkout/switch messages are translated), so the confirmation above can't be
  // read. Localized output can't be fully verified; credit a requested branch only
  // when the output names it quoted, as Git's localized success line does. An
  // untaken `&&` branch or an unrelated failure doesn't, and empty output credits
  // nothing, so this is no looser than the old rule (which credited every request).
  return requested.filter(branch => out.includes(`'${branch}'`)).map(branch => ({ branch, repo: null, heads: [] }));
}

// PowerShell escapes a quote by doubling it ('Don''t', "say ""hi""") and
// escapes any character inside double quotes with a backtick.
const POWERSHELL_DOUBLE_QUOTE_ESCAPE = /`([\s\S])|""/g;
const unquotePowerShellWord = (word) => word.replace(/"((?:[^"`]|`[\s\S]|"")*)"|'((?:[^']|'')*)'|`([\s\S])/g,
  (_, double, single, escaped) => double?.replace(POWERSHELL_DOUBLE_QUOTE_ESCAPE, (__, character) => character ?? '"')
    ?? single?.replaceAll("''", "'") ?? escaped);

// `gh pr create` flags that consume the next argument, plus short booleans
// that may cluster before a short value flag (e.g. `-dt "Title"`, `-db "…"`).
const GH_PR_LONG_VALUE_FLAGS = new Set(['--assignee', '--attach', '--base', '--body', '--body-file', '--head', '--label', '--milestone', '--project', '--recover', '--repo', '--reviewer', '--template']);
const GH_PR_SHORT_VALUE_FLAGS = new Set('aBbFHlmpRrT'), GH_PR_SHORT_BOOL_FLAGS = new Set('defw');
const BASH_REDIRECTION = /&>>?|\d*(?:>[&|]|>>|>(?!\()|<<<|<<-?|<&|<(?!\())/y;
const POWERSHELL_REDIRECTION = /(?:\*|\d*)(?:>&|>>?)|</y;
const HEREDOC_OP = /<<(-?)[ \t]*((?:\\[\s\S]|'[^']*'|"[^"]*"|[^\s'"\\();&|<>])+)/y;
const BASH_BACKTICK = /`(?:\\[\s\S]|[^`\\])*`?/y;
const POWERSHELL_HERE_STRING = /@'\r?\n(?:[\s\S]*?\r?\n)?'@|@"\r?\n(?:[\s\S]*?\r?\n)?"@/y;
const POWERSHELL_SINGLE_QUOTED = /'(?:[^']|'')*'?/y;

function shellArgs(text, ps) {
  const esc = ps ? '`' : '\\', stop = ps ? /[\s;|&><)}]/ : /[\s;|&><()]/;
  const space = ps ? /(?:[ \t]|`\r?\n)+/y : /(?:[ \t]|\\\r?\n)+/y, redir = ps ? POWERSHELL_REDIRECTION : BASH_REDIRECTION;
  const advance = (pattern, at) => { pattern.lastIndex = at; return pattern.exec(text) ? pattern.lastIndex : at; };
  const skipSingle = (at) => ps ? advance(POWERSHELL_SINGLE_QUOTED, at) : (text.indexOf("'", at + 1) + 1 || text.length);
  const isHereString = (at) => ps && text[at] === '@' && /^['"]\r?\n/.test(text.slice(at + 1, at + 4));
  const skipHereString = (at) => { const end = advance(POWERSHELL_HERE_STRING, at); return end > at ? end : text.length; };
  const skipQuoted = (from) => {
    for (let i = from; i < text.length; i++) {
      if (text[i] === esc) i += ps && text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 1;
      else if (ps && text[i] === '"' && text[i + 1] === '"') i++;
      else if (text[i] === '$' && text[i + 1] === '(') i = skipGroup(i + 2);
      else if (!ps && text[i] === '`') i = advance(BASH_BACKTICK, i) - 1;
      else if (text[i] === '"') return i;
    }
    return text.length;
  };
  const skipGroup = (from) => {
    let depth = 1;
    const heredocs = [];
    for (let i = from; i < text.length; i++) {
      const ch = text[i];
      if (!ps && ch === '\n' && heredocs.length) {
        for (const { delim, stripTabs } of heredocs.splice(0)) while (i < text.length) {
          const nl = text.indexOf('\n', i + 1), end = nl === -1 ? text.length : nl;
          const raw = text.slice(i + 1, end).replace(/\r$/, '');
          i = end;
          if ((stripTabs ? raw.replace(/^\t+/, '') : raw) === delim) break;
        }
        continue;
      }
      if (ch === esc) i += ps && text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 1;
      else if (isHereString(i)) i = skipHereString(i) - 1;
      else if (ch === "'") i = skipSingle(i) - 1;
      else if (ch === '"') i = skipQuoted(i + 1);
      else if (!ps && ch === '`') i = advance(BASH_BACKTICK, i) - 1;
      else if (ch === '#' && (i === from || /[\s;|&(]/.test(text[i - 1]))) { const nl = text.indexOf('\n', i + 1); i = (nl === -1 ? text.length : nl) - 1; }
      else if (!ps && ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
        HEREDOC_OP.lastIndex = i;
        const match = HEREDOC_OP.exec(text);
        if (match) { heredocs.push({ delim: unquoteShellWord(match[2]), stripTabs: match[1] === '-' }); i = HEREDOC_OP.lastIndex - 1; }
      } else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i;
    }
    return text.length;
  };
  const readWord = (start) => {
    let i = start;
    while (i < text.length) {
      const ch = text[i];
      if (ch === esc) {
        const cont = text[i + 1] === '\n' ? 2 : text[i + 1] === '\r' && text[i + 2] === '\n' ? 3 : 0;
        if (cont && (ps || i + cont >= text.length || /[\s;|&><()]/.test(text[i + cont]))) break;
        i += cont || 2;
      } else if (!ps && (ch === '<' || ch === '>') && text[i + 1] === '(') i = skipGroup(i + 2) + 1;
      else if (ps && ch === '(') i = skipGroup(i + 1) + 1;
      else if (ch === '$' && text[i + 1] === '(') i = skipGroup(i + 2) + 1;
      else if (stop.test(ch)) break;
      else if (isHereString(i)) i = skipHereString(i);
      else if (ch === "'") i = skipSingle(i);
      else if (ch === '"') i = skipQuoted(i + 1) + 1;
      else if (!ps && ch === '`') i = advance(BASH_BACKTICK, i);
      else i++;
    }
    return Math.min(i, text.length);
  };
  const tokens = [];
  for (let i = 0; (i = advance(space, i)) < text.length;) {
    const afterRedir = advance(redir, i);
    if (afterRedir > i) { i = readWord(advance(space, afterRedir)); continue; }
    const ch = text[i];
    if (/[\n\r;|&)#]/.test(ch) || (ch === '}' && (ps || i + 1 === text.length || /[\s;|&)]/.test(text[i + 1])))) break;
    const end = readWord(i);
    if (end === i) break;
    tokens.push(text.slice(i, end));
    i = end;
  }
  return tokens;
}

function pullRequestTitle(command, shell) {
  const ps = POWERSHELL_TOOLS.has(shell), unquote = ps ? unquotePowerShellWord : unquoteShellWord;
  const tokens = shellArgs(command, ps);
  let title;
  const accept = (raw, attached = false) => { if (raw && (attached || !raw.startsWith('-'))) { title = unquote(raw); return true; } return false; };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--') break;
    if (token === '--title') { if (accept(tokens[i + 1])) i++; }
    else if (token.startsWith('--title=')) accept(token.slice('--title='.length), true);
    else if (GH_PR_LONG_VALUE_FLAGS.has(token)) i++;
    else if (token.startsWith('-') && !token.startsWith('--')) {
      for (let j = 1; j < token.length; j++) {
        const flag = token[j];
        if (flag === 't') {
          const rest = token.slice(j + 1);
          if (accept(rest ? (rest.startsWith('=') ? rest.slice(1) : rest) : tokens[i + 1], Boolean(rest)) && !rest) i++;
          break;
        }
        if (GH_PR_SHORT_VALUE_FLAGS.has(flag)) { if (j === token.length - 1) i++; break; }
        if (!GH_PR_SHORT_BOOL_FLAGS.has(flag)) break;
      }
    }
  }
  return title;
}

// `gh` takes -R/--repo before or after `pr`, and `new` is an alias of `create`.
// Variables set for this one command (`GH_TOKEN=… gh pr create`) come first.
const GH_REPO = String.raw`(?:(?:-R|--repo)(?:=|\s+)\S+\s+)?`;
const GH_PR_CREATE = new RegExp(String.raw`${COMMAND_START}(?:rtk\s+)?gh\s+${GH_REPO}pr\s+${GH_REPO}(?:create|new)\b`);

function pullRequestFrom(command, response, out, { atEpoch, sourceRef, shell }) {
  // The command must run `gh pr create` itself. A command that only mentions
  // it (a search, a quoted string) made nothing — Claude Code's recorded
  // gitOperation.pr can name a PR merely printed by such a command.
  const creation = GH_PR_CREATE.exec(command);
  if (!creation) return [];
  // For a branch that has a pull request, gh fails and names that one.
  const printed = out.match(/(?<!already exists:\r?\n)^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/m)?.[0];
  const url = safeWebUrl(response?.gitOperation?.pr?.url ?? printed);
  if (!url) return [];
  // An earlier `gh issue create --title …` in the same command names the issue.
  return [{ kind: 'pull-request', title: short(pullRequestTitle(command.slice(creation.index + creation[0].length), shell)) ?? `PR #${url.split('/').at(-1)}`, url, atEpoch, sourceRef }];
}

/** Both GitHub creation protocols return a persisted identity and browser URL;
 * an interactive form awaiting submission is not a completed publication. */
function pullRequestFromGitHubTool(input, response, { atEpoch, sourceRef, connector = false }) {
  const repoPart = value => typeof value === 'string' && /^[\w.-]+$/.test(value);
  const numericId = value => (typeof value === 'string' && /^[1-9]\d*$/.test(value)) || (Number.isSafeInteger(value) && value > 0);
  const [owner, repo] = connector && typeof input.repository_full_name === 'string'
    ? input.repository_full_name.split('/') : [input.owner, input.repo];
  if (!repoPart(owner) || !repoPart(repo)
    || (connector && input.repository_full_name !== `${owner}/${repo}`)) return [];
  const refused = value => value?.isError === true || value?.is_error === true
    || value?.error != null || value?.status === 'awaiting_user_submission';
  if (refused(response) || refused(response?.structuredContent)) return [];
  const blocks = Array.isArray(response) ? response : response?.content;
  const candidates = [response?.structuredContent, response,
    ...(Array.isArray(blocks) ? blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => parse(block.text)) : [])];
  for (const result of candidates) {
    if (!result || typeof result !== 'object' || refused(result)) continue;
    // The connector normalizes creation to a PR number and committed head,
    // rather than the REST object's database ID. A prefilled form has neither.
    const created = connector ? Number.isSafeInteger(result.number) && result.number > 0
      && (result.state === 'open' || result.state === 'closed')
      && typeof result.head_sha === 'string' && /^[0-9a-f]{40}$/i.test(result.head_sha) && !/^0+$/.test(result.head_sha)
      : numericId(result.id);
    if (!created) continue;
    const url = safeWebUrl(connector ? result.url : result.html_url ?? result.url);
    if (!url) continue;
    const parsed = new URL(url), path = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)$/.exec(parsed.pathname);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.port || parsed.search || parsed.hash || !path
      || path[1].toLowerCase() !== owner.toLowerCase() || path[2].toLowerCase() !== repo.toLowerCase()
      || (result.number !== undefined && (!numericId(result.number) || String(result.number) !== path[3]))) continue;
    return [{ kind: 'pull-request', title: short(result.title ?? input.title) ?? `PR #${path[3]}`, url, atEpoch, sourceRef }];
  }
  return [];
}

/** Commits and branches one recorded shell command made. */
export function gitProductsFromCommand(command, response, out, { atEpoch = null, sourceRef = null } = {}) {
  const pushes = pushesFrom(command, response, out);
  const branches = [...createdBranchesFrom(command, out).filter(created => !pushes.some(pushed => pushed.branch === created.branch)), ...pushes];
  const products = [];
  for (const commit of commitsFrom(command, response, out)) {
    const matchingPushes = pushes.filter((push) => push.heads.some((head) => matchingCommitSha(head, commit.sha)));
    const pushed = (commit.branch && pushes.find((push) => push.branch === commit.branch)) || (matchingPushes.length === 1 ? matchingPushes[0] : null)
      // A quiet commit pushed by the same command went to the one branch it pushed.
      || (!commit.branch && pushes.length === 1 ? pushes[0] : null);
    products.push({ kind: 'commit', title: commit.subject ? `${commit.sha.slice(0, 7)} ${commit.subject}` : commit.sha.slice(0, 7), sha: commit.sha, branch: commit.branch ?? pushed?.branch ?? null, repo: pushed?.repo ?? null, atEpoch, sourceRef });
  }
  for (const branch of branches) products.push({ kind: 'branch', title: branch.branch, branch: branch.branch, repo: branch.repo, heads: branch.heads, atEpoch, sourceRef });
  return products.map((product) => ({ ...product, url: gitUrl(product) }));
}

/** Work product recorded by one captured tool call. */
export function productsFromToolUse(call) {
  const input = parse(call.tool_input) ?? {};
  let response = parse(call.tool_response);
  // Hermes returns its result as JSON text, with the output as one field.
  if (call.tool_name === 'terminal' && typeof response === 'string') {
    const result = parse(response);
    if (result && typeof result === 'object') response = { ...result, is_error: !!result.exit_code };
  }
  const sourceRef = { kind: 'tool-use', id: call.id };
  const atEpoch = call.created_at_epoch ?? null;
  if (GITHUB_PULL_REQUEST_TOOL.test(call.tool_name) || call.tool_name === GITHUB_CONNECTOR_PULL_REQUEST_TOOL) {
    return pullRequestFromGitHubTool(input, response, { atEpoch, sourceRef, connector: call.tool_name === GITHUB_CONNECTOR_PULL_REQUEST_TOOL });
  }
  const command = Object.hasOwn(SHELL_COMMAND_FIELDS, call.tool_name) ? input[SHELL_COMMAND_FIELDS[call.tool_name]] : undefined;
  if (typeof command === 'string') {
    const out = outputText(call, response);
    return [...pullRequestFrom(command, response, out, { atEpoch, sourceRef, shell: call.tool_name }),...gitProductsFromCommand(command, response, out, { atEpoch, sourceRef })];
  }
  const publisher = PUBLISHING_TOOLS.find((tool) => tool.match.test(call.tool_name));
  if (!publisher || !response) return [];
  // Failed tool envelopes can still carry a target or recovery URL. Keep the
  // captured failure as evidence without treating its link as published work.
  if (response.isError === true || response.is_error === true) return [];
  // An Artifact call that lists, reads or describes types publishes nothing.
  if (call.tool_name === 'Artifact' && (input.action ?? 'publish') !== 'publish') return [];
  if (call.tool_name === 'Artifact' && input.asset) return [];
  // An MCP result is a list of content blocks; a connector's JSON answer is the text of one.
  const blocks = Array.isArray(response) ? response : response.content;
  const answers = Array.isArray(blocks) ? blocks.filter(block => block?.type === 'text').map(block => parse(block.text)) : [];
  const urls = [...new Set(urlsIn([response, ...answers]))].filter((url) => !/\/(?:api|oauth)\//.test(new URL(url).pathname));
  const title = short(response.title ?? input.title ?? input.name ?? input.pages?.[0]?.properties?.title) ?? (isLocalPath(input.file_path) ? basename(input.file_path) : null);
  return urls.slice(0, 1).map((url) => ({ kind: kindForUrl(url, publisher.kind), title: title ?? new URL(url).hostname, url, atEpoch, sourceRef }));
}

/** Human-facing files an observer recorded as modified. */
export function productsFromObservation(observation) {
  const files = parse(observation.files_modified);
  if (!Array.isArray(files)) return [];
  return files.flatMap((path, index) => {
    const kind = fileKind(path);
    if (!kind) return [];
    // A generic entry file is named by its folder (…/launch-review/index.html).
    const title = /^index\.\w+$/i.test(basename(path)) ? basename(path.slice(0, -basename(path).length - 1)) || basename(path) : basename(path);
    return [{ kind, title, path, atEpoch: observation.created_at_epoch ?? null, sourceRef: { kind: 'observation', id: observation.id, index } }];
  });
}

export function isWorkProductField(field) {
  return WORK_PRODUCT_FIELDS.has(field) || /_url$/.test(field);
}

/** Work product attached through one work-state entry's fields. `index`
 * counts across the whole entry so the file route can find it again. */
export function productsFromFields(fields, { atEpoch = null, sourceRef = null } = {}) {
  const products = [];
  let index = 0;
  for (const [field, value] of Object.entries(fields ?? {})) {
    if (!isWorkProductField(field)) continue;
    // Work-state fields are plain values, so several products (with titles) arrive as one JSON string.
    const decoded = WORK_PRODUCT_FIELDS.has(field) && typeof value === 'string' && /^\s*[[{]/.test(value) ? parse(value) ?? value : value;
    const values = WORK_PRODUCT_FIELDS.has(field) ? (Array.isArray(decoded) ? decoded : [decoded]) : typeof value === 'string' ? [value] : [];
    for (const value of values) {
      const entry = value && typeof value === 'object' && !Array.isArray(value) ? value : { url: value };
      const url = safeWebUrl(entry.url ?? entry.link);
      const path = isLocalPath(entry.path) ? entry.path : isLocalPath(entry.url) ? entry.url : null;
      const kind = short(entry.kind), title = short(entry.title ?? entry.name);
      const ref = sourceRef && { ...sourceRef, index: index++ };
      if (url) products.push({ kind: kind ?? kindForUrl(url, LEGACY_KINDS[field] ?? 'link'), title: title ?? new URL(url).hostname, url, field, atEpoch, sourceRef: ref });
      else if (path && (kind || fileKind(path))) products.push({ kind: kind ?? fileKind(path), title: title ?? basename(path), path, field, atEpoch, sourceRef: ref });
    }
  }
  return products;
}

// A commit is one entry per sha, a branch one per name, anything else one per link or file.
const productKey = (product) => product.kind === 'commit' && product.sha ? `commit:${product.sha}`
  : product.kind === 'branch' && product.branch ? `branch:${product.repo ?? ''}:${product.branch}` : product.productId ?? product.url ?? product.path;

/** Opaque identity for a recorded local file. The path never enters the shared identity. */
export function localProductId(ref) {
  if (!ref || !['observation', 'work-state', 'deliverable'].includes(ref.kind)
    || typeof ref.device !== 'string' || !ref.device || !/^\d+$/.test(String(ref.row ?? ''))
    || (ref.index !== undefined && (!Number.isSafeInteger(ref.index) || ref.index < 0))) return null;
  return `local_${createHash('sha256').update(JSON.stringify([ref.kind, ref.device, String(ref.row), ref.index ?? 0])).digest('hex')}`;
}

/** Newest first, one entry per commit, branch, link or file. A commit or
 * branch links to GitHub when a push in the same lists sent it there: its
 * branch was pushed at or after it was made, the push left the branch at that
 * commit, or another commit made by the same command was. */
export function mergeProducts(lists, limit = 60) {
  const recorded = lists.flat();
  const resolveSha = commitShaResolver(recorded.flatMap(product => product.kind === 'commit' && product.sha ? [product.sha] : product.heads ?? []));
  const products = recorded.map(product => product.kind === 'commit' && product.sha ? { ...product, sha: resolveSha(product.sha) ?? product.sha } : product);
  products.sort((a, b) => (b.atEpoch ?? 0) - (a.atEpoch ?? 0));
  const pushesByBranch = new Map(), repoByHead = new Map(), repoBySource = new Map();
  for (const product of products) if (product.kind === 'branch' && product.repo) {
    // For any commit time, the newest push either qualifies or no push
    // does. The newest push to a different repo decides whether that match
    // is ambiguous. Exact heads still need every push, even older ones.
    const latest = pushesByBranch.get(product.branch);
    if (!latest) pushesByBranch.set(product.branch, [product]);
    else if (latest.length === 1 && latest[0].repo !== product.repo) latest.push(product);
    for (const head of product.heads ?? []) {
      const sha = resolveSha(head);
      if (sha === null) continue;
      if (!repoByHead.has(sha)) repoByHead.set(sha, new Set());
      repoByHead.get(sha).add(product.repo);
    }
  }
  const sourceKey = (product) => product.sourceRef ? `${product.sourceRef.kind}:${product.sourceRef.id}` : null;
  const pushedAfter = (product) => {
    const repos = new Set((pushesByBranch.get(product.branch) ?? [])
      .filter(push => product.kind === 'branch' || (push.atEpoch ?? 0) >= (product.atEpoch ?? 0)).map(push => push.repo));
    return repos.size === 1 ? [...repos][0] : null;
  };
  const repoOf = (product) => {
    const repos = product.sha ? repoByHead.get(product.sha) : null;
    return product.repo ?? pushedAfter(product) ?? (repos?.size === 1 ? [...repos][0] : null);
  };
  for (const product of products) if (product.kind === 'commit') {
    const source = sourceKey(product), repo = repoOf(product);
    if (!source || !repo) continue;
    if (!repoBySource.has(source)) repoBySource.set(source, new Set());
    repoBySource.get(source).add(repo);
  }
  const unique = new Map();
  for (const product of products) {
    const isGit = product.kind === 'commit' || product.kind === 'branch';
    const sourceRepos = repoBySource.get(sourceKey(product));
    const repo = isGit && !product.repo ? repoOf(product) ?? (product.kind === 'commit' && sourceRepos?.size === 1 ? [...sourceRepos][0] : null) : null;
    const resolved = repo || (isGit && product.repo) ? { ...product, ...(repo ? { repo } : {}), url: gitUrl({ ...product, repo: repo ?? product.repo }) } : product;
    const key = productKey(resolved);
    if (!unique.has(key)) unique.set(key, resolved);
  }
  return [...unique.values()].slice(0, limit);
}

/**
 * A bucket copy the Stop hook made (the worker's `deliverables` table). It
 * opens through the deliverables route for as long as the copy exists, and
 * it supersedes the work-state or observation record of the file it was
 * copied from (`sourcePath`), which stops opening once that file is deleted.
 */
export function productsFromDeliverable(row) {
  if (!Number.isSafeInteger(row?.id) || row.id < 1 || typeof row.bucket_path !== 'string' || !row.bucket_path) return [];
  const name = basename(row.bucket_path);
  return [{
    kind: short(row.kind) ?? fileKind(row.bucket_path) ?? 'file',
    title: short(row.title) ?? name,
    url: `/api/deliverables/${row.id}/${encodeURIComponent(name)}`,
    bucketPath: row.bucket_path,
    sourcePath: typeof row.source_path === 'string' ? row.source_path : null,
    deliverable: true,
    atEpoch: row.created_at_epoch ?? null,
    sourceRef: { kind: 'deliverable', id: row.id },
  }];
}

/** A bucket copy is available while it still exists as a regular file. */
export function bucketFileAvailable(product) {
  if (typeof product?.bucketPath !== 'string' || !product.bucketPath) return false;
  try { return statSync(product.bucketPath).isFile(); }
  catch { return false; }
}
// True when a bucket copy stands in for the record of the file it was copied
// from: the copy is on disk, and the source is gone or has not been written
// since the copy was made. A copy that is missing, or older than the source's
// last write, leaves the source record in place beside it.
export function copyCoversSource(copy, sourcePath) {
  if (typeof copy?.atEpoch !== 'number' || !bucketFileAvailable(copy)) return false;
  try {
    const source = statSync(sourcePath);
    return !source.isFile() || source.mtimeMs <= copy.atEpoch;
  } catch { return true; }
}

/** A local file is served only while it still exists as a regular file. */
export function servableFile(product) {
  if (!product?.path || !fileKind(product.path)) return null;
  try { return statSync(product.path).isFile() ? product.path : null; }
  catch { return null; }
}

// The viewer opens a local file only through the record that names it, so a
// client never supplies a path.
export function fileUrl(product) {
  const ref = product.sourceRef;
  return product.path && ref ? `/api/work-view/file/${ref.kind}/${ref.id}/${ref.index ?? 0}` : null;
}

const FILE_EXTENSION_PATTERN = Object.keys(FILE_KINDS).map((extension) => `files_modified LIKE '%${extension}"%'`).join(' OR ');
const SHELL_TOOL_PREDICATE = `tool_name IN (${Object.keys(SHELL_COMMAND_FIELDS).map((name) => `'${name}'`).join(', ')})`;
const GH_PR_CREATE_PREDICATE = `(tool_input LIKE '%gh %pr %create%' OR tool_input LIKE '%gh %pr %new%')`;
// The server part of an MCP tool name is the person's own connector or plugin
// name (mcp__claude_ai_Notion__…, mcp__notion__…), so match as PUBLISHING_TOOLS does.
const PUBLISHING_PRODUCT_PREDICATE = `(tool_name = 'Artifact' OR tool_name GLOB '*notion-create-pages'
  OR tool_name GLOB '*Claude_Docs__batch' OR tool_name GLOB '*Claude_Docs__create'
  OR tool_name LIKE '%chatgpt_space__create_page' OR tool_name LIKE '%sites__save_version_and_deploy%'
  OR tool_name = 'create_pull_request' OR tool_name GLOB '*__create_pull_request'
  OR tool_name = '${GITHUB_CONNECTOR_PULL_REQUEST_TOOL}'
  OR (${SHELL_TOOL_PREDICATE} AND ${GH_PR_CREATE_PREDICATE}))`;
const GIT_PRODUCT_PREDICATE = `${SHELL_TOOL_PREDICATE} AND tool_input LIKE '%git%' AND tool_input NOT LIKE '%gh pr create%'
  AND (tool_input LIKE '%commit%' OR tool_input LIKE '%push%' OR tool_input LIKE '%checkout %-b%' OR tool_input LIKE '%switch %-c%')`;

const productIndexes = new WeakMap();

function productIndexClauses(database) {
  if (!database) return {};
  let clauses = productIndexes.get(database);
  if (clauses) return clauses;
  clauses = {};
  // These indexes are created by sqlite/tool-uses.ts and SessionStore. Older
  // databases and small fixtures omit them. Inspect once per reader connection;
  // an index on a different column (or a partial index) cannot serve this read.
  for (const [table, index] of [['tool_uses', 'idx_tool_uses_created_at_epoch'], ['observations', 'idx_observations_created']]) {
    const found = database.prepare(`PRAGMA index_list('${table}')`).all()
      .find(row => row.name === index && row.partial === 0);
    if (found && database.prepare(`PRAGMA index_info('${index}')`).all()[0]?.name === 'created_at_epoch') {
      clauses[table] = ` INDEXED BY ${index}`;
    }
  }
  productIndexes.set(database, clauses);
  return clauses;
}

function selectiveProductIndexClauses(database, sinceEpoch, limit) {
  // A broad positive cutoff can be as expensive as an unbounded read: forcing
  // its time index scans/sorts all candidates instead of stopping at LIMIT.
  // Keep the planner when recent IDs are rich in matches. Otherwise compare a
  // bounded time range with the sampled ID scan cost. Only index metadata is
  // cached: range size and match density are rechecked after new commits.
  if (!(sinceEpoch > 0) || !Number.isSafeInteger(limit) || limit <= 0) return {};
  const sampleSize = Math.min(limit, 128);
  const indexes = productIndexClauses(database);
  const selected = {};
  // Publisher and Git queries have independent limits and match densities;
  // a dense lane must not hide the other lane's sparse historical ID scan.
  for (const [lane, table, predicate] of [
    ['publishing', 'tool_uses', PUBLISHING_PRODUCT_PREDICATE],
    ['git', 'tool_uses', GIT_PRODUCT_PREDICATE],
    ['observations', 'observations', FILE_EXTENSION_PATTERN],
  ]) {
    const clause = indexes[table];
    if (!clause) continue;
    const columns = table === 'tool_uses' ? 'tool_name, tool_input, created_at_epoch' : 'files_modified, created_at_epoch';
    let sample;
    try {
      sample = database.prepare(`SELECT COUNT(*) AS sampled,
        COALESCE(SUM(CASE WHEN created_at_epoch >= ? AND (${predicate}) THEN 1 ELSE 0 END), 0) AS matches
        FROM (SELECT ${columns} FROM ${table} ORDER BY id DESC LIMIT ?)
      `).get(sinceEpoch, sampleSize);
    } catch (error) {
      // Match agent-view's safeRead support for older/minimal schemas. The
      // normal read callback still decides how missing content is represented.
      if (/no such (table|column)/i.test(String(error.message))) continue;
      throw error;
    }
    if (sample.matches * 4 >= sample.sampled && sample.sampled > 0) continue;
    const estimatedIdScan = limit * sampleSize / Math.max(1, sample.matches);
    // Sparse publishers can have more than four result pages of unrelated
    // recent activity. An 8K cutoff sent a measured 10.5K-row recent window
    // back through 226K historical payloads (13 seconds from cold storage).
    // Count only covering-index entries, up to the cheaper half of the
    // estimated ID scan; 128K is the maximum estimate for our 2K/128 sample.
    const budget = Math.min(128_000, Math.floor(estimatedIdScan / 2));
    const candidates = database.prepare(`SELECT COUNT(*) AS count FROM (
      SELECT 1 FROM ${table}${clause} WHERE created_at_epoch >= ? LIMIT ?
    )`).get(sinceEpoch, budget + 1).count;
    if (candidates <= budget) selected[lane] = clause;
  }
  return selected;
}

/** Recorded calls and observations that may hold work product since `sinceEpoch`.
 * Git commands are read separately so their volume never crowds out publishers.
 * Pass the reader's database to use its existing time indexes before payload
 * predicates; ID ordering is still applied to the complete matching set. */
export function readProductRecords(read, sinceEpoch, limit = 2000, { database } = {}) {
  const indexes = selectiveProductIndexClauses(database, sinceEpoch, limit);
  const publishingCalls = read(`SELECT id, session_db_id, prompt_number, tool_name, tool_input, tool_response, created_at_epoch FROM tool_uses${indexes.publishing ?? ''}
    WHERE created_at_epoch >= ? AND ${PUBLISHING_PRODUCT_PREDICATE}
    ORDER BY id DESC LIMIT ?`, [sinceEpoch, limit]);
  const gitCalls = read(`SELECT id, session_db_id, prompt_number, tool_name, tool_input, tool_response, created_at_epoch FROM tool_uses${indexes.git ?? ''}
    WHERE created_at_epoch >= ? AND ${GIT_PRODUCT_PREDICATE} AND NOT ${GH_PR_CREATE_PREDICATE}
    ORDER BY id DESC LIMIT ?`, [sinceEpoch, limit]);
  const productCalls = [...publishingCalls, ...gitCalls];
  const productObservations = read(`SELECT id, memory_session_id, prompt_number, files_modified, created_at_epoch FROM observations${indexes.observations ?? ''}
    WHERE created_at_epoch >= ? AND (${FILE_EXTENSION_PATTERN}) ORDER BY id DESC LIMIT ?`, [sinceEpoch, limit]);
  // Bucket copies the Stop hook made; a database from before the table existed has none (safeRead answers []).
  const productDeliverables = read(`SELECT id, project, content_session_id, platform_source, title, kind, source_path, bucket_path, created_at_epoch
    FROM deliverables WHERE created_at_epoch >= ? ORDER BY id DESC LIMIT ?`, [sinceEpoch, limit]);
  return { productCalls, productObservations, productDeliverables };
}

/** The local file one record names at `index`, re-read from that record. */
export function recordedFile(read, kind, id, index, localDeviceId = '') {
  if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(index) || index < 0) return null;
  let products = [];
  if (kind === 'observation') {
    if (!recordedHere(read, 'observations', id, localDeviceId)) return null;
    const row = read('SELECT id, files_modified, created_at_epoch FROM observations WHERE id = ?', [id])[0];
    products = row ? productsFromObservation(row) : [];
  } else if (kind === 'work-state') {
    if (!recordedHere(read, 'work_state_entries', id, localDeviceId)) return null;
    const row = read('SELECT id, fields FROM work_state_entries WHERE id = ?', [id])[0];
    products = row ? productsFromFields(parse(row.fields), { sourceRef: { kind, id } }) : [];
  }
  return servableFile(products.find((product) => product.sourceRef?.index === index)) ?? null;
}

/** A replicated path names the origin's disk, even when that path happens to exist here. */
function recordedHere(read, table, id, localDeviceId) {
  const columns = read(`PRAGMA table_info(${table})`, []);
  // Pre-sync databases have only native rows. Keep their local-file behavior.
  if (!columns.some(column => column.name === 'origin_device_id')) return true;
  const row = read(`SELECT origin_device_id FROM ${table} WHERE id = ?`, [id])[0];
  return !!row && (row.origin_device_id == null || row.origin_device_id === localDeviceId);
}
