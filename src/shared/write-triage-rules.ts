import { createHash } from 'node:crypto';

const MUTATIONS = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'write_file', 'edit_file', 'apply_patch',
  'replace', 'apply_diff', 'insert_content', 'search_and_replace',
  'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'create_file',
  'delete_file', 'patch', 'fileedit',
]);
const DISCOVERY = new Set(['glob', 'ls', 'list_dir', 'find_by_name']);
const SHELL = new Set([
  'bash', 'shell', 'sh', 'zsh', 'run_command', 'exec_command', 'run_shell_command', 'terminal', 'powershell',
  'execute_pwsh', // Kiro's native name
]);
const READ = new Set(['read', 'read_file', 'view_file']);

export function isProtectedMutatingTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  if (MUTATIONS.has(lower)) return true;
  // Protect MCP tools whose trailing tool name is a mutating operation (e.g. mcp__filesystem__write_file).
  if (lower.startsWith('mcp__')) {
    const trailing = lower.split('__').pop();
    if (trailing && MUTATIONS.has(trailing)) return true;
  }
  return false;
}

interface ReadContext {
  promptNumber: number;
  cwd?: string | null;
  agentId?: string | null;
  branch?: string | null;
  commitSha?: string | null;
}

export interface WriteTriageEvent extends ReadContext {
  toolName: string;
  toolInput?: unknown;
  toolResponse?: unknown;
}

export interface ReadFingerprint extends ReadContext {
  filePath: string;
  offset: number | null;
  limit: number | null;
  outputHash: string;
}

export interface WriteTriageResult {
  action: 'skip' | 'keep';
  reason?: string;
  readFingerprint: ReadFingerprint | null;
}

