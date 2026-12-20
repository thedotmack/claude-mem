import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  extractLastAssistantTurn,
  extractLastMessage,
  extractLastMessageFromJsonl,
  findLastMessageInJsonl,
} from '../../src/shared/transcript-parser.js';

const loop = (event: unknown) => JSON.stringify({ type: 'context.append_loop_event', event });
const begin = (uuid: string) => loop({ type: 'step.begin', uuid });
const part = (stepUuid: string, text: string, block = 0) => loop({
  type: 'content.part',
  stepUuid,
  block,
  part: { type: 'text', text },
});
const end = (uuid: string) => loop({ type: 'step.end', uuid });

describe('Kimi transcript step boundaries', () => {
  let root: string;
  let wirePath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kimi-step-boundary-'));
    wirePath = join(root, 'wire.jsonl');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const betweenParts = (record: string) => [
    part('step-1', 'Completed '), record, part('step-1', 'refactor', 1),
  ].join('\n');

  it.each([
    loop(null),
    JSON.stringify({ type: 'metadata' }),
    JSON.stringify({ type: 'context.append_message', message: null }),
    loop({ type: 'content.part', stepUuid: 42, part: null }),
  ])('keeps same-step text together across %s', (record) => {
    expect(extractLastMessageFromJsonl(betweenParts(record), 'assistant', false)).toBe('Completed refactor');
  });

  it.each([
    part('step-2', 'Other step'),
    begin('step-1'),
    end('step-1'),
    JSON.stringify({ type: 'context.append_message', message: { role: 'user', content: 'Next' } }),
    JSON.stringify({ type: 'context.append_message', message: { role: 'assistant', content: 'Imported' } }),
    JSON.stringify({ type: 'turn.prompt' }),
    JSON.stringify({ type: 'turn.ended' }),
  ])('does not join a reused step UUID across %s', (record) => {
    expect(extractLastMessageFromJsonl(betweenParts(record), 'assistant', false)).toBe('refactor');
  });

  it('recovers earlier assistant step when a trailing blank step lacks step.begin', () => {
    const jsonl = [
      begin('step-1'),
      part('step-1', 'Completed refactor'),
      '{truncated step.begin line',
      part('step-2', '   '),
    ].join('\n');

    expect(extractLastMessageFromJsonl(jsonl, 'assistant', false)).toBe('Completed refactor');
    expect(findLastMessageInJsonl(jsonl, 'assistant', false)).toEqual({
      kind: 'text',
      text: 'Completed refactor',
    });
  });

  it('coalesces a multipart earlier step after a reminder-only trailing step lacks step.begin', () => {
    const jsonl = [
      begin('step-1'),
      part('step-1', 'Completed ', 0),
      part('step-1', 'refactor', 1),
      '{truncated step.begin line',
      part('step-2', '<system-reminder>hidden ', 0),
      part('step-2', 'notice</system-reminder>', 1),
    ].join('\n');

    expect(extractLastMessageFromJsonl(jsonl, 'assistant', true)).toBe('Completed refactor');
    expect(findLastMessageInJsonl(jsonl, 'assistant', true)).toEqual({
      kind: 'text',
      text: 'Completed refactor',
    });
  });

  it('preserves earlier appended and legacy assistant records across an omitted step.begin', () => {
    const withAppended = [
      JSON.stringify({
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Imported assistant reply' }] },
      }),
      JSON.stringify({
        type: 'context.append_message',
        message: { role: 'user', content: [{ type: 'text', text: 'Follow-up' }] },
      }),
      '{truncated step.begin line',
      part('step-2', '   '),
    ].join('\n');

    expect(extractLastMessageFromJsonl(withAppended, 'assistant', false)).toBe('Imported assistant reply');

    const withLegacyLoop = [
      loop({ type: 'content.part', part: { type: 'text', text: 'Legacy loop reply' } }),
      '{truncated step.begin line',
      part('step-2', '   '),
    ].join('\n');

    expect(extractLastMessageFromJsonl(withLegacyLoop, 'assistant', false)).toBe('Legacy loop reply');
  });

  it('preserves latest turn semantics when a non-empty trailing step lacks step.begin', () => {
    const withEarlierStep = [
      begin('step-1'),
      part('step-1', 'Earlier answer'),
      end('step-1'),
      '{truncated step.begin line',
      part('step-2', 'Latest part 1. ', 0),
      part('step-2', 'Latest part 2.', 1),
    ].join('\n');

    expect(extractLastMessageFromJsonl(withEarlierStep, 'assistant', false))
      .toBe('Latest part 1. Latest part 2.');

    const withEarlierAppended = [
      JSON.stringify({
        type: 'context.append_message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Earlier imported' }] },
      }),
      '{truncated step.begin line',
      part('step-2', 'Latest loop answer'),
    ].join('\n');

    expect(extractLastMessageFromJsonl(withEarlierAppended, 'assistant', false))
      .toBe('Latest loop answer');

    const allBlank = [
      begin('step-1'),
      part('step-1', ''),
      '{truncated step.begin line',
      part('step-2', '   '),
    ].join('\n');

    expect(findLastMessageInJsonl(allBlank, 'assistant', false)).toEqual({
      kind: 'blank',
      text: '   ',
    });
  });

  it('preserves history and latest turn across chunk boundaries with an omitted step.begin', () => {
    const tail = { initialBytes: 64, maxChunkBytes: 96, modelSearchBudgetBytes: 0 };

    const blankTrailing = [
      begin('step-1'),
      part('step-1', 'Completed ', 0),
      loop(null),
      part('step-1', 'refactor across chunks', 1),
      end('step-1'),
      '{truncated step.begin line',
      part('step-2', '   '),
    ].join('\n') + '\n';
    writeFileSync(wirePath, blankTrailing);

    expect(extractLastMessage(wirePath, 'assistant', false, tail)).toBe('Completed refactor across chunks');
    expect(extractLastAssistantTurn(wirePath, false, tail)).toEqual({ text: 'Completed refactor across chunks' });

    const nonEmptyTrailing = [
      begin('step-1'),
      part('step-1', 'Earlier chunk answer'),
      end('step-1'),
      '{truncated step.begin line',
      part('step-2', 'Latest chunk part 1. ', 0),
      part('step-2', 'Latest chunk part 2.', 1),
    ].join('\n') + '\n';
    writeFileSync(wirePath, nonEmptyTrailing);

    expect(extractLastMessage(wirePath, 'assistant', false, tail)).toBe('Latest chunk part 1. Latest chunk part 2.');
    expect(extractLastAssistantTurn(wirePath, false, tail)).toEqual({ text: 'Latest chunk part 1. Latest chunk part 2.' });
  });

  it('keeps genuinely continued Kimi turns intact across interleaved events and disk chunks', () => {
    const continued = [
      begin('step-1'),
      part('step-1', 'Earlier step must stay separate.'),
      end('step-1'),
      begin('step-2'),
      part('step-2', 'Part 1. ', 0),
      loop({ type: 'content.part', stepUuid: 'step-2', block: 1, part: { type: 'think', think: 'reasoning' } }),
      loop({ type: 'tool.call', toolName: 'Read', callId: 'c1', input: { path: 'a.ts' } }),
      part('step-2', 'Part 2. ', 2),
      loop({ type: 'status.update', status: 'streaming' }),
      '{truncated mid-step line',
      part('step-2', 'Part 3.', 3),
      end('step-2'),
    ].join('\n') + '\n';

    expect(extractLastMessageFromJsonl(continued, 'assistant', false)).toBe('Part 1. Part 2. Part 3.');

    writeFileSync(wirePath, continued);
    const tail = { initialBytes: 64, maxChunkBytes: 96, modelSearchBudgetBytes: 0 };
    expect(extractLastAssistantTurn(wirePath, false, tail)).toEqual({ text: 'Part 1. Part 2. Part 3.' });

    const trailingWhitespacePart = [
      begin('step-1'),
      part('step-1', 'Earlier answer'),
      end('step-1'),
      begin('step-2'),
      part('step-2', 'Real text', 0),
      loop({ type: 'content.part', stepUuid: 'step-2', block: 1, part: { type: 'think', think: 'done' } }),
      part('step-2', '   ', 2),
      end('step-2'),
    ].join('\n');

    expect(extractLastMessageFromJsonl(trailingWhitespacePart, 'assistant', false)).toBe('Real text   ');
  });

  it('leaves non-Kimi transcripts unchanged (Claude Code, Cursor, Antigravity)', () => {
    const claude = [
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'Claude answer' }] },
      }),
      '{truncated claude line',
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          model: 'claude-opus-4-1',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }],
        },
      }),
    ].join('\n') + '\n';

    expect(extractLastMessageFromJsonl(claude, 'assistant', false)).toBe('Claude answer');
    writeFileSync(wirePath, claude);
    expect(extractLastAssistantTurn(wirePath, false, { initialBytes: 64, maxChunkBytes: 96 })).toEqual({
      text: 'Claude answer',
      model: 'claude-opus-4-1',
    });

    const cursor = [
      JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text: 'Cursor answer' }] } }),
      JSON.stringify({ role: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }),
    ].join('\n');

    expect(extractLastMessageFromJsonl(cursor, 'assistant', false)).toBe('Cursor answer');

    const antigravity = [
      JSON.stringify({ type: 'USER_INPUT', content: 'Check status' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-2.5-pro', content: 'Antigravity answer' }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: 'a.ts' } }] }),
    ].join('\n') + '\n';

    expect(extractLastMessageFromJsonl(antigravity, 'assistant', false)).toBe('Antigravity answer');
    writeFileSync(wirePath, antigravity);
    expect(extractLastAssistantTurn(wirePath, false, { initialBytes: 64, maxChunkBytes: 96 })).toEqual({
      text: 'Antigravity answer',
      model: 'gemini-2.5-pro',
    });
  });
});
