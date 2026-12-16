import { describe, expect, it } from 'bun:test';
import {
  extractToolErrorQualificationFromToolResponse,
  projectToolErrorQualification,
  sanitizeToolErrorMetadataForExport,
  summarizeBatchToolErrorQualification,
  withToolErrorQualification,
} from '../../src/shared/tool-error-qualification.js';

describe('projectToolErrorQualification', () => {
  it('returns false and zero for missing, malformed, or non-object metadata', () => {
    for (const raw of [null, undefined, '', '   ', '{bad json', '[]', '123', '"text"', true, []]) {
      expect(projectToolErrorQualification(raw)).toEqual({
        hasToolError: false,
        validationIssueCount: 0,
      });
    }
  });

  it('projects boolean is_error=true without validationIssues', () => {
    expect(projectToolErrorQualification({ is_error: true })).toEqual({
      hasToolError: true,
      validationIssueCount: 0,
    });
    expect(projectToolErrorQualification(JSON.stringify({ is_error: true }))).toEqual({
      hasToolError: true,
      validationIssueCount: 0,
    });
  });

  it('rejects non-boolean string is_error values (fail-closed)', () => {
    expect(projectToolErrorQualification({ is_error: 'true' })).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
    expect(projectToolErrorQualification('{"is_error":"true"}')).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
  });

  it('projects validationIssues array length without leaking raw issue messages', () => {
    const result = projectToolErrorQualification({
      validationIssues: [
        { path: 'command', code: 'missing', message: 'SECRET_TOKEN_ALPHA' },
        { path: 'args', code: 'type', message: 'SECRET_TOKEN_BETA' },
      ],
    });

    expect(result).toEqual({
      hasToolError: true,
      validationIssueCount: 2,
    });
    expect(JSON.stringify(result)).not.toContain('SECRET_TOKEN');
  });

  it('projects positive integer validationIssueCount and ignores negative or non-integer counts', () => {
    expect(projectToolErrorQualification({ validationIssueCount: 3 })).toEqual({
      hasToolError: true,
      validationIssueCount: 3,
    });
    expect(projectToolErrorQualification({ validationIssueCount: 0 })).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
    expect(projectToolErrorQualification({ validationIssueCount: -2 })).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
    expect(projectToolErrorQualification({ validationIssueCount: 1.5 })).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
  });

  it('falls back to a positive validationIssueCount when validationIssues is empty', () => {
    expect(projectToolErrorQualification({ validationIssues: [], validationIssueCount: 2 })).toEqual({
      hasToolError: true,
      validationIssueCount: 2,
    });
    expect(projectToolErrorQualification({ is_error: false, validationIssues: [], validationIssueCount: 2 })).toEqual({
      hasToolError: true,
      validationIssueCount: 2,
    });
  });

  it('accepts integral JSON real encodings and rejects unsafe or fractional counts', () => {
    expect(projectToolErrorQualification('{"validationIssueCount":1.0}')).toEqual({
      hasToolError: true,
      validationIssueCount: 1,
    });
    expect(projectToolErrorQualification('{"validationIssueCount":1e2}')).toEqual({
      hasToolError: true,
      validationIssueCount: 100,
    });
    expect(projectToolErrorQualification({ validationIssueCount: Number.MAX_SAFE_INTEGER })).toEqual({
      hasToolError: true,
      validationIssueCount: Number.MAX_SAFE_INTEGER,
    });
    expect(projectToolErrorQualification({ validationIssueCount: Number.MAX_SAFE_INTEGER + 1 })).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
    expect(projectToolErrorQualification('{"validationIssueCount":1e300}')).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
  });
});

describe('withToolErrorQualification', () => {
  it('leaves metadata unchanged when no tool error occurred', () => {
    expect(withToolErrorQualification(null, { isError: false, validationIssueCount: 0 })).toBeNull();
    const existing = JSON.stringify({ cmem_line_anchors_v1: [{ path: 'a.ts', line: 1, text: 'const x = 1;' }] });
    expect(withToolErrorQualification(existing, { isError: false, validationIssueCount: 0 })).toBe(existing);
  });

  it('merges privacy-safe qualification while preserving existing metadata keys', () => {
    const existing = JSON.stringify({
      cmem_line_anchors_v1: [{ path: 'src/app.ts', line: 12, text: 'export const ready = true;' }],
    });
    const merged = withToolErrorQualification(existing, { isError: true, validationIssueCount: 2 });
    expect(merged).not.toBeNull();
    expect(JSON.parse(merged!)).toEqual({
      cmem_line_anchors_v1: [{ path: 'src/app.ts', line: 12, text: 'export const ready = true;' }],
      is_error: true,
      validationIssueCount: 2,
    });
  });

  it('omits validationIssueCount when count is zero', () => {
    const merged = withToolErrorQualification(null, { isError: true, validationIssueCount: 0 });
    expect(JSON.parse(merged!)).toEqual({ is_error: true });
  });

  it('does not overwrite malformed existing metadata', () => {
    expect(withToolErrorQualification('{corrupt', { isError: true, validationIssueCount: 1 })).toBe('{corrupt');
  });
});

