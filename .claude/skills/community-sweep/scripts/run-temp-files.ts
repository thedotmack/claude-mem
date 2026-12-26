#!/usr/bin/env bun
/**
 * Keeps the list of everything temporary a community sweep makes, and removes
 * exactly that list when the run ends.
 *
 * Usage: bun run-temp-files.ts <command> <run folder> [args]
 *
 *   temp-dir <run>                    make the run's temp folder (once) and print its path
 *   worktree <run> <name> [<commit>]  make a helper worktree (default origin/main) and print its path
 *   track <run> branch <name>         list a branch you are about to create
 *   track <run> path <absolute path>  list a file or folder you are about to create
 *   clean <run>                       remove everything on the run's list
 *   leftovers <runs folder>           print earlier runs that still have things on their list
 *
 * Things are listed BEFORE they are created, and something that already exists
 * is refused. So whatever is on the list was made by that run, and a later run
 * can clean up after one that crashed without guessing who owns what.
 *
 * The list is `<run>/temp-files.jsonl`, append-only: the last line for a target wins.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

type TemporaryKind = 'temp-dir' | 'worktree' | 'branch' | 'path';
interface ListEntry {
  at: string;
  kind: TemporaryKind;
  target: string;
  state: 'listed' | 'removed';
}

const LIST_FILE_NAME = 'temp-files.jsonl';
const REPOSITORY = 'thedotmack/claude-mem';

function run(command: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    // `git status` on a worktree full of build output outgrows Node's 1 MB default.
    maxBuffer: Infinity,
  }).trim();
}

function succeeds(command: string, args: string[]): boolean {
  try {
    run(command, args);
    return true;
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  const stderr = (error as { stderr?: string }).stderr?.trim();
  return (stderr || (error as Error).message).split('\n')[0]!;
}

function pathExists(path: string): boolean {
  // lstat, so a dangling symlink still counts as something that is there.
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function mainCheckout(): string {
  return dirname(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']));
}

function readList(runFolder: string): ListEntry[] {
  const listFile = join(runFolder, LIST_FILE_NAME);
  if (!existsSync(listFile)) return [];
  const latest = new Map<string, ListEntry>();
  for (const line of readFileSync(listFile, 'utf8').split('\n')) {
    if (!line) continue;
    const entry = JSON.parse(line) as ListEntry;
    latest.set(`${entry.kind} ${entry.target}`, entry);
  }
  return [...latest.values()];
}

function record(runFolder: string, kind: TemporaryKind, target: string, state: ListEntry['state']): void {
  const entry: ListEntry = { at: new Date().toISOString(), kind, target, state };
  appendFileSync(join(runFolder, LIST_FILE_NAME), `${JSON.stringify(entry)}\n`);
}

function makeTempDir(runFolder: string): string {
  const existing = readList(runFolder).find((entry) => entry.kind === 'temp-dir' && entry.state === 'listed');
  if (existing) return existing.target;
  // In the system temp folder, not in the repo: tests that need a folder outside
  // any git repository would otherwise find claude-mem above them. The short
  // name keeps test sockets under macOS's 104-character path limit.
  const folder = mkdtempSync(join(tmpdir(), 'cs-'));
  record(runFolder, 'temp-dir', folder, 'listed');
  return folder;
}

function makeWorktree(runFolder: string, name: string, commit: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`"${name}" is not a plain folder name`);
  const path = join(mainCheckout(), '.claude', 'worktrees', `community-${basename(runFolder)}-${name}`);
  if (pathExists(path)) throw new Error(`${path} already exists`);
  record(runFolder, 'worktree', path, 'listed');
  run('git', ['worktree', 'add', '--detach', path, commit]);
  return path;
}

function track(runFolder: string, kind: string, target: string): void {
  if (kind === 'branch') {
    if (succeeds('git', ['show-ref', '--verify', '--quiet', `refs/heads/${target}`])) {
      throw new Error(`branch ${target} already exists, so this run did not create it`);
    }
    record(runFolder, 'branch', target, 'listed');
    return;
  }
  if (kind !== 'path') throw new Error(`cannot track a "${kind}": use branch or path`);
  if (!isAbsolute(target)) throw new Error(`${target} is not an absolute path`);
  const path = resolve(target);
  if (pathExists(path)) throw new Error(`${path} already exists, so this run did not create it`);
  record(runFolder, 'path', path, 'listed');
}

/** The first process whose current folder is `folder` or inside it. */
function processWorkingIn(folder: string): string | undefined {
  let output: string;
  try {
    output = run('lsof', ['-a', '-d', 'cwd', '-Fpn']);
  } catch (error) {
    // lsof exits 1 when it could not read some process, and still lists the rest.
    output = (error as { stdout?: string }).stdout ?? '';
    if (!output) throw new Error(`could not check what is using it: ${errorText(error)}`);
  }
  const realFolder = realpathSync(folder);
  let pid = '';
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1);
    const cwd = line.startsWith('n') ? line.slice(1) : '';
    if (cwd === realFolder || cwd.startsWith(realFolder + sep)) return pid;
  }
  return undefined;
}

/**
 * Whether nothing is lost when this commit goes: GitHub has it, or it is a merge
 * git would make again by itself (a trial merge of main) from commits GitHub has.
 */
