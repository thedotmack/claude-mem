/**
 * Local HTTP client for the claude-mem worker. Self-contained: reimplements the
 * small deadline/timeout helpers locally so this package has no
 * `@deepseek-ai/dsh-timeout` dependency.
 * @module dsh-claude-mem/worker
 */

import { MemError } from './types.js'
import type {
  MemContextRequest,
  MemGetObservationsRequest,
  MemObservation,
  MemSaveRequest,
  MemSaveResult,
  MemSearchRequest,
  MemSearchResult,
  MemSessionInitRequest,
  MemSessionSummarizeRequest,
  MemTimelineRequest,
} from './types.js'
import { dedupeObservations, dedupeRenderedTable } from './dedupe.js'
import { branchHeadQuery, parseBranchHead, readBranchHead, readGitHead } from '../../utils/git-head.js'
import { readHarnessBooleanSetting, resolveHarnessAuthHeaders, withHarnessAuth } from '../harness-worker.js'

/** Resolved client limits. */
export interface WorkerLimits {
  /** Worker base URL, e.g. `http://127.0.0.1:37700`. */
  baseUrl: string
  /** Per-request timeout in milliseconds. */
  timeoutMs: number
  /** Collapse duplicate observations in query results. Defaults to true. */
  dedupe?: boolean
}

const MEM_TIMEOUT = 'MEM_TIMEOUT'

/** A deadline signal plus its timer cleanup; safe to dispose once. */
interface Deadline {
  readonly signal: AbortSignal
  [Symbol.dispose](): void
}

/** Fuse an upstream signal with an identifiable timeout. */
function deadline(upstream: AbortSignal | undefined, timeoutMs: number, code: string): Deadline {
  if (timeoutMs <= 0) {
    return { signal: upstream ?? new AbortController().signal, [Symbol.dispose]() {} }
  }
  const timer = new AbortController()
  const id = setTimeout(() => { timer.abort(new TimeoutReason(code, timeoutMs)) }, timeoutMs)
  return {
    signal: upstream !== undefined ? AbortSignal.any([upstream, timer.signal]) : timer.signal,
    [Symbol.dispose]() { clearTimeout(id) },
  }
}

class TimeoutReason extends Error {
  override name = 'TimeoutReason'
  constructor(readonly code: string, readonly timeoutMs: number) {
    super(`${code} after ${timeoutMs}ms`)
  }
}

function timeoutOf(x: AbortSignal, code: string): TimeoutReason | undefined {
  const reason: unknown = x.reason
  return reason instanceof TimeoutReason && reason.code === code ? reason : undefined
}

function requestError(error: unknown, requestSignal: AbortSignal, callerSignal?: AbortSignal): MemError {
  const reason = timeoutOf(requestSignal, MEM_TIMEOUT)
  if (reason !== undefined) return new MemError(`memory request timed out after ${reason.timeoutMs}ms`, 'MEM_TIMEOUT')
  if (callerSignal?.aborted) return new MemError('memory request aborted', 'MEM_ABORTED')
  if (error instanceof MemError) return error
  return new MemError(`memory request failed: ${error instanceof Error ? error.message : String(error)}`, 'MEM_PROVIDER_ERROR', { cause: error })
}

async function responseError(response: Response): Promise<MemError> {
  let text: string
  try {
    text = await response.text()
  } catch (error) {
    // The headers are still useful when a failed worker closes its response
    // early. The outer request classifier keeps timeout/abort precedence.
    return new MemError(`memory worker returned HTTP ${response.status}: response body could not be read`, 'MEM_PROVIDER_ERROR', { cause: error })
  }
  return new MemError(`memory worker returned HTTP ${response.status}: ${text.slice(0, 500)}`, 'MEM_PROVIDER_ERROR')
}

function checkoutQuery(cwd: string | undefined, kind: 'search' | 'timeline' | 'context'): URLSearchParams {
  if (!cwd || !readHarnessBooleanSetting('CLAUDE_MEM_BRANCH_SCOPED_MEMORY', true)) return new URLSearchParams()
  // Only cached context needs a fingerprint of the other refs.
  if (kind === 'context') return new URLSearchParams(branchHeadQuery(readBranchHead(cwd)))
  const head = readGitHead(cwd)
  return new URLSearchParams(branchHeadQuery(head && parseBranchHead(head.repoRoot, head.branch, head.commitSha)))
}

