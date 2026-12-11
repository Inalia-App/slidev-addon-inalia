import type { SafeError, TelemetryEvent } from '../../utils/telemetry-contract'
import { categories, operations, sourceFiles } from '../../utils/telemetry-contract'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key))
}
function duration(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 86400000
}
export function safeError(value: unknown): value is SafeError {
  return record(value) && keys(value, ['type', 'frames'])
    && ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(value.type as string)
    && Array.isArray(value.frames) && value.frames.length <= 20
    && value.frames.every(frame => record(frame) && keys(frame, ['filename', 'lineno', 'colno'])
      && sourceFiles.some(file => frame.filename === `app:///source/${file}`)
      && typeof frame.lineno === 'number' && Number.isInteger(frame.lineno) && frame.lineno > 0 && frame.lineno <= 1000000
      && typeof frame.colno === 'number' && Number.isInteger(frame.colno) && frame.colno > 0 && frame.colno <= 1000000)
}
export function parseEvent(value: unknown): TelemetryEvent | undefined {
  if (!record(value))
    return
  const common = ['event', 'error_category', 'error']
  if (value.error_category !== undefined && !categories.includes(value.error_category as never))
    return
  if (value.error !== undefined && (value.error_category !== 'unexpected' || !safeError(value.error)))
    return
  if (value.event === 'slidev_runtime_initialized') {
    if (!keys(value, [...common, 'outcome', 'duration_ms', 'demo_mode', 'user_id'])
      || !['success', 'failed'].includes(value.outcome as string) || !duration(value.duration_ms)
      || (value.demo_mode !== undefined && typeof value.demo_mode !== 'boolean')
      || (value.user_id !== undefined && (typeof value.user_id !== 'number' || !Number.isSafeInteger(value.user_id) || value.user_id <= 0))) {
      return
    }
  }
  else if (value.event === 'slidev_action_finished') {
    if (!keys(value, [...common, 'action', 'outcome', 'duration_ms'])
      || !['run_talk', 'start_demo', 'stop_demo'].includes(value.action as string)
      || !['success', 'failed'].includes(value.outcome as string) || !duration(value.duration_ms)) {
      return
    }
  }
  else if (value.event === 'slidev_operation_failed') {
    if (!keys(value, [...common, 'operation']) || !operations.includes(value.operation as never) || !value.error_category)
      return
  }
  else {
    return
  }
  if ('outcome' in value && ((value.outcome === 'failed') !== (value.error_category !== undefined)))
    return
  return value as unknown as TelemetryEvent
}

// A second allowlist at the provider boundary, including only server-owned common fields.
export function analyticsProperties(event: TelemetryEvent, common: { source: 'slidev', addon_version: string, runtime_id: string, auth_mode: 'oauth' | 'token' }): Record<string, string | number | boolean> {
  const properties: Record<string, string | number | boolean> = { ...common }
  for (const key of ['outcome', 'duration_ms', 'demo_mode', 'action', 'operation', 'error_category'] as const) {
    if (key in event) {
      const value = (event as unknown as Record<string, unknown>)[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
        properties[key] = value
    }
  }
  return properties
}