function isRecoverable(commit: string): boolean {
  if (succeeds('gh', ['api', `repos/${REPOSITORY}/commits/${commit}`, '--silent'])) return true;
  const parents = run('git', ['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);
  if (parents.length !== 2) return false;
  try {
    // Exits 1 on a conflict, so a merge someone resolved by hand counts as work.
    const repeatedMerge = run('git', ['merge-tree', '--write-tree', ...parents]);
    return repeatedMerge === run('git', ['rev-parse', `${commit}^{tree}`]) && parents.every(isRecoverable);
  } catch {
    return false;
  }
}

/**
 * Keeps work that would be lost reachable after its worktree or branch is gone,
 * under refs/sweep-saved/<run>/<name>. When GitHub can't be asked, it saves.
 */
function saveUnpushedCommit(runFolder: string, name: string, commit: string): string {
  const alreadySaved = run('git', ['for-each-ref', '--points-at', commit, '--format=%(refname)', 'refs/sweep-saved']);
  if (alreadySaved || isRecoverable(commit)) return '';
  const savedRef = `refs/sweep-saved/${basename(runFolder)}/${name}`;
  run('git', ['update-ref', savedRef, commit]);
  return `, saved its unpushed work as ${savedRef}`;
}

function removeWorktree(runFolder: string, path: string): string {
  const user = processWorkingIn(path);
  if (user) throw new Error(`process ${user} is working in it`);
  let commit = run('git', ['-C', path, 'rev-parse', 'HEAD']);
  // plugin/ is left out: uncommitted changes there are build output (step 3 of the skill).
  const workFiles = ['--', '.', ':(exclude)plugin'];
  if (run('git', ['-C', path, 'status', '--porcelain', ...workFiles])) {
    const index = { GIT_INDEX_FILE: join(runFolder, `${basename(path)}.index`) };
    try {
      run('git', ['-C', path, 'read-tree', 'HEAD'], index);
      run('git', ['-C', path, 'add', '-A', ...workFiles], index);
      const tree = run('git', ['-C', path, 'write-tree'], index);
      commit = run('git', ['-C', path, 'commit-tree', tree, '-p', commit, '-m', `Uncommitted work in ${basename(path)}`]);
    } finally {
      rmSync(index.GIT_INDEX_FILE, { force: true });
    }
  }
  const saved = saveUnpushedCommit(runFolder, basename(path), commit);
  // --force because build output makes the worktree dirty. Git still refuses a locked one.
  run('git', ['worktree', 'remove', '--force', path]);
  return saved;
}

function removeEntry(runFolder: string, entry: ListEntry): string {
  if (entry.kind === 'branch') {
    const ref = `refs/heads/${entry.target}`;
    if (!succeeds('git', ['show-ref', '--verify', '--quiet', ref])) return ' (already gone)';
    const saved = saveUnpushedCommit(runFolder, entry.target, run('git', ['rev-parse', ref]));
    run('git', ['branch', '-D', entry.target]);
    return saved;
  }
  if (!pathExists(entry.target)) return ' (already gone)';
  if (entry.kind === 'worktree') return removeWorktree(runFolder, entry.target);
  if (lstatSync(entry.target).isDirectory()) {
    const user = processWorkingIn(entry.target);
    if (user) throw new Error(`process ${user} is working in it`);
  }
  rmSync(entry.target, { recursive: true, force: true });
  return '';
}

/** Returns how many things could not be removed. */
function clean(runFolder: string): number {
  // Worktrees go first: git won't delete a branch that one still has checked out.
  const order: TemporaryKind[] = ['worktree', 'branch', 'path', 'temp-dir'];
  const listed = readList(runFolder).filter((entry) => entry.state === 'listed');
  listed.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  let kept = 0;
  for (const entry of listed) {
    try {
      const note = removeEntry(runFolder, entry);
      record(runFolder, entry.kind, entry.target, 'removed');
      console.log(`removed ${entry.kind} ${entry.target}${note}`);
    } catch (error) {
      kept += 1;
      console.log(`KEPT ${entry.kind} ${entry.target}: ${errorText(error)}`);
    }
  }
  console.log(`${listed.length - kept} removed, ${kept} kept`);
  return kept;
}

function printLeftovers(runsFolder: string): void {
  for (const runId of readdirSync(runsFolder).sort()) {
    const left = readList(join(runsFolder, runId)).filter((entry) => entry.state === 'listed');
    if (left.length === 0) continue;
    const report = existsSync(join(runsFolder, runId, 'REPORT.md')) ? 'has a report' : 'NO REPORT';
    console.log(`${runId} (${report}): ${left.map((entry) => `${entry.kind} ${entry.target}`).join(', ')}`);
  }
}

function main([command, folder, ...args]: string[]): number {
  if (!command || !folder || !existsSync(folder)) {
    throw new Error('usage: run-temp-files.ts <temp-dir|worktree|track|clean|leftovers> <existing folder> [args]');
  }
  const absoluteFolder = resolve(folder);
  if (command === 'temp-dir') console.log(makeTempDir(absoluteFolder));
  else if (command === 'worktree' && args[0]) console.log(makeWorktree(absoluteFolder, args[0], args[1] ?? 'origin/main'));
  else if (command === 'track' && args[0] && args[1]) track(absoluteFolder, args[0], args[1]);
  else if (command === 'clean') return clean(absoluteFolder) > 0 ? 1 : 0;
  else if (command === 'leftovers') printLeftovers(absoluteFolder);
  else throw new Error(`cannot run "${[command, ...args].join(' ')}"`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(errorText(error));
  process.exitCode = 1;
}
