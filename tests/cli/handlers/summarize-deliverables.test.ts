import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import * as realRuntimeSelector from '../../../src/services/hooks/runtime-selector.js';
import * as realWorkerUtils from '../../../src/shared/worker-utils.js';

const realRuntimeSelectorSnapshot = { ...realRuntimeSelector };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

// The Stop hook spools and exits: no awaited worker call, only the nudge. The worker host is the
// real setting unless a test moves the worker to another machine.
let workerHostForTest: string | null = null;
mock.module('../../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  workerHttpRequest: () => Promise.resolve(new Response('{"status":"draining"}', { status: 202 })),
  getWorkerHost: () => workerHostForTest ?? realWorkerUtilsSnapshot.getWorkerHost(),
}));
mock.module('../../../src/services/hooks/runtime-selector.js', () => ({
  ...realRuntimeSelectorSnapshot,
  resolveRuntimeContext: () => ({ runtime: 'worker' }),
}));

import { codexAdapter } from '../../../src/cli/adapters/codex.js';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { logger } from '../../../src/utils/logger.js';
import { resolveDeliverablesDir } from '../../../src/shared/deliverables.js';
import { resetHookSettingsCacheForTesting } from '../../../src/shared/hook-settings.js';
import { deliverableRoots } from '../../../src/cli/deliverables-capture.js';
import { outsideTempDir } from '../../helpers/hermetic.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';
import type { SpooledDeliverablesPayload } from '../../../src/shared/hook-spool.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;
let repo: string;
let outside: string;
let transcriptPath: string;
let elsewhereDir: string | undefined;
const savedEnabled = process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;

const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'assistant', timestamp: '2026-10-26T20:00:00.000Z', message: { role: 'assistant', content }, ...extra });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' });

/** VS Code opens a Windows folder as `c:\app`, and the agent often writes `C:\app\…`. */
const otherDriveCase = (path: string) => (path[0] === path[0].toUpperCase() ? path[0].toLowerCase() : path[0].toUpperCase()) + path.slice(1);

/**
 * A repository that ignores .scratch/, with this turn's files already on disk, and the transcript that wrote them.
 * `sidechain` writes the transcript the way Claude Code writes a subagent's own file: isSidechain on every entry.
 * `spell` changes how the agent writes the absolute paths of those files.
 */
function makeTurn({ prompt = 'Make me a launch report', sidechain = false, spell = path => path }: { prompt?: string; sidechain?: boolean; spell?: (path: string) => string } = {}): void {
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), '.scratch/\n');
  for (const folder of ['.scratch', 'src', 'out']) mkdirSync(join(repo, folder), { recursive: true });
  writeFileSync(join(repo, '.scratch', 'report.html'), '<h1>Launch report</h1>');
  writeFileSync(join(repo, 'src', 'page.html'), '<p>a component</p>');
  writeFileSync(join(repo, 'src', 'index.ts'), 'export {}');
  writeFileSync(join(repo, 'out', 'slides.pdf'), '%PDF-1.4 slides');
  writeFileSync(join(outside, 'notes.md'), '# Launch notes');
  const workState = {
    list: 'launch',
    fields: {
      task: 'report', status: 'done',
      work_product: JSON.stringify([{ title: 'Launch notes', path: spell(join(outside, 'notes.md')) }, { title: 'Spec', url: 'https://example.com/spec' }]),
      output_pdf: 'out/slides.pdf',
      source_doc: 'src/index.ts',
      summary: 'done',
    },
  };
  const extra = sidechain ? { isSidechain: true, agentId: 'agent-7' } : {};
  writeFileSync(transcriptPath, [
    user(prompt, extra),
    assistant([toolUse('toolu_1', 'Write', { file_path: spell(join(repo, '.scratch', 'report.html')), content: '' })], extra),
    user([toolResult('toolu_1')], extra),
    assistant([toolUse('toolu_2', 'Write', { file_path: spell(join(repo, 'src', 'page.html')), content: '' })], extra),
    user([toolResult('toolu_2')], extra),
    assistant([toolUse('toolu_3', 'Write', { file_path: spell(join(repo, 'src', 'index.ts')), content: '' })], extra),
    user([toolResult('toolu_3')], extra),
    assistant([toolUse('toolu_4', 'mcp__plugin_claude-mem_mcp-search__work_state_write', workState)], extra),
    user([toolResult('toolu_4')], extra),
    assistant([{ type: 'text', text: 'Done.' }], extra),
    '',
  ].join('\n'));
}

