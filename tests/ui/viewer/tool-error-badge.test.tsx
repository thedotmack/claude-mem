import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecordRow } from '../../../src/ui/viewer/components/RecordRow.js';
import { MemorySearchToolErrorFilter } from '../../../src/ui/viewer/components/MemorySearchControls.js';
import type { Observation } from '../../../src/ui/viewer/types.js';
import { memorySearchUrl } from '../../../src/ui/viewer/utils/memory-search.js';

const baseObservation: Observation = {
  id: 42,
  memory_session_id: 'mem-1',
  content_session_id: 'sess-1',
  project: 'demo',
  platform_source: 'claude',
  type: 'bugfix',
  title: 'Run shell command',
  subtitle: null,
  narrative: 'Observed tool execution',
  text: null,
  facts: '[]',
  concepts: '[]',
  files_read: '[]',
  files_modified: '[]',
  prompt_number: 1,
  created_at: '2025-01-01T00:00:00.000Z',
  created_at_epoch: Date.UTC(2025, 0, 1),
};

describe('RecordRow tool error badge', () => {
  it('renders a badge with validation issue count when hasToolError is true and validationIssueCount > 0', () => {
    const html = renderToStaticMarkup(
      <RecordRow
        item={{ ...baseObservation, itemType: 'observation', hasToolError: true, validationIssueCount: 2 }}
        open={false}
        onToggle={() => {}}
      />,
    );

    expect(html).toContain('data-testid="tool-error-badge"');
    expect(html).toContain('Tool error (2 validation issues)');
  });

  it('renders a generic tool-error badge without a zero count when validationIssueCount is 0', () => {
    const html = renderToStaticMarkup(
      <RecordRow
        item={{ ...baseObservation, itemType: 'observation', hasToolError: true, validationIssueCount: 0 }}
        open={false}
        onToggle={() => {}}
      />,
    );

    expect(html).toContain('data-testid="tool-error-badge"');
    expect(html).toContain('>Tool error<');
    expect(html).not.toContain('0 validation');
  });

  it('does not render any badge when hasToolError is false even if narrative mentions is_error', () => {
    const html = renderToStaticMarkup(
      <RecordRow
        item={{
          ...baseObservation,
          itemType: 'observation',
          narrative: 'is_error: true validationIssues failed',
          hasToolError: false,
          validationIssueCount: 0,
        }}
        open={false}
        onToggle={() => {}}
      />,
    );

    expect(html).not.toContain('data-testid="tool-error-badge"');
    expect(html).not.toContain('Tool error');
  });
});

describe('MemorySearchToolErrorFilter & memorySearchUrl', () => {
  it('renders an accessible toggle button for tool errors', () => {
    const inactiveHtml = renderToStaticMarkup(<MemorySearchToolErrorFilter active={false} onToggle={() => {}} />);
    expect(inactiveHtml).toContain('Tool errors');
    expect(inactiveHtml).toContain('aria-pressed="false"');

    const activeHtml = renderToStaticMarkup(<MemorySearchToolErrorFilter active={true} onToggle={() => {}} />);
    expect(activeHtml).toContain('aria-pressed="true"');
    expect(activeHtml).toContain('mem-types-trigger--chosen');
  });

  it('includes hasToolError=true in memorySearchUrl even without query text or dates', () => {
    const url = memorySearchUrl('', 'demo', new Set(), { start: '', end: '' }, true);
    expect(url).not.toBeNull();
    const parsed = new URL(`http://localhost${url}`);
    expect(parsed.searchParams.get('hasToolError')).toBe('true');
    expect(parsed.searchParams.get('project')).toBe('demo');
    expect(parsed.searchParams.get('viewer')).toBe('true');
  });

  it('omits hasToolError when inactive', () => {
    const url = memorySearchUrl('needle', 'demo', new Set(), { start: '', end: '' }, false);
    expect(url).not.toBeNull();
    const parsed = new URL(`http://localhost${url}`);
    expect(parsed.searchParams.get('hasToolError')).toBeNull();
  });
});