// Worker ingestion stringifies the payload, which may already be a JSON string.
function decode(value: unknown): unknown {
  for (let i = 0; i < 2 && typeof value === 'string' && /^\s*[{"\[]/.test(value); i++) {
    try {
      value = JSON.parse(value);
    } catch {
      break;
    }
  }
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const GIT_WRITES = new Set([
  'add', 'commit', 'merge', 'rebase', 'cherry-pick', 'reset', 'checkout', 'switch', 'restore',
  'revert', 'push', 'pull', 'fetch', 'rm', 'mv', 'apply', 'am', 'init', 'clone', 'clean', 'submodule',
  'update-ref', 'gc', 'notes',
]);
const FILE_WRITES = new Set([
  'rm', 'mv', 'cp', 'mkdir', 'rmdir', 'touch', 'chmod', 'chown', 'ln', 'install', 'truncate',
  'dd', 'patch', 'apply_patch', 'tee', 'unzip', 'rsync',
  'remove-item', 'set-content', 'add-content', 'clear-content', 'move-item', 'copy-item',
  'new-item', 'rename-item', 'out-file',
]);
// Commands that change a cluster, a cloud account or running containers.
const DEPLOY_WRITES: Record<string, RegExp> = {
  kubectl: /^(?:apply|create|delete|edit|patch|replace|scale|autoscale|set|expose|run|label|annotate|drain|cordon|uncordon|taint|cp|rollout (?:restart|undo|pause|resume))\b/,
  helm: /^(?:install|upgrade|uninstall|rollback)\b/,
  terraform: /^(?:apply|destroy|import|init|taint|untaint|state (?:mv|rm|push))\b/,
  'docker-compose': /^(?:up|down|build|create|run|rm|start|stop|restart|pull|push)\b/,
};
DEPLOY_WRITES.tofu = DEPLOY_WRITES.terraform;
const DEPLOY_VALUE_FLAGS = /^(?:-[nfp]|--(?:namespace|context|cluster|user|kubeconfig|kube-context|file|project-name|profile|env-file))$/;

const PACKAGE_MANAGERS = new Set([
  'npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'cargo', 'go', 'brew', 'apt', 'apt-get', 'gem', 'composer', 'poetry',
]);
const PACKAGE_WRITES = new Set([
  'install', 'i', 'add', 'remove', 'rm', 'uninstall', 'update', 'upgrade', 'publish', 'init', 'ci',
  'link', 'unlink', 'migrate', 'sync', 'require', 'get', 'lock',
]);

function mutatingGit(args: string[]): boolean {
  let i = 0;
  while (args[i]?.startsWith('-')) {
    // Global options with a separate value, e.g. git -C repo -c key=value commit.
    i += /^(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)$/.test(args[i]) ? 2 : 1;
  }
  const op = args[i];
  const rest = args.slice(i + 1);
  switch (op) {
    case 'stash': return rest[0] !== 'list' && rest[0] !== 'show';
    case 'tag': return rest.length > 0 && !rest.some(arg => arg === '-l' || arg === '--list');
    case 'worktree': return /^(add|lock|move|prune|remove|repair|unlock)$/.test(rest[0]);
    case 'remote': return /^(add|rename|remove|rm|set-head|set-branches|set-url|prune|update)$/.test(rest[0]);
    case 'branch':
      if (rest.some(arg => /^-[a-zA-Z]*[dDmMcCu]|^--(delete|move|copy|set-upstream-to|unset-upstream|edit-description)(=|$)/.test(arg))) return true;
      if (rest.some(arg => /^-[aArvl]*[aArl]|^--(list|all|remotes|contains|no-contains|merged|no-merged|points-at|sort|format)(=|$)/.test(arg))) return false;
      return rest.some(arg => !arg.startsWith('-'));
    case 'config': return !rest.some(arg => /^(--get|--list|-l)$/.test(arg));
    default: return GIT_WRITES.has(op);
  }
}

// curl's short options that take a value: the rest of the word, or the next one.
const CURL_VALUE_FLAGS = 'AbcCdDeEFhHKmoPQrtTuUwxXyYz';

function mutatingCurl(args: string[]): boolean {
  const sends = (method = '') => method !== '' && !/^(?:GET|HEAD|OPTIONS)$/i.test(method);
  for (let i = 0; i < args.length; i++) {
    const long = /^--([\w-]+)(?:=(.*))?$/s.exec(args[i]);
    if (long) {
      if (/^(?:output|remote-name|remote-name-all|data|data-raw|data-binary|data-urlencode|json|form|form-string|upload-file)$/.test(long[1])) return true;
      if (long[1] === 'request' && sends(long[2] ?? args[i + 1])) return true;
      continue;
    }
    if (!/^-\w/.test(args[i])) continue;
    // Options can be joined, with a value at the end: `-sXPOST`, `-sSLo file`, `-d@body`.
    for (let j = 1; j < args[i].length; j++) {
      const flag = args[i][j];
      if (/[OdFT]/.test(flag)) return true;
      if (!CURL_VALUE_FLAGS.includes(flag)) continue;
      const attached = args[i].slice(j + 1);
      if (flag === 'X' && sends(attached || args[i + 1])) return true;
      // `-so /dev/null -w '%{http_code}'` only asks for the status.
      if (flag === 'o' && (attached || args[i + 1]) !== '/dev/null') return true;
      if (!attached) i++;
      break;
    }
  }
  return false;
}

function skipFlaggedWrapper(words: string[], start: number, valueFlags: RegExp, allowAssign = false): number {
  let i = start;
  while (i < words.length) {
    const w = words[i];
    if (w === '--') return i + 1;
    if (allowAssign && /^\w+=/.test(w)) { i++; continue; }
    if (!w.startsWith('-') || w === '-') break;
    i += valueFlags.test(w) ? 2 : 1;
  }
  return i;
}

function mutatingGh(args: string[]): boolean {
  if (args[0] === 'api') {
    return args.some((arg, j) => {
      if (/^(?:-[fF]|--(?:field|raw-field|input)(?:=|$))/.test(arg)) return true;
      const method = /^(?:-X|--method)$/.test(arg) ? args[j + 1] : /^(?:-X=?|--method=)(.+)$/.exec(arg)?.[1];
      return !!method && !/^GET$/i.test(method);
    });
  }
  // `-R owner/repo` can sit before or between the two command words.
  const words = args.filter((arg, j) => !/^(?:-R.*|--repo(?:=.*)?)$/.test(arg) && !/^(?:-R|--repo)$/.test(args[j - 1] ?? ''));
  if (/^(?:run|workflow)$/.test(words[0])) return /^(?:run|rerun|cancel|delete|enable|disable)$/.test(words[1]);
  return /^(?:pr|issue|release|repo|label|gist|secret|variable)$/.test(words[0])
    && /^(?:create|edit|merge|close|reopen|comment|delete|ready|checkout|review|upload|set|clone|fork|sync|rename)$/.test(words[1]);
}

function mutatingFind(args: string[], depth: number): boolean {
  if (args.includes('-delete')) return true;
  for (let i = 0; i < args.length; i++) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[i])) continue;
    const end = args.findIndex((a, j) => j > i && (a === ';' || a === '+'));
    const inner = args.slice(i + 1, end === -1 ? args.length : end);
    if (inner.length && (depth >= 2 || mutatingSegment(inner, depth + 1))) return true;
  }
  return false;
}

