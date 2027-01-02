import { describe, expect, it } from 'bun:test';
import { extractTranscriptFileActivityFromJsonl } from '../../src/shared/deliverables-transcript.js';

// Native rollout shapes from the transcript-watch Codex fixture and the prompt importer's response-item reader.
const timestamp = '2026-11-04T11:00:00Z';
const row = (type: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp, type, payload });
const user = (text: string) => row('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const answer = (text: string, phase = 'final_answer') => row('response_item', { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] });
const turn = (id: string) => row('event_msg', { type: 'task_started', turn_id: id });
const result = (call_id: string, output: string) => row('response_item', { type: 'custom_tool_call_output', call_id, output });
const call = (id: string, name = 'apply_patch') => row('response_item', { type: 'custom_tool_call', call_id: id, name,
  input: '*** Begin Patch\n*** Add File: unconfirmed.png\n+data\n*** End Patch' });
const scan = (rows: string[], turnId = 'my-turn') => extractTranscriptFileActivityFromJsonl(rows.join('\n'), { codexTurnId: turnId });

describe('Codex native Stop deliverables', () => {
  it.each([
    ['[Report](sandbox:/workspace/report(v2).pdf)', '/workspace/report(v2).pdf'],
    ['[Report](/workspace/report(v2(final)).pdf)', '/workspace/report(v2(final)).pdf'],
    ['[Report](/workspace/report\\(v2\\).pdf)', '/workspace/report(v2).pdf'],
    ['[Report](/workspace/report\\).pdf)', '/workspace/report).pdf'],
    ['[Report](/workspace/report.pdf "Download the report")', '/workspace/report.pdf'],
    ["[Report](/workspace/report.pdf 'Download the report')", '/workspace/report.pdf'],
    ['[Report](/workspace/report.pdf (Download the report))', '/workspace/report.pdf'],
    ['[Report](<sandbox:/workspace/report (v2).pdf> "Download the report")', '/workspace/report (v2).pdf'],
    ['[Report](C:\\workspace\\report.pdf)', 'C:\\workspace\\report.pdf'],
    ['[Report](C:\\Users\\me\\.codex\\out\\report.pdf)', 'C:\\Users\\me\\.codex\\out\\report.pdf'],
    ['[Report](C:\\work\\_build\\report.pdf)', 'C:\\work\\_build\\report.pdf'],
    ['[Report](<C:\\work\\-drafts\\report (v2).pdf> "Download")', 'C:\\work\\-drafts\\report (v2).pdf'],
    ['[Report](C:\\proj\\(v2)\\report.pdf)', 'C:\\proj\\(v2)\\report.pdf'],
    ['[Report](/workspace/report%28v2%29.pdf)', '/workspace/report(v2).pdf'],
  ])('retains the complete destination of %s', (link, path) => {
    expect(scan([turn('my-turn'), user('Make my report'), answer(link)]).writes.map(write => write.path)).toEqual([path]);
  });

  it('does not infer a file from an incomplete link before a valid one', () => {
    const links = [
      '[Unbalanced](/workspace/report(v2.pdf)',
      '[Unclosed title](/workspace/report.pdf "Download)',
      '[Unterminated angle](</workspace/report.pdf)',
      '[Valid](/workspace/final.pdf)',
    ].join('\n');
    expect(scan([turn('my-turn'), user('Make my report'), answer(links)]).writes.map(write => write.path)).toEqual(['/workspace/final.pdf']);
  });

  it('keeps only acknowledged patch outputs and explicitly linked final files in the matching turn', () => {
    const batch = [
      turn('old-turn'), user('Older work'), answer('[Old](/tmp/old.pdf)'),
      turn('my-turn'), user('Make my board'), call('patch'),
      result('patch', JSON.stringify({ output:'Success. Updated the following files:\nA board.png\nM map.pdf\nD old.png', metadata:{exit_code:0} })),
      call('incomplete'), call('failed'), result('failed','Failed to apply patch'), result('other','Success. Updated the following files:\nM other.pdf'),
      call('shell','exec_command'), result('shell','Success. Updated the following files:\nA shell.pdf'),
      answer('[Draft](/tmp/in-progress.png)','commentary'),
      answer('[Final](sandbox:/tmp/final%20board.pdf) [Site](https://example.com/) <private>[omit](/tmp/personal.png)</private>'),
    ];
    const data = scan(batch);
    expect(data.promptSeen).toBe(true);
    expect(data.privateTurn).toBe(false);
    expect(data.writes.map(w => [w.path, w.toolUseId])).toEqual([
      ['board.png','patch'], ['map.pdf','patch'], ['/tmp/final board.pdf',null],
    ]);
    expect(scan(batch,'a-different-turn').writes).toEqual([]);
  });
  describe('patches Codex records itself', () => {
    const added = { type: 'add', content: '' };
    const updated = { type: 'update', unified_diff: '', move_path: null as string | null };
    const item = (id: string, changes: object, status = 'completed', turn_id = 'my-turn') =>
      row('event_msg', { type: 'item_completed', turn_id, item: { type: 'FileChange', id, changes, status } });
    const end = (call_id: string, changes: object, status = 'completed') =>
      row('event_msg', { type: 'patch_apply_end', call_id, turn_id: 'my-turn', success: status === 'completed', changes, status });
    const found = (...rows: string[]) => scan([turn('my-turn'), user('Make a page'), ...rows]).writes.map(write => [write.path, write.toolUseId]);

    it('finds the files of a patch made from code mode, where only the exec call is written down', () => {
      expect(found(
        call('code', 'exec'),
        item('exec-1', { '/work/page.html': added, '/work/map.svg': updated }),
        item('exec-2', { '/work/draft.html': { ...updated, move_path: '/work/final.html' }, '/work/old.csv': { type: 'delete', content: '' } }),
        result('code', 'Script completed'),
      )).toEqual([['/work/page.html', 'exec-1'], ['/work/map.svg', 'exec-1'], ['/work/final.html', 'exec-2']]);
    });

    it('finds the files when the text result starts with the exit code', () => {
      expect(found(call('patch'), end('patch', { '/work/docs/page.html': added }),
        result('patch', 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nA page.html\n')))
        .toEqual([['/work/docs/page.html', 'patch']]);
    });

    it('takes the full path when the text result names the same file by a relative one', () => {
      expect(found(call('patch'), end('patch', { '/work/docs/page.html': added }), result('patch', 'Success. Updated the following files:\nA page.html')))
        .toEqual([['/work/docs/page.html', 'patch']]);
    });

    it('leaves out patches that failed or were declined, other turns and private ones', () => {
      const page = { '/work/page.html': added };
      expect(found(item('1', page, 'failed'), item('2', page, 'declined'), end('3', page, 'failed'), end('4', page, 'declined'))).toEqual([]);
      const old = [turn('old'), user('Older work'), item('1', page, 'completed', 'old')];
      expect(scan([...old, turn('my-turn'), user('Make a page')]).writes).toEqual([]);
      expect(scan([turn('my-turn'), user('<private>Make a page</private>'), item('1', page)])).toMatchObject({ privateTurn: true, writes: [] });
    });
  });
  it('never attributes an ambiguous completion to a newer prompt or task', () => {
    const completed = (turn_id?: string, file = 'stale') => row('event_msg', {
      type: 'task_complete', turn_id, last_agent_message: `[Download](/tmp/${file}.pdf)`,
    });
    const old = [turn('old'), user('first'), completed('old')];
    expect(scan([...old, turn('my-turn'), user('second'), completed('my-turn', 'current'), completed()]).writes)
      .toMatchObject([{ path: '/tmp/current.pdf' }]);
    expect(extractTranscriptFileActivityFromJsonl([...old, user('second'), completed()].join('\n')).writes).toEqual([]);
    expect(scan([turn('old'), row('event_msg', { type: 'turn_aborted', turn_id: 'old' }), turn('my-turn'), user('new'), completed()]).writes).toEqual([]);
    expect(scan([user('first'), answer('first'), user('second'), completed('old')], 'old').writes).toEqual([]);
    expect(extractTranscriptFileActivityFromJsonl([user('legacy'), completed(undefined, 'initial')].join('\n')).writes)
      .toMatchObject([{ path: '/tmp/initial.pdf' }]);
  });

  it('applies prompt privacy and late turn identity to deliverables as well', () => {
    const identity = row('turn_context', { turn_id: 'my-turn' });
    const link = answer('[Report](/workspace/report.pdf)');
    const privatePrompt = '<private>new</private>';
    expect(scan([user(privatePrompt), identity, link])).toMatchObject({ privateTurn: true, writes: [] });
    expect(scan([user('public'), identity, link]).writes).toHaveLength(1);
    expect(scan([turn('my-turn'), user('public'), row('event_msg', { type: 'user_message', message: privatePrompt }), link]).writes).toEqual([]);
    expect(scan([turn('my-turn'), user('build'), call('patch'), row('event_msg', { type: 'user_message', message: 'build' }),
      result('patch', 'Success. Updated the following files:\nA report.pdf')]).writes).toHaveLength(1);
  });
  it('keeps the files of the whole turn when a message is sent while Codex works', () => {
    const patched = (id: string, file: string) => [call(id), result(id, `Success. Updated the following files:\nA ${file}`)];
    const paths = (rows: string[]) => scan(rows).writes.map(write => write.path);
    const end = row('event_msg', { type: 'task_complete', turn_id: 'my-turn', last_agent_message: '[Map](/tmp/map.pdf)' });
    const earlier = [turn('old'), user('Older work'), ...patched('0', 'old.html')];
    expect(paths([...earlier, turn('my-turn'), user('Make a page'), ...patched('1', 'page.html'), user('And a chart'), ...patched('2', 'chart.svg'), end]))
      .toEqual(['page.html', 'chart.svg', '/tmp/map.pdf']);
  });
  it('starts a new turn at the next message once an answered turn has no task events', () => {
    const patched = (id: string, file: string) => [call(id), result(id, `Success. Updated the following files:\nA ${file}`)];
    const context = (id: string) => row('turn_context', { turn_id: id });
    const answered = row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] });
    const next = [user('Make a chart'), context('next'), ...patched('2', 'chart.svg')];
    expect(scan([context('old'), user('Make a page'), ...patched('1', 'page.html'), answered, ...next], 'next').writes.map(write => write.path)).toEqual(['chart.svg']);
  });
  it('leaves out what a private message asked for and the files made before it, which it can have changed', () => {
    const patched = (id: string, file: string) => [call(id), result(id, `Success. Updated the following files:\nA ${file}`)];
    const secret = [user('<private>Make letters</private>'), ...patched('private', 'letters.html')];
    const page = [user('Make a page'), ...patched('1', 'page.html')];
    const chart = [user('Make a chart'), ...patched('2', 'chart.svg')];
    expect(scan([turn('my-turn'), ...secret, ...chart]).writes.map(write => write.path)).toEqual(['chart.svg']);
    expect(scan([turn('my-turn'), ...page, ...secret, ...chart]).writes.map(write => write.path)).toEqual(['chart.svg']);
    expect(scan([turn('my-turn'), ...page, ...secret])).toMatchObject({ privateTurn: true, writes: [] });
  });
  it('uses the paired Stop final answer when the native message has not been flushed yet', () => {
    const options = { codexTurnId:'my-turn', codexFinalAnswer:{text:'[Deck](/tmp/new.pdf)', at:99} };
    const current = [turn('my-turn'),user('Make a deck')].join('\n');
    expect(extractTranscriptFileActivityFromJsonl(current,options).writes).toMatchObject([{path:'/tmp/new.pdf', occurredAtEpoch:99, toolUseId:null}]);
    expect(extractTranscriptFileActivityFromJsonl(current,{...options,codexTurnId:'other'}).writes).toEqual([]);
    expect(extractTranscriptFileActivityFromJsonl([turn('my-turn'),user('<private>secret</private>')].join('\n'),options).writes).toEqual([]);
  });
  it('keeps injected instructions from changing the privacy scope, ignores imported turns and retains no inherited fork artifacts', () => {
    for (const injected of ['<environment_context>context</environment_context>', '<recommended_plugins>\nplugin list\n</recommended_plugins>', '<external_codex_apps_open_page>{"page_id":null}</external_codex_apps_open_page>']) {
      const secret = [turn('my-turn'), user('<private>Make letters</private>'), user(injected), answer('[Letters](/tmp/letters.pdf)')];
      expect(scan(secret)).toMatchObject({ promptSeen:true, privateTurn:true, writes:[] });
    }
    const imported = 'external-import-turn-001';
    expect(scan([turn(imported),user('Old work'),answer('[Old](/tmp/old.pdf)')],imported).writes).toEqual([]);
    const fork = [row('session_meta',{id:'child',forked_from_id:'parent'}),turn('my-turn'),user('Parent'),answer('[Old](/tmp/old.png)'),
      row('event_msg',{type:'thread_settings_applied',thread_id:'child'}),turn('child-turn'),user('Make mine'),
      row('event_msg',{type:'task_complete',turn_id:'child-turn',last_agent_message:'[Child report](</tmp/child report.pdf>)'})];
    expect(scan(fork,'child-turn').writes.map(w => w.path)).toEqual(['/tmp/child report.pdf']);
  });

  it('recovers deliverable links after CRLF, whitespace-padded, or longer closing code fences', () => {
    const crlfRollout = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Build the report' } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message', role: 'assistant', phase: 'final_answer',
          content: [{ type: 'output_text', text: 'Summary:\r\n```text\r\nhello\r\n```\r\nDownload [report](/tmp/report.pdf)' }],
        },
      }),
    ].join('\n');
    expect(extractTranscriptFileActivityFromJsonl(crlfRollout).writes).toEqual([
      { path: '/tmp/report.pdf', toolName: 'final_answer', toolUseId: null, occurredAtEpoch: 0 },
    ]);

    const closingVariants = [
      'Summary:\r\n```text\r\n[inside](/tmp/inside.pdf)\r\n```\r\nDownload [report](/tmp/report.pdf)',
      'Summary:\r\n~~~text\r\n[inside](/tmp/inside.pdf)\r\n~~~\r\nDownload [report](/tmp/report.pdf)',
      'Summary:\n```text\n[inside](/tmp/inside.pdf)\n```  \t \nDownload [report](/tmp/report.pdf)',
      'Summary:\n```text\n[inside](/tmp/inside.pdf)\n````\nDownload [report](/tmp/report.pdf)',
      'Summary:\n~~~text\n[inside](/tmp/inside.pdf)\n~~~~~\nDownload [report](/tmp/report.pdf)',
      'Summary:\n  ```text\n  [inside](/tmp/inside.pdf)\n   ``` \nDownload [report](/tmp/report.pdf)',
      '```\n```\n```text\n[inside](/tmp/inside.pdf)\n```\nDownload [report](/tmp/report.pdf)',
      '```example```\nDownload [report](/tmp/report.pdf)',
    ];
    for (const text of closingVariants) {
      expect(scan([turn('my-turn'), user('Build the report'), answer(text)]).writes.map(write => write.path))
        .toEqual(['/tmp/report.pdf']);
    }

    const hookStop = extractTranscriptFileActivityFromJsonl(
      [turn('my-turn'), user('Build the report')].join('\n'),
      {
        codexTurnId: 'my-turn',
        codexFinalAnswer: {
          text: 'Summary:\r\n```text\r\nhello\r\n````  \r\nDownload [report](/tmp/report.pdf)',
          at: 99,
        },
      },
    );
    expect(hookStop.writes).toEqual([
      { path: '/tmp/report.pdf', toolName: 'final_answer', toolUseId: null, occurredAtEpoch: 99 },
    ]);
  });

  it.each([
    ['bullet list fence', '- ~~~text\n  example\n  ~~~\n\n[report](/tmp/report.pdf)'],
    ['ordered list fence', '10. ```text\n    [example](/tmp/example.pdf)\n    ````  \n\n[report](/tmp/report.pdf)'],
    ['end of a list item', '* ~~~\n  [example](/tmp/example.pdf)\n\n[report](/tmp/report.pdf)'],
    ['inline triple backticks', '```[example](/tmp/example.pdf)```\n[report](/tmp/report.pdf)'],
    ['mixed backtick runs', 'See ``a ` [example](/tmp/example.pdf)`` and [`report`](/tmp/report.pdf)'],
    ['unmatched backtick', 'A literal ` before [report](/tmp/report.pdf)'],
    ['an escaped backtick before inline code', '\\` [report](/tmp/report.pdf) `[example](/tmp/example.pdf)`'],
    ['three backslashes before a backtick', '\\'.repeat(3) + '`[report](/tmp/report.pdf)`'],
    ['two backslashes before a backtick', '\\\\`[example](/tmp/example.pdf)` [report](/tmp/report.pdf)'],
    ['a backslash before a closing backtick', '`[example](/tmp/example.pdf)\\` [report](/tmp/report.pdf)'],
    ['a backslash before a closing pair', '``a ` [example](/tmp/example.pdf)\\`` [report](/tmp/report.pdf)'],
    ['an escaped first tick in a pair', '\\``[report](/tmp/report.pdf)``'],
    ['two opening ticks after an escaped tick', '\\```[example](/tmp/example.pdf)`` [report](/tmp/report.pdf)'],
  ])('keeps only the offered report with %s', (_variant, text) => {
    expect(scan([turn('my-turn'), user('Build the report'), answer(text)]).writes.map(write => write.path))
      .toEqual(['/tmp/report.pdf']);
  });

  it('continues ignoring links inside fenced code blocks when fences do not legally close', () => {
    const cases: Array<[string, string[]]> = [
      [
        'Before [before](/tmp/before.pdf)\n```text\n[inside](/tmp/inside.pdf)\n```\nAfter [after](/tmp/after.pdf)',
        ['/tmp/before.pdf', '/tmp/after.pdf'],
      ],
      [
        '````markdown\n```text\nhello\n```\n[nested](/tmp/nested.pdf)\n````\n[after](/tmp/after.pdf)',
        ['/tmp/after.pdf'],
      ],
      [
        '```text\n~~~\n[inside](/tmp/inside.pdf)\n```\n[after](/tmp/after.pdf)',
        ['/tmp/after.pdf'],
      ],
      [
        '~~~text\n```\n[inside](/tmp/inside.pdf)\n~~~\n[after](/tmp/after.pdf)',
        ['/tmp/after.pdf'],
      ],
      [
        '```markdown\n```text\n[inside](/tmp/inside.pdf)\n``` [inline](/tmp/inline.pdf)\n    ```\n[still-inside](/tmp/still-inside.pdf)\n```\n[after](/tmp/after.pdf)',
        ['/tmp/after.pdf'],
      ],
      [
        'Before [before](/tmp/before.pdf)\n```text\n[unclosed](/tmp/unclosed.pdf)',
        ['/tmp/before.pdf'],
      ],
      [
        '<private>[secret](/tmp/secret.pdf)</private>\r\n```text\r\n[inside](/tmp/inside.pdf)\r\n```\r\n[after](/tmp/after.pdf)',
        ['/tmp/after.pdf'],
      ],
    ];
    for (const [text, expected] of cases) {
      expect(scan([turn('my-turn'), user('Build the report'), answer(text)]).writes.map(write => write.path))
        .toEqual(expected);
    }
  });
});