describe('extractToolErrorQualificationFromToolResponse & summarizeBatchToolErrorQualification', () => {
  it('detects is_error, isError, and validationIssues from JSON strings or objects', () => {
    expect(extractToolErrorQualificationFromToolResponse(JSON.stringify({
      is_error: true,
      error: 'RAW_SECRET_ERR',
      validationIssues: [{ path: 'cmd', code: 'invalid', message: 'RAW_SECRET_ISSUE' }],
    }))).toEqual({
      hasToolError: true,
      validationIssueCount: 1,
    });

    expect(extractToolErrorQualificationFromToolResponse({ isError: true })).toEqual({
      hasToolError: true,
      validationIssueCount: 0,
    });

    expect(extractToolErrorQualificationFromToolResponse(JSON.stringify('{"is_error":true}'))).toEqual({
      hasToolError: false,
      validationIssueCount: 0,
    });
  });

  it('qualifies a batch only when every observed tool call failed, summing its issues', () => {
    const summary = summarizeBatchToolErrorQualification([
      { type: 'observation', tool_response: JSON.stringify({ is_error: true, validationIssues: [{ message: 'SECRET_1' }] }) },
      { type: 'observation', tool_response: { isError: true, validationIssues: [{ message: 'SECRET_2' }, { message: 'SECRET_3' }] } },
      { type: 'summarize' },
    ]);

    expect(summary).toEqual({
      hasToolError: true,
      validationIssueCount: 3,
    });
    expect(JSON.stringify(summary)).not.toContain('SECRET_');
  });

  it('does not qualify a batch that mixes failed and successful tool calls', () => {
    expect(summarizeBatchToolErrorQualification([
      { type: 'observation', tool_response: JSON.stringify({ ok: true }) },
      { type: 'observation', tool_response: JSON.stringify({ is_error: true, validationIssues: [{ message: 'SECRET_1' }] }) },
    ])).toEqual({ hasToolError: false, validationIssueCount: 0 });
    // A plain-text response, or none at all, is not an error report.
    expect(summarizeBatchToolErrorQualification([
      { type: 'observation', tool_response: 'file written' },
      { type: 'observation', tool_response: { isError: true } },
    ])).toEqual({ hasToolError: false, validationIssueCount: 0 });
    expect(summarizeBatchToolErrorQualification([
      { type: 'observation' },
      { type: 'observation', tool_response: { isError: true } },
    ])).toEqual({ hasToolError: false, validationIssueCount: 0 });
  });

  it('does not qualify a batch with no observed tool calls', () => {
    expect(summarizeBatchToolErrorQualification([])).toEqual({ hasToolError: false, validationIssueCount: 0 });
    expect(summarizeBatchToolErrorQualification([{ type: 'summarize' }])).toEqual({ hasToolError: false, validationIssueCount: 0 });
  });
});

describe('sanitizeToolErrorMetadataForExport', () => {
  it('keeps unrelated metadata keys and strips raw tool-error details', () => {
    const sanitized = sanitizeToolErrorMetadataForExport(JSON.stringify({
      cmem_line_anchors_v1: [{ path: 'src/app.ts', line: 3, text: 'export const ok = true;' }],
      sourceFingerprint: 'note-revision',
      is_error: true,
      error: 'RAW_SECRET_ERROR',
      tool_response: { error: 'RAW_SECRET_TOOL_RESPONSE' },
      validationIssues: [{ path: 'cmd', code: 'invalid', message: 'RAW_SECRET_ISSUE' }],
    }));

    expect(sanitized).not.toBeNull();
    expect(JSON.parse(sanitized!)).toEqual({
      cmem_line_anchors_v1: [{ path: 'src/app.ts', line: 3, text: 'export const ok = true;' }],
      sourceFingerprint: 'note-revision',
      is_error: true,
      validationIssueCount: 1,
    });
    expect(sanitized).not.toContain('RAW_SECRET');
  });

  it('leaves unrelated metadata byte-for-byte unchanged', () => {
    const metadata = JSON.stringify({ cmem_media_v1: [{ id: 'm1' }], sourceFingerprint: 'rev' });
    expect(sanitizeToolErrorMetadataForExport(metadata)).toBe(metadata);
  });

  it('strips a lone error field while preserving media refs', () => {
    const sanitized = sanitizeToolErrorMetadataForExport(JSON.stringify({
      error: 'RAW_SECRET_ERROR',
      cmem_media_v1: [{ id: 'm1' }],
    }));

    expect(sanitized).not.toBeNull();
    expect(JSON.parse(sanitized!)).toEqual({ cmem_media_v1: [{ id: 'm1' }] });
    expect(sanitized).not.toContain('RAW_SECRET');
  });

  it('drops unparseable metadata instead of exporting raw bytes', () => {
    expect(sanitizeToolErrorMetadataForExport(null)).toBeNull();
    expect(sanitizeToolErrorMetadataForExport(undefined)).toBeNull();
    expect(sanitizeToolErrorMetadataForExport('')).toBeNull();
    expect(sanitizeToolErrorMetadataForExport('{bad json')).toBeNull();
    expect(sanitizeToolErrorMetadataForExport('{"error":"RAW_SECRET"')).toBeNull();
  });
});
