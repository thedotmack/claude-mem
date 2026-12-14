// Synthetic paths, ids and text in native wire shapes. Kiro's bare Stop and
// UserPromptSubmit are captured in kiro-hooks.json. The IDE session metadata,
// user -> turn_start -> execution -> turn_end order and assistant Say records
// are exercised by https://github.com/getagentseal/codeburn/blob/78a3af10cf5dcff362caabe51037a85e9f6d8d19/tests/providers/kiro.test.ts
// The IDE tool argument/result shapes are documented from the on-disk format at
// https://github.com/voidcraft-dev/memory-forge-rs/blob/c159f68abb54c0f3bf85725cb35345e8e3c96c70/docs/kiro-ide-adapter-plan.md
export function kiroTurn(prompt:string,path:string,at:number,
  {executionId='exec-a',writeText='contents',rewriteAt}: {executionId?:string; writeText?:string; rewriteAt?:number} = {}) {
  const row=(i:number,payload:object)=>({id:executionId+'-'+i,timestamp:new Date(at+i).toISOString(),payload});
  const rewriteOffset = rewriteAt === undefined ? 0 : rewriteAt - at;
  return [
    row(0,{type:'user',content:prompt,images:[],documents:[]}),
    row(1,{type:'turn_start',executionId}),
    row(2,{type:'tool_call',executionId,toolCallId:'call-a',toolName:'fsWrite',args:{path,text:writeText}}),
    row(3,{type:'tool_result',executionId,toolCallId:'call-a',success:true,content:'Created the file.'}),
    ...(rewriteAt === undefined ? [] : [
      row(rewriteOffset-1,{type:'tool_call',executionId,toolCallId:'call-b',toolName:'fsWrite',args:{path,text:'finished'}}),
      row(rewriteOffset,{type:'tool_result',executionId,toolCallId:'call-b',success:true,content:'Updated file.'}),
    ]),
    row(rewriteOffset+4,{type:'assistant',executionId,operationType:'Say',content:rewriteOffset ? 'Done.' : '[Report]('+path+') <private>[Other](/tmp/secret.pdf)</private>'}),
    row(rewriteOffset+5,{type:'turn_end',executionId,stopReason:'end_turn'}),
  ];
}

// AtomCode's hook, on-disk header/rows, turn event enum and call arguments:
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-capabilities/src/cc_hooks.rs
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-capabilities/src/session/events.rs
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-kernel/src/session.rs
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-kernel/src/tool.rs
// TurnStart before the synchronous hook, TurnEnd before asynchronous terminal dispatch:
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-harness/src/plugins/agent_loop.rs#L779
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-harness/src/plugins/agent_loop.rs#L1258
// https://github.com/atomgit-atomcode/atomcode/blob/4d101c95357624c4c7927fca14d41dd487a85af4/crates/atomcode-coding/src/host_rows.rs#L469
export function atomTurn(prompt:string,path:string,at:number,turn=1,rewriteAt?:number) {
  const row=(i:number,event:object)=>({seq:turn*10+i,at:at+i,event:{...event,turn}});
  const rewriteOffset = rewriteAt === undefined ? 0 : rewriteAt - at;
  return [
    row(0,{kind:'turn_start'}),row(1,{kind:'user_message',text:prompt}),
    row(2,{kind:'tool_started',round:1,call:{id:'call-a',name:'write_file',arguments:JSON.stringify({file_path:path,content:'contents'})}}),
    row(3,{kind:'tool_result_logged',round:1,call_id:'call-a',content:'Written',is_error:false}),
    ...(rewriteAt === undefined ? [] : [
      row(rewriteOffset-1,{kind:'tool_started',round:2,call:{id:'call-b',name:'write_file',arguments:JSON.stringify({file_path:path,content:'finished'})}}),
      row(rewriteOffset,{kind:'tool_result_logged',round:2,call_id:'call-b',content:'Updated',is_error:false}),
    ]),
    row(rewriteOffset+4,{kind:'assistant_message',round:rewriteOffset ? 3 : 2,text:rewriteOffset ? 'Done.' : '[Report]('+path+') <private>[Other](/tmp/secret.pdf)</private>'}),
    row(rewriteOffset+5,{kind:'turn_end',stop:'Stopped'}),
  ];
}

// The archived Cascade docs explicitly define execution_id as one agent turn,
// trajectory_id as the conversation, timestamp as source time, and post_write_code
// as a successful file write. post_cascade_response includes tool reads.
// https://github.com/flolep2607/cctop/blob/34ece7fa8c1101c7fd519e90e8ab13fe8c70d07d/docs/harnesses/windsurf/windsurf/cascade/hooks.md
export function windsurfHook(action:string,session:string,execution:string|undefined,at:number,tool_info:object) {
  return {agent_action_name:action,trajectory_id:session,execution_id:execution,timestamp:new Date(at).toISOString(),tool_info};
}
