import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// A tag is a moving pointer: `actions/checkout@v4` runs whatever commit that tag names
// when a job starts, while the job that holds a provider secret or publishes a package
// pins everything else it can. The release workflows and the Claude workflow were pinned
// by hand, one file at a time, so this keeps the next `uses:` from arriving as a tag.
//
// The action references come from the parsed document rather than from a line scan, so a
// flow-style step (`- { uses: actions/checkout@v4 }`) is an entry like any other. Only the
// trailing `# v4` comment needs the raw text, because a parser drops comments.

const workflowsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.github/workflows');
const PINNED_USES = /^[^\s@]+@[0-9a-f]{40}$/;
const VERSION_COMMENT = /#\s*v\d/i;

interface WorkflowStep {
  uses?: unknown;
}

interface Workflow {
  jobs?: Record<string, { uses?: unknown; steps?: WorkflowStep[] }>;
}

function workflowFiles(): string[] {
  return readdirSync(workflowsDirectory)
    .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort();
}

function readWorkflow(file: string): Workflow {
  return Bun.YAML.parse(readFileSync(path.join(workflowsDirectory, file), 'utf-8')) as Workflow;
}

/** Every `uses` the document declares, in job and step order. */
function usesIn(document: Workflow): string[] {
  const found: string[] = [];
  for (const job of Object.values(document.jobs ?? {})) {
    // A job that calls a reusable workflow names it at the job level, not in a step.
    if (typeof job.uses === 'string') found.push(job.uses);
    for (const step of job.steps ?? []) {
      if (typeof step.uses === 'string') found.push(step.uses);
    }
  }
  return found;
}

/** The entries the guard rejects: an external action that is not a 40-character commit. */
function unpinned(uses: string[]): string[] {
  return uses.filter(entry => !entry.startsWith('./') && !PINNED_USES.test(entry));
}

describe('every workflow action is pinned to a commit', () => {
  it('parses every workflow and finds the actions they use', () => {
    const parsed = workflowFiles().map(file => ({ file, uses: usesIn(readWorkflow(file)) }));

    // A parse that quietly returned nothing would make the checks below vacuous.
    expect(parsed.length).toBeGreaterThan(5);
    expect(parsed.flatMap(entry => entry.uses).length).toBeGreaterThan(30);
    for (const entry of parsed) expect(entry.uses.length, entry.file).toBeGreaterThan(0);
  });

  it('pins every action to a 40-character commit and leaves local workflows as paths', () => {
    const offenders = workflowFiles().flatMap(file =>
      unpinned(usesIn(readWorkflow(file))).map(uses => `${file}: ${uses}`));

    expect(offenders).toEqual([]);
  });

  it('treats a flow-style step as an action reference, which a line scan would miss', () => {
    const document = Bun.YAML.parse([
      'jobs:',
      '  ci:',
      '    steps:',
      '      - { uses: actions/checkout@v4 }',
      '      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4',
      '',
    ].join('\n')) as Workflow;

    expect(usesIn(document)).toEqual([
      'actions/checkout@v4',
      'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    ]);
    expect(unpinned(usesIn(document))).toEqual(['actions/checkout@v4']);
  });

  it('checks a reusable workflow called at the job level, not only step actions', () => {
    const document = Bun.YAML.parse([
      'jobs:',
      '  local:',
      '    uses: ./.github/workflows/imessage-mac-app.yml',
      '  remote:',
      '    uses: some-owner/some-repo/.github/workflows/release.yml@v1',
      '',
    ].join('\n')) as Workflow;

    expect(unpinned(usesIn(document))).toEqual(['some-owner/some-repo/.github/workflows/release.yml@v1']);
  });

  it('names the version a pinned commit came from', () => {
    const withoutComment: string[] = [];
    for (const file of workflowFiles()) {
      readFileSync(path.join(workflowsDirectory, file), 'utf-8').split(/\r?\n/).forEach((text, index) => {
        const trimmed = text.trim();
        if (!/^(?:-\s*)?uses:/.test(trimmed) || trimmed.includes('uses: ./')) return;
        if (!VERSION_COMMENT.test(trimmed)) withoutComment.push(`${file}:${index + 1}: ${trimmed}`);
      });
    }

    expect(withoutComment).toEqual([]);
  });
});
