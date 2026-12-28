import { describe, expect, it } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const codeownersPath = path.join(repoRoot, '.github/CODEOWNERS');
const workflowPath = path.join(repoRoot, '.github/workflows/auto-merge.yml');

const codeownersRaw = readFileSync(codeownersPath, 'utf8');
const workflowRaw = readFileSync(workflowPath, 'utf8');

interface WorkflowStep {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  if?: string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowDoc {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

const workflow = Bun.YAML.parse(workflowRaw) as WorkflowDoc;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (github: unknown, context: unknown, core: { info: (msg: string) => void }) => Promise<void>;

function parseCodeownersEntries(text: string): Array<{ pattern: string; owners: string[]; line: number }> {
  const entries: Array<{ pattern: string; owners: string[]; line: number }> = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const withoutComment = trimmed.replace(/(?<!\\)#.*$/, '').trim();
    if (!withoutComment) return;
    const [pattern, ...owners] = withoutComment.split(/\s+/);
    entries.push({ pattern, owners, line: index + 1 });
  });
  return entries;
}

interface HarnessOptions {
  action?: string;
  actor?: string;
  labelName?: string;
  pr?: Partial<{
    number: number;
    state: string;
    draft: boolean;
    changed_files: number;
    labels: Array<{ name: string }>;
    user: { login: string } | null;
    base: { ref: string; sha: string };
    head: { sha: string; repo: { full_name: string } | null };
  }>;
  permission?: string | 404 | Record<string, string | 404>;
  autoMergeAllowed?: boolean;
  gqlPr?: Partial<{
    id: string;
    isDraft: boolean;
    state: string;
    headRefOid: string;
    autoMergeRequest: { enabledAt: string } | null;
  }>;
  codeownersContent?: string | 404;
  changedFiles?: Array<{ filename: string; previous_filename?: string }>;
}

async function runAutoMergeScript(options: HarnessOptions = {}) {
  const step = workflow.jobs?.['enable-auto-merge']?.steps?.[0];
  const script = String(step?.with?.script ?? '');
  expect(script.length).toBeGreaterThan(100);

  const fn = new AsyncFunction('github', 'context', 'core', script);

  const baseSha = '1'.repeat(40);
  const headSha = '2'.repeat(40);
  const pr = {
    number: 9001,
    state: 'open',
    draft: false,
    changed_files: options.changedFiles?.length ?? 1,
    labels: [],
    user: { login: 'ajsai47' },
    base: { ref: 'main', sha: baseSha },
    head: { sha: headSha, repo: { full_name: 'thedotmack/claude-mem' } },
    ...options.pr,
  };

  const logs: string[] = [];
  const mutations: Array<{ query: string; vars: Record<string, unknown> }> = [];
  const contentRefs: string[] = [];

  const github = {
    rest: {
      repos: {
        async getCollaboratorPermissionLevel(params: { username: string }) {
          const permVal =
            typeof options.permission === 'object' && options.permission !== null
              ? (options.permission[params.username] ?? 'none')
              : (options.permission ?? 'write');
          if (permVal === 404) {
            const err = Object.assign(new Error('Not Found'), { status: 404 });
            throw err;
          }
          return { data: { permission: permVal } };
        },
        async getContent(params: { ref: string }) {
          contentRefs.push(params.ref);
          if (options.codeownersContent === 404) {
            const err = Object.assign(new Error('Not Found'), { status: 404 });
            throw err;
          }
          const content = options.codeownersContent ?? codeownersRaw;
          return { data: { content: Buffer.from(content, 'utf8').toString('base64') } };
        },
      },
      pulls: {
        listFiles: Symbol('listFiles'),
      },
    },
    async paginate() {
      return options.changedFiles ?? [{ filename: 'docs/api.md' }];
    },
    async graphql(query: string, vars: Record<string, unknown>) {
      if (query.includes('enablePullRequestAutoMerge')) {
        mutations.push({ query, vars });
        return {
          enablePullRequestAutoMerge: {
            pullRequest: {
              autoMergeRequest: { enabledAt: '2026-12-28T00:00:00Z', mergeMethod: 'SQUASH' },
            },
          },
        };
      }
      return {
        repository: {
          autoMergeAllowed: options.autoMergeAllowed ?? true,
          pullRequest: {
            id: 'PR_kwDOPng1Jw0001',
            isDraft: false,
            state: 'OPEN',
            headRefOid: pr.head.sha,
            autoMergeRequest: null,
            ...options.gqlPr,
          },
        },
      };
    },
  };

  const context = {
    actor: options.actor ?? pr.user?.login ?? 'ajsai47',
    repo: { owner: 'thedotmack', repo: 'claude-mem' },
    payload: {
      action: options.action ?? 'opened',
      label: options.labelName ? { name: options.labelName } : undefined,
      pull_request: pr,
    },
  };

  const core = {
    info(msg: string) {
      logs.push(msg);
    },
  };

  await fn(github, context, core);
  return { logs, mutations, contentRefs, baseSha, headSha };
}

describe('.github/CODEOWNERS integrity', () => {
  const entries = parseCodeownersEntries(codeownersRaw);

  it('defines anchored rules with @thedotmack and @ajsai47 as code owners', () => {
    expect(entries.length).toBeGreaterThanOrEqual(20);
    for (const entry of entries) {
      expect(entry.pattern.startsWith('/'), `line ${entry.line}: ${entry.pattern}`).toBe(true);
      expect(entry.owners, `line ${entry.line}: ${entry.pattern}`).toContain('@thedotmack');
      expect(entry.owners, `line ${entry.line}: ${entry.pattern}`).toContain('@ajsai47');
    }
  });

  it('every listed path exists in the repository with matching file/directory type', () => {
    const seen = new Set<string>();
    for (const entry of entries) {
      expect(seen.has(entry.pattern), `duplicate pattern: ${entry.pattern}`).toBe(false);
      seen.add(entry.pattern);

      const expectsDirectory = entry.pattern.endsWith('/');
      const relPath = entry.pattern.replace(/^\/+/, '').replace(/\/+$/, '');
      const fullPath = path.join(repoRoot, relPath);
      const stats = statSync(fullPath);

      if (expectsDirectory) {
        expect(stats.isDirectory(), `${entry.pattern} must be a directory`).toBe(true);
      } else {
        expect(stats.isFile(), `${entry.pattern} must be a regular file`).toBe(true);
      }
    }
  });

  it('protects CODEOWNERS itself and all critical high-blast-radius surfaces', () => {
    const patterns = new Set(entries.map(e => e.pattern));
    const required = [
      '/.github/CODEOWNERS',
      '/.github/workflows/',
      '/package.json',
      '/plugin/package.json',
      '/plugin/bun.lock',
      '/scripts/github-tagged-release.mjs',
      '/scripts/build-hooks.js',
      '/scripts/postinstall-allowlist.js',
      '/scripts/check-postinstall-allowlist.js',
      '/src/npx-cli/',
      '/src/launcher/',
      '/src/services/auto-update/',
      '/src/cli/hook-command.ts',
      '/src/services/integrations/',
      '/src/server/auth/',
      '/src/services/sqlite/connection.ts',
      '/src/services/sqlite/SessionStore.ts',
      '/src/storage/sqlite/schema.ts',
    ];
    for (const req of required) {
      expect(patterns.has(req), `missing required CODEOWNERS path: ${req}`).toBe(true);
    }
  });
});

describe('.github/workflows/auto-merge.yml static security guards', () => {
  const job = workflow.jobs?.['enable-auto-merge'];

  it('uses only pull_request (never pull_request_target) and deny-by-default top-level permissions', () => {
    expect(workflow.on).toHaveProperty('pull_request');
    expect(workflow.on).not.toHaveProperty('pull_request_target');
    expect(workflow.permissions).toEqual({});
  });

  it('scopes job permissions strictly to contents:write and pull-requests:write without checking out PR code', () => {
    expect(job?.permissions).toEqual({
      contents: 'write',
      'pull-requests': 'write',
    });
    const uses = (job?.steps ?? []).map(s => s.uses).filter(Boolean);
    expect(uses).toEqual(['actions/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd']);
    expect(workflowRaw).not.toContain('actions/checkout');
  });

  it('guards job execution against forks, drafts, closed PRs, and non-main targets', () => {
    const cond = job?.if ?? '';
    expect(cond).toContain("github.repository == 'thedotmack/claude-mem'");
    expect(cond).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(cond).toContain("github.event.pull_request.base.ref == 'main'");
    expect(cond).toContain('!github.event.pull_request.draft');
    expect(cond).toContain("github.event.pull_request.state == 'open'");
  });

  it('never invokes direct merge or PR approval APIs', () => {
    const script = String(job?.steps?.[0]?.with?.script ?? '');
    expect(script).toContain('enablePullRequestAutoMerge');
    expect(script).not.toContain('pulls.merge');
    expect(script).not.toContain('mergePullRequest');
    expect(script).not.toContain('createReview');
  });
});

describe('.github/workflows/auto-merge.yml runtime behavior', () => {
  it('enables squash auto-merge for a same-repo maintainer PR touching zero CODEOWNERS paths', async () => {
    const res = await runAutoMergeScript({
      changedFiles: [{ filename: 'docs/api.md' }, { filename: 'tests/utils/example.test.ts' }],
    });
    expect(res.mutations).toHaveLength(1);
    expect(res.mutations[0].vars).toEqual({
      pullRequestId: 'PR_kwDOPng1Jw0001',
      expectedHeadOid: res.headSha,
    });
    // Must read CODEOWNERS from the trusted base commit, never the PR head.
    expect(res.contentRefs).toEqual([res.baseSha]);
  });

  it('skips when a maintainer PR touches a CODEOWNERS path and lacks the automerge label', async () => {
    const protectedFiles = [
      '.github/CODEOWNERS',
      '.github/workflows/ci.yml',
      'package.json',
      'plugin/bun.lock',
      'scripts/postinstall-allowlist.js',
      'src/npx-cli/commands/setup.ts',
      'src/launcher/install-launcher.ts',
      'src/services/auto-update/auto-update-apply.ts',
      'src/cli/hook-command.ts',
      'src/services/integrations/AiderInstaller.ts',
      'src/server/auth/auth.ts',
      'src/services/sqlite/SessionStore.ts',
      'src/storage/sqlite/schema.ts',
    ];
    for (const filename of protectedFiles) {
      const res = await runAutoMergeScript({ changedFiles: [{ filename }] });
      expect(res.mutations, `should not auto-enable for ${filename}`).toHaveLength(0);
    }
  });

  it('skips when a PR renames a CODEOWNERS-protected file to an unprotected path', async () => {
    const res = await runAutoMergeScript({
      changedFiles: [{ filename: 'src/cli/moved.ts', previous_filename: 'src/cli/hook-command.ts' }],
    });
    expect(res.mutations).toHaveLength(0);
  });

  it('enables auto-merge on a CODEOWNERS PR when explicitly labeled automerge (rulesets still enforce owner approval)', async () => {
    const res = await runAutoMergeScript({
      action: 'labeled',
      labelName: 'automerge',
      pr: { labels: [{ name: 'automerge' }] },
      changedFiles: [{ filename: '.github/workflows/ci.yml' }],
    });
    expect(res.mutations).toHaveLength(1);
  });

  it('never touches community fork PRs even if labeled automerge and touching zero CODEOWNERS paths', async () => {
    const res = await runAutoMergeScript({
      pr: {
        labels: [{ name: 'automerge' }],
        head: { sha: '2'.repeat(40), repo: { full_name: 'someone-else/claude-mem' } },
      },
      changedFiles: [{ filename: 'docs/api.md' }],
    });
    expect(res.mutations).toHaveLength(0);
  });

  it('skips non-maintainer authors (read, triage, none, or 404) and triage-only labelers', async () => {
    for (const permission of ['read', 'triage', 'none', 404] as const) {
      const res = await runAutoMergeScript({ permission, changedFiles: [{ filename: 'docs/api.md' }] });
      expect(res.mutations, `permission=${permission}`).toHaveLength(0);
    }

    const triageLabeler = await runAutoMergeScript({
      action: 'labeled',
      labelName: 'automerge',
      actor: 'triage-helper',
      pr: { user: { login: 'ajsai47' }, labels: [{ name: 'automerge' }] },
      permission: { ajsai47: 'write', 'triage-helper': 'triage' },
      changedFiles: [{ filename: '.github/workflows/ci.yml' }],
    });
    expect(triageLabeler.mutations).toHaveLength(0);
  });

  it('skips drafts, non-main base branches, and PRs carrying opt-out labels', async () => {
    const draft = await runAutoMergeScript({ pr: { draft: true } });
    expect(draft.mutations).toHaveLength(0);

    const nonMain = await runAutoMergeScript({
      pr: { base: { ref: 'release/publish/v18.0.2', sha: '1'.repeat(40) } },
    });
    expect(nonMain.mutations).toHaveLength(0);

    const optOut = await runAutoMergeScript({
      pr: { labels: [{ name: 'automerge' }, { name: 'do-not-merge' }] },
    });
    expect(optOut.mutations).toHaveLength(0);
  });

  it('skips cleanly when repo auto-merge is disabled or already enabled on the PR', async () => {
    const disabled = await runAutoMergeScript({ autoMergeAllowed: false });
    expect(disabled.mutations).toHaveLength(0);

    const already = await runAutoMergeScript({
      gqlPr: { autoMergeRequest: { enabledAt: '2026-12-28T00:00:00Z' } },
    });
    expect(already.mutations).toHaveLength(0);
  });

  it('fails closed when CODEOWNERS is missing on base, file list is truncated, or head SHA moved', async () => {
    const missingCodeowners = await runAutoMergeScript({ codeownersContent: 404 });
    expect(missingCodeowners.mutations).toHaveLength(0);

    const truncated = await runAutoMergeScript({
      pr: { changed_files: 3500 },
      changedFiles: [{ filename: 'docs/api.md' }],
    });
    expect(truncated.mutations).toHaveLength(0);

    const movedHead = await runAutoMergeScript({
      gqlPr: { headRefOid: '9'.repeat(40) },
    });
    expect(movedHead.mutations).toHaveLength(0);
  });
});