// wp-cli verbs that change the database, files or users. Global flags sit
// after the command word, so only words[0..1] matter.
function mutatingWp(args: string[]): boolean {
  const [op, sub] = args;
  switch (op) {
    case 'core': return ['install', 'multisite-convert', 'download', 'update'].includes(sub);
    case 'plugin':
    case 'theme': return /^(?:install|activate|deactivate|update|delete|uninstall|downgrade|auto-updates (?:enable|disable))\b/.test(sub);
    case 'user': return /^(?:create|update|delete|add-role|remove-role|set-role|reset-password|generate|import)\b/.test(sub);
    case 'db': return /^(?:create|drop|reset|import|export|query|repair|optimize)\b/.test(sub);
    case 'option':
    case 'network': return /^(?:update|add|delete|patch)\b/.test(sub)
      || (sub === 'meta' && /^(?:update|add|delete)\b/.test(args[2]));
    case 'search-replace': return !args.includes('--dry-run');
    case 'post':
    case 'term':
    case 'comment': return /^(?:create|update|delete|generate)\b/.test(sub);
    case 'media': return /^(?:import|regenerate|fix-path)\b/.test(sub);
    case 'package': return /^(?:install|update|uninstall)\b/.test(sub);
    case 'rewrite': return /^(?:flush|structure)\b/.test(sub);
    case 'config': return /^(?:create|set|edit)\b/.test(sub);
    default: return op === 'import';
  }
}

