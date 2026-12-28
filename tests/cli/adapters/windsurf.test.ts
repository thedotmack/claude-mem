import { describe, expect, it } from 'bun:test';
import { windsurfAdapter } from '../../../src/cli/adapters/windsurf.js';
import { AdapterRejectedInput } from '../../../src/cli/adapters/errors.js';

// Windsurf names a session in `trajectory_id`, or in `execution_id` before the
// first trajectory exists. A payload with neither is a logged skip, so it never
// reaches the worker without a `contentSessionId` (its ingest schema answers 400).
describe('Windsurf session identity', () => {
  const toolInfo = { cwd: process.cwd(), command_line: 'ls' };

  it('rejects a payload with neither a trajectory id nor an execution id', () => {
    expect(() => windsurfAdapter.normalizeInput({
      agent_action_name: 'post_run_command',
      tool_info: toolInfo,
    })).toThrow(AdapterRejectedInput);
    expect(() => windsurfAdapter.normalizeInput({
      agent_action_name: 'post_run_command',
      tool_info: toolInfo,
    })).toThrow(/missing_session_id/);
  });

  it('rejects an empty session id rather than recording it', () => {
    expect(() => windsurfAdapter.normalizeInput({
      trajectory_id: '', agent_action_name: 'post_run_command', tool_info: toolInfo,
    })).toThrow(/missing_session_id/);
  });

  it('keeps a trajectory id as the session id', () => {
    const input = windsurfAdapter.normalizeInput({
      trajectory_id: 'windsurf-trajectory', agent_action_name: 'post_run_command', tool_info: toolInfo,
    });
    expect(input.sessionId).toBe('windsurf-trajectory');
    expect(input.platform).toBe('windsurf');
  });

  it('falls back to the execution id before a trajectory exists', () => {
    const input = windsurfAdapter.normalizeInput({
      execution_id: 'windsurf-execution', agent_action_name: 'pre_user_prompt',
      tool_info: { ...toolInfo, user_prompt: 'Investigate this issue.' },
    });
    expect(input.sessionId).toBe('windsurf-execution');
    expect(input.prompt).toBe('Investigate this issue.');
  });

  it('prefers the trajectory id when both are present', () => {
    expect(windsurfAdapter.normalizeInput({
      trajectory_id: 'windsurf-trajectory', execution_id: 'windsurf-execution',
      agent_action_name: 'post_run_command', tool_info: toolInfo,
    }).sessionId).toBe('windsurf-trajectory');
  });

  it('uses the execution id when the trajectory id is empty', () => {
    expect(windsurfAdapter.normalizeInput({
      trajectory_id: '', execution_id: 'windsurf-execution',
      agent_action_name: 'post_run_command', tool_info: toolInfo,
    }).sessionId).toBe('windsurf-execution');
  });
});
