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
import { noteLibraryTurn, noteSubagentStart } from '../../../src/cli/library-request.js';
import { deliverableRoots } from '../../../src/cli/deliverables-capture.js';
import { outsideTempDir } from '../../helpers/hermetic.js';
import { spooledEntries, useTempHookSpoolDataDir } from '../../helpers/temp-hook-spool.js';
import { createHash } from 'node:crypto';
import type { LibraryOutputsPayload } from '../../../src/shared/library-outputs.js';
import { resetHookSettingsCacheForTesting } from '../../../src/shared/hook-settings.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];
let tempSpool: ReturnType<typeof useTempHookSpoolDataDir>;
let repo: string;
let outside: string;
let transcriptPath: string;
let elsewhereDir: string | undefined;
const savedEnabled = process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
const savedMedia = process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
const digest = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
async function registrations() {
  return (await spooledEntries('library_outputs')).map(entry => entry.payload as LibraryOutputsPayload);
}

const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'assistant', timestamp: '2026-10-26T20:00:00.000Z', message: { role: 'assistant', content }, ...extra });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' });

/**
 * A repository that ignores .scratch/, with this turn's files already on disk, and the transcript that wrote them.
 * `sidechain` writes the transcript the way Claude Code writes a subagent's own file: isSidechain on every entry.
 */
