import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { isTranscriptArchiveEnabled, type TranscriptEvent, type TranscriptTurn } from '../../shared/archived-turn.js';
import { isToolSkipped } from '../../shared/is-tool-skipped.js';
import { isSessionMemoryFileCall } from '../../shared/session-memory-file.js';
import { isShellCommandSkipped } from '../../shared/shell-command-skip.js';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../shared/memory-retrieval-tools.js';
import { isTopOfMindReobservation } from '../../shared/top-of-mind-reobserve.js';
import { teamBrainConnection } from '../../shared/teambrain.js';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { appendArchivedEvents, saveArchivedTurn } from '../sqlite/transcript-archive.js';
import { getTranscriptText, MAX_TRANSCRIPT_TEXT_CHARS } from '../sqlite/transcript-segments.js';

interface Address { sessionDbId: number; promptNumber: number }

function failed(turn: Address): void {
  logger.warn('SESSION', 'Optional transcript archive write skipped', {
    sessionId: turn.sessionDbId, promptNumber: turn.promptNumber,
  });
}

export function archiveTool(db: Database, settings: SettingsDefaults, turn: Address, name: string,
  id: string | undefined, input: string, result: string, at?: number | null): void {
  // Layer 3's re-observation carries archived events: archiving it again would read them back as past work.
  if (!isTranscriptArchiveEnabled(settings) || isRecursiveMemoryTool(name) || isExplicitMemoryWrite(name) || isTopOfMindReobservation(name)) return;
  try {
    const toolUseId = id || randomUUID();
    const fields = {toolUseId, toolName: name, createdAtEpoch: at ?? undefined};
    if (stripMemoryTags(name) !== name || stripMemoryTags(toolUseId) !== toolUseId) return;
    appendArchivedEvents(db, { ...turn, requireLivePrompt: true }, 'tool:' + toolUseId, [
      ...(input ? [{ ...fields, role: 'tool_use' as const, text: input }] : []),
      ...(result ? [{ ...fields, role: 'tool_result' as const, text: result }] : []),
    ]);
  } catch { failed(turn); }
}

function allowedCall(db: Database, settings: SettingsDefaults, address: Address, event: TranscriptEvent): boolean {
  const {toolName, toolUseId} = event;
  if (!toolName || !toolUseId || toolUseId !== stripMemoryTags(toolUseId) || toolName !== stripMemoryTags(toolName)
    || isRecursiveMemoryTool(toolName) || isExplicitMemoryWrite(toolName)
    || isToolSkipped(toolName, settings.CLAUDE_MEM_SKIP_TOOLS)) return false;
  let args: unknown;
  try { args = JSON.parse(event.text); } catch { args = { command: event.text }; }
  // The text check also covers shell commands that name an absolute session-memory path.
  if (isShellCommandSkipped(toolName, args, settings) || isSessionMemoryFileCall(toolName, args)
    || /[/\\]session-memory[/\\]/.test(event.text)) return false;
  // Shared folders can exclude apps. Require the receipt that passed the
  // normal TeamBrain and media gates, without another network call.
  if (teamBrainConnection(settings)) {
    return !!db.query(`SELECT 1 FROM tool_uses WHERE session_db_id=? AND prompt_number=?
      AND tool_use_id=? AND tool_name=?`).get(address.sessionDbId, address.promptNumber, toolUseId, toolName);
  }
  return true;
}

/** A bounded local Stop payload may improve on partial live capture. Never
 * accept a different prompt, a second user turn, or an unmatched tool output. */
export function archiveReply(db: Database, settings: SettingsDefaults, address: Address, reply: string,
  native?: TranscriptTurn): void {
  if (!isTranscriptArchiveEnabled(settings) || !reply.trim()) return;
  try {
    const first = native?.events[0];
    const last = native?.events.at(-1);
    if (native && first?.role === 'user' && last?.role === 'assistant'
      && stripMemoryTags(last.text) === reply.trim() && !native.events.slice(1).some(e => e.role === 'user')) {
      const prompt = getTranscriptText(db, address.sessionDbId, address.promptNumber, 'user');
      if (prompt && prompt.length < MAX_TRANSCRIPT_TEXT_CHARS && prompt.trim() === stripMemoryTags(first.text)) {
        const calls = new Map<string, string>();
        const events = native.events.filter(event => {
          if (event.role === 'user' || event.role === 'assistant') return true;
          const { toolUseId, toolName } = event;
          if (!toolUseId || !toolName) return false;
          if (event.role === 'tool_use') {
            calls.delete(toolUseId);
            if (!allowedCall(db, settings, address, event)) return false;
            calls.set(toolUseId, toolName);
            return true;
          }
          return calls.get(toolUseId) === toolName && calls.delete(toolUseId);
        });
        saveArchivedTurn(db, { ...address, requireLivePrompt: true, events, partial: native.partial || !!calls.size || events.length !== native.events.length });
        return;
      }
    }
    appendArchivedEvents(db, { ...address, requireLivePrompt: true }, 'reply', [{role:'assistant', text:reply}]);
  } catch { failed(address); }
}