function mutatingSegment(words: string[], depth: number): boolean {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^(?:\w+=|(?:if|then|elif|else|do|while|until|!|command|time|nohup|exec|npx|bunx)$)/.test(w)) {
      i++;
    } else if (w === 'sudo') {
      i = skipFlaggedWrapper(words, i + 1, /^-[ugChprt]$/);
    } else if (w === 'env') {
      i = skipFlaggedWrapper(words, i + 1, /^-[uCS]$/, true);
    } else if (w === 'timeout') {
      i = skipFlaggedWrapper(words, i + 1, /^-(?:k|s|-signal|-kill-after)$/);
      if (i < words.length) i++; // duration argument
    } else {
      break;
    }
  }
  const rawExe = words[i]?.split('/').pop();
  if (!rawExe) return false;
  const exe = rawExe.toLowerCase();
  const args = words.slice(i + 1);
  if (FILE_WRITES.has(exe)) return true;
  if (PACKAGE_MANAGERS.has(exe)) {
    if (exe === 'yarn' && args.length === 0) return true;
    if (exe === 'go' && args[0] === 'mod' && args[1] === 'tidy') return true;
    return args.some(arg => PACKAGE_WRITES.has(arg));
  }
  switch (exe) {
    case 'xargs': {
      const next = skipFlaggedWrapper(args, 0, /^-[nLPIEdas]|^--(?:max-args|max-lines|max-procs|replace|eof|delimiter|arg-file|max-chars)$/);
      const inner = args.slice(next);
      return inner.length > 0 && (depth >= 2 || mutatingSegment(inner, depth + 1));
    }
    case 'find': return mutatingFind(args, depth);
    case 'python':
    case 'python3':
      return args[0] === '-m' && /^pip3?$/.test(args[1]) && args.some(arg => PACKAGE_WRITES.has(arg));
    case 'bash':
    case 'sh':
    case 'zsh':
      return /^-[a-zA-Z]*c$/.test(args[0]) && !!args[1] && (depth >= 2 || mutatingCommand(args[1], depth + 1));
    case 'git': return mutatingGit(args);
    case 'sed':
    case 'perl': return args.some(arg => /^(-[a-zA-Z]*i|--in-place(?:=|$))/.test(arg));
    case 'awk':
    case 'gawk': return args.some((arg, j) => arg === '-i' && args[j + 1] === 'inplace');
    case 'tar': return args.some((arg, j) =>
      /^--(?:extract|get|create|append|update|delete)$/.test(arg)
      || (j === 0 && /^[a-zA-Z]*[xcru][a-zA-Z]*$/.test(arg) && !arg.startsWith('-'))
      || /^-[a-zA-Z]*[xcru]/.test(arg));
    case 'curl': return mutatingCurl(args);
    case 'wget': return !args.includes('--spider')
      && !args.some((arg, j) => (arg === '-O' || arg === '--output-document') && args[j + 1] === '-');
    case 'docker': return /^(build|run|rm|stop|start|compose|push|pull)$/.test(args[0]);
    case 'gh': return mutatingGh(args);
    case 'sqlite3': return args.some(arg => /\b(insert|update|delete|alter|create|drop)\b/i.test(arg));
    case 'prisma': return args[0] === 'migrate';
    case 'drizzle-kit': return args[0] === 'push';
    case 'wp': return mutatingWp(args);
    case 'kubectl':
    case 'helm':
    case 'terraform':
    case 'tofu':
    case 'docker-compose':
      return !args.some(arg => /^--dry-run(?:=(?!none)|$)/.test(arg))
        && DEPLOY_WRITES[exe].test(args.slice(skipFlaggedWrapper(args, 0, DEPLOY_VALUE_FLAGS)).join(' '));
    default: return false;
  }
}

// Triage heuristic only. Keep quoted arguments together so a literal pipe or
// redirection in a search pattern does not turn a read into a protected write.
function mutatingCommand(command: string, depth = 0): boolean {
  const tokens = command.match(/\d*>&\d+|(?:\d*|&)>>?\|?|[();&|{}\n]|(?:"[^"]*"|'[^']*'|[^\s"'();&|>{}])+/g) ?? [];
  let words: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^[();&|{}\n]$/.test(token)) {
      if (mutatingSegment(words, depth)) return true;
      words = [];
    } else if (/^(?:\d*|&)>/.test(token)) {
      if (token.includes('>&')) continue;
      if (tokens[++i] !== '/dev/null') return true;
    } else {
      words.push(/^["']/.test(token) ? token.slice(1, -1) : token);
    }
  }
  return mutatingSegment(words, depth);
}

function shellTool(toolName: string): boolean {
  return SHELL.has(toolName.toLowerCase().split(/__|\./).pop()!);
}

function shellCommand(input: unknown): unknown {
  return record(input) ? input.command ?? input.cmd ?? input.CommandLine ?? input.script : input;
}

export function isProtectedMutatingShellCommand(toolName: string, toolInput: unknown): boolean {
  if (!shellTool(toolName)) return false;
  const command = shellCommand(decode(toolInput));
  if (typeof command === 'string') return mutatingCommand(command);
  if (Array.isArray(command) && command.length > 0 && command.every(part => typeof part === 'string')) {
    return mutatingSegment(command, 0);
  }
  return false;
}

export function isProtectedMutatingEvent(toolName: string, toolInput: unknown): boolean {
  return isProtectedMutatingTool(toolName) || isProtectedMutatingShellCommand(toolName, toolInput);
}

const RAW_FAILURE = /\b(?:(?:process\s+)?exited\s+with\s+(?:exit\s+)?(?:code|status)\s+[1-9]\d*|exit code\s+[1-9]\d*|command failed|(?:type|syntax)?error:|fail\s|traceback\b)/i;

function isNonZeroExitCode(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (/^[1-9]\d*$/.test(trimmed)) return true;
    return trimmed === 'error' || trimmed === 'failed' || trimmed === 'failure';
  }
  return false;
}