/**
 * The local claude-mem worker HTTP client. The worker is a separate process;
 * network availability fails loudly at execution time.
 */
export class WorkerClient {
  constructor(private readonly limits: WorkerLimits) {}

  async search(request: MemSearchRequest, signal?: AbortSignal): Promise<MemSearchResult> {
    const query = checkoutQuery(request.cwd?.trim(), 'search')
    query.set('query', request.query)
    if (request.limit !== undefined) query.set('limit', String(request.limit))
    if (request.project !== undefined) query.set('project', request.project)
    if (request.platformSource !== undefined) query.set('platformSource', request.platformSource)
    if (request.type !== undefined) query.set('type', request.type)
    if (request.obsType !== undefined) query.set('obs_type', request.obsType)
    if (request.dateStart !== undefined) query.set('dateStart', request.dateStart)
    if (request.dateEnd !== undefined) query.set('dateEnd', request.dateEnd)
    if (request.offset !== undefined) query.set('offset', String(request.offset))
    if (request.orderBy !== undefined) query.set('orderBy', request.orderBy)
    return await this.query('/api/search', query, signal)
  }

  async timeline(request: MemTimelineRequest, signal?: AbortSignal): Promise<MemSearchResult> {
    const query = checkoutQuery(request.cwd?.trim(), 'timeline')
    if (request.anchor !== undefined) query.set('anchor', String(request.anchor))
    if (request.query !== undefined) query.set('query', request.query)
    if (request.depthBefore !== undefined) query.set('depth_before', String(request.depthBefore))
    if (request.depthAfter !== undefined) query.set('depth_after', String(request.depthAfter))
    if (request.project !== undefined) query.set('project', request.project)
    if (request.platformSource !== undefined) query.set('platformSource', request.platformSource)
    return await this.query('/api/timeline', query, signal)
  }

  async getObservations(request: MemGetObservationsRequest, signal?: AbortSignal): Promise<MemSearchResult> {
    if (request.ids.length === 0) throw new MemError('at least one observation id is required', 'MEM_INVALID_REQUEST')
    // Dedupe requested ids client-side, keeping the first occurrence of each id
    // in order. Duplicate ids in one batch would post duplicate full records and
    // burn tokens against the completed-observation deduplication budget.
    const ids = [...new Set(request.ids)]
    const body: Record<string, unknown> = { ids }
    if (request.project !== undefined) body.project = request.project
    const raw: unknown = await this.requestJson<unknown>('/api/observations/batch', { method: 'POST', body }, signal)
    // Records requested by id are returned as asked: collapsing equal content
    // here would make a requested id silently disappear.
    return { items: (Array.isArray(raw) ? raw : []).map(asObservation) }
  }

  async save(request: MemSaveRequest, signal?: AbortSignal): Promise<MemSaveResult> {
    if (request.text.trim().length === 0) throw new MemError('memory text must be a non-empty string', 'MEM_INVALID_REQUEST')
    const body: Record<string, unknown> = { text: request.text }
    if (request.title !== undefined) body.title = request.title
    if (request.project !== undefined) body.project = request.project
    if (request.cwd !== undefined) body.cwd = request.cwd
    if (request.metadata !== undefined) body.metadata = request.metadata
    return await this.requestJson<MemSaveResult>('/api/memory/save', { method: 'POST', body }, signal)
  }

  async context(request: MemContextRequest, signal?: AbortSignal): Promise<string> {
    const projects = request.projects?.trim()
    const cwd = request.cwd?.trim()
    if (!projects && !cwd) throw new MemError('a project or cwd is required', 'MEM_INVALID_REQUEST')
    const query = checkoutQuery(cwd, 'context')
    if (projects) query.set('projects', projects)
    // The checkout travels with a project override too, so the worker can
    // still apply CLAUDE_MEM_EXCLUDED_PROJECTS to it.
    if (cwd) query.set('cwd', cwd)
    if (request.platformSource !== undefined) query.set('platformSource', request.platformSource)
    if (request.full !== undefined) query.set('full', String(request.full))
    if (request.colors !== undefined) query.set('colors', String(request.colors))
    return await this.requestText('/api/context/inject', query, signal)
  }

