import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseEvent } from '../../plugins/telemetry/schema'
import { browserError, errorCategory } from '../../utils/telemetry-contract'

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('__INALIA_TELEMETRY_CAPABILITY__', 'local-capability')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
  window.history.replaceState({}, '', '/')
})
afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState({}, '', '/')
})

describe('browser telemetry helper', () => {
  it('sends one startup outcome and keeps requests alive across action reloads', async () => {
    const { runtimeInitialized, actionFinished } = await import('../../utils/telemetry')
    runtimeInitialized(performance.now(), { demoMode: false, userId: 42 })
    runtimeInitialized(performance.now(), { demoMode: false, userId: 42 })
    actionFinished('run_talk', performance.now(), { outcome: 'success' })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith('/_inalia/telemetry', expect.objectContaining({ keepalive: true, credentials: 'omit', headers: { 'Content-Type': 'application/json', 'X-Inalia-Telemetry': 'local-capability' } }))
    const event = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(event).toMatchObject({ event: 'slidev_runtime_initialized', user_id: 42 })
    expect(parseEvent(event)).toEqual(event)
  })
  it.each(['/export/1', '/#/export/1'])('excludes export routes: %s', async (path) => {
    window.history.replaceState({}, '', path)
    const { operationFailed } = await import('../../utils/telemetry')
    operationFailed('question_load', new Error('secret'))
    expect(fetch).not.toHaveBeenCalled()
  })
  it('does nothing without a capability', async () => {
    vi.stubGlobal('__INALIA_TELEMETRY_CAPABILITY__', '')
    const { operationFailed } = await import('../../utils/telemetry')
    operationFailed('question_load', new Error('secret'))
    expect(fetch).not.toHaveBeenCalled()
  })
  it('does not throw when fetch fails synchronously or asynchronously', async () => {
    const { operationFailed } = await import('../../utils/telemetry')
    vi.mocked(fetch).mockImplementationOnce(() => {
      throw new Error('offline')
    }).mockRejectedValueOnce(new Error('offline'))
    expect(() => operationFailed('question_load', new Error('secret'))).not.toThrow()
    expect(() => operationFailed('question_load', new Error('secret'))).not.toThrow()
    await Promise.resolve()
  })
  it('preserves failed outcomes for undefined rejections and ignores hostile error getters', async () => {
    const { actionFinished, operationFailed } = await import('../../utils/telemetry')
    actionFinished('run_talk', performance.now(), { outcome: 'failed', error: undefined })
    const event = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(event).toMatchObject({ outcome: 'failed', error_category: 'unexpected' })
    expect(() => operationFailed('question_load', { get category() {
      throw new Error('hostile')
    } })).not.toThrow()
  })
  it('serializes only addon-owned frames and bounded categories', async () => {
    const error = new TypeError('secret token, username, question, feedback')
    error.stack = 'TypeError: secret\n    at privateFn (http://localhost:3030/@fs/Users/private/slidev-addon-inalia/utils/api.ts?t=private:12:8)\n    at host (http://localhost:3030/deck.vue:1:2)\nuser@example.com'
    const safe = browserError(error)
    expect(safe).toEqual({ type: 'TypeError', frames: [{ filename: 'app:///source/utils/api.ts', lineno: 12, colno: 8 }] })
    const { operationFailed } = await import('../../utils/telemetry')
    operationFailed('question_load', error)
    const payload = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
    expect(payload).toEqual({ event: 'slidev_operation_failed', operation: 'question_load', error_category: 'unexpected', error: safe })
    expect(JSON.stringify(payload)).not.toMatch(/secret|Users|private|localhost|example\.com/)
  })
})

describe('strict event schemas', () => {
  it.each([
    { event: 'talk_started' },
    { event: 'slidev_operation_failed', operation: 'arbitrary', error_category: 'unexpected' },
    { event: 'slidev_operation_failed', operation: 'question_load', error_category: 'secret' },
    { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: -1 },
    { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: Number.NaN },
    { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1, user_id: Number.MAX_SAFE_INTEGER + 1 },
    { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1, user_id: 0 },
    { event: 'slidev_runtime_initialized', outcome: 'success', duration_ms: 1, error_category: 'unexpected' },
    { event: 'slidev_action_finished', action: ['run_talk'], outcome: 'success', duration_ms: 1 },
    { event: 'slidev_operation_failed', operation: 'question_load', error_category: 'unexpected', error: { type: 'Error', frames: [], message: 'secret' } },
    { event: 'slidev_operation_failed', operation: 'question_load', error_category: 'unexpected', error: { type: 'Error', frames: [{ filename: 'https://private.test/deck', lineno: 1, colno: 1 }] } },
  ])('rejects %j', event => expect(parseEvent(event)).toBeUndefined())

  it.each([
    [{ statusCode: 401 }, 'authentication'],
    [{ status: 403 }, 'authentication'],
    [{ status: 422 }, 'configuration'],
    [{ status: 503 }, 'connection'],
    [{ cause: { code: 'UND_ERR_SOCKET' } }, 'connection'],
    [{ code: 'ERR_INVALID_URL' }, 'configuration'],
    [{ cause: { code: 'ECONNREFUSED' } }, 'connection'],
    [{ name: 'FetchError' }, 'connection'],
    [{ name: 'TimeoutError' }, 'connection'],
    [{ code: 'ENOENT' }, 'filesystem'],
    [new TypeError('secret'), 'unexpected'],
  ] as const)('classifies errors without inspecting messages: %j', (error, category) => expect(errorCategory(error)).toBe(category))
})
