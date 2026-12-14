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
  it('uses the paired Stop final answer when the native message has not been flushed yet', () => {
    const options = { codexTurnId:'my-turn', codexFinalAnswer:{text:'[Deck](/tmp/new.pdf)', at:99} };
    const current = [turn('my-turn'),user('Make a deck')].join('\n');
    expect(extractTranscriptFileActivityFromJsonl(current,options).writes).toMatchObject([{path:'/tmp/new.pdf', occurredAtEpoch:99, toolUseId:null}]);
    expect(extractTranscriptFileActivityFromJsonl(current,{...options,codexTurnId:'other'}).writes).toEqual([]);
    expect(extractTranscriptFileActivityFromJsonl([turn('my-turn'),user('<private>secret</private>')].join('\n'),options).writes).toEqual([]);
  });
  it('keeps injected instructions from changing the privacy scope, ignores imported turns and retains no inherited fork artifacts', () => {
    const secret = [turn('my-turn'), user('<private>Make letters</private>'), user('<environment_context>context</environment_context>'), answer('[Letters](/tmp/letters.pdf)')];
    expect(scan(secret)).toMatchObject({ promptSeen:true, privateTurn:true, writes:[] });
    const imported = 'external-import-turn-001';
    expect(scan([turn(imported),user('Old work'),answer('[Old](/tmp/old.pdf)')],imported).writes).toEqual([]);
    const fork = [row('session_meta',{id:'child',forked_from_id:'parent'}),turn('my-turn'),user('Parent'),answer('[Old](/tmp/old.png)'),
      row('event_msg',{type:'thread_settings_applied',thread_id:'child'}),turn('child-turn'),user('Make mine'),
      row('event_msg',{type:'task_complete',turn_id:'child-turn',last_agent_message:'[Child report](</tmp/child report.pdf>)'})];
    expect(scan(fork,'child-turn').writes.map(w => w.path)).toEqual(['/tmp/child report.pdf']);
  });
});

const fn = (id: string, name: string, args: unknown, namespace?: string) =>
  row('response_item',{type:'function_call',call_id:id,name,arguments:JSON.stringify(args),namespace});
const reply = (id: string, output: unknown) => row('response_item',{type:'function_call_output',call_id:id,output});
const mcpText = (text: string) => [{type:'input_text',text}];
const stateTool = 'mcp__claude_mem__work_state_write';
const publication = 'github_create_pull_request';
const prInput = {repository_full_name:'example/project',title:'Report'};
const prResult = {url:'https://github.com/example/project/pull/7',number:7,state:'open',head_sha:'a'.repeat(40)};
const fields = {deliverable:'/workspace/report.pdf'};
const declared = {list:'reports',fields};
const receipt = 'Saved to "reports" in project. Nothing in it is open now.';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZS8AAAAASUVORK5CYII=';
const pngResult = [{type:'input_image',image_url:'data:image/png;base64,'+png}];

describe('Codex output receipts', () => {
  it('pairs MCP declarations and completed GitHub publications, once per call', () => {
    const invocation = {server:'claude_mem',tool:'work_state_write',arguments:declared};
    const data = scan([turn('my-turn'),user('Finish the report'),
      fn('save',stateTool,declared),
      row('event_msg',{type:'mcp_tool_call_begin',call_id:'save',invocation}),
      row('event_msg',{type:'mcp_tool_call_end',call_id:'save',invocation,result:{Ok:{content:[{type:'text',text:receipt}]}}}),
      reply('save',mcpText(receipt)),
      fn('publish',publication,prInput,'mcp__codex_apps'), reply('publish',mcpText(JSON.stringify(prResult))),
      fn('other',publication,prInput,'mcp__codex_apps'), reply('other',mcpText(JSON.stringify({...prResult,status:'awaiting_user_submission'}))),
      fn('excluded',stateTool,declared),reply('excluded','Not saved: this project is excluded.'),
      fn('wrong-list',stateTool,declared),reply('wrong-list',mcpText('Saved to "other" in project.')),
      fn('error',stateTool,declared),reply('error',JSON.stringify({isError:true,content:[{type:'text',text:receipt}]})),
      fn('absent',stateTool,declared), reply('unmatched',receipt),
    ]);
    expect(data.workStateWrites).toEqual([{list:'reports',fields,toolUseId:'save',occurredAtEpoch:Date.parse(timestamp)}]);
    expect(data.publications).toMatchObject([{url:prResult.url,toolUseId:'publish'}]);
  });

  it('accepts completed native generated images and tool output image content only', () => {
    const generation = (status: string) => row('response_item',{type:'image_generation_call',id:'gen',result:png,status});
    const data = scan([turn('my-turn'),user('Generate an image'),generation('in_progress'),generation('completed'),generation('completed'),
      fn('tool','imagegen',{}),reply('tool',pngResult),reply('tool',pngResult),
      fn('read','view_image',{}),reply('read',pngResult),fn('rejected','imagegen',{}),
      reply('rejected',JSON.stringify({isError:true,content:pngResult})),reply('unknown',pngResult)]);
    expect(data.attachments?.map(result => [result.toolUseId,result.media.encoded])).toEqual([['gen',png],['tool',png]]);
  });

  it('drops skipped tools, cross-turn replies and private artifacts on both scan modes', () => {
    const rows = [turn('first'),user('Make a report'),fn('old',stateTool,declared),
      turn('hidden'),user('<private>Private request</private>'),fn('hidden',stateTool,declared),reply('hidden',receipt),
      fn('hidden-pr',publication,prInput,'mcp__codex_apps'),reply('hidden-pr',mcpText(JSON.stringify(prResult))),
      row('response_item',{type:'image_generation_call',id:'hidden-img',result:png,status:'completed'}),
      turn('my-turn'),user('Public request'),reply('old',receipt),fn('save',stateTool,declared),reply('save',receipt),
      fn('pr',publication,prInput,'mcp__codex_apps'),reply('pr',mcpText(JSON.stringify(prResult))),
      fn('img','imagegen',{}),reply('img',pngResult),call('patch'),result('patch','Success. Updated the following files:\nA omit.pdf'),
      row('event_msg',{type:'task_complete',turn_id:'hidden',last_agent_message:'[Hidden](/tmp/hidden.pdf)'})];
    for (const currentTurnOnly of [true,false]) {
      const activity = extractTranscriptFileActivityFromJsonl(rows.join('\n'),{currentTurnOnly,
        skipTools:'apply_patch,work_state_write,mcp__codex_apps__github_create_pull_request,imagegen'});
      expect(activity.writes).toEqual([]);
      expect(activity.workStateWrites).toEqual([]);
      expect(activity.attachments).toBeUndefined();
      expect(activity.publications).toBeUndefined();
    }
  });
});
