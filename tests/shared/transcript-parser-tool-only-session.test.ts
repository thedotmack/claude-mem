/**
 * A session that ends mid-tool-call can leave a transcript whose assistant
 * turns are ALL tool_use blocks with no text. The Stop hook then had nothing
 * to summarize and silently skipped the session. extractLastMessageFromJsonl
 * now falls back to naming the most recent turn's tools, and only when no
 * assistant turn carries any text at all.
 */
import { describe, it, expect } from 'bun:test';
import { extractLastMessageFromJsonl } from '../../src/shared/transcript-parser.js';

const assistantTurn = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
const userTurn = (text: string) => JSON.stringify({ type: 'user', message: { content: text } });

describe('extractLastMessageFromJsonl — session ended mid-tool-call', () => {
  it('names the most recent turn\'s tools when every assistant turn is tool_use only', () => {
    const longCommand = `npm run build -- --verbose ${'x'.repeat(100)}`;
    const transcript = [
      userTurn('fix the build'),
      assistantTurn([{ type: 'tool_use', name: 'Read', input: { file_path: 'src/index.ts' } }]),
      assistantTurn([
        { type: 'tool_use', name: 'Bash', input: { command: longCommand } },
        { type: 'tool_use', name: 'Edit', input: { file_path: 'src/build.ts' } },
        { type: 'tool_use', name: 'TodoWrite', input: { todos: [] } },
      ]),
    ].join('\n');

    expect(extractLastMessageFromJsonl(transcript, 'assistant', true)).toBe(
      `[Session ended mid-task. Last tools used: Bash(${longCommand.slice(0, 60)}), Edit(src/build.ts), TodoWrite]`
    );
  });

  it('strips <private> and <claude-mem-context> blocks from tool-only commands and paths before 60-char truncation', () => {
    const transcript = [
      userTurn('run secret command'),
      assistantTurn([
        {
          type: 'tool_use',
          name: 'Bash',
          input: {
            command:
              'echo prefix <private>SENSITIVE_TOKEN_EXTENDING_PAST_SIXTY_CHARACTER_BOUNDARY_1234567890</private> suffix',
          },
        },
        {
          type: 'tool_use',
          name: 'Bash',
          input: { command: '<private>ONLY_PRIVATE_SECRET_COMMAND</private>' },
        },
        {
          type: 'tool_use',
          name: 'Bash',
          input: {
            command:
              'git status <claude-mem-context>CONTEXT_TEXT_EXTENDING_PAST_SIXTY_CHARACTER_BOUNDARY_1234567890</claude-mem-context> --short',
          },
        },
        {
          type: 'tool_use',
          name: 'Read',
          input: { file_path: '/tmp/<private>secret-dir</private>/notes.md' },
        },
        {
          type: 'tool_use',
          name: 'Read',
          input: { file_path: '<private>/tmp/only-private.txt</private>' },
        },
      ]),
    ].join('\n');

    const extracted = extractLastMessageFromJsonl(transcript, 'assistant', true);
    expect(extracted).not.toContain('<private>');
    expect(extracted).not.toContain('<claude-mem-context>');
    expect(extracted).not.toContain('SENSITIVE_TOKEN');
    expect(extracted).not.toContain('ONLY_PRIVATE_SECRET');
    expect(extracted).not.toContain('CONTEXT_TEXT');
    expect(extracted).not.toContain('secret-dir');
    expect(extracted).not.toContain('only-private.txt');
    expect(extracted).toBe(
      '[Session ended mid-task. Last tools used: Bash(echo prefix  suffix), Bash, Bash(git status  --short), Read(/tmp//notes.md), Read]',
    );
  });

  it('strips <private> blocks past the 60-char cutoff for Cursor role-format transcripts too', () => {
    const cursorTranscript = [
      JSON.stringify({ role: 'user', message: { content: 'deploy' } }),
      JSON.stringify({
        role: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'Bash',
              input: {
                command: 'curl -H "Authorization: Bearer <private>TOP_SECRET_CURSOR_TOKEN_999999999</private>" https://api.example.com',
              },
            },
          ],
        },
      }),
    ].join('\n');

    const extracted = extractLastMessageFromJsonl(cursorTranscript, 'assistant', true);
    expect(extracted).not.toContain('<private>');
    expect(extracted).not.toContain('TOP_SECRET_CURSOR_TOKEN');
    expect(extracted).toBe(
      '[Session ended mid-task. Last tools used: Bash(curl -H "Authorization: Bearer " https://api.example.com)]',
    );
  });
});
