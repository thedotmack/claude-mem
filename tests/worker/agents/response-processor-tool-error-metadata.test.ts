import { describe, expect, it } from 'bun:test';
import { deriveObservationMetadata } from '../../../src/services/worker/agents/ResponseProcessor.js';

describe('ResponseProcessor observation metadata tool error qualification', () => {
  it('attaches privacy-safe tool error qualification when a claimed message failed', () => {
    const metadata = deriveObservationMetadata(
      { files_read: [], files_modified: [] },
      [],
      [
        {
          type: 'observation',
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf /tmp/secret-arg' },
          tool_response: JSON.stringify({
            is_error: true,
            error: 'SECRET_STDERR_LINE',
            validationIssues: [
              { path: 'command', code: 'denied', message: 'SECRET_VALIDATION_MSG' },
            ],
          }),
        },
      ],
    );

    expect(metadata).not.toBeNull();
    expect(JSON.parse(metadata!)).toEqual({
      is_error: true,
      validationIssueCount: 1,
    });
    expect(metadata).not.toContain('SECRET_STDERR_LINE');
    expect(metadata).not.toContain('SECRET_VALIDATION_MSG');
    expect(metadata).not.toContain('secret-arg');
  });

  it('merges tool error qualification alongside line anchors', () => {
    const metadata = deriveObservationMetadata(
      { files_read: [], files_modified: ['src/app.ts'] },
      [{ path: 'src/app.ts', line: 7, text: 'export const ready = true;' }],
      [
        {
          type: 'observation',
          tool_name: 'Edit',
          tool_response: { isError: true },
        },
      ],
    );

    expect(metadata).not.toBeNull();
    expect(JSON.parse(metadata!)).toEqual({
      cmem_line_anchors_v1: [{ path: 'src/app.ts', line: 7, text: 'export const ready = true;' }],
      is_error: true,
    });
  });

  it('does not mark observations from a batch that mixes failed and successful calls', () => {
    const metadata = deriveObservationMetadata(
      { files_read: [], files_modified: [] },
      [],
      [
        {
          type: 'observation',
          tool_name: 'Edit',
          tool_response: JSON.stringify({ is_error: true, error: 'String to replace not found in file.' }),
        },
        {
          type: 'observation',
          tool_name: 'Edit',
          tool_response: JSON.stringify({ filePath: 'src/app.ts', success: true }),
        },
      ],
    );

    expect(metadata).toBeNull();
  });

  it('marks observations from a batch whose every call failed, summing validation issues', () => {
    const metadata = deriveObservationMetadata(
      { files_read: [], files_modified: [] },
      [],
      [
        {
          type: 'observation',
          tool_name: 'Bash',
          tool_response: JSON.stringify({ is_error: true, validationIssues: [{ message: 'SECRET_A' }] }),
        },
        {
          type: 'observation',
          tool_name: 'Write',
          tool_response: { isError: true, validationIssues: [{ message: 'SECRET_B' }, { message: 'SECRET_C' }] },
        },
      ],
    );

    expect(metadata).not.toBeNull();
    expect(JSON.parse(metadata!)).toEqual({ is_error: true, validationIssueCount: 3 });
    expect(metadata).not.toContain('SECRET_');
  });

  it('returns null when neither line anchors nor tool errors are present', () => {
    const metadata = deriveObservationMetadata(
      { files_read: [], files_modified: [] },
      [],
      [
        {
          type: 'observation',
          tool_name: 'Read',
          tool_response: JSON.stringify({ ok: true }),
        },
      ],
    );

    expect(metadata).toBeNull();
  });
});