  async sessionInit(request: MemSessionInitRequest, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { contentSessionId: request.contentSessionId }
    if (request.project !== undefined) body.project = request.project
    if (request.prompt !== undefined) body.prompt = request.prompt
    if (request.platformSource !== undefined) body.platformSource = request.platformSource
    if (request.customTitle !== undefined) body.customTitle = request.customTitle
    await this.requestJson<unknown>('/api/sessions/init', { method: 'POST', body }, signal)
  }

  async sessionSummarize(request: MemSessionSummarizeRequest, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { contentSessionId: request.contentSessionId }
    if (request.project !== undefined) body.project = request.project
    if (request.platformSource !== undefined) body.platformSource = request.platformSource
    await this.requestJson<unknown>('/api/sessions/summarize', { method: 'POST', body }, signal)
  }

  private async query(path: string, query: URLSearchParams, signal?: AbortSignal): Promise<MemSearchResult> {
    const raw: unknown = await this.requestJson<unknown>(path, { method: 'GET', query }, signal)
    return this.finalizeResult(normalizeQueryResult(raw))
  }

  /** Apply dedup (when enabled) to a normalized result's items and rendered text. */
  private finalizeResult(result: MemSearchResult): MemSearchResult {
    if (this.limits.dedupe === false) return result
    return {
      items: dedupeObservations(result.items),
      ...(result.content !== undefined
        ? { content: dedupeRenderedTable(result.content) }
        : {}),
    }
  }

  private async requestJson<T>(path: string, options: { method: 'GET' | 'POST'; query?: URLSearchParams; body?: unknown }, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new MemError('memory request aborted', 'MEM_ABORTED')
    using d = deadline(signal, this.limits.timeoutMs, MEM_TIMEOUT)
    const url = this.urlFor(path, options.query)
    const init: RequestInit = { method: options.method, signal: d.signal }
    // Bun before 1.4 can resend a POST when a reused socket closes before the reply.
    if (options.method === 'POST') init.keepalive = false
    if (options.body !== undefined) {
      init.headers = { 'content-type': 'application/json' }
      init.body = JSON.stringify(options.body)
    }
    try {
      const response = await fetch(url, withHarnessAuth(init, resolveHarnessAuthHeaders(this.limits.baseUrl)))
      if (!response.ok) {
        throw await responseError(response)
      }
      const result: unknown = await response.json()
      // Search/timeline use the MCP result envelope, including errors returned
      // with HTTP 200. Keep those failures out of the successful memory index.
      // The MemError passes through requestError unchanged.
      if (result !== null && typeof result === 'object' && !Array.isArray(result)
        && (result as Record<string, unknown>).isError === true) {
        const message = contentText((result as Record<string, unknown>).content)
        throw new MemError(message?.slice(0, 500) || 'memory worker returned an error', 'MEM_PROVIDER_ERROR')
      }
      return result as T
    } catch (error: unknown) {
      throw requestError(error, d.signal, signal)
    }
  }

  private async requestText(path: string, query: URLSearchParams, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new MemError('memory request aborted', 'MEM_ABORTED')
    using d = deadline(signal, this.limits.timeoutMs, MEM_TIMEOUT)
    const url = this.urlFor(path, query)
    try {
      const response = await fetch(url, withHarnessAuth({ method: 'GET', signal: d.signal }, resolveHarnessAuthHeaders(this.limits.baseUrl)))
      if (!response.ok) {
        throw await responseError(response)
      }
      return await response.text()
    } catch (error: unknown) {
      throw requestError(error, d.signal, signal)
    }
  }

  private urlFor(path: string, query?: URLSearchParams): string {
    const base = this.limits.baseUrl.replace(/\/+$/, '')
    const qs = query !== undefined && query.size > 0 ? `?${query.toString()}` : ''
    return `${base}${path}${qs}`
  }
}

