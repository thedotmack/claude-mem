import { describe, expect, it } from 'bun:test';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';
import { AdapterRejectedInput } from '../../../src/cli/adapters/errors.js';

// Every Claude Code hook payload names its session in `session_id`; Grok Build
// sends the camelCase `sessionId` on the same adapter. A payload that names
// none of the accepted fields has no session to record: the worker's ingest
// schema declares `contentSessionId` as `z.string().min(1)`, so the event would
// be refused with a 400. It becomes a logged skip here instead, the same way
// the other adapters (codex, windsurf, kiro, devin, ...) already reject it.
describe('Claude Code session identity', () => {
  const cwd = process.cwd();

  it('rejects a payload with no session id field', () => {
    expect(() => claudeCodeAdapter.normalizeInput({ cwd })).toThrow(AdapterRejectedInput);
    expect(() => claudeCodeAdapter.normalizeInput({ cwd })).toThrow(/missing_session_id/);
  });

  it('rejects empty session id fields rather than recording them', () => {
    for (const payload of [
      { session_id: '', cwd },
      { id: '', cwd },
      { sessionId: '', cwd },
    ]) {
      expect(() => claudeCodeAdapter.normalizeInput(payload)).toThrow(/missing_session_id/);
    }
  });

  it('rejects null or undefined raw input instead of emitting a session-less event', () => {
    expect(() => claudeCodeAdapter.normalizeInput(undefined)).toThrow(/missing_session_id/);
    expect(() => claudeCodeAdapter.normalizeInput(null)).toThrow(/missing_session_id/);
  });

  it('keeps session_id as the session id', () => {
    expect(claudeCodeAdapter.normalizeInput({ session_id: 'claude-123', cwd }).sessionId).toBe('claude-123');
  });

  it('falls back to id (Codex CLI format)', () => {
    expect(claudeCodeAdapter.normalizeInput({ id: 'codex-456', cwd }).sessionId).toBe('codex-456');
  });

  it('falls back to camelCase sessionId (Grok Build format)', () => {
    expect(claudeCodeAdapter.normalizeInput({ sessionId: 'camel-789', cwd }).sessionId).toBe('camel-789');
  });
});
