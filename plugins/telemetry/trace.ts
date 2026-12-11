import { randomBytes } from 'node:crypto'

export interface TraceContext { trace_id: string, span_id: string, op: 'http.client' }
export interface RequestTrace {
  context: TraceContext
  headers: Record<string, string>
  finish: (status?: number) => void
}

const traceId = /^[a-f0-9]{32}$/
const spanId = /^[a-f0-9]{16}$/

export function traceContext(value: unknown): TraceContext | undefined {
  const context = value as Partial<TraceContext> | undefined
  if (context && traceId.test(context.trace_id || '') && spanId.test(context.span_id || '') && context.op === 'http.client')
    return { trace_id: context.trace_id!, span_id: context.span_id!, op: 'http.client' }
}

// Explicit protocol fields avoid touching the host application's Sentry scope or instrumenting its requests.
export function requestTrace(release: string, publicKey: string, complete: (context: TraceContext, start: number, sampled: boolean, status?: number) => void): RequestTrace {
  const context: TraceContext = { trace_id: randomBytes(16).toString('hex'), span_id: randomBytes(8).toString('hex'), op: 'http.client' }
  const sampled = randomBytes(4).readUInt32BE() / 0x100000000 < 0.1
  const start = Date.now() / 1000
  let finished = false
  return {
    context,
    headers: {
      'sentry-trace': `${context.trace_id}-${context.span_id}-${sampled ? '1' : '0'}`,
      'baggage': `sentry-trace_id=${context.trace_id},sentry-public_key=${encodeURIComponent(publicKey)},sentry-sampled=${sampled},sentry-sample_rate=0.1,sentry-release=${encodeURIComponent(release)},sentry-environment=production`,
    },
    finish(status) {
      if (!finished) {
        finished = true
        complete(context, start, sampled, status)
      }
    },
  }
}
