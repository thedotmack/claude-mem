import { describe, expect, it } from 'bun:test'
import { localApiTokenHeadersFor } from '../../src/shared/local-api-token.js'

describe('localApiTokenHeadersFor plain-HTTP remote host', () => {
  const token = 'cmem_test_token_12345'
  const localOrigin = 'http://127.0.0.1:37700'

  it('sends the token over plain http when workerOrigin equals localOrigin and remoteTokenHost matches', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://remote-worker.example.com:37700',
      localOrigin: 'http://remote-worker.example.com:37700',
      configuredHost: 'remote-worker.example.com',
      remoteTokenHost: 'remote-worker.example.com',
    })
    expect(headers['x-claude-mem-token']).toBe(token)
  })

  it('does not send the token to a remote host when remoteTokenHost does not match', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://remote-worker.example.com:37700',
      localOrigin: 'http://remote-worker.example.com:37700',
      configuredHost: 'remote-worker.example.com',
      remoteTokenHost: 'different.example.com',
    })
    expect(headers).toEqual({})
  })

  it('does not send the token to an unconfigured remote host', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://attacker.example.com:37700',
      localOrigin,
      configuredHost: '',
      remoteTokenHost: '',
    })
    expect(headers).toEqual({})
  })

  it('does not send the token over https to a remote host without matching remoteTokenHost', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'https://remote-worker.example.com:37700',
      localOrigin,
      configuredHost: 'remote-worker.example.com',
      remoteTokenHost: '',
    })
    expect(headers).toEqual({})
  })

  it('does not send the token over plain http when workerOrigin differs from localOrigin', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://remote-worker.example.com:99999',
      localOrigin: 'http://remote-worker.example.com:37700',
      configuredHost: 'remote-worker.example.com',
      remoteTokenHost: 'remote-worker.example.com',
    })
    expect(headers).toEqual({})
  })

  it('still sends the token to the loopback local worker unchanged', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://127.0.0.1:37700',
      localOrigin,
      configuredHost: '',
      remoteTokenHost: '',
    })
    expect(headers['x-claude-mem-token']).toBe(token)
  })

  it('rejects whitespace-only remoteTokenHost as unset', () => {
    const headers = localApiTokenHeadersFor({
      token,
      workerOrigin: 'http://remote-worker.example.com:37700',
      localOrigin: 'http://remote-worker.example.com:37700',
      configuredHost: 'remote-worker.example.com',
      remoteTokenHost: '   ',
    })
    expect(headers).toEqual({})
  })
})
