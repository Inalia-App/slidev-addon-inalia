// @vitest-environment node
import type { ViteDevServer } from 'vite'
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eligible, inaliaTelemetryPlugin, isTelemetryRequest } from '../../plugins/telemetry'

const { createProviders, capture, close } = vi.hoisted(() => ({ createProviders: vi.fn(), capture: vi.fn(), close: vi.fn(async () => {}) }))
vi.mock('../../plugins/telemetry/providers', () => ({ createProviders }))
let server: ViteDevServer | undefined
let directory: string
beforeEach(async () => {
  vi.clearAllMocks()
  directory = await mkdtemp(join(tmpdir(), 'inalia-addon-bridge-'))
  vi.stubEnv('XDG_CONFIG_HOME', directory)
  vi.stubEnv('INALIA_TELEMETRY', '1')
  vi.stubEnv('DO_NOT_TRACK', '')
  vi.stubEnv('VITE_INALIA_TALK_NUMBER', '7')
  vi.stubEnv('VITE_INALIA_API_KEY', '')
  vi.stubEnv('VITE_INALIA_ENDPOINT', 'https://api.inalia.app')
  createProviders.mockResolvedValue({ capture, close, reportServer: vi.fn() })
})
afterEach(async () => {
  await server?.close()
  server = undefined
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})
const flags = { __DEV__: 'true', __SLIDEV_HAS_SERVER__: 'true' }
async function start(define = flags): Promise<{ base: string, capability: string }> {
  server = await createServer({
    root: directory,
    envDir: directory,
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    define,
    plugins: [inaliaTelemetryPlugin({ destinations: { posthogApiKey: 'phc_test', posthogHost: 'https://eu.i.posthog.com', sentryDsn: '' }, version: '0.2.11' })],
    server: { host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  return { base: server.resolvedUrls!.local[0].replace(/\/$/, ''), capability: JSON.parse(server.config.define!.__INALIA_TELEMETRY_CAPABILITY__) }
}
const event = { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 10, user_id: 42, demo_mode: false }
function send(base: string, capability: string, body: unknown = event, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/_inalia/telemetry`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Origin': base, 'X-Inalia-Telemetry': capability, ...headers }, body: JSON.stringify(body) })
}

describe('eligibility', () => {
  it('uses Slidev runtime flags rather than NODE_ENV development', () => {
    expect(eligible({ command: 'serve', define: flags }, {})).toBe(true)
    expect(eligible({ command: 'serve', define: flags }, { NODE_ENV: 'development' })).toBe(true)
    expect(eligible({ command: 'build', define: flags }, { INALIA_TELEMETRY: '1' })).toBe(false)
    expect(eligible({ command: 'serve', define: flags }, {}, true)).toBe(false)
    expect(eligible({ command: 'serve', define: {} }, {})).toBe(false)
    expect(eligible({ command: 'serve', define: { ...flags, __DEV__: 'false' } }, { INALIA_TELEMETRY: '1' })).toBe(false)
  })
  it.each([{ CI: 'true' }, { VITEST: 'true' }, { NODE_ENV: 'test' }])('excludes contributor/CI contexts by default: %j', (env) => {
    expect(eligible({ command: 'serve', define: flags }, env)).toBe(false)
    expect(eligible({ command: 'serve', define: flags }, { ...env, INALIA_TELEMETRY: '1' })).toBe(true)
  })
})

describe('local telemetry bridge', () => {
  it.each(['', 'api-secret'])('works independently of OAuth (API key %s)', async (key) => {
    vi.stubEnv('VITE_INALIA_API_KEY', key)
    const { base, capability } = await start()
    expect(capability).toMatch(/^[a-f0-9]{64}$/)
    expect(createProviders).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ authMode: key ? 'token' : 'oauth', officialApi: true }))
    const response = await send(base, capability)
    expect(response.status).toBe(204)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(capture).toHaveBeenCalledExactlyOnceWith(event)
  })
  it.each(['missing', 'opt-out', 'dnt', 'export', 'static'])('exposes no bridge/capability or providers when %s', async (reason) => {
    if (reason === 'missing')
      vi.stubEnv('INALIA_TELEMETRY', undefined)
    if (reason === 'opt-out')
      vi.stubEnv('INALIA_TELEMETRY', '0')
    if (reason === 'dnt')
      vi.stubEnv('DO_NOT_TRACK', '1')
    if (reason === 'static')
      vi.stubEnv('VITE_INALIA_TALK_NUMBER', '')
    const { base, capability } = await start(reason === 'export' ? { ...flags, __DEV__: 'false' } : flags)
    expect(capability).toBe('')
    expect((await send(base, capability)).status).toBe(404)
    expect(createProviders).not.toHaveBeenCalled()
  })
  it('rejects unauthorized and cross-origin requests', async () => {
    const { base, capability } = await start()
    expect((await send(base, 'wrong')).status).toBe(403)
    expect((await send(base, capability, event, { Origin: 'https://attacker.example' })).status).toBe(403)
    expect((await send(base, capability, event, { Origin: base.replace('http:', 'https:') })).status).toBe(403)
    expect((await send(base, capability, event, { Origin: '' })).status).toBe(403)
    expect(capture).not.toHaveBeenCalled()
  })
  it('rejects unsupported, arbitrary and malformed payloads', async () => {
    const { base, capability } = await start()
    for (const body of [null, [], { ...event, token: 'secret' }, { ...event, user_id: '42' }, { ...event, duration_ms: Infinity }, { event: 'talk_started' }, { ...event, question: 'private' }])
      expect((await send(base, capability, body)).status).toBe(400)
    expect((await send(base, capability, event, { 'Content-Type': 'text/plain' })).status).toBe(400)
    expect((await fetch(`${base}/_inalia/telemetry`, { method: 'OPTIONS' })).status).toBe(403)
    expect((await fetch(`${base}/_inalia/telemetry?secret=1`, { method: 'POST', headers: { 'Origin': base, 'X-Inalia-Telemetry': capability, 'Content-Type': 'application/json' }, body: '{' })).status).toBe(400)
    expect((await send(base, capability, { ...event, extra: 'x'.repeat(9000) })).status).toBe(413)
    expect(capture).not.toHaveBeenCalled()
  })
  it('rejects malformed JSON, unsupported methods and encoded bodies', async () => {
    const { base, capability } = await start()
    const headers = { 'Origin': base, 'X-Inalia-Telemetry': capability, 'Content-Type': 'application/json' }
    expect((await fetch(`${base}/_inalia/telemetry`, { method: 'POST', headers, body: '{' })).status).toBe(400)
    expect((await fetch(`${base}/_inalia/telemetry`, { method: 'GET', headers })).status).toBe(400)
    expect((await send(base, capability, event, { 'Content-Encoding': 'gzip' })).status).toBe(400)
    expect(capture).not.toHaveBeenCalled()
  })
  it('bounds chunked bodies and rejects slow requests', async () => {
    const { base, capability } = await start()
    const open = (body: string, end: boolean): Promise<number> => new Promise((resolve, reject) => {
      const request = httpRequest(`${base}/_inalia/telemetry`, {
        method: 'POST',
        headers: { 'Origin': base, 'X-Inalia-Telemetry': capability, 'Content-Type': 'application/json' },
      }, (response) => {
        response.resume()
        resolve(response.statusCode!)
      })
      request.on('error', reject)
      request.write(body)
      if (end)
        request.end()
    })
    expect(await open('x'.repeat(9000), true)).toBe(400)
    expect(await open('{', false)).toBe(400)
    expect(capture).not.toHaveBeenCalled()
  })
  it('bounds concurrent bodies independently of the event rate', async () => {
    const { base, capability } = await start()
    const pending = Array.from({ length: 4 }, () => {
      const request = httpRequest(`${base}/_inalia/telemetry`, {
        method: 'POST',
        headers: { 'Origin': base, 'X-Inalia-Telemetry': capability, 'Content-Type': 'application/json' },
      })
      request.on('error', () => {})
      request.write('{')
      return request
    })
    try {
      await new Promise(resolve => setTimeout(resolve, 30))
      expect((await send(base, capability)).status).toBe(429)
      expect(capture).not.toHaveBeenCalled()
    }
    finally {
      pending.forEach(request => request.destroy())
    }
  })
  it('rate limits with bounded server-wide state', async () => {
    const { base, capability } = await start()
    for (let index = 0; index < 120; index++)
      expect((await send(base, capability)).status).toBe(204)
    expect((await send(base, capability)).status).toBe(429)
    expect(capture).toHaveBeenCalledTimes(120)
  })
  it('marks self-hosted accounts ineligible for identity linking', async () => {
    vi.stubEnv('VITE_INALIA_ENDPOINT', 'https://self.example')
    await start()
    expect(createProviders).toHaveBeenCalledWith(expect.objectContaining({ officialApi: false }))
  })
  it('closes providers on server shutdown', async () => {
    await start()
    await server!.close()
    server = undefined
    expect(close).toHaveBeenCalled()
  })
  it('does not retain providers or capabilities when restarting after opt-out', async () => {
    await start()
    vi.stubEnv('INALIA_TELEMETRY', '0')
    await server!.restart()
    expect(server!.config.define!.__INALIA_TELEMETRY_CAPABILITY__).toBe('""')
    expect(createProviders).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalled()
  })
  it('fails open for provider initialization errors', async () => {
    createProviders.mockRejectedValue(new Error('SDK unavailable'))
    const { base, capability } = await start()
    expect((await send(base, capability)).status).toBe(404)
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('loopback validation', () => {
  const request = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'host': 'localhost:3030', 'origin': 'http://localhost:3030', 'x-inalia-telemetry': 'capability' } }
  it('rejects LAN callers, DNS rebinding, credentials and OAuth capability reuse', () => {
    expect(isTelemetryRequest(request, 'capability', false)).toBe(true)
    expect(isTelemetryRequest({ ...request, socket: { remoteAddress: '192.168.0.1' } }, 'capability', false)).toBe(false)
    for (const host of ['attacker.test:3030', 'attacker@localhost:3030', 'localhost:3030/path'])
      expect(isTelemetryRequest({ ...request, headers: { ...request.headers, host } }, 'capability', false)).toBe(false)
    expect(isTelemetryRequest({ ...request, headers: { 'host': 'localhost:3030', 'x-inalia-session': 'capability' } }, 'capability', false)).toBe(false)
    expect(isTelemetryRequest(request, '', false)).toBe(false)
  })
})
