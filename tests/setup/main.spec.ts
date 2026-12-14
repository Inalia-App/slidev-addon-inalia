import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchAccount, fetchRealtime, fetchTalk, echo, runtimeInitialized } = vi.hoisted(() => ({
  fetchAccount: vi.fn(),
  fetchRealtime: vi.fn(),
  fetchTalk: vi.fn(),
  echo: vi.fn(class {}),
  runtimeInitialized: vi.fn(),
}))

vi.mock('@slidev/types', () => ({ defineAppSetup: (setup: unknown) => setup }))
vi.mock('../../utils/api', () => ({ fetchAccount, fetchRealtime, fetchTalk }))
vi.mock('../../utils/telemetry', () => ({ runtimeInitialized, operationFailed: vi.fn() }))
vi.mock('laravel-echo', () => ({ default: echo }))
vi.mock('pusher-js', () => ({ default: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  fetchAccount.mockResolvedValue({ id: 42, username: 'current-owner' })
  fetchRealtime.mockResolvedValue({ key: 'deck-key', wsHost: 'live.example.com', wssPort: 8443, forceTLS: true })
  fetchTalk.mockResolvedValue({ number: 7, demo_mode: false })
  vi.stubEnv('VITE_INALIA_API_KEY', 'token')
  vi.stubEnv('VITE_INALIA_TALK_NUMBER', '7')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('deck startup', () => {
  it('discovers the account before connecting or fetching the talk', async () => {
    let resolveAccount!: (account: { id: number, username: string }) => void
    fetchAccount.mockReturnValue(new Promise<{ id: number, username: string }>((resolve) => {
      resolveAccount = resolve
    }))
    const { default: setup } = await import('../../setup/main')
    const provide = vi.fn()
    const startup = setup({ app: { provide } } as any)

    expect(fetchAccount).toHaveBeenCalledTimes(1)
    expect(echo).not.toHaveBeenCalled()
    expect(fetchTalk).not.toHaveBeenCalled()

    resolveAccount({ id: 42, username: 'current-owner' })
    await startup

    expect(echo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      broadcaster: 'reverb',
      key: 'deck-key',
      wsHost: 'live.example.com',
      wssPort: 8443,
      forceTLS: true,
      authorizer: expect.any(Function),
    }))
    expect(fetchTalk).toHaveBeenCalledExactlyOnceWith('current-owner')
    expect(provide).toHaveBeenCalledWith('username', 'current-owner')
    expect(provide).toHaveBeenCalledWith('talk', { number: 7, demo_mode: false })
    expect(runtimeInitialized).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { demoMode: false, userId: 42 })
  })

  it('starts OAuth without a username environment variable', async () => {
    vi.stubGlobal('__INALIA_OAUTH_MODE__', true)
    vi.stubGlobal('__INALIA_OAUTH_SESSION__', 'local-session')
    vi.stubEnv('VITE_INALIA_API_KEY', '')
    vi.stubEnv('VITE_INALIA_USERNAME', undefined)
    const { default: setup } = await import('../../setup/main')
    const provide = vi.fn()

    await setup({ app: { provide } } as any)

    expect(fetchAccount).toHaveBeenCalledTimes(1)
    expect(fetchTalk).toHaveBeenCalledExactlyOnceWith('current-owner')
    expect(provide).toHaveBeenCalledWith('username', 'current-owner')
  })

  it('does not discover the account in static mode', async () => {
    vi.stubEnv('VITE_INALIA_API_KEY', '')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { default: setup } = await import('../../setup/main')

    await setup({ app: { provide: vi.fn() } } as any)

    expect(fetchAccount).not.toHaveBeenCalled()
    expect(fetchRealtime).not.toHaveBeenCalled()
    expect(echo).not.toHaveBeenCalled()
    expect(fetchTalk).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith('Bootstrap with: npx inalia slidev setup. OAuth requires a local Slidev dev server; exports use static data.')
    expect(info.mock.calls.flat().join('\n')).not.toContain('npx slidev-addon-inalia')
  })

  it('does not open a socket if discovery fails', async () => {
    const error = new Error('Realtime is unavailable')
    fetchRealtime.mockRejectedValueOnce(error)
    const { default: setup } = await import('../../setup/main')

    await expect(setup({ app: { provide: vi.fn() } } as any)).rejects.toBe(error)
    expect(echo).not.toHaveBeenCalled()
    expect(runtimeInitialized).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { error, userId: 42 })
  })

  it('retains the discovered account ID when talk initialization fails', async () => {
    const error = new TypeError('Invalid talk response')
    fetchTalk.mockRejectedValueOnce(error)
    const { default: setup } = await import('../../setup/main')
    await expect(setup({ app: { provide: vi.fn() } } as any)).rejects.toBe(error)
    expect(runtimeInitialized).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { error, userId: 42 })
  })

  it('stops startup if account discovery fails', async () => {
    const error = new Error('Unauthorized')
    fetchAccount.mockRejectedValue(error)
    const { default: setup } = await import('../../setup/main')

    await expect(setup({ app: { provide: vi.fn() } } as any)).rejects.toBe(error)

    expect(fetchAccount).toHaveBeenCalledTimes(1)
    expect(echo).not.toHaveBeenCalled()
    expect(fetchTalk).not.toHaveBeenCalled()
    expect(runtimeInitialized).toHaveBeenCalledExactlyOnceWith(expect.any(Number), { error })
  })
})
