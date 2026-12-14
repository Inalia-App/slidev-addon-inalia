import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))

vi.mock('ofetch', () => ({ ofetch: { create: () => request } }))

beforeEach(() => {
  vi.resetModules()
  request.mockReset()
  vi.stubEnv('VITE_INALIA_TALK_NUMBER', '7')
  vi.stubEnv('VITE_INALIA_USERNAME', 'obsolete-username')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('demo mode', () => {
  it('uses the discovered account and supports empty mutation responses', async () => {
    request.mockResolvedValue(undefined)
    const { startDemoMode, stopDemoMode } = await import('../../utils/api')

    await expect(startDemoMode('owner/name')).resolves.toBeUndefined()
    await expect(stopDemoMode('owner/name')).resolves.toBeUndefined()

    expect(request).toHaveBeenCalledWith('/api/owner%2Fname/talks/7/demo-mode', { method: 'POST' })
    expect(request).toHaveBeenCalledWith('/api/owner%2Fname/talks/7/demo-mode', { method: 'DELETE' })
  })

  it.each(['startDemoMode', 'stopDemoMode'] as const)('propagates %s failures', async (method) => {
    const error = new Error('Forbidden')
    request.mockRejectedValueOnce(error)
    const api = await import('../../utils/api')

    await expect(api[method]('current-owner')).rejects.toBe(error)
  })
})

describe('realtime discovery', () => {
  it.each([
    ['https://api.example.com', 'wss://live.example.com', 443, true],
    ['https://api.example.com', 'wss://live.example.com:8443', 8443, true],
    ['http://localhost:8000', 'ws://localhost:8080', 8080, false],
  ] as const)('configures Echo from %s with %s', async (endpoint, origin, port, secure) => {
    vi.stubEnv('VITE_INALIA_ENDPOINT', endpoint)
    request.mockResolvedValueOnce({ data: { protocol: 'pusher', url: `${origin}/app/deck-key?protocol=7` } })
    const { fetchRealtime } = await import('../../utils/api')

    expect(await fetchRealtime()).toEqual({
      key: 'deck-key',
      wsHost: new URL(origin).hostname,
      wsPort: port,
      wssPort: port,
      forceTLS: secure,
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/realtime', { retry: 0 })
  })

  it.each([
    { protocol: 'other', url: 'wss://live.example.com/app/key' },
    { protocol: 'pusher', url: 'not a URL' },
    { protocol: 'pusher', url: 'https://live.example.com/app/key' },
    { protocol: 'pusher', url: 'ws://live.example.com/app/key' },
    { protocol: 'pusher', url: 'wss://live.example.com/app/' },
    { protocol: 'pusher', url: 'wss://user:password@live.example.com/app/key' },
  ])('rejects invalid discovery data: %j', async (data) => {
    vi.stubEnv('VITE_INALIA_ENDPOINT', 'https://api.example.com')
    request.mockResolvedValueOnce({ data })
    const { fetchRealtime } = await import('../../utils/api')

    await expect(fetchRealtime()).rejects.toThrow('Inalia realtime discovery failed')
  })
})

describe('account discovery', () => {
  it('uses the explicitly supplied token owner for all routes', async () => {
    request.mockImplementation(async (path: string) => {
      if (path === '/api/me')
        return { data: { id: 42, username: 'current-owner' } }
      return { data: { number: 7 } }
    })
    const { fetchAccount, fetchTalk, fetchQuestion, runTalk } = await import('../../utils/api')

    const { username } = await fetchAccount()
    expect(username).toBe('current-owner')
    await Promise.all([fetchTalk(username), fetchQuestion(username, 2), runTalk(username)])

    expect(request.mock.calls.filter(([path]) => path === '/api/me')).toHaveLength(1)
    expect(request).toHaveBeenCalledWith('/api/current-owner/talks/7')
    expect(request).toHaveBeenCalledWith('/api/current-owner/talks/7/questions/2')
    expect(request).toHaveBeenCalledWith('/api/current-owner/talks/7/run', { method: 'POST' })
  })

  it.each([
    {},
    { data: {} },
    { data: { username: null } },
    { data: { username: '' } },
    { data: { username: '   ' } },
  ])('rejects account discovery without a valid username: %j', async (response) => {
    request.mockResolvedValueOnce(response)
    const { fetchAccount } = await import('../../utils/api')

    await expect(fetchAccount()).rejects.toThrow('Inalia account discovery failed: username is missing.')
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/me')
  })

  it('discovers the OAuth owner through the local proxy without a configured username', async () => {
    vi.stubGlobal('__INALIA_OAUTH_MODE__', true)
    vi.stubEnv('VITE_INALIA_USERNAME', undefined)
    request.mockResolvedValueOnce({ data: { id: 42, username: 'oauth-owner' } })
    const { fetchAccount } = await import('../../utils/api')

    expect(await fetchAccount()).toEqual({ id: 42, username: 'oauth-owner' })
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/me')
  })

  it('ignores stale username configuration in OAuth mode', async () => {
    vi.stubGlobal('__INALIA_OAUTH_MODE__', true)
    request.mockResolvedValueOnce({ data: { id: 42, username: 'actual-owner' } })
    const { fetchAccount } = await import('../../utils/api')

    expect(await fetchAccount()).toEqual({ id: 42, username: 'actual-owner' })
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/me')
  })

  it.each([undefined, null, 0, -1, 1.5, '42', Number.MAX_SAFE_INTEGER + 1])('requires the numeric account ID provided by the API (%s)', async (id) => {
    request.mockResolvedValueOnce({ data: { id, username: 'owner' } })
    const { fetchAccount } = await import('../../utils/api')
    await expect(fetchAccount()).rejects.toThrow('Inalia account discovery failed: account ID is missing.')
  })

  it('propagates account discovery errors', async () => {
    const error = new Error('Unauthorized')
    request.mockRejectedValueOnce(error)
    const { fetchAccount } = await import('../../utils/api')

    await expect(fetchAccount()).rejects.toBe(error)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('encodes the supplied username in route paths', async () => {
    request.mockResolvedValueOnce({ data: { number: 7 } })
    const { fetchTalk } = await import('../../utils/api')

    await fetchTalk('owner/name')

    expect(request).toHaveBeenLastCalledWith('/api/owner%2Fname/talks/7')
  })

  it('keeps requests for different accounts independent', async () => {
    request.mockResolvedValue({ data: { number: 7 } })
    const { fetchTalk } = await import('../../utils/api')

    await Promise.all([fetchTalk('first-owner'), fetchTalk('second-owner')])

    expect(request).toHaveBeenCalledWith('/api/first-owner/talks/7')
    expect(request).toHaveBeenCalledWith('/api/second-owner/talks/7')
  })
})
