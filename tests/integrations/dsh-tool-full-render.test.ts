import { describe, expect, it } from 'bun:test'
import { formatFullOutput } from '../../src/integrations/dsh-plugin/tools.js'

describe('formatFullOutput', () => {
  it('renders every field the worker returns for a full observation', () => {
    const text = formatFullOutput({
      items: [{
        id: 42,
        title: 'Full observation',
        memorySessionId: 'session-1',
        type: 'decision',
        project: 'project-1',
        subtitle: 'subtitle-1',
        text: 'text-1',
        narrative: 'narrative-1',
        facts: ['fact-1'],
        concepts: ['concept-1'],
        filesRead: ['read-1'],
        filesModified: ['modified-1'],
        metadata: { key: 'value' },
        createdAt: '2026-01-01T00:00:00.000Z',
        createdAtEpoch: 1767225600000,
        promptNumber: 3,
        discoveryTokens: 1234,
        contentHash: 'hash-1',
        generatedByModel: 'model-1',
        relevanceCount: 2,
        mergedIntoProject: 'merged-project',
        agentType: 'agent-type',
        agentId: 'agent-id',
        syncedAt: 1767225700000,
        originDeviceId: 'device-1',
        originLocalId: 'local-1',
        syncRev: 'sync-rev-1',
      }],
    })

    expect(text).toContain('#42 Full observation')
    expect(text).toContain('type=decision')
    expect(text).toContain('project=project-1')
    expect(text).toContain('session=session-1')
    expect(text).toContain('created=2026-01-01T00:00:00.000Z')
    expect(text).toContain('subtitle: subtitle-1')
    expect(text).toContain('narrative: narrative-1')
    expect(text).toContain('text: text-1')
    expect(text).toContain('facts: ["fact-1"]')
    expect(text).toContain('concepts: ["concept-1"]')
    expect(text).toContain('filesRead: ["read-1"]')
    expect(text).toContain('filesModified: ["modified-1"]')
    expect(text).toContain('metadata: {"key":"value"}')
    expect(text).toContain('contentHash: hash-1')
    expect(text).toContain('createdAtEpoch: 1767225600000')
    expect(text).toContain('promptNumber: 3')
    expect(text).toContain('discoveryTokens: 1234')
    expect(text).toContain('generatedByModel: model-1')
    expect(text).toContain('relevanceCount: 2')
    expect(text).toContain('mergedIntoProject: merged-project')
    expect(text).toContain('agentType: agent-type')
    expect(text).toContain('agentId: agent-id')
    expect(text).toContain('syncedAt: 1767225700000')
    expect(text).toContain('originDeviceId: device-1')
    expect(text).toContain('originLocalId: local-1')
    expect(text).toContain('syncRev: sync-rev-1')
  })

  it('keeps empty results and worker-provided content unchanged', () => {
    expect(formatFullOutput({ items: [] })).toBe('No results found.')
    expect(formatFullOutput({ items: [], content: 'worker content' })).toBe('worker content')
  })
})
