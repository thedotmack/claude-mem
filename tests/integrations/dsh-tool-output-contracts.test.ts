import { describe, expect, it } from 'bun:test'
import { applyMemoryTools } from '../../src/integrations/dsh-plugin/tools.js'
import type { MemSearchResult } from '../../src/integrations/dsh-plugin/types.js'

type SchemaNode = {
  type?: string
  properties?: Record<string, SchemaNode>
  items?: SchemaNode
  additionalProperties?: boolean
  required?: string[]
}

interface RegisteredTool {
  description: string
  name: string
  output: {
    schema: SchemaNode
    render: (args: unknown, value: unknown) => Array<{ type: string; text?: string }>
  }
  execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown>
}

const indexItem = {
  id: 7,
  title: 'Timeline row',
  type: 'bugfix',
  project: 'demo',
  createdAtEpoch: 1_700_000_000_000,
  narrative: 'context row',
}

function stubWorker() {
  const timelineResult: MemSearchResult = { items: [indexItem] }
  return {
    search: async () => ({ items: [indexItem] }),
    timeline: async () => timelineResult,
    getObservations: async () => ({
      items: [indexItem, { id: 8, title: 'Full row', text: 'details', facts: ['a'] }],
    }),
    save: async () => ({ success: true, id: 9, title: 'Saved', project: 'demo', message: 'saved' }),
    context: async () => 'context text',
  }
}

function registerTools(worker: unknown): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>()
  const ctx = {
    tools: {
      register: (definition: RegisteredTool) => {
        tools.set(definition.name, definition)
        return definition
      },
    },
  }
  const context = ctx as unknown as Parameters<typeof applyMemoryTools>[0]
  const client = worker as Parameters<typeof applyMemoryTools>[1]
  applyMemoryTools(context, client, { timeoutMs: 1_000 })
  return tools
}

/**
 * Minimal structural check of the tool output schemas the plugin declares to
 * the host: every required field must be present, every field in the value must
 * be declared unless the schema allows extra properties, and declared primitive
 * types must match.
 */
function schemaViolations(schema: SchemaNode, value: unknown, path = '$'): string[] {
  if (schema.type === 'string') {
    return typeof value === 'string' ? [] : [`${path}: expected string, got ${typeof value}`]
  }
  if (schema.type === 'number') {
    return typeof value === 'number' ? [] : [`${path}: expected number, got ${typeof value}`]
  }
  if (schema.type === 'boolean') {
    return typeof value === 'boolean' ? [] : [`${path}: expected boolean, got ${typeof value}`]
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${path}: expected array, got ${typeof value}`]
    const itemSchema = schema.items
    if (itemSchema === undefined) return []
    return value.flatMap((entry, index) => schemaViolations(itemSchema, entry, `${path}[${index}]`))
  }
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return [`${path}: expected object, got ${value === null ? 'null' : typeof value}`]
    }
    const violations: string[] = []
    for (const key of schema.required ?? []) {
      if ((value as Record<string, unknown>)[key] === undefined) violations.push(`${path}.${key}: required field is missing`)
    }
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const property = schema.properties?.[key]
      if (property === undefined) {
        if (schema.additionalProperties === false) violations.push(`${path}.${key}: not declared in output schema`)
        continue
      }
      violations.push(...schemaViolations(property, nested, `${path}.${key}`))
    }
    return violations
  }
  return []
}

describe('DSH memory tool output contracts', () => {
  it('advertises search first with native tool names', () => {
    const search = registerTools(stubWorker()).get('mem_search')
    expect(search?.description).toMatch(/Search Claude-Mem first.*mem_timeline.*mem_get_observations/)
  })

  it('mem_timeline declares createdAtEpoch, which its executor returns', async () => {
    const timeline = registerTools(stubWorker()).get('mem_timeline')
    expect(timeline).toBeDefined()
    const result = await timeline!.execute({ query: 'context' }, {})
    expect(result).toMatchObject({ items: [{ id: 7, createdAtEpoch: 1_700_000_000_000 }] })
    expect(schemaViolations(timeline!.output.schema, result)).toEqual([])
  })

  it('mem_timeline asks for the three items each side that its parameters promise', async () => {
    const requests: unknown[] = []
    const worker = { ...stubWorker(), timeline: async (request: unknown) => { requests.push(request); return { items: [indexItem] } } }
    await registerTools(worker).get('mem_timeline')!.execute({ anchor: 7 }, {})
    expect(requests).toMatchObject([{ anchor: 7, depthBefore: 3, depthAfter: 3 }])
  })

  it('mem_timeline declares the same index item fields as mem_search', () => {
    const tools = registerTools(stubWorker())
    const itemKeys = (name: string) =>
      Object.keys(tools.get(name)!.output.schema.properties!.items!.items!.properties!).sort()
    expect(itemKeys('mem_timeline')).toEqual(itemKeys('mem_search'))
  })

  it('reports a missing required field', () => {
    const { schema } = registerTools(stubWorker()).get('mem_timeline')!.output
    expect(schemaViolations(schema, {})).toEqual(['$.items: required field is missing'])
    expect(schemaViolations(schema, { items: [{ id: 7 }] })).toEqual(['$.items[0].title: required field is missing'])
  })

  it('every registered memory tool returns values accepted by its declared output schema', async () => {
    const tools = registerTools(stubWorker())
    const invocations: Record<string, Record<string, unknown>> = {
      mem_search: { query: 'context' },
      mem_timeline: { query: 'context' },
      mem_get_observations: { ids: [7, 8] },
      mem_save: { text: 'remember this' },
      mem_context: { projects: 'demo' },
    }
    for (const [name, args] of Object.entries(invocations)) {
      const tool = tools.get(name)
      expect(tool, `missing tool ${name}`).toBeDefined()
      const result = await tool!.execute(args, {})
      expect(schemaViolations(tool!.output.schema, result), `${name} output`).toEqual([])
      const rendered = tool!.output.render(args, result)
      expect(rendered.length).toBeGreaterThan(0)
      expect(typeof rendered[0]!.text).toBe('string')
    }
  })
})
