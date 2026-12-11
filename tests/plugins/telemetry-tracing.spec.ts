// @vitest-environment node
import type { ViteDevServer } from 'vite'
import { Buffer } from 'node:buffer'
import { gunzipSync } from 'node:zlib'
import { getClient, getCurrentScope } from '@sentry/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inaliaOAuthPlugin } from '../../plugins/oauth'
import { createProviders } from '../../plugins/telemetry/providers'
import { serverTelemetry } from '../../plugins/telemetry/state'

const settings = vi.hoisted(() => ({ sampled: true }))
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return { ...crypto, randomBytes: (size: number) => size === 4 ? Buffer.alloc(4, settings.sampled ? 0 : 255) : crypto.randomBytes(size) }
})
vi.mock('vite', () => ({ loadEnv: () => ({}) }))
vi.mock('../../plugins/oauth/client', () => ({ accessToken: async () => 'secret-token' }))

const options = {
  destinations: { posthogApiKey: '', posthogHost: '', sentryDsn: 'https://public@sentry.example.com/1' },
  installationId: 'installation',
  version: '0.2.11',
  authMode: 'oauth' as const,
  officialApi: true,
}
function transport() {
  const events: any[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const bytes = typeof init.body === 'string' ? undefined : Buffer.from(init.body as ArrayBuffer)
    const body = typeof init.body === 'string' ? init.body : new Headers(init.headers).get('content-encoding') === 'gzip' ? gunzipSync(bytes!).toString() : bytes!.toString()
    events.push(JSON.parse(body.split('\n')[2]))
    return new Response('{}')
  }))
  return events
}
afterEach(() => {
  settings.sampled = true
  vi.unstubAllGlobals()
  getCurrentScope().setTag('private_host_tag', undefined)
})

describe('isolated API tracing', () => {
  it('links errors and sampled transactions without host context or request content', async () => {
    const events = transport()
    const host = getClient()
    getCurrentScope().setTag('private_host_tag', 'private-host')
    const providers = await createProviders(options)
    const first = providers.beginRequest('https://api.inalia.app')!
    const second = providers.beginRequest('https://api.inalia.app')!
    expect(first.context.trace_id).not.toBe(second.context.trace_id)
    expect(first.headers['sentry-trace']).toBe(`${first.context.trace_id}-${first.context.span_id}-1`)
    expect(first.headers.baggage).toContain(`sentry-trace_id=${first.context.trace_id}`)
    providers.reportServer('oauth_proxy', new TypeError('secret-token'), first.context)
    second.finish(200)
    first.finish(503)
    first.finish(503)
    await providers.close()
    expect(getClient()).toBe(host)
    expect(events.filter(event => event.type === 'transaction')).toHaveLength(2)
    const related = events.filter(event => event.contexts.trace.trace_id === first.context.trace_id)
    expect(related).toHaveLength(3)
    expect(related.every(event => event.contexts.trace.span_id === first.context.span_id)).toBe(true)
    for (const event of events) {
      expect(Object.keys(event.contexts)).toEqual(['trace'])
      for (const key of ['request', 'user', 'extra', 'breadcrumbs', 'server_name'])
        expect(event).not.toHaveProperty(key)
    }
    expect(JSON.stringify(events)).not.toMatch(/secret-token|private-host|private_host_tag/)
  })

  it('does not adopt a host trace for unrelated addon errors', async () => {
    const events = transport()
    const scope = getCurrentScope()
    const previous = scope.getPropagationContext()
    scope.setPropagationContext({ traceId: 'a'.repeat(32), sampled: true, sampleRand: 0 })
    try {
      const providers = await createProviders(options)
      providers.reportServer('oauth_proxy', new Error('private-host'))
      await providers.close()
      expect(events).toHaveLength(1)
      expect(events[0]).not.toHaveProperty('contexts')
      expect(JSON.stringify(events)).not.toContain('a'.repeat(32))
    }
    finally {
      scope.setPropagationContext(previous)
    }
  })

  it('keeps unsampled errors correlated without emitting transactions', async () => {
    settings.sampled = false
    const events = transport()
    const providers = await createProviders(options)
    const trace = providers.beginRequest('https://api.inalia.app')!
    expect(trace.headers['sentry-trace']).toMatch(/-0$/)
    trace.finish(500)
    await providers.close()
    expect(events).toHaveLength(1)
    expect(events[0].type).toBeUndefined()
    expect(events[0].contexts.trace).toEqual(trace.context)
  })

  it('does not trace self-hosted, disabled, closed, or untrusted requests', async () => {
    const events = transport()
    const providers = await createProviders(options)
    for (const endpoint of ['https://private.test', 'https://api.inalia.app.evil.test', 'http://api.inalia.app', 'https://api.inalia.app/path'])
      expect(providers.beginRequest(endpoint)).toBeUndefined()
    await providers.close()
    expect(providers.beginRequest('https://api.inalia.app')).toBeUndefined()
    for (const overrides of [{ officialApi: false }, { destinations: { ...options.destinations, sentryDsn: '' } }]) {
      const disabled = await createProviders({ ...options, ...overrides })
      expect(disabled.beginRequest('https://api.inalia.app')).toBeUndefined()
      await disabled.close()
    }
    expect(events).toEqual([])
  })

  it('propagates only addon-owned headers through the OAuth proxy and records API failures', async () => {
    const events = transport()
    const sentryFetch = globalThis.fetch
    const requests: RequestInit[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.startsWith('https://api.inalia.app/')) {
        requests.push(init)
        return new Response('{}', { status: 500 })
      }
      return sentryFetch(url, init)
    }))
    const providers = await createProviders(options)
    const plugin = inaliaOAuthPlugin()
    const config = plugin.config({}, { command: 'serve', mode: 'development' })
    const use = vi.fn()
    const server = { middlewares: { use } } as unknown as ViteDevServer
    serverTelemetry.set(server, providers)
    plugin.configureServer(server)
    const response = { statusCode: 200, setHeader: vi.fn(), end: vi.fn() }
    await use.mock.calls[0][0]({
      method: 'GET',
      url: '/_inalia/api/speaker/talks/1',
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'host': 'localhost:3030', 'x-inalia-session': JSON.parse(config.define.__INALIA_OAUTH_SESSION__), 'sentry-trace': 'attacker-trace', 'baggage': 'private-host' },
    }, response, vi.fn())
    await providers.close()
    const headers = requests[0].headers as Record<string, string>
    expect(headers['sentry-trace']).toMatch(/^[a-f0-9]{32}-[a-f0-9]{16}-1$/)
    expect(headers.baggage).not.toContain('private-host')
    expect(headers.Authorization).toBe('Bearer secret-token')
    expect(response.statusCode).toBe(500)
    expect(events).toHaveLength(2)
    expect(events.every(event => event.contexts.trace.trace_id === headers['sentry-trace'].split('-')[0])).toBe(true)
    expect(JSON.stringify(events)).not.toMatch(/secret-token|speaker|talks\/1|attacker-trace/)
    serverTelemetry.delete(server)
  })
})