function failed(output: unknown): boolean {
  if (typeof output === 'string') return RAW_FAILURE.test(output);
  if (Array.isArray(output)) return output.some(failed);
  if (!record(output)) return false;
  return [output.is_error, output.isError, output.is_interrupt, output.isInterrupt, output.interrupted]
    .some(flag => flag === true)
    || output.success === false || output.ok === false
    || [output.exitCode, output.exit_code, output.status].some(isNonZeroExitCode)
    || Boolean(output.error)
    || (typeof output.stderr === 'string' && /error|traceback|exception|failed/i.test(output.stderr))
    || [output.stdout, output.stderr, output.output, output.content, output.text, output.metadata].some(failed);
}

export function hasToolErrorOrFailure(_toolName: string, toolOutput: unknown): boolean {
  return failed(decode(toolOutput));
}

function cleanGit(input: unknown, output: unknown): boolean {
  const command = shellCommand(input);
  if (typeof command !== 'string') return false;
  const cmd = command.trim();
  const status = /^git[ \t]+status(?:[ \t]+(?:-s|--short|--porcelain))?$/.test(cmd);
  if (!status && !/^git[ \t]+diff(?:[ \t]+(?:--stat|--cached))?$/.test(cmd)) return false;

  if (record(output) && (output.stderr || (output.stdout === '' && output.output))) return false;
  const text = record(output) ? output.stdout ?? output.output : output;
  if (typeof text !== 'string') return false;
  return !text.trim() || (status && /^(?:On branch [^\r\n]+\r?\n\s*)?nothing to commit, working tree clean$/i.test(text.trim()));
}

function fingerprint(event: WriteTriageEvent, input: unknown, output: unknown): ReadFingerprint | null {
  if (!record(input) || output == null) return null;
  const filePath = input.file_path ?? input.filePath ?? input.path ?? input.Path ?? input.AbsolutePath;
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  const offset = input.offset ?? input.StartLine ?? null;
  const limit = input.limit ?? input.EndLine ?? null;
  if ((offset !== null && typeof offset !== 'number') || (limit !== null && typeof limit !== 'number')) return null;

  // Normalize object key order without losing array order or whitespace in file content.
  const normalized = typeof output === 'string' ? output : JSON.stringify(output, (_, value) =>
    record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  const { promptNumber, cwd, agentId, branch, commitSha } = event;
  return {
    promptNumber, cwd, agentId, branch, commitSha, filePath, offset, limit,
    outputHash: createHash('sha256').update(normalized).digest('hex'),
  };
}

// Only a successful read can be the predecessor of a duplicate read.
export function evaluateWriteTriageRule(
  event: WriteTriageEvent,
  previousReadFingerprint?: ReadFingerprint | null,
): WriteTriageResult {
  const keep: WriteTriageResult = { action: 'keep', readFingerprint: null };
  if (isProtectedMutatingEvent(event.toolName, event.toolInput)) return keep;
  const name = event.toolName.toLowerCase();
  const output = decode(event.toolResponse);
  if (failed(output)) return keep;
  if (DISCOVERY.has(name)) return { action: 'skip', reason: 'discovery_tool', readFingerprint: null };
  if (shellTool(name) && cleanGit(decode(event.toolInput), output)) {
    return { action: 'skip', reason: 'clean_git', readFingerprint: null };
  }
  if (!READ.has(name)) return keep;
  const readFingerprint = fingerprint(event, decode(event.toolInput), output);
  if (!readFingerprint) return keep;
  const keys = Object.keys(readFingerprint) as (keyof ReadFingerprint)[];
  if (previousReadFingerprint && keys.every(key => previousReadFingerprint[key] === readFingerprint[key])) {
    return { action: 'skip', reason: 'duplicate_read', readFingerprint };
  }
  return { action: 'keep', readFingerprint };
}
