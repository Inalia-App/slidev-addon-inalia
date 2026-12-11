import type { Operation, TelemetryEvent } from '../../utils/telemetry-contract'
import type { RequestTrace, TraceContext } from './trace'
import { randomUUID } from 'node:crypto'
import { errorCategory } from '../../utils/telemetry-contract'
import { analyticsProperties, parseEvent } from './schema'

export interface Destinations { posthogApiKey: string, posthogHost: string, sentryDsn: string }
export interface ProviderOptions {
  destinations: Destinations
  installationId: string
  version: string
  authMode: 'oauth' | 'token'
  officialApi: boolean
}
export interface Providers {
  capture: (event: TelemetryEvent) => void
  reportServer: (operation: Operation, error: unknown, trace?: TraceContext) => void
  beginRequest: (endpoint: string) => RequestTrace | undefined
  close: () => Promise<void>
}
async function bounded(action: Promise<unknown>, timeout = 1000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([action, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeout)
      timer.unref?.()
    })])
  }
  catch {}
  finally { clearTimeout(timer) }
}

export async function createProviders(options: ProviderOptions): Promise<Providers> {
  const abort = new AbortController()
  const common = { source: 'slidev' as const, addon_version: options.version, runtime_id: randomUUID(), auth_mode: options.authMode }
  let distinctId = `slidev:${options.installationId}`
  let closed = false
  const transportFetch: typeof fetch = (url, init) => fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(1000), ...(init?.signal ? [init.signal] : [])]),
  })
  // Providers are independent: an unavailable SDK or invalid destination cannot disable the other.
  const [analytics, errors] = await Promise.all([
    options.destinations.posthogApiKey
      ? import('posthog-node').then(({ PostHog }) => {
          const client = new PostHog(options.destinations.posthogApiKey, {
            host: options.destinations.posthogHost,
            persistence: 'memory',
            flushAt: 20,
            flushInterval: 10000,
            maxQueueSize: 50,
            fetchRetryCount: 0,
            captureMaxRetries: 0,
            requestTimeout: 1000,
            disableGeoip: true,
            enableExceptionAutocapture: false,
            enableLocalEvaluation: false,
            captureTracingHeaders: false,
            fetch: transportFetch,
            beforeSend(event) {
              // Rebuild every outbound event; discard SDK-added host, OS and library metadata.
              if (closed || event.distinctId !== distinctId)
                return null
              const properties = event.properties || {}
              const parsed = parseEvent({ event: event.event, ...Object.fromEntries(
                ['outcome', 'duration_ms', 'demo_mode', 'action', 'operation', 'error_category']
                  .filter(key => properties[key] !== undefined).map(key => [key, properties[key]]),
              ) })
              return parsed
                ? {
                    event: parsed.event,
                    distinctId,
                    timestamp: event.timestamp,
                    uuid: event.uuid,
                    options: { process_person_profile: false },
                    properties: { ...analyticsProperties(parsed, common), $geoip_disable: true, $process_person_profile: false },
                  }
                : null
            },
          })
          client.on('error', () => {})
          return client
        }).catch(() => undefined)
      : undefined,
    options.destinations.sentryDsn ? import('./sentry').then(module => module.createErrors({ ...options, runtimeId: common.runtime_id }, transportFetch)).catch(() => undefined) : undefined,
  ])
  let closing: Promise<void> | undefined
  return {
    capture(value) {
      if (closed || closing)
        return
      try {
        const event = parseEvent(value)
        if (!event)
          return
        if (event.event === 'slidev_runtime_initialized' && options.officialApi && event.user_id)
          distinctId = `user:${event.user_id}`
        analytics?.capture({ distinctId, event: event.event, properties: analyticsProperties(event, common), options: { process_person_profile: false } })
        if (event.error_category === 'unexpected') {
          const operation = event.event === 'slidev_runtime_initialized' ? 'initialization' : event.event === 'slidev_action_finished' ? event.action : event.operation
          errors?.browser(operation, event.error)
        }
      }
      catch {}
    },
    beginRequest(endpoint) {
      if (!closed && !closing && options.officialApi && endpoint === 'https://api.inalia.app')
        return errors?.beginRequest()
    },
    reportServer(operation, error, trace) {
      if (!closed && !closing) {
        try {
          const category = errorCategory(error)
          const event: TelemetryEvent = { event: 'slidev_operation_failed', operation, error_category: category }
          analytics?.capture({ distinctId, event: event.event, properties: analyticsProperties(event, common), options: { process_person_profile: false } })
          if (category === 'unexpected')
            errors?.server(operation, error, trace)
        }
        catch {}
      }
    },
    close() {
      return closing ??= (async () => {
        // Stop accepting events, but allow beforeSend to finish the queued batch.
        const flush = Promise.allSettled([
          Promise.resolve().then(() => analytics?.shutdown(1000)),
          Promise.resolve().then(() => errors?.close()),
        ])
        await bounded(flush)
        closed = true
        abort.abort()
      })()
    },
  }
}