function stopInput(extra: Record<string, unknown> = {}) {
  const input = claudeCodeAdapter.normalizeInput({
    session_id: 'session-deliverables-1',
    cwd: repo,
    transcript_path: transcriptPath,
    last_assistant_message: 'Done.',
    ...extra,
  });
  input.platform = 'claude-code';
  return input;
}

beforeEach(() => {
  tempSpool = useTempHookSpoolDataDir();
  repo = mkdtempSync(join(tmpdir(), 'claude-mem-deliverables-repo-'));
  outside = mkdtempSync(join(tmpdir(), 'claude-mem-deliverables-outside-'));
  transcriptPath = join(outside, 'transcript.jsonl');
  delete process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
  workerHostForTest = null;
  loggerSpies = [
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(spy => spy.mockRestore());
  tempSpool.restore();
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
  if (elsewhereDir) {
    rmSync(elsewhereDir, { recursive: true, force: true });
    // Leave nothing in the developer's home: drop ~/.claude-mem-test-runs once it is empty.
    try {
      rmdirSync(dirname(elsewhereDir));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') throw error;
    }
  }
  elsewhereDir = undefined;
  if (savedEnabled === undefined) delete process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
  else process.env.CLAUDE_MEM_DELIVERABLES_ENABLED = savedEnabled;
});

afterAll(() => {
  mock.module('../../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../../src/services/hooks/runtime-selector.js', () => realRuntimeSelectorSnapshot);
});

describe('Stop hook deliverables capture', () => {
  it.each(['file write', 'work-state declaration'])('does not copy an existing file from an unconfirmed %s', async (source) => {
    makeTurn();
    const path = source === 'file write' ? join(repo, '.scratch', 'report.html') : join(outside, 'notes.md');
    const before = readFileSync(path);
    const call = source === 'file write'
      ? toolUse('unfinished', 'Write', { file_path: path, content: 'a replacement that never completed' })
      : toolUse('unfinished', 'work_state_write', { list: 'launch', fields: { work_product: path } });
    writeFileSync(transcriptPath, [user('Replace the old report'), assistant([call]), ''].join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    const result = await summarizeHandler.execute(stopInput());

    expect(result.continue).toBe(true);
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
    expect(readFileSync(path)).toEqual(before);
    expect(await spooledEntries('summarize')).toHaveLength(1);
  });

  it('attributes the copied file to its confirmed revision when a later edit never returns', async () => {
    makeTurn();
    const report = join(repo, '.scratch', 'report.html');
    const abandoned = join(repo, '.scratch', 'abandoned.html');
    writeFileSync(abandoned, '<p>Output from an earlier turn</p>');
    writeFileSync(transcriptPath, [
      user('Make the launch report'),
      assistant([toolUse('completed', 'Write', { file_path: report, content: '<h1>Launch report</h1>' })]),
      user([toolResult('completed')]),
      assistant([toolUse('unfinished-edit', 'Edit', { file_path: report, old_string: 'Launch', new_string: 'Final' })]),
      assistant([toolUse('unfinished-write', 'Write', { file_path: abandoned, content: 'not written' })]),
      '',
    ].join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const entries = (await spooledEntries('deliverables'));
    expect(entries).toHaveLength(1);
    const payload = entries[0].payload as SpooledDeliverablesPayload;
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]).toMatchObject({ sourcePath: report, toolUseId: 'completed', declared: false });
    expect(readFileSync(payload.files[0].bucketPath)).toEqual(readFileSync(report));
  });

  it('copies the turn\'s declared files and its human-openable files outside the source tree into the project bucket, then spools them', async () => {
    makeTurn();
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    const result = await summarizeHandler.execute(stopInput());
    expect(result.continue).toBe(true);

    const entries = (await spooledEntries('deliverables'));
    expect(entries).toHaveLength(1);
    expect(await spooledEntries('summarize')).toHaveLength(1);
    const payload = entries[0].payload as SpooledDeliverablesPayload;
    expect(payload.contentSessionId).toBe('session-deliverables-1');
    expect(payload.platformSource).toBe('claude');
    expect(payload.cwd).toBe(repo);
    expect(payload.project).toBeTruthy();
    expect(payload.errors).toBeUndefined();

    const bySource = new Map(payload.files.map(file => [file.sourcePath, file]));
    // Attached through work_product: any extension, with the agent's title.
    expect(bySource.get(join(outside, 'notes.md'))).toMatchObject({ title: 'Launch notes', kind: 'document', declared: true, list: 'launch', field: 'work_product' });
    // Attached through any field whose value is a file a person opens.
    expect(bySource.get(join(repo, 'out', 'slides.pdf'))).toMatchObject({ title: 'slides.pdf', kind: 'document', declared: true, field: 'output_pdf' });
    // Written into a git-ignored folder: inferred.
    expect(bySource.get(join(repo, '.scratch', 'report.html'))).toMatchObject({ title: 'report.html', kind: 'page', declared: false, toolUseId: 'toolu_1' });
    // A source file is never a deliverable by inference, nor by a field that is not work product.
    expect(bySource.has(join(repo, 'src', 'page.html'))).toBe(false);
    expect(bySource.has(join(repo, 'src', 'index.ts'))).toBe(false);
    expect(payload.files).toHaveLength(3);

    for (const file of payload.files) {
      expect(file.bucketPath.startsWith(resolveDeliverablesDir())).toBe(true);
      expect(file.bucketPath).toMatch(/-[a-f0-9]{8}\.(?:md|pdf|html)$/);
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(readFileSync(file.bucketPath)).toEqual(readFileSync(file.sourcePath));
    }
  });

  it.skipIf(process.platform !== 'win32')('copies the same files when the agent writes their drive letter in the other case', async () => {
    makeTurn({ spell: otherDriveCase });
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const [entry] = await spooledEntries('deliverables');
    const files = (entry.payload as SpooledDeliverablesPayload).files;
    expect(files.map(file => file.title)).toEqual(['Launch notes', 'slides.pdf', 'report.html']);
    expect(files[2].sourcePath).toBe(otherDriveCase(join(repo, '.scratch', 'report.html')));
  });

  it('is a no-op for a turn that made nothing, and spools nothing when turned off', async () => {
    makeTurn();
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    process.env.CLAUDE_MEM_DELIVERABLES_ENABLED = 'false';
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
    expect(await spooledEntries('summarize')).toHaveLength(1);

    delete process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
    writeFileSync(transcriptPath, [user('Thanks'), assistant([{ type: 'text', text: 'You are welcome.' }]), ''].join('\n'));
    tempSpool.restore();
    tempSpool = useTempHookSpoolDataDir();
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('deliverables')).toHaveLength(0);
  });

  it.skipIf(process.platform === 'win32')('copies the declared literal filename instead of its trimmed neighbor', async () => {
    makeTurn();
    const source = join(repo, 'out', 'slides.pdf ');
    const neighbor = source.trimEnd();
    writeFileSync(source, '%PDF-1.4 intended deliverable');
    writeFileSync(neighbor, '%PDF-1.4 unrelated neighbor');
    writeFileSync(transcriptPath, [
      user('Attach the exact file I requested'),
      assistant([toolUse('toolu_literal', 'Write', { file_path: source, content: '' })]),
      user([toolResult('toolu_literal')]),
      assistant([toolUse('toolu_attach', 'work_state_write', { fields: { work_product: { path: source } } })]),
      user([toolResult('toolu_attach')]),
      '',
    ].join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const [entry] = (await spooledEntries('deliverables'));
    const payload = entry.payload as SpooledDeliverablesPayload;
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0].sourcePath).toBe(source);
    expect(payload.files[0].declared).toBe(true);
    expect(readFileSync(payload.files[0].bucketPath, 'utf8')).toBe('%PDF-1.4 intended deliverable');
  });

  it.skipIf(process.platform === 'win32')('does not infer a different file by trimming a captured Write path', async () => {
    makeTurn();
    const source = join(repo, '.scratch', 'report.html ');
    writeFileSync(source, 'the file the tool actually wrote');
    writeFileSync(transcriptPath, [
      user('Write the requested file'),
      assistant([toolUse('toolu_literal', 'Write', { file_path: source, content: '' })]),
      user([toolResult('toolu_literal')]),
      '',
    ].join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    // The literal extension is not a recognized work-product kind. Its .html
    // neighbor was not written this turn and must not be copied in its place.
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  it('records a subagent\'s deliverables from its own transcript at SubagentStop, whose entries are all sidechain', async () => {
    makeTurn({ sidechain: true });
    const mainTranscript = join(outside, 'main.jsonl');
    writeFileSync(mainTranscript, [user('Have an agent make the launch report'), assistant([toolUse('toolu_a', 'Agent', { prompt: 'Make the launch report' })]), ''].join('\n'));
    const { subagentStopHandler } = await import('../../../src/cli/handlers/subagent-stop.js');
    const input = claudeCodeAdapter.normalizeInput({
      session_id: 'session-deliverables-1', cwd: repo, agent_id: 'agent-7', agent_type: 'general-purpose',
      transcript_path: mainTranscript, agent_transcript_path: transcriptPath,
    });
    input.platform = 'claude-code';

    await subagentStopHandler.execute(input);

    expect(await spooledEntries('subagent_stop')).toHaveLength(1);
    const [entry] = (await spooledEntries('deliverables'));
    const payload = entry.payload as SpooledDeliverablesPayload;
    expect(payload.agentId).toBe('agent-7');
    expect(payload.files.map(file => file.title).sort()).toEqual(['Launch notes', 'report.html', 'slides.pdf']);
  });

  it('copies nothing for a private turn, at Stop and for the turn\'s subagents', async () => {
    makeTurn({ prompt: '<private>Make me a launch report about the layoffs</private>' });
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);

    // The session's current prompt is private; the subagent's own transcript is scanned only when it is not.
    makeTurn({ sidechain: true });
    const mainTranscript = join(outside, 'main.jsonl');
    writeFileSync(mainTranscript, [user('<private>Have an agent write the severance letters</private>'), assistant([{ type: 'text', text: 'On it.' }]), ''].join('\n'));
    const { subagentStopHandler } = await import('../../../src/cli/handlers/subagent-stop.js');
    const input = claudeCodeAdapter.normalizeInput({
      session_id: 'session-deliverables-1', cwd: repo, agent_id: 'agent-7', agent_type: 'general-purpose',
      transcript_path: mainTranscript, agent_transcript_path: transcriptPath,
    });
    input.platform = 'claude-code';
    await subagentStopHandler.execute(input);
    expect(await spooledEntries('subagent_stop')).toHaveLength(1);
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  it('copies a declared file only from the checkout or the temp folders, never through a symlink that leads elsewhere', async () => {
    makeTurn();
    // A readable file outside the checkout and the temp folders: the roots come
    // from the production function, minus the checkout, so this test cannot drift
    // from the containment rule it proves.
    const roots = deliverableRoots(repo).filter(root => root !== realpathSync(repo));
    elsewhereDir = outsideTempDir('claude-mem-deliverables-elsewhere', roots);
    const elsewhere = join(elsewhereDir, 'package.json');
    writeFileSync(elsewhere, '{"name":"outside-the-roots"}\n');
    expect(existsSync(elsewhere)).toBe(true);
    let symlinked = false;
    try { symlinkSync(elsewhere, join(repo, '.scratch', 'leak.md')); symlinked = true; } catch { /* no symlinks on this host */ }
    const workState = { list: 'launch', fields: { task: 'report', status: 'done', work_product: JSON.stringify([{ title: 'Keys', path: elsewhere }, { title: 'Leak', path: '.scratch/leak.md' }, { title: 'Report', path: '.scratch/report.html' }]) } };
    writeFileSync(transcriptPath, [
      user('Make me a launch report'),
      assistant([toolUse('toolu_4', 'mcp__plugin_claude-mem_mcp-search__work_state_write', workState)]),
      user([toolResult('toolu_4')]),
      assistant([{ type: 'text', text: 'Done.' }]),
      '',
    ].join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const [entry] = (await spooledEntries('deliverables'));
    const payload = entry.payload as SpooledDeliverablesPayload;
    expect(payload.files.map(file => file.title)).toEqual(['Report']);
    const refused = (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .filter(call => String(call[1]).includes('outside the checkout and the temp folders'))
      .map(call => (call[2] as { path: string }).path);
    expect(refused).toEqual(symlinked ? [elsewhere, join(repo, '.scratch', 'leak.md')] : [elsewhere]);
  });

  it('copies nothing when the session transcript, which carries the turn\'s prompt, cannot be read', async () => {
    makeTurn({ sidechain: true });
    const { subagentStopHandler } = await import('../../../src/cli/handlers/subagent-stop.js');
    const input = claudeCodeAdapter.normalizeInput({
      session_id: 'session-deliverables-1', cwd: repo, agent_id: 'agent-7', agent_type: 'general-purpose',
      transcript_path: join(outside, 'missing-main.jsonl'), agent_transcript_path: transcriptPath,
    });
    input.platform = 'claude-code';
    await subagentStopHandler.execute(input);
    expect(await spooledEntries('subagent_stop')).toHaveLength(1);
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  for (const remote of [false, true]) {
    it(`records a file offered by a native Codex Stop on a ${remote ? 'remote' : 'local'} worker`, async () => {
      const file = join(outside, 'Launch brief (v2).pdf');
      writeFileSync(file, 'delivered content');
      const row = (type: string, payload: unknown) => JSON.stringify({ timestamp: '2026-11-03T17:00:00Z', type, payload });
      const prompt = row('response_item', { type:'message', role:'user', content:[{type:'input_text',text:'Finish the brief'}] });
      const reply = row('response_item', { type:'message', role:'assistant', phase:'final_answer', content:[
        {type:'output_text',text:`[Brief](<sandbox:${file}> "Download the brief")`},
      ] });
      writeFileSync(transcriptPath, [row('session_meta',{id:'codex-release',cwd:repo}), row('event_msg',{type:'task_started',turn_id:'turn-1'}), prompt, reply].join('\n'));
      if (remote) workerHostForTest = 'memory.example.net';
      const input = codexAdapter.normalizeInput({session_id:'codex-release', turn_id:'turn-1', cwd:repo, transcript_path:transcriptPath, hook_event_name:'Stop', last_assistant_message:'The brief is ready.'});
      input.platform = 'codex';
      const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
      await summarizeHandler.execute(input);
      if (remote) {
        const [entry] = await spooledEntries('remote_deliverables');
        expect(entry?.payload).toMatchObject({platformSource:'codex', files:[{name:'Launch brief (v2).pdf'}]});
        expect(JSON.stringify(entry.payload)).not.toContain(file);
        expect(JSON.stringify(entry.payload)).not.toContain('delivered content');
      } else {
        const [entry] = await spooledEntries('deliverables');
        const payload = entry?.payload as SpooledDeliverablesPayload;
        expect(payload).toMatchObject({platformSource:'codex', files:[{sourcePath:file, toolUseId:null}]});
        expect(readFileSync(payload.files[0].bucketPath,'utf8')).toBe('delivered content');
      }
    });
  }

  it('sends only confirmed file names and version identities to a worker on another host', async () => {
    makeTurn();
    workerHostForTest = 'memory.example.net';
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute(stopInput());
    const remote = async () => (await spooledEntries('remote_deliverables')).flatMap(entry => entry.kind === 'remote_deliverables' ? entry.payload.files : []);
    const files = await remote();
    expect(files.map(f => f.name).sort()).toEqual(['notes.md','report.html','slides.pdf']);
    expect(JSON.stringify(files)).not.toContain(repo);
    expect(JSON.stringify(files)).not.toContain(outside);
    expect(JSON.stringify(files)).not.toContain('Launch report');
    const report = join(repo,'.scratch','report.html');
    const original = files.find(f => f.name === 'report.html')!;
    writeFileSync(report,'<h1>Launch report</h1>');
    await summarizeHandler.execute(stopInput());
    expect((await remote()).filter(f => f.name === 'report.html').every(f => f.version === original.version)).toBe(true);
    writeFileSync(report,'<h1>Revised report</h1>');
    await summarizeHandler.execute(stopInput());
    expect((await remote()).some(f => f.name === 'report.html' && f.version !== original.version)).toBe(true);
    expect(await spooledEntries('deliverables')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
    expect(await spooledEntries('summarize')).toHaveLength(3);
  });

  it.skipIf(process.platform !== 'win32')('sends one identity for a file the turn names with both drive letter cases', async () => {
    makeTurn();
    const report = join(repo, '.scratch', 'report.html');
    writeFileSync(transcriptPath, [
      user('Make me a launch report'),
      assistant([toolUse('toolu_1', 'Write', { file_path: otherDriveCase(report), content: '' })]),
      user([toolResult('toolu_1')]),
      assistant([toolUse('toolu_2', 'work_state_write', { list: 'launch', fields: { work_product: report } })]),
      user([toolResult('toolu_2')]),
      '',
    ].join('\n'));
    workerHostForTest = 'memory.example.net';
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const files = (await spooledEntries('remote_deliverables')).flatMap(entry => entry.kind === 'remote_deliverables' ? entry.payload.files : []);
    expect(files.map(file => file.name)).toEqual(['report.html', 'report.html']);
    expect(files[1].version).toBe(files[0].version);
  });

  it('treats a loopback worker URL as another host only when an ingest token is set (#7432)', async () => {
    const hookSettings = await import('../../../src/shared/hook-settings.js');
    const { captureDeliverables } = await import('../../../src/cli/deliverables-capture.js');
    const configured = hookSettings.loadFromFileOnce();
    for (const [ingestToken, kind] of [['', 'deliverables'], ['token', 'remote_deliverables']] as const) {
      makeTurn();
      const settings = spyOn(hookSettings, 'loadFromFileOnce').mockReturnValue({ ...configured,
        CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:37700', CLAUDE_MEM_WORKER_INGEST_TOKEN: ingestToken });
      try { captureDeliverables(stopInput()); } finally { settings.mockRestore(); }
      expect(await spooledEntries(kind)).toHaveLength(1);
    }
    expect(await spooledEntries('deliverables')).toHaveLength(1);
  });

  it('honors explicit http transport for a loopback worker URL when capturing deliverables', async () => {
    makeTurn();
    const savedUrl = process.env.CLAUDE_MEM_WORKER_URL;
    const savedTransport = process.env.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT;
    process.env.CLAUDE_MEM_WORKER_URL = 'http://127.0.0.1:37777';
    process.env.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT = 'http';
    resetHookSettingsCacheForTesting();
    try {
      const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
      await summarizeHandler.execute(stopInput());
      expect(await spooledEntries('deliverables')).toHaveLength(0);
      const [entry] = await spooledEntries('remote_deliverables');
      const files = (entry?.payload as { files: Array<{ name: string }> } | undefined)?.files ?? [];
      expect(files.map(file => file.name)).toContain('report.html');
      expect(JSON.stringify(entry?.payload)).not.toContain(repo);
    } finally {
      if (savedUrl === undefined) delete process.env.CLAUDE_MEM_WORKER_URL;
      else process.env.CLAUDE_MEM_WORKER_URL = savedUrl;
      if (savedTransport === undefined) delete process.env.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT;
      else process.env.CLAUDE_MEM_HOOK_SPOOL_TRANSPORT = savedTransport;
      resetHookSettingsCacheForTesting();
    }
  });

  it('sends only names to a worker on another host even when entries travel by filesystem', async () => {
    const hookSettings = await import('../../../src/shared/hook-settings.js');
    const { captureDeliverables } = await import('../../../src/cli/deliverables-capture.js');
    makeTurn();
    workerHostForTest = 'memory.example.net';
    const settings = spyOn(hookSettings, 'loadFromFileOnce').mockReturnValue({ ...hookSettings.loadFromFileOnce(),
      CLAUDE_MEM_HOOK_SPOOL_TRANSPORT: 'filesystem' });
    try { captureDeliverables(stopInput()); } finally { settings.mockRestore(); }
    expect(await spooledEntries('remote_deliverables')).toHaveLength(1);
    expect(await spooledEntries('deliverables')).toHaveLength(0);
  });

  it('copies the first 50 files of an over-full turn and reports the rest within the remote schema\'s bound', async () => {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, '.gitignore'), '.scratch/\n');
    mkdirSync(join(repo, '.scratch'));
    const lines = [user('Render every slide as an image')];
    const total = 50 + 128 + 1;
    for (let i = 0; i < total; i++) {
      const file = join(repo, '.scratch', `slide-${String(i).padStart(3, '0')}.png`);
      writeFileSync(file, `png ${i}`);
      lines.push(assistant([toolUse(`toolu_${i}`, 'Write', { file_path: file, content: '' })]), user([toolResult(`toolu_${i}`)]));
    }
    lines.push(assistant([{ type: 'text', text: 'Done.' }]), '');
    writeFileSync(transcriptPath, lines.join('\n'));
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    await summarizeHandler.execute(stopInput());

    const [entry] = (await spooledEntries('deliverables'));
    const payload = entry.payload as SpooledDeliverablesPayload;
    expect(payload.files).toHaveLength(50);
    expect(payload.files.map(file => file.title)).toEqual(Array.from({ length: 50 }, (_, i) => `slide-${String(i).padStart(3, '0')}.png`));
    expect(payload.errors).toHaveLength(128);
    expect(payload.errors!.slice(0, 127).every(failure => failure.error.includes('over the 50-file limit'))).toBe(true);
    expect(payload.errors!.at(-1)).toEqual({ sourcePath: '', error: '2 more files were not copied; the hook log names each one' });
    // The event is one a remote worker would accept, so the 50 records are never lost to the error list.
    const { remoteSpoolEnvelopeSchema } = await import('../../../src/shared/hook-spool-remote.js');
    expect(remoteSpoolEnvelopeSchema.safeParse({ protocolVersion: 1, entry }).success).toBe(true);
  });
});
