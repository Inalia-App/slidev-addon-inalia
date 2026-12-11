// @vitest-environment node
import type { ProviderOptions } from '../../plugins/telemetry/providers'
import { Buffer } from 'node:buffer'
import { gunzipSync } from 'node:zlib'
import { getClient, getCurrentScope } from '@sentry/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProviders } from '../../plugins/telemetry/providers'

const options: ProviderOptions = {
  destinations: { posthogApiKey: 'phc_test', posthogHost: 'https://eu.i.posthog.com', sentryDsn: 'https://public@sentry.example.com/1' },
  installationId: '00000000-0000-4000-8000-000000000001',
  version: '0.2.11',
  authMode: 'oauth',
  officialApi: true,
}
function decode(body: RequestInit['body'], headers: RequestInit['headers']): string {
  if (typeof body === 'string')
    return body
  const bytes = Buffer.from(body as ArrayBuffer)
  return new Headers(headers).get('content-encoding') === 'gzip' ? gunzipSync(bytes).toString() : bytes.toString()
}
function transport(): { url: string, body: string }[] {
  const requests: { url: string, body: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ url, body: decode(init.body, init.headers) })
    return new Response('{"status":1}', { status: 200 })
  }))
  return requests
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('real SDK transport', () => {
  it('links the official numeric account ID and excludes content and host Sentry state', async () => {
    const requests = transport()
    const hostClient = getClient()
    getCurrentScope().setTag('private_host_tag', 'secret-host-tag')
    const listeners = ['uncaughtException', 'unhandledRejection'].map(event => process.listenerCount(event))
    const providers = await createProviders(options)
    expect(requests).toEqual([])
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 12, user_id: 42, demo_mode: false })
    providers.capture({ event: 'slidev_action_finished', action: 'start_demo', outcome: 'failed', duration_ms: 4, error_category: 'unexpected', error: { type: 'TypeError', frames: [{ filename: 'app:///source/composables/useInaliaTalk.ts', lineno: 23, colno: 4 }] } })
    const error = new TypeError('Bearer secret-token username question answers feedback /Users/private/deck https://private.test/?token=secret')
    error.stack = `${error.name}: ${error.message}\n    at refresh (${new URL('../../plugins/oauth/client.ts', import.meta.url).pathname}:30:4)\n    at host (/Users/private/deck/app.ts:12:1)`
    providers.reportServer('oauth_proxy', error)
    await providers.close()
    expect(getClient()).toBe(hostClient)
    expect(['uncaughtException', 'unhandledRejection'].map(event => process.listenerCount(event))).toEqual(listeners)
    const analytics = requests.find(request => request.url.startsWith(options.destinations.posthogHost))
    const sentry = requests.filter(request => request.url.includes('sentry.example.com/api/1/envelope/'))
    expect(analytics).toBeDefined()
    expect(analytics!.body).toContain('user:42')
    expect(analytics!.body).toContain('"$geoip_disable":true')
    expect(analytics!.body).toContain('"process_person_profile":false')
    expect(analytics!.body).not.toContain('"user_id"')
    expect(sentry).toHaveLength(2)
    expect(sentry.map(request => request.body).join()).toContain('app:///source/composables/useInaliaTalk.ts')
    expect(sentry.map(request => request.body).join()).toContain('app:///plugins/oauth/client.ts')
    for (const request of sentry) {
      const payload = JSON.parse(request.body.split('\n')[2])
      for (const key of ['server_name', 'user', 'breadcrumbs', 'request', 'contexts', 'extra'])
        expect(payload).not.toHaveProperty(key)
    }
    const all = JSON.stringify(requests)
    for (const forbidden of ['secret-token', 'secret-host-tag', 'username', 'question answers', '/Users/', 'private.test', 'private_host_tag'])
      expect(all).not.toContain(forbidden)
    getCurrentScope().setTag('private_host_tag', undefined)
  })

  it('keeps self-hosted IDs anonymous and rejects arbitrary properties and errors', async () => {
    const requests = transport()
    const providers = await createProviders({ ...options, officialApi: false })
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1, user_id: 42 })
    providers.capture({ event: 'slidev_operation_failed', operation: 'question_load', error_category: 'authentication' })
    providers.capture({ event: 'slidev_operation_failed', operation: 'question_load', error_category: 'unexpected', question: 'secret-question', token: 'secret-token' } as any)
    providers.capture({ event: 'slidev_operation_failed', operation: 'question_load', error_category: 'unexpected', error: { type: 'Error', frames: [], message: 'secret-message' } } as any)
    providers.capture({ event: 'talk_started' } as any)
    await providers.close()
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toContain(`slidev:${options.installationId}`)
    expect(requests[0].body).not.toContain('user:42')
    expect(requests[0].body).not.toContain('secret')
    expect(requests[0].body).not.toContain('talk_started')
  })

  it('does not send expected OAuth failures to Sentry', async () => {
    const requests = transport()
    const providers = await createProviders(options)
    providers.reportServer('oauth_proxy', Object.assign(new Error('secret revoked token'), { category: 'authentication' }))
    await providers.close()
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toContain('authentication')
    expect(requests[0].body).not.toContain('secret')
  })

  it('flushes periodically without waiting for server shutdown', async () => {
    const requests = transport()
    vi.useFakeTimers()
    const providers = await createProviders({ ...options, destinations: { ...options.destinations, sentryDsn: '' } })
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1 })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(10000)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    await providers.close()
  })

  it('bounds outages, closes once, and ignores events after close', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('offline secret')
    })
    vi.stubGlobal('fetch', fetcher)
    const providers = await createProviders(options)
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1 })
    providers.reportServer('oauth_proxy', new Error('secret'))
    const first = providers.close()
    expect(providers.close()).toBe(first)
    await expect(first).resolves.toBeUndefined()
    const count = fetcher.mock.calls.length
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1 })
    providers.reportServer('oauth_proxy', new Error('secret'))
    await providers.close()
    expect(fetcher).toHaveBeenCalledTimes(count)
  })

  it('bounds shutdown even if a transport ignores cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    const providers = await createProviders(options)
    providers.capture({ event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1 })
    const started = Date.now()
    await providers.close()
    expect(Date.now() - started).toBeLessThan(1500)
  })
})
