import type { ErrorEvent } from '@sentry/node'
import type { Operation, SafeError } from '../../utils/telemetry-contract'
import type { ProviderOptions } from './providers'
import type { RequestTrace, TraceContext } from './trace'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTransport, defaultStackParser, NodeClient } from '@sentry/node'
import { operations, sourceFiles } from '../../utils/telemetry-contract'
import { requestTrace, traceContext } from './trace'

const directory = dirname(fileURLToPath(import.meta.url))
const root = resolve(directory, '../..')

const ownedNodeFile = /^(?:dist\/node\/(?:vite|sentry-[\w-]+|providers-[\w-]+)\.mjs|plugins\/(?:oauth\.ts|oauth\/(?:client|store)\.ts|telemetry(?:\.ts|\/(?:providers|sentry)\.ts)))$/
export function nodeFrames(error: unknown): NonNullable<NonNullable<ErrorEvent['exception']>['values']>[number]['stacktrace'] {
  const stack = error instanceof Error ? error.stack : undefined
  return { frames: defaultStackParser(stack || '').flatMap((frame) => {
    try {
      const filename = frame.filename?.startsWith('file:') ? fileURLToPath(frame.filename) : frame.filename
      const path = filename ? relative(root, filename) : ''
      if (ownedNodeFile.test(path))
        return [{ filename: `app:///${path}`, lineno: frame.lineno, colno: frame.colno }]
    }
    catch {}
    return []
  }).slice(-20) }
}

interface Errors {
  browser: (operation: Operation, error?: SafeError) => void
  server: (operation: Operation, error: unknown, trace?: TraceContext) => void
  beginRequest: () => RequestTrace
  close: () => Promise<boolean>
}
export function createErrors(options: ProviderOptions & { runtimeId: string }, request: typeof fetch): Errors {
  const release = `slidev-addon-inalia@${options.version}`
  const publicKey = new URL(options.destinations.sentryDsn).username
  const client = new NodeClient({
    dsn: options.destinations.sentryDsn,
    release,
    environment: 'production',
    integrations: [],
    stackParser: defaultStackParser,
    includeServerName: false,
    includeLocalVariables: false,
    maxBreadcrumbs: 0,
    traceLifecycle: 'static',
    tracesSampleRate: 0,
    tracePropagationTargets: [],
    sendClientReports: false,
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    beforeSendLog: () => null,
    beforeSendTransaction(event) {
      const trace = traceContext(event.sdkProcessingMetadata?.inaliaTrace)
      if (!trace || event.transaction !== 'oauth_proxy')
        return null
      return {
        type: 'transaction',
        event_id: event.event_id,
        start_timestamp: event.start_timestamp,
        timestamp: event.timestamp,
        transaction: 'oauth_proxy',
        transaction_info: { source: 'custom' },
        platform: 'node',
        release,
        environment: 'production',
        tags: { source: 'slidev', operation: 'oauth_proxy', runtime: 'server', runtime_id: options.runtimeId },
        contexts: { trace: { ...trace, status: event.contexts?.trace?.status === 'ok' ? 'ok' : 'internal_error' } },
        spans: [],
      }
    },
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      graphQL: { document: false, variables: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    transport: settings => createTransport({ ...settings, bufferSize: 20 }, async (envelope) => {
      const response = await request(settings.url, {
        method: 'POST',
        headers: settings.headers,
        body: typeof envelope.body === 'string' ? envelope.body : new Uint8Array(envelope.body).buffer,
      })
      await response.body?.cancel()
      return { statusCode: response.status, headers: { 'retry-after': response.headers.get('retry-after'), 'x-sentry-rate-limits': response.headers.get('x-sentry-rate-limits') } }
    }),
    // Reconstruct from explicitly supplied captureEvent fields, stripping all SDK enrichment.
    beforeSend(event) {
      const operation = event.tags?.operation
      const runtime = event.tags?.runtime
      if (typeof operation !== 'string' || !operations.includes(operation as Operation) || (runtime !== 'browser' && runtime !== 'server'))
        return null
      const trace = traceContext(event.sdkProcessingMetadata?.inaliaTrace)
      const exception = event.exception?.values?.[0]
      const type = ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(exception?.type || '') ? exception!.type : 'Error'
      const frames = (exception?.stacktrace?.frames || []).flatMap((frame) => {
        const filename = frame.filename || ''
        if ((filename.startsWith('app:///') && ownedNodeFile.test(filename.slice(7))) || sourceFiles.some(file => filename === `app:///source/${file}`))
          return [{ filename, lineno: frame.lineno, colno: frame.colno }]
        return []
      }).slice(-20)
      return {
        type: undefined,
        event_id: event.event_id,
        timestamp: event.timestamp,
        platform: runtime === 'browser' ? 'javascript' : 'node',
        release,
        environment: 'production',
        level: 'error',
        tags: { source: 'slidev', operation, runtime, runtime_id: options.runtimeId },
        ...(trace ? { contexts: { trace: { ...trace } } } : {}),
        exception: { values: [{ type, value: `Unexpected Inalia ${operation} failure`, stacktrace: { frames } }] },
      }
    },
  })
  client.init()
  function capture(operation: Operation, runtime: 'browser' | 'server', type: string, stacktrace: ReturnType<typeof nodeFrames>, trace?: TraceContext): void {
    client.captureEvent({
      platform: runtime === 'browser' ? 'javascript' : 'node',
      tags: { operation, runtime },
      ...(trace ? { contexts: { trace: { ...trace } }, sdkProcessingMetadata: { inaliaTrace: trace } } : {}),
      exception: { values: [{ type, value: `Unexpected Inalia ${operation} failure`, stacktrace }] },
    })
  }
  return {
    browser(operation: Operation, error?: SafeError) {
      capture(operation, 'browser', error?.type || 'Error', { frames: error?.frames || [] })
    },
    beginRequest() {
      return requestTrace(release, publicKey, (context, start, sampled, status) => {
        if (status && status >= 500)
          capture('oauth_proxy', 'server', 'Error', { frames: [] }, context)
        if (sampled) {
          client.captureEvent({
            type: 'transaction',
            transaction: 'oauth_proxy',
            sdkProcessingMetadata: { inaliaTrace: context },
            start_timestamp: start,
            timestamp: Date.now() / 1000,
            contexts: { trace: { ...context, status: status && status < 500 ? 'ok' : 'internal_error' } },
            spans: [],
          })
        }
      })
    },
    server(operation: Operation, error: unknown, trace?: TraceContext) {
      const type = error instanceof Error && ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(error.name) ? error.name : 'Error'
      capture(operation, 'server', type, nodeFrames(error), trace)
    },
    close: async () => await client.close(1000),
  }
}
