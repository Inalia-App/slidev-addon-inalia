// Shared wire contracts only: never import Node services into the Slidev runtime.
export const operations = ['initialization', 'run_talk', 'start_demo', 'stop_demo', 'question_load', 'response_handling', 'channel_authorization', 'oauth_proxy'] as const
export type Operation = typeof operations[number]
export const categories = ['authentication', 'configuration', 'connection', 'filesystem', 'dependency', 'unexpected'] as const
export type ErrorCategory = typeof categories[number]
export type Action = 'run_talk' | 'start_demo' | 'stop_demo'
export const sourceFiles = ['setup/main.ts', 'utils/api.ts', 'utils/authorize.ts', 'utils/telemetry.ts', 'composables/useInaliaTalk.ts', 'composables/useInaliaQuestion.ts'] as const
export interface SafeFrame { filename: string, lineno: number, colno: number }
export interface SafeError { type: 'Error' | 'TypeError' | 'ReferenceError' | 'RangeError' | 'SyntaxError', frames: SafeFrame[] }
export type TelemetryEvent
  = | { event: 'slidev_runtime_initialized', outcome: 'success' | 'failed', duration_ms: number, demo_mode?: boolean, user_id?: number, error_category?: ErrorCategory, error?: SafeError }
    | { event: 'slidev_action_finished', action: Action, outcome: 'success' | 'failed', duration_ms: number, error_category?: ErrorCategory, error?: SafeError }
    | { event: 'slidev_operation_failed', operation: Operation, error_category: ErrorCategory, error?: SafeError }

export function errorCategory(error: unknown): ErrorCategory {
  if (!error || typeof error !== 'object')
    return 'unexpected'
  const value = error as { statusCode?: number, status?: number, name?: string, code?: string, category?: string, cause?: { code?: string } }
  if (categories.includes(value.category as ErrorCategory))
    return value.category as ErrorCategory
  if (value.code === 'ERR_INVALID_URL')
    return 'configuration'
  const status = value.statusCode ?? value.status
  if (status === 401 || status === 403)
    return 'authentication'
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 429)
    return 'configuration'
  if (status === 408 || status === 429 || (status && status >= 500)
    || ['AbortError', 'TimeoutError', 'FetchError'].includes(value.name || '')
    || ['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENOTFOUND', 'ETIMEDOUT', 'EADDRINUSE', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(value.code || value.cause?.code || '')) {
    return 'connection'
  }
  if (['ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EISDIR', 'ENOTDIR', 'EMFILE', 'EBUSY'].includes(value.code || ''))
    return 'filesystem'
  return 'unexpected'
}

// Deliberately retain no message, function names, query strings, causes or host frames.
const browserFrame = /(?:\/|\\)slidev-addon-inalia\/(setup\/main\.ts|utils\/(?:api|authorize|telemetry)\.ts|composables\/useInalia(?:Talk|Question)\.ts)(?:\?[^\s)]*)?:(\d+):(\d+)\)?$/
export function browserError(error: unknown): SafeError {
  const value = error instanceof Error ? error : undefined
  const type = value && ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError'].includes(value.name) ? value.name as SafeError['type'] : 'Error'
  const frames: SafeFrame[] = []
  for (const line of (value?.stack || '').split('\n').slice(1, 41)) {
    const match = line.match(browserFrame)
    if (match)
      frames.unshift({ filename: `app:///source/${match[1]}`, lineno: Number(match[2]), colno: Number(match[3]) })
  }
  return { type, frames: frames.slice(-20) }
}
