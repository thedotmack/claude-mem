import { describe, expect, it } from 'bun:test'
import { requireServerAuth } from '../../src/server/middleware/auth.js'

function makeRequest(overrides: {
  headers?: Record<string, string | string[] | undefined>
  ip?: string
  socketRemoteAddress?: string
}): Request {
  const headers = new Headers(overrides.headers ?? {})
  return new Request('http://localhost/health', {
    method: 'GET',
    headers,
  }) as unknown as Request & {
    ip?: string
    socket?: { remoteAddress?: string }
    header?: (name: string) => string | string[] | undefined
  }
}

function expressLike(req: Request, overrides: { ip?: string; socketRemoteAddress?: string } = {}) {
  const header = (name: string) => req.headers.get(name) ?? undefined
  return {
    ...req,
    ip: overrides.ip ?? '127.0.0.1',
    socket: { remoteAddress: overrides.socketRemoteAddress ?? '127.0.0.1' },
    header,
    get: (name: string) => header(name),
  } as unknown as {
    ip: string
    socket: { remoteAddress?: string }
    header: (name: string) => string | string[] | undefined
    get: (name: string) => string | undefined
    method: string
    url: string
    headers: Headers
  }
}

function responseMock() {
  const res: any = {
    _status: 0 as number,
    _body: null as any,
    status: function (s: number) {
      this._status = s
      return this
    },
    json: function (b: any) {
      this._body = b
      return this
    },
    setHeader: function () {
      return this
    },
  }
  return res
}

function nextCalled() {
  let called = false
  const next = () => {
    called = true
  }
  return { next, called: () => called }
}

describe('requireServerAuth local-dev bypass (#2541)', () => {
  const neverDb = () => {
    throw new Error('database must not be reached during local-dev bypass')
  }

  it('grants bypass only when ALL six conditions hold', async () => {
    const req = expressLike(
      makeRequest({ headers: { host: 'localhost' } }),
      { ip: '127.0.0.1', socketRemoteAddress: '127.0.0.1' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'local-dev',
      allowLocalDevBypass: true,
    })
    await handler(req, responseMock(), next)
    expect(called()).toBe(true)
  })

  it('denies bypass when no API key AND authMode is not local-dev', async () => {
    const req = expressLike(
      makeRequest({ headers: { host: 'localhost' } }),
      { ip: '127.0.0.1', socketRemoteAddress: '127.0.0.1' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'api-key',
      allowLocalDevBypass: true,
    })
    const res = responseMock()
    await handler(req, res, next)
    expect(called()).toBe(false)
    expect(res._status).toBe(401)
  })

  it('denies bypass when allowLocalDevBypass is false', async () => {
    const req = expressLike(
      makeRequest({ headers: { host: 'localhost' } }),
      { ip: '127.0.0.1', socketRemoteAddress: '127.0.0.1' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'local-dev',
      allowLocalDevBypass: false,
    })
    const res = responseMock()
    await handler(req, res, next)
    expect(called()).toBe(false)
    expect(res._status).toBe(401)
  })

  it('denies bypass when request is not from localhost IP', async () => {
    const req = expressLike(
      makeRequest({ headers: { host: 'localhost' } }),
      { ip: '10.0.0.5', socketRemoteAddress: '10.0.0.5' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'local-dev',
      allowLocalDevBypass: true,
    })
    const res = responseMock()
    await handler(req, res, next)
    expect(called()).toBe(false)
    expect(res._status).toBe(401)
  })

  it('denies bypass when Host header is not loopback', async () => {
    const req = expressLike(
      makeRequest({ headers: { host: 'example.com' } }),
      { ip: '127.0.0.1', socketRemoteAddress: '127.0.0.1' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'local-dev',
      allowLocalDevBypass: true,
    })
    const res = responseMock()
    await handler(req, res, next)
    expect(called()).toBe(false)
    expect(res._status).toBe(401)
  })

  it('denies bypass when forwarded client headers are present', async () => {
    const req = expressLike(
      makeRequest({
        headers: { host: 'localhost', 'x-forwarded-for': '127.0.0.1' },
      }),
      { ip: '127.0.0.1', socketRemoteAddress: '127.0.0.1' },
    )
    const { next, called } = nextCalled()
    const handler = requireServerAuth(neverDb, {
      authMode: 'local-dev',
      allowLocalDevBypass: true,
    })
    const res = responseMock()
    await handler(req, res, next)
    expect(called()).toBe(false)
    expect(res._status).toBe(401)
  })

})
