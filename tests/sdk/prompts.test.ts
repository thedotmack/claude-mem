import { beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

import {
  OBS_PROMPT_FIELD_MAX_CHARS,
  buildContinuationPrompt,
  buildInitPrompt,
  buildObservationPrompt,
  buildObserverSystemPrompt,
  buildSummaryPrompt,
  stripImagePayloadsFromField,
} from '../../src/sdk/prompts.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { ModeConfig } from '../../src/services/domain/types.js';

const summaryMode = {
  prompts: {
    header_summary_checkpoint: 'summary checkpoint',
    summary_instruction: 'summarize the session',
    summary_context_label: 'last assistant message',
    summary_format_instruction: 'return summary XML',
    xml_summary_request_placeholder: 'request',
    xml_summary_investigated_placeholder: 'investigated',
    xml_summary_learned_placeholder: 'learned',
    xml_summary_completed_placeholder: 'completed',
    xml_summary_next_steps_placeholder: 'next steps',
    xml_summary_notes_placeholder: 'notes',
    summary_footer: 'summary footer',
  },
} as any;

describe('buildObservationPrompt', () => {
  it('withholds native image bytes in whitespace-prefixed nested JSON while retaining the caption', () => {
    const bytes = 'iVBORw0KGgo' + 'A'.repeat(4000);
    const output = { stdout: ' \r\n\t' + JSON.stringify({ content: [
      { type: 'text', text: 'Viewport ready' },
      { type: 'image', data: bytes, mimeType: 'image/png' },
    ] }) };
    const prompt = buildObservationPrompt({ id: 1, tool_name: 'Bash', tool_input: '{}',
      tool_output: JSON.stringify(output), created_at_epoch: Date.now(), cwd: '/repo' });
    expect(prompt).toContain('Viewport ready');
    expect(prompt).toContain('image data withheld from the observer');
    expect(prompt).not.toContain(bytes);
    const plain = { stdout: ' \r\n\t{ "image_url": "an ordinary field", "count": 3 }' };
    expect(stripImagePayloadsFromField(plain)).toBe(plain);
  });

  // #7401: four modes told the observer the working directory arrives as "tool_cwd", a name no prompt sends.
  // A mode that names the field in its instructions has to name the element the observation carries it in.
  const shippedModes = join(import.meta.dir, '../../plugin/modes');
  const observation = buildObservationPrompt({ id: 1, tool_name: 'Bash', tool_input: '{}', tool_output: '{}',
    created_at_epoch: Date.now(), cwd: '/work/repo-7401' });
  const cwdElement = observation.match(/<([a-z_]+)>\/work\/repo-7401<\/\1>/)?.[1];

  it('sends the working directory in one named element', () => {
    expect(cwdElement).toBe('working_directory');
  });

  for (const file of readdirSync(shippedModes).filter(name => name.endsWith('.json'))) {
    it(`names the working directory element the observation sends in ${file}`, () => {
      const instruction = JSON.parse(readFileSync(join(shippedModes, file), 'utf8')).prompts?.spatial_awareness;
      // A mode without its own instruction inherits its parent's, which is checked under the parent's file.
      if (typeof instruction !== 'string') return;
      expect(instruction).not.toContain('tool_cwd');
      const named = instruction.match(/working directory \(([^)]*)\)/);
      // Modes that describe where things are without naming a field (group-chat, gbrain) have nothing to match.
      if (named) expect(named[1]).toBe(`<${cwdElement}>`);
    });
  }

  it('instructs the observer to avoid prose skip responses', () => {
    const prompt = buildObservationPrompt({
      id: 1,
      tool_name: 'exec_command',
      tool_input: JSON.stringify({ cmd: 'pwd' }),
      tool_output: JSON.stringify({ output: '/repo' }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(prompt).toContain('Return either one or more <observation>...</observation> blocks, or <skip_summary reason="noise" />');
    expect(prompt).toContain('Concrete debugging findings from logs, queue state, database rows, session routing, or code-path inspection');
    expect(prompt).toContain('Never reply with an empty response, or with prose such as "Skipping", "No substantive tool executions"');
    // The sentinel is the only no-op answer; anything else is re-asked once, then dropped.
    expect(prompt).toContain('Only <observation> blocks or the <skip_summary /> sentinel complete this tool use');
  });

  it('explains redaction markers only when the observed tool use carries one', () => {
    const base = {
      id: 1,
      tool_name: 'Bash',
      tool_output: JSON.stringify({ output: 'ok' }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    };
    const plain = buildObservationPrompt({ ...base, tool_input: JSON.stringify({ command: 'ls' }) });
    const redacted = buildObservationPrompt({
      ...base,
      tool_input: JSON.stringify({ command: "curl -H 'Authorization: Bearer <redacted type='openai_key'/>'" }),
    });
    expect(plain).not.toContain('<redacted type=\'...\'/>');
    expect(redacted).toContain(`If you see a "<redacted type='...'/>" marker`);
  });

  it('keeps the decision time and approver separate from the tool event', () => {
    const prompt = buildObservationPrompt({
      id: 1, tool_name: 'review', tool_input: '{"requester":"worker-4"}',
      tool_output: JSON.stringify({ approved_by: 'qa-7', approved_at: '2026-06-01T10:01:00Z', reason: 'isolated fixtures' }),
      created_at_epoch: Date.parse('2026-06-01T10:05:00Z'),
    });
    expect(prompt).toContain('<occurred_at>2026-06-01T10:05:00.000Z</occurred_at>');
    expect(prompt).toContain('"approved_at": "2026-06-01T10:01:00Z"');
    expect(prompt).toContain('"approved_by": "qa-7"');
    expect(prompt).toContain('isolated fixtures');
    expect(prompt).not.toContain('each distinct, explicit approval in its own <observation>');
  });

  it('explains redacted markers in summary prompts', () => {
    const prompt = buildSummaryPrompt({
      id: 1,
      memory_session_id: 'memory-session-1',
      project: '/repo',
      user_prompt: 'summarize',
      last_assistant_message: "Used <redacted type='openai_key'/> during setup.",
    }, summaryMode);

    expect(prompt).toContain("Used <redacted type='openai_key'/> during setup.");
    expect(prompt).toContain(`If you see a "<redacted type='...'/>" marker`);
    expect(prompt).toContain('do not infer the literal value or copy the marker itself into generated memory content.');
  });

  it('does not turn a delivered action into a future task in the default code summary', () => {
    const mode = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf8')) as ModeConfig;
    const prompt = buildSummaryPrompt({
      id: 1,
      memory_session_id: 'memory-session-1',
      project: '/repo',
      user_prompt: 'Prepare and deliver a report',
      last_assistant_message: 'The report has been delivered. No further work is pending.',
    }, mode);

    expect(prompt).not.toContain('The session is ongoing');
    expect(prompt).toContain('record only actions still outstanding at this checkpoint');
    expect(prompt).toContain('leave it empty if none remain');
    expect(prompt).toContain('<next_steps>[What recorded actions remain outstanding? Leave empty if none.]</next_steps>');
    expect(prompt).toContain('The report has been delivered. No further work is pending.');
  });

  // Every translated code mode inherits the English summary_instruction, so a placeholder of its own that asked for
  // planned work would contradict it. Each one's words for "leave empty": a new translation fails here until it has them.
  const LEAVE_EMPTY: Record<string, string> = {
    ar: 'اتركه فارغًا', bn: 'খালি রাখুন', cs: 'nechte prázdné', da: 'være tomt', de: 'Leer lassen', el: 'Αφήστε το κενό',
    es: 'Déjalo vacío', fi: 'Jätä tyhjäksi', fr: 'Laissez vide', he: 'השאר ריק', hi: 'खाली छोड़ें', hu: 'Hagyd üresen',
    id: 'Kosongkan', it: 'Lascia vuoto', ja: '空欄にして', ko: '비워 두세요', nl: 'Laat leeg', no: 'stå tomt',
    pl: 'Pozostaw puste', 'pt-br': 'Deixe vazio', ro: 'Lasă gol', ru: 'Оставьте пустым', sv: 'Lämna tomt', th: 'เว้นว่างไว้',
    tr: 'boş bırakın', uk: 'Залиште порожнім', ur: 'خالی چھوڑ دیں', vi: 'Để trống', zh: '请留空',
  };
  const modesFolder = join(import.meta.dir, '../../plugin/modes');
  for (const file of readdirSync(modesFolder).filter(name => /^code--.+\.json$/.test(name))) {
    it(`asks only for outstanding next steps in ${file}`, () => {
      const placeholder = JSON.parse(readFileSync(join(modesFolder, file), 'utf8')).prompts?.xml_summary_next_steps_placeholder;
      // A mode without its own placeholder inherits the one checked above.
      if (placeholder === undefined) return;
      const language = file.slice('code--'.length, -'.json'.length);
      expect(LEAVE_EMPTY).toHaveProperty([language]);
      expect(placeholder).toContain(LEAVE_EMPTY[language]);
    });
  }

  it('offers the skip sentinel, not silence, when there is nothing to summarize', () => {
    const prompt = buildSummaryPrompt({
      id: 1,
      memory_session_id: 'memory-session-1',
      project: '/repo',
      user_prompt: 'summarize',
      last_assistant_message: 'Nothing happened.',
    }, summaryMode);

    expect(prompt).toContain('reply with exactly <skip_summary reason="nothing durable" /> instead of an empty response or prose');
    expect(prompt).toContain('at least one of <investigated>, <learned>, <completed>, or <notes>');
    expect(prompt).toContain('Do not invent progress to fill fields; notes-only summaries are accepted.');
  });
});

// #5023: a fresh observer generation opens with the init or continuation
// prompt, and the 100000-char generation budget is checked before its first
// observation, so the user's request in it is bounded like one tool field.
describe('framing prompts bound the user request (#5023)', () => {
  const CODE_MODE = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf8')) as ModeConfig;
  const hugePrompt = 'HEAD_SENTINEL' + 'p'.repeat(200_000) + 'TAIL_SENTINEL';
  const userRequestOf = (prompt: string): string => prompt.match(/<user_request>([\s\S]*?)<\/user_request>/)![1];
  const templateChars = (build: (userPrompt: string) => string): number => build('').length;

  const builders: Array<[string, (userPrompt: string) => string]> = [
    ['buildInitPrompt', userPrompt => buildInitPrompt('repo', 'content-5023', userPrompt, CODE_MODE)],
    ['buildContinuationPrompt', userPrompt => buildContinuationPrompt(userPrompt, 3, 'content-5023', CODE_MODE)],
  ];

  it.each(builders)('%s keeps the head and tail of a 200k-char prompt within the field limit', (_name, build) => {
    const prompt = build(hugePrompt);
    const request = userRequestOf(prompt);
    expect(request.startsWith('HEAD_SENTINEL')).toBe(true);
    expect(request.endsWith('TAIL_SENTINEL')).toBe(true);
    expect(request).toContain(`original_size_chars="${hugePrompt.length}" reason="oversize"`);
    expect(request.length).toBeLessThanOrEqual(OBS_PROMPT_FIELD_MAX_CHARS);
    expect(prompt.length).toBeLessThanOrEqual(OBS_PROMPT_FIELD_MAX_CHARS + templateChars(build));
  });

  it.each(builders)('%s embeds a prompt within the limit unchanged', (_name, build) => {
    const fits = 'q'.repeat(OBS_PROMPT_FIELD_MAX_CHARS);
    expect(userRequestOf(build(fits))).toBe(fits);
  });
});

describe('buildObservationPrompt oversized field truncation (#2468)', () => {
  it('truncates an oversized outcome field with an elided marker, keeping head and tail', () => {
    const huge = 'HEAD_SENTINEL' + 'A'.repeat(60_000) + 'TAIL_SENTINEL';
    const prompt = buildObservationPrompt({
      id: 1,
      tool_name: 'Read',
      tool_input: JSON.stringify({ file: 'big.txt' }),
      tool_output: JSON.stringify({ content: huge }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(prompt).toContain('<elided');
    expect(prompt).toContain('reason="oversize"');
    // head and tail of the raw value are preserved
    expect(prompt).toContain('HEAD_SENTINEL');
    expect(prompt).toContain('TAIL_SENTINEL');
    // the oversized field is actually shrunk well below its raw 60k size
    expect(prompt.length).toBeLessThan(40_000);
  });

  it('leaves a small field untouched (no elided marker)', () => {
    const prompt = buildObservationPrompt({
      id: 2,
      tool_name: 'exec_command',
      tool_input: JSON.stringify({ cmd: 'pwd' }),
      tool_output: JSON.stringify({ output: '/repo' }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    // The prompt always carries a static "<elided chars=... />" instruction line,
    // so assert on the actual truncation marker (reason="oversize") instead.
    expect(prompt).not.toContain('reason="oversize"');
  });
});

describe('buildObservationPrompt image-payload stripping (#3730)', () => {
  const BASE64 = 'iVBORw0KGgoAAAANSUhEUg' + 'A'.repeat(200_000);

  it('withholds image bytes, preserves the caption and MIME, and stays below the truncation cap', () => {
    const toolOutput = JSON.stringify({
      content: [
        { type: 'text', text: 'Took a screenshot of the viewport at 1280x720.' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: BASE64 } },
      ],
    });
    for (const toolName of ['mcp__claude-in-chrome__computer', 'mcp__claude-in-chrome__browser_batch']) {
      const prompt = buildObservationPrompt({
        id: 1,
        tool_name: toolName,
        tool_input: JSON.stringify({ action: 'screenshot' }),
        tool_output: toolOutput,
        created_at_epoch: Date.now(),
        cwd: '/repo',
      });

      expect(/A{200,}/.test(prompt)).toBe(false);
      expect(prompt).not.toContain('iVBORw0KGgo');
      expect(prompt).toContain('Took a screenshot of the viewport');
      expect(prompt).toContain('image data withheld from the observer');
      expect(prompt).toContain('image/png');
      expect(prompt.length).toBeLessThan(2_000);
    }
  });

  it('strips images nested inside arrays and objects', () => {
    const prompt = buildObservationPrompt({
      id: 5,
      tool_name: 'mcp__browser__batch',
      tool_input: JSON.stringify({ steps: [{ shot: { type: 'image', source: { data: BASE64 } } }] }),
      tool_output: JSON.stringify({
        results: { pages: [{ blocks: [{ type: 'image', source: { data: BASE64 } }] }] },
      }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
  });

  it('strips an OpenAI-style inlined data: URL', () => {
    const prompt = buildObservationPrompt({
      id: 6,
      tool_name: 'some_openai_tool',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify({
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + BASE64 } }],
      }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('image data withheld from the observer');
  });

  it('leaves a plain http image URL alone — it is short and it carries signal', () => {
    const prompt = buildObservationPrompt({
      id: 7,
      tool_name: 'some_openai_tool',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify({
        content: [{ type: 'image_url', image_url: { url: 'https://example.com/shot.png' } }],
      }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(prompt).toContain('https://example.com/shot.png');
  });

  it('does not touch ordinary tool output', () => {
    const prompt = buildObservationPrompt({
      id: 8,
      tool_name: 'exec_command',
      tool_input: JSON.stringify({ cmd: 'pwd' }),
      tool_output: JSON.stringify({ output: '/repo', type: 'image_of_the_day' }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(prompt).toContain('/repo');
    expect(prompt).toContain('image_of_the_day');
    expect(prompt).not.toContain('withheld');
  });
});

describe('buildObservationPrompt keeps url-backed image sources (#3730 review)', () => {
  it('still elides an Anthropic source whose url is an inlined data: URL', () => {
    const prompt = buildObservationPrompt({
      id: 10,
      tool_name: 'mcp__browser__shot',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify({
        content: [
          { type: 'image', source: { type: 'url', url: 'data:image/png;base64,' + 'A'.repeat(100_000) } },
        ],
      }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('image data withheld from the observer');
  });

  it('elides an uppercase DATA: URI the same as lowercase data:', () => {
    const prompt = buildObservationPrompt({
      id: 11,
      tool_name: 'mcp__browser__shot',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify({
        content: [
          { type: 'image', source: { type: 'url', url: 'DATA:image/png;base64,' + 'A'.repeat(100_000) } },
        ],
      }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('image data withheld from the observer');
  });
});

describe('buildObservationPrompt strips the MCP image block shape', () => {
  // An MCP tool result carries the bytes on the block itself:
  // { type: 'image', data: '<base64>', mimeType } — no `source`, no `file`.
  const BASE64 = '/9j/4AAQSkZJRgABAQAAAQ' + 'A'.repeat(200_000);

  function mcpScreenshotOutcome() {
    return JSON.stringify({
      content: [
        { type: 'text', text: 'Browser tab: 1, Title: "katalog"' },
        { type: 'image', data: BASE64, mimeType: 'image/png', _meta: { 'codex/imageDetail': 'original' } },
      ],
      isError: false,
    });
  }

  it('keeps no base64 run from an MCP image block, and says what it withheld', () => {
    const prompt = buildObservationPrompt({
      id: 12,
      tool_name: 'mcp__cua_repl__js',
      tool_input: JSON.stringify({ code: 'await tab.screenshot()' }),
      tool_output: mcpScreenshotOutcome(),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain('Browser tab: 1');
    expect(prompt).toContain('image data withheld from the observer');
    expect(prompt).toContain(String(BASE64.length));
    expect(prompt).toContain('image/png');
  });

  it('leaves an image block whose data is not a string alone', () => {
    const prompt = buildObservationPrompt({
      id: 13,
      tool_name: 'mcp__cua_repl__js',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify({ content: [{ type: 'image', data: { ref: 'frame-1' } }] }),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });

    expect(prompt).toContain('frame-1');
    expect(prompt).not.toContain('image data withheld from the observer');
  });
});

describe('buildObservationPrompt elides an inlined data:image URL wherever it sits', () => {
  // A browser tool can return a screenshot as a plain string field of an
  // ordinary object — no content block around it.
  const BASE64 = '/9j/4AAQSkZJRgABAQAAAQ' + 'A'.repeat(200_000);

  function build(toolOutput: unknown) {
    return buildObservationPrompt({
      id: 14,
      tool_name: 'mcp__cua_repl__js',
      tool_input: JSON.stringify({}),
      tool_output: JSON.stringify(toolOutput),
      created_at_epoch: Date.now(),
      cwd: '/repo',
    });
  }

  it('replaces the payload with a marker that keeps the mime type and byte count', () => {
    const prompt = build({
      _meta: { 'codex/toolSurface': { screenshot: {
        pageUrl: 'http://127.0.0.1:8765/', tabId: '1', url: 'data:image/jpeg;base64,' + BASE64,
      } } },
    });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain(`data:image/jpeg;base64,<elided ${BASE64.length} bytes>`);
    expect(prompt).toContain('http://127.0.0.1:8765/');
    expect(prompt).toContain('"tabId": "1"');
  });

  it('elides an uppercase DATA: URL in a string the same way', () => {
    const prompt = build({ shots: ['DATA:image/png;base64,' + BASE64] });

    expect(/A{200,}/.test(prompt)).toBe(false);
    expect(prompt).toContain(`<elided ${BASE64.length} bytes>`);
  });

  it('leaves a small data URL alone — an icon is cheap and may carry signal', () => {
    const icon = 'data:image/png;base64,' + 'B'.repeat(100);
    const prompt = build({ favicon: icon });

    expect(prompt).toContain(icon);
  });

  it('leaves a data URL that is not an image alone', () => {
    const prompt = build({ note: 'data:text/plain;base64,' + 'C'.repeat(2_000) });

    expect(/C{2000}/.test(prompt)).toBe(true);
  });
});

describe('stripImagePayloadsFromField looks inside string values that are themselves JSON', () => {
  // A tool result can reach the observer serialized twice, or carry its
  // content blocks as JSON text inside a string field. The image is then not
  // an object in the parsed field, and no shape matched it.
  const BASE64 = '/9j/4AAQSkZJRgABAQAAAQ' + 'A'.repeat(200_000);
  const result = {
    content: [
      { type: 'text', text: 'Browser tab: 1, Title: "katalog"' },
      { type: 'image', data: BASE64, mimeType: 'image/png' },
    ],
    isError: false,
  };

  it('strips inside a double-encoded field', () => {
    const field = JSON.stringify(JSON.stringify(result));
    const out = stripImagePayloadsFromField(field);

    expect(typeof out).toBe('string');
    expect(/A{200,}/.test(out as string)).toBe(false);
    const inner = JSON.parse(out as string);
    expect(inner.content[0].text).toContain('Browser tab: 1');
    expect(inner.content[1]).toMatchObject({ type: 'image', bytes: BASE64.length, mimeType: 'image/png' });
  });

  it('strips inside a JSON string nested in an ordinary field, and re-serializes only that string', () => {
    const field = JSON.stringify({ exitCode: 0, stdout: JSON.stringify(result) });
    const out = stripImagePayloadsFromField(field) as { exitCode: number; stdout: string };

    expect(out.exitCode).toBe(0);
    expect(typeof out.stdout).toBe('string');
    expect(/A{200,}/.test(out.stdout)).toBe(false);
    expect(JSON.parse(out.stdout).content[0].text).toContain('Browser tab: 1');
  });

  it('returns the field it was given when a nested JSON string has no image in it', () => {
    const nested = JSON.stringify({ rows: Array.from({ length: 40 }, (_, i) => ({ id: i, name: `row ${i}` })) });
    const parsedField = { stdout: nested };
    expect(stripImagePayloadsFromField(parsedField)).toBe(parsedField);

    const textField = JSON.stringify(parsedField);
    expect(stripImagePayloadsFromField(textField)).toBe(textField);
  });

  it('does not parse a short string', () => {
    const short = JSON.stringify({ type: 'image', data: 'abc' });
    const parsedField = { note: short };
    expect(short.length).toBeLessThan(256);
    expect(stripImagePayloadsFromField(parsedField)).toBe(parsedField);
  });

  it('leaves a long string that only looks like JSON alone', () => {
    const parsedField = { stdout: '{ not json ' + 'x'.repeat(500) };
    expect(stripImagePayloadsFromField(parsedField)).toBe(parsedField);
  });
});

describe('stripImagePayloadsFromField is idempotent and bounded on the new shapes', () => {
  // A field is stripped twice: before the condense pass and again at prompt
  // build. The second pass must return what the first produced, unchanged.
  const BASE64 = '/9j/4AAQSkZJRgABAQAAAQ' + 'A'.repeat(200_000);
  const cases: Record<string, unknown> = {
    'MCP image block': { content: [{ type: 'image', data: BASE64, mimeType: 'image/png' }] },
    'data:image URL string': { screenshot: { tabId: '1', url: 'data:image/jpeg;base64,' + BASE64 } },
    'double-encoded field': JSON.stringify({ content: [{ type: 'image', data: BASE64 }] }),
  };

  for (const [name, payload] of Object.entries(cases)) {
    it(`a second pass leaves the ${name} as the first pass left it`, () => {
      const once = stripImagePayloadsFromField(JSON.stringify(payload));
      expect(once).not.toBe(JSON.stringify(payload));
      expect(stripImagePayloadsFromField(once)).toBe(once);
      expect(stripImagePayloadsFromField(JSON.stringify(once))).toBe(JSON.stringify(once));
    });
  }

  it('elides a data:image URL inside a nested JSON string', () => {
    const field = { stdout: JSON.stringify({ tabId: '1', url: 'data:image/png;base64,' + BASE64 }) };
    const out = stripImagePayloadsFromField(field) as { stdout: string };

    expect(JSON.parse(out.stdout)).toEqual({ tabId: '1', url: `data:image/png;base64,<elided ${BASE64.length} bytes>` });
  });

  it('parses a nested JSON string only within the depth guard', () => {
    const image = JSON.stringify({ type: 'image', data: BASE64 });
    const nest = (levels: number): unknown => {
      let node: unknown = image;
      for (let i = 0; i < levels; i++) node = { a: node };
      return node;
    };

    const shallow = nest(3);
    expect(stripImagePayloadsFromField(shallow)).not.toBe(shallow);
    const deep = nest(20);
    expect(stripImagePayloadsFromField(deep)).toBe(deep);
  });
});

describe('stripImagePayloadsFromField parses a nested JSON string only when it may hold an image', () => {
  const BASE64 = '/9j/4AAQSkZJRgABAQAAAQ' + 'A'.repeat(200_000);

  it('returns an image-free 300 KB JSON string untouched without parsing it', () => {
    // An accessibility tree mentions images in prose; that is not a payload.
    const rows = Array.from({ length: 3_000 }, (_, i) => ({ id: i, text: `image Igor ${i}`, path: `/assets/${i}.png` }));
    const nested = JSON.stringify({ rows });
    expect(nested.length).toBeGreaterThan(150_000);
    const field = { stdout: nested + ' '.repeat(Math.max(0, 300_000 - nested.length)) };
    const parse = spyOn(JSON, 'parse');
    try {
      expect(stripImagePayloadsFromField(field)).toBe(field);
      expect(parse).toHaveBeenCalledTimes(0);
    } finally {
      parse.mockRestore();
    }
  });

  it('still strips an image block nested two string levels deep, where its quotes are escaped', () => {
    const inner = JSON.stringify({ content: [{ type: 'image', data: BASE64 }], pad: 'p'.repeat(300) });
    const field = { stdout: JSON.stringify({ result: inner }) };
    const out = stripImagePayloadsFromField(field) as { stdout: string };

    expect(/A{200,}/.test(out.stdout)).toBe(false);
    expect(JSON.parse(JSON.parse(out.stdout).result).content[0]).toMatchObject({ type: 'image', bytes: BASE64.length });
  });
});

describe('mode observation placeholders', () => {
  it('carry no bold field labels that observers echo into stored values (#6628)', () => {
    const modesDir = join(__dirname, '../../plugin/modes');
    const labelled: string[] = [];
    for (const file of readdirSync(modesDir).filter(f => f.endsWith('.json'))) {
      const prompts = JSON.parse(readFileSync(join(modesDir, file), 'utf-8')).prompts ?? {};
      for (const key of ['xml_title_placeholder', 'xml_subtitle_placeholder', 'xml_narrative_placeholder']) {
        if (/\*\*(title|subtitle|narrative)\*\*/.test(prompts[key] ?? '')) labelled.push(`${file}:${key}`);
      }
    }
    expect(labelled).toEqual([]);
  });
});

describe('summary prompt accepts the skip sentinel in every bundled mode (#7400)', () => {
  const modesFolder = join(import.meta.dir, '../../plugin/modes');
  const modeIds = readdirSync(modesFolder)
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -'.json'.length))
    .sort();
  // Unconditional "summary only" wording contradicts the skip rule later in
  // the prompt. The mode footer may use this language, but only after it has
  // been scoped to replies that actually contain a <summary> block.
  const RULES_OUT_SKIP = [
    'Always write at least a minimal summary',
    'You MUST wrap your ENTIRE response in <summary>...</summary> tags.',
    'The ONLY accepted root tag is <summary>',
    'Your response MUST use <summary> as the root tag, NOT <observation>.',
    'Answer a summary request with <summary>...</summary> XML only.',
    'Do not output anything other than the summary',
  ];
  const session = {
    id: 1,
    memory_session_id: 'memory-session-1',
    project: '/repo',
    user_prompt: 'summarize',
    last_assistant_message: 'Hello! What would you like to work on?',
  };
  const footerScope = 'When returning a <summary> block rather than the skip sentinel:';

  beforeAll(() => {
    ModeManager.getInstance().loadMode('code');
  });

  for (const id of modeIds) {
    it(`${id} allows the skip reply and scopes its footer to summary replies`, () => {
      const mode = ModeManager.getInstance().resolveMode(id);
      expect(mode.id).toBe(id);

      const prompt = buildSummaryPrompt(session, mode);
      expect(prompt).toContain('Preserve each distinct, explicit approval separately in <notes>');
      expect(prompt).not.toContain('approval in its own <observation>');
      const scopedFooterIndex = prompt.indexOf(footerScope);
      expect(scopedFooterIndex).toBeGreaterThan(0);
      expect(prompt).toContain('reply with exactly <skip_summary reason="nothing durable" /> instead of an empty response or prose');
      expect(prompt).toContain('unless the skip rule at the end of this prompt applies');
      expect(prompt).toContain('The ONLY accepted replies are one <summary> block or the <skip_summary /> sentinel.');
      expect(prompt).toContain('REMINDER: Unless you are skipping, your response MUST use <summary> as the root tag, NOT <observation>.');

      const beforeFooter = prompt.slice(0, scopedFooterIndex);
      for (const wording of RULES_OUT_SKIP) {
        expect(beforeFooter).not.toContain(wording);
      }
      expect(prompt.slice(scopedFooterIndex + footerScope.length)).toContain(mode.prompts.summary_footer);

      const systemPrompt = buildObserverSystemPrompt(mode);
      expect(systemPrompt).toContain('or with the <skip_summary /> sentinel when that request allows it.');
      expect(systemPrompt).not.toContain('Answer a summary request with <summary>...</summary> XML only.');
    });
  }
});

describe('limits and approvals in every bundled mode', () => {
  const modeIds = readdirSync(join(import.meta.dir, '../../plugin/modes'))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -'.json'.length))
    .sort();

  beforeAll(() => {
    ModeManager.getInstance().loadMode('code');
  });

  for (const id of modeIds) {
    it(`${id} makes each grant an exception to routine skips and requires evidence`, () => {
      const mode = ModeManager.getInstance().resolveMode(id);
      const system = buildObserverSystemPrompt(mode);
      expect(system.indexOf('each distinct, explicit approval in its own <observation>'))
        .toBeGreaterThan(system.indexOf(mode.prompts.skip_guidance));
      expect(system).toContain('Skip only a repeat report of the same grant');
      expect(system).toContain('Start the <title> with "Approval", in English in every output language');
      expect(system).toContain("approving agent's name or ID");
      expect(system).toContain('approval time with timezone, stated reason, and source or decision ID');
      expect(system).toContain('Mark missing details unknown');
      expect(system).toContain('observed, never approved');
      expect(system).toContain('Requests, requirements, denials, examples, secondhand claims and successful execution alone do not prove approval');
      expect(system).toContain('Never assume the requester, executor or observer approved it');
      expect(system).toContain('A past grant gives no new permission');
      expect(buildInitPrompt('demo', 's', 'test', mode)).toContain(system);
      expect(buildContinuationPrompt('test', 2, 's', mode)).toContain(system);
    });

    it(`${id} asks for the user's words, the agent's choice or the file`, () => {
      const systemPrompt = buildObserverSystemPrompt(ModeManager.getInstance().resolveMode(id));
      expect(systemPrompt).toContain("say whose it is: the user's, with their words and the task they were about; the agent's own choice; or a file's, by name. Put that in <facts> and in the <narrative>, and start the <title> with the source, or with each one when the rules come from several: a later agent often sees only the title, and long ones are cut.");
      expect(systemPrompt).toContain("A file or an agent saying the user asked for it is that file's or agent's claim.");
    });
  }
});