function makeTurn({ prompt = 'Make me a launch report', sidechain = false }: { prompt?: string; sidechain?: boolean } = {}): void {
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
      work_product: JSON.stringify([{ title: 'Launch notes', path: join(outside, 'notes.md') }, { title: 'Spec', url: 'https://example.com/spec' }]),
      output_pdf: 'out/slides.pdf',
      source_doc: 'src/index.ts',
      summary: 'done',
    },
  };
  const extra = sidechain ? { isSidechain: true, agentId: 'agent-7' } : {};
  writeFileSync(transcriptPath, [
    user(prompt, extra),
    assistant([toolUse('toolu_1', 'Write', { file_path: join(repo, '.scratch', 'report.html'), content: '' })], extra),
    user([toolResult('toolu_1')], extra),
    assistant([toolUse('toolu_2', 'Write', { file_path: join(repo, 'src', 'page.html'), content: '' })], extra),
    user([toolResult('toolu_2')], extra),
    assistant([toolUse('toolu_3', 'Write', { file_path: join(repo, 'src', 'index.ts'), content: '' })], extra),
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
  process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED = 'false';
  resetHookSettingsCacheForTesting();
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
  if (savedMedia === undefined) delete process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED;
  else process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED = savedMedia;
  resetHookSettingsCacheForTesting();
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
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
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

    const entries = (await spooledEntries('library_outputs'));
    expect(entries).toHaveLength(1);
    const payload = entries[0].payload as LibraryOutputsPayload;
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]).toMatchObject({ sourcePath: report, signal:'write', declared: false });
    expect(payload.files[0].contentHash).toBe(digest(report));
  });

  it('registers declared outputs and confirmed writes outside the source tree without copying originals', async () => {
    makeTurn();
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    const result = await summarizeHandler.execute(stopInput());
    expect(result.continue).toBe(true);

    const entries = (await spooledEntries('library_outputs'));
    expect(entries).toHaveLength(1);
    expect(await spooledEntries('summarize')).toHaveLength(1);
    const payload = entries[0].payload as LibraryOutputsPayload;
    expect(payload.contentSessionId).toBe('session-deliverables-1');
    expect(payload.platformSource).toBe('claude');
    const bySource = new Map(payload.files.map(file => [file.sourcePath, file]));
    expect(bySource.get(join(outside,'notes.md'))).toMatchObject({name:'Launch notes',assetType:'text',signal:'declaration'});
    expect(bySource.get(join(repo,'out','slides.pdf'))).toMatchObject({name:'slides.pdf',assetType:'pdf',signal:'declaration'});
    expect(bySource.get(join(repo,'.scratch','report.html'))).toMatchObject({name:'report.html',assetType:'web',signal:'write'});
    expect(payload.files).toHaveLength(3);
    for (const file of payload.files) expect(file.contentHash).toBe(digest(file.sourcePath!));
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  it('is a no-op for a turn that made nothing, and spools nothing when turned off', async () => {
    makeTurn();
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');

    process.env.CLAUDE_MEM_DELIVERABLES_ENABLED = 'false';
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
    expect(await spooledEntries('summarize')).toHaveLength(1);

    delete process.env.CLAUDE_MEM_DELIVERABLES_ENABLED;
    writeFileSync(transcriptPath, [user('Thanks'), assistant([{ type: 'text', text: 'You are welcome.' }]), ''].join('\n'));
    tempSpool.restore();
    tempSpool = useTempHookSpoolDataDir();
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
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

    const [entry] = (await spooledEntries('library_outputs'));
    const payload = entry.payload as LibraryOutputsPayload;
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0].sourcePath).toBe(source);
    expect(payload.files[0].declared).toBe(true);
    expect(payload.files[0].contentHash).toBe(digest(source));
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

    const [payload] = await registrations();
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]).toMatchObject({sourcePath:source,contentHash:digest(source)});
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

    const started = Date.now() - 10;
    noteLibraryTurn({...input, agentId:undefined}, 'Have an agent make the launch report', started);
    noteSubagentStart({...input, hookEventName:'SubagentStart'});
    const child = readFileSync(transcriptPath, 'utf8').trim().split('\n').map(line =>
      ({...JSON.parse(line), sessionId:input.sessionId, timestamp:new Date().toISOString()}));
    writeFileSync(transcriptPath, child.map(row => JSON.stringify(row)).join('\n'));
    await subagentStopHandler.execute(input);

    expect(await spooledEntries('subagent_stop')).toHaveLength(1);
    const [entry] = (await spooledEntries('library_outputs'));
    const payload = entry.payload as LibraryOutputsPayload;
    expect(payload.agentId).toBe('agent-7');
    expect(payload.requestStartedAtEpoch).toBe(started);
    expect(payload.files.map(file => file.name).sort()).toEqual(['Launch notes', 'report.html', 'slides.pdf']);

    // An identically worded new parent request cannot adopt that old launch.
    noteLibraryTurn({...input, agentId:undefined}, 'Have an agent make the launch report', started + 1);
    await subagentStopHandler.execute(input);
    expect(await registrations()).toHaveLength(1);
    noteSubagentStart({...input, hookEventName:'SubagentStart'});
    await subagentStopHandler.execute({...input, agentId:'unrelated'});
    expect(await registrations()).toHaveLength(1);
    noteLibraryTurn({...input, agentId:undefined, cwd:outside}, '<private>private</private>');
    await subagentStopHandler.execute(input);
    expect(await registrations()).toHaveLength(1);
  });

  it('checks Claude’s offered final answer against the latest public native message before reading files', async () => {
    const input = stopInput();
    const file = join(outside, 'offered.custom');
    writeFileSync(file, 'The report');
    const answer = '[Report](' + file + ')';
    const rows = [user('Deliver the report'), assistant([{type:'text',text:answer}], {sessionId:input.sessionId,uuid:'answer-id'})];
    writeFileSync(transcriptPath, rows.join('\n'));
    const {captureDeliverables} = await import('../../../src/cli/deliverables-capture.js');
    await captureDeliverables({...input,lastAssistantMessage:'[Other](/tmp/foreign)'});
    expect(await registrations()).toHaveLength(0);
    await captureDeliverables({...input,lastAssistantMessage:answer});
    expect((await registrations())[0].files[0]).toMatchObject({signal:'attachment',name:'offered.custom'});
    writeFileSync(transcriptPath, [...rows,user('<private>hidden</private>'),rows[1]].join('\n'));
    await captureDeliverables({...input,lastAssistantMessage:answer});
    expect(await registrations()).toHaveLength(1);
  });

  it('copies nothing for a private turn, at Stop and for the turn\'s subagents', async () => {
    makeTurn({ prompt: '<private>Make me a launch report about the layoffs</private>' });
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute(stopInput());
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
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
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  it('copies a declared file only from the checkout or the temp folders, never through a symlink that leads elsewhere', async () => {
    makeTurn();
    // A readable file outside the checkout and the temp folders: the roots come
    // from the production function, minus the checkout, so this test cannot drift
    // from the containment rule it proves.
    const roots = deliverableRoots(repo).filter(root => root !== realpathSync(repo));
    const elsewhere = process.execPath;
    expect(roots.every(root => !realpathSync(elsewhere).startsWith(root + '/'))).toBe(true);
    let symlinked = false;
    try { symlinkSync(elsewhere, join(repo, '.scratch', 'leak.md')); symlinked = true; } catch { /* platform cannot create symlinks */ }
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

    const [entry] = (await spooledEntries('library_outputs'));
    const payload = entry.payload as LibraryOutputsPayload;
    const known = new Map(payload.files.map(file => [file.name, file]));
    expect(known.get('Keys')).toMatchObject({availability:'denied'});
    expect(known.get('Keys')?.sourcePath).toBeUndefined();
    if (symlinked) expect(known.get('Leak')).toMatchObject({availability:'denied'});
    expect(known.get('Report')).toMatchObject({availability:'origin-only'});
    expect(JSON.stringify(payload)).not.toContain(elsewhere);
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
    expect(await spooledEntries('library_outputs')).toHaveLength(0);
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
      const [payload] = await registrations();
      expect(payload).toMatchObject({platformSource:'codex', files:[{name:'Launch brief (v2).pdf',signal:'attachment'}]});
      expect(payload.files[0].contentHash).toBe(digest(file));
      if (remote) expect(JSON.stringify(payload)).not.toContain(file);
      else expect(payload.files[0].sourcePath).toBe(file);
      expect(JSON.stringify(payload)).not.toContain('delivered content');
    });
  }

  it('sends only confirmed file names and version identities to a worker on another host', async () => {
    makeTurn();
    workerHostForTest = 'memory.example.net';
    const { summarizeHandler } = await import('../../../src/cli/handlers/summarize.js');
    await summarizeHandler.execute(stopInput());
    const remote = async () => (await registrations()).flatMap(p => p.files);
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
    expect((await remote()).filter(f => f.name === 'report.html').every(f => f.version === original.version)).toBe(true);
    expect((await remote()).every(file => !file.sourcePath && !file.representation)).toBe(true);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
    expect(await spooledEntries('summarize')).toHaveLength(3);
  });

  it('registers every file from a large turn in bounded chunks', async () => {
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

    const payloads = await registrations();
    expect(payloads).toHaveLength(4);
    expect(payloads.every(payload => payload.files.length <= 50)).toBe(true);
    const files = payloads.flatMap(payload => payload.files);
    expect(new Set(files.map(file => file.outputSlot)).size).toBe(total);
    expect(files).toHaveLength(total);
    expect(existsSync(resolveDeliverablesDir())).toBe(false);
  });

  it('records each missing declaration when every registration failed', async () => {
    const paths = Array.from({length:53}, (_,i) => join(repo, 'missing-'+i+'.odd'));
    writeFileSync(transcriptPath, [user('Attach the agreed outputs'),
      assistant([toolUse('decl', 'work_state_write', {fields:{work_products:paths}})]), user([toolResult('decl')])].join('\n'));
    const {captureDeliverables} = await import('../../../src/cli/deliverables-capture.js');
    await captureDeliverables(stopInput());
    const files = (await registrations()).flatMap(p => p.files);
    expect(files).toHaveLength(53);
    expect(files.every(f => f.availability === 'missing' && !f.sourcePath && !f.representation)).toBe(true);
    expect(await spooledEntries('summarize')).toHaveLength(0);
  });
});
