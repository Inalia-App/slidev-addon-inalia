import type { Action, Operation, SafeError, TelemetryEvent } from './telemetry-contract'
import { browserError, errorCategory } from './telemetry-contract'

const capability = typeof __INALIA_TELEMETRY_CAPABILITY__ === 'undefined' ? '' : __INALIA_TELEMETRY_CAPABILITY__
const state: { initialized: boolean } = import.meta.hot?.data?.inaliaTelemetry ?? { initialized: false }
if (import.meta.hot?.data)
  import.meta.hot.data.inaliaTelemetry = state

const exportPath = /(?:^|\/)export(?:\/|$)/
const exportHash = /(?:^#?\/?|\/)export(?:\/|$)/
function send(event: TelemetryEvent): void {
  if (!capability || typeof window === 'undefined'
    || exportPath.test(window.location.pathname)
    || exportHash.test(window.location.hash)) {
    return
  }
  try {
    void fetch('/_inalia/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Inalia-Telemetry': capability },
      body: JSON.stringify(event),
      keepalive: true,
      credentials: 'omit',
      signal: AbortSignal.timeout(1000),
    }).catch(() => {})
  }
  catch {}
}
function failure(error: unknown): { error_category: ReturnType<typeof errorCategory>, error?: SafeError } {
  try {
    const category = errorCategory(error)
    return { error_category: category, ...(category === 'unexpected' ? { error: browserError(error) } : {}) }
  }
  catch {
    return { error_category: 'unexpected' }
  }
}
function duration(started: number): number {
  return Math.min(86400000, Math.max(0, Math.round(performance.now() - started)))
}
export function runtimeInitialized(started: number, result: { demoMode: boolean, userId: number } | { error: unknown, userId?: number }): void {
  if (state.initialized)
    return
  state.initialized = true
  send('error' in result
    ? { event: 'slidev_runtime_initialized', outcome: 'failed', duration_ms: duration(started), user_id: result.userId, ...failure(result.error) }
    : { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: duration(started), demo_mode: result.demoMode, user_id: result.userId })
}
export function actionFinished(action: Action, started: number, result: { outcome: 'success' } | { outcome: 'failed', error: unknown }): void {
  send({ event: 'slidev_action_finished', action, outcome: result.outcome, duration_ms: duration(started), ...(result.outcome === 'failed' ? failure(result.error) : {}) })
}
export function operationFailed(operation: Operation, error: unknown): void {
  send({ event: 'slidev_operation_failed', operation, ...failure(error) })
}
