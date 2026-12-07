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