function normalizeQueryResult(raw: unknown): MemSearchResult {
  if (Array.isArray(raw)) {
    return { items: raw.map(asObservation) }
  }
  if (raw !== null && typeof raw === 'object') {
    const { content, ...rest } = raw as Record<string, unknown>
    const items: MemObservation[] = Array.isArray(rest.items) ? (rest.items as unknown[]).map(asObservation) : []
    const text = contentText(content)
    return { items, ...text !== undefined ? { content: text } : {} }
  }
  return { items: [] }
}

function asObservation(value: unknown): MemObservation {
  const record = (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const id = typeof record.id === 'number' ? record.id : Number(record.id) || 0
  return {
    id,
    title: typeof record.title === 'string' ? record.title : '',
    ...optionalString(record.memory_session_id, 'memorySessionId'),
    ...optionalString(record.type, 'type'),
    ...optionalString(record.project, 'project'),
    ...optionalString(record.subtitle, 'subtitle'),
    ...optionalString(record.text, 'text'),
    ...optionalString(record.narrative, 'narrative'),
    ...optionalStringArray(record.facts, 'facts'),
    ...optionalStringArray(record.concepts, 'concepts'),
    ...optionalStringArray(record.files_read, 'filesRead'),
    ...optionalStringArray(record.files_modified, 'filesModified'),
    ...optionalObject(record.metadata, 'metadata'),
    ...optionalString(record.created_at, 'createdAt'),
    ...typeof record.created_at_epoch === 'number'
      ? { createdAtEpoch: record.created_at_epoch }
      : typeof record.createdAtEpoch === 'number' ? { createdAtEpoch: record.createdAtEpoch } : {},
    ...typeof record.prompt_number === 'number' ? { promptNumber: record.prompt_number } : {},
    ...typeof record.discovery_tokens === 'number' ? { discoveryTokens: record.discovery_tokens } : {},
    ...optionalString(record.content_hash, 'contentHash'),
    ...optionalString(record.generated_by_model, 'generatedByModel'),
    ...typeof record.relevance_count === 'number' ? { relevanceCount: record.relevance_count } : {},
    ...optionalString(record.merged_into_project, 'mergedIntoProject'),
    ...optionalString(record.agent_type, 'agentType'),
    ...optionalString(record.agent_id, 'agentId'),
    ...typeof record.synced_at === 'number' ? { syncedAt: record.synced_at } : {},
    ...optionalString(record.origin_device_id, 'originDeviceId'),
    ...optionalString(record.origin_local_id, 'originLocalId'),
    ...optionalString(record.sync_rev, 'syncRev'),
  }
}

function optionalString(value: unknown, key: string): Record<string, string> {
  return typeof value === 'string' ? { [key]: value } : {}
}

/**
 * The worker encodes list fields (`facts`, `concepts`, `files_read`,
 * `files_modified`) as JSON arrays inside strings (e.g. `"[]"`). Decode them to
 * real arrays for parity with a human reading the raw API response.
 */
function optionalStringArray(value: unknown, key: string): Record<string, readonly string[]> {
  if (Array.isArray(value)) {
    const arr = value.filter((v): v is string => typeof v === 'string')
    return arr.length > 0 ? { [key]: arr } : {}
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (Array.isArray(parsed)) {
        const arr = parsed.filter((v): v is string => typeof v === 'string')
        return { [key]: arr }
      }
    } catch {
      // Not valid JSON; fall through to no-op.
    }
  }
  return {}
}

/** The worker encodes `metadata` as a JSON object inside a string. */
function optionalObject(value: unknown, key: string): Record<string, Readonly<Record<string, unknown>>> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return { [key]: value as Record<string, unknown> }
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { [key]: parsed as Record<string, unknown> }
      }
    } catch {
      // Not valid JSON; fall through to no-op.
    }
  }
  return {}
}

function contentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const texts = content
    .filter((block): block is { type: string; text?: unknown } =>
      block !== null && typeof block === 'object' && (block as Record<string, unknown>).type === 'text',
    )
    .map(block => block.text)
    .filter((text): text is string => typeof text === 'string')
  return texts.length > 0 ? texts.join('\n') : undefined
}
