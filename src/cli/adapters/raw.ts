import type { PlatformAdapter, NormalizedHookInput, HookResult } from '../types.js';
import { AdapterRejectedInput, isValidCwd } from './errors.js';

export const rawAdapter: PlatformAdapter = {
  normalizeInput(raw) {
    const r = (raw ?? {}) as any;
    const cwd = r.cwd || process.cwd();
    if (!isValidCwd(cwd)) {
      throw new AdapterRejectedInput('invalid_cwd');
    }
    // A shared placeholder id would file every such host's work under one session.
    const sessionId = [r.sessionId, r.session_id].find((id) => typeof id === 'string' && id !== '');
    if (!sessionId) {
      throw new AdapterRejectedInput('missing_session_id');
    }
    return {
      sessionId,
      cwd,
      prompt: r.prompt,
      toolName: r.toolName ?? r.tool_name,
      toolInput: r.toolInput ?? r.tool_input,
      toolResponse: r.toolResponse ?? r.tool_response,
      toolUseId: r.toolUseId ?? r.tool_use_id,
      transcriptPath: r.transcriptPath ?? r.transcript_path,
      lastAssistantMessage: r.lastAssistantMessage ?? r.last_assistant_message,
      filePath: r.filePath ?? r.file_path,
      edits: r.edits,
    };
  },
  formatOutput(result) {
    return result;
  }
};
