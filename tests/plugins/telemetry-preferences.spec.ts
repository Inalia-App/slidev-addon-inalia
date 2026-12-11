// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { consent } from '../../plugins/telemetry/preferences'

let directory: string
let path: string
const installationId = '00000000-0000-4000-8000-000000000001'
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'inalia-addon-consent-'))
  await mkdir(join(directory, 'inalia'))
  path = join(directory, 'inalia', 'config.json')
})
afterEach(async () => rm(directory, { recursive: true, force: true }))
const resolve = (env: NodeJS.ProcessEnv = {}) => consent({ XDG_CONFIG_HOME: directory, ...env })
const save = (telemetry: unknown) => writeFile(path, JSON.stringify({ telemetry, unrelated: true }))

describe('cLI preference contract (read only)', () => {
  it('disables missing preferences without creating a file', async () => {
    expect(await resolve()).toEqual({ enabled: false })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each([true, false])('uses stored opt-in %s without writing', async (enabled) => {
    await save(enabled ? { enabled, installationId } : { enabled })
    const before = await readFile(path, 'utf8')
    expect(await resolve()).toEqual(enabled ? { enabled, installationId } : { enabled })
    expect(await readFile(path, 'utf8')).toBe(before)
  })
  it('gives DO_NOT_TRACK priority over both opt-ins', async () => {
    await save({ enabled: true, installationId })
    expect(await resolve({ DO_NOT_TRACK: '1', INALIA_TELEMETRY: '1' })).toEqual({ enabled: false })
  })
  it.each(['0', '', 'true', 'invalid'])('disables any defined override other than 1 (%s)', async (value) => {
    await save({ enabled: true, installationId })
    expect(await resolve({ INALIA_TELEMETRY: value })).toEqual({ enabled: false })
  })
  it('uses a fresh ephemeral UUID on environment-only consent without persisting', async () => {
    const first = await resolve({ INALIA_TELEMETRY: '1' })
    expect(first).toMatchObject({ enabled: true, installationId: expect.stringMatching(/^[\da-f-]{36}$/) })
    expect(await resolve({ INALIA_TELEMETRY: '1' })).not.toEqual(first)
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('overrides a stored opt-out without changing the file', async () => {
    await save({ enabled: false })
    expect(await resolve({ INALIA_TELEMETRY: '1' })).toMatchObject({ enabled: true })
    expect(JSON.parse(await readFile(path, 'utf8')).telemetry).toEqual({ enabled: false })
  })
  it.each(['garbage', '[]', 'null', '{"telemetry":null}', '{"telemetry":{"enabled":"yes"}}', '{"telemetry":{"enabled":true,"installationId":"user@example.com"}}'])('fails closed even with override: %s', async (content) => {
    await writeFile(path, content)
    expect(await resolve()).toEqual({ enabled: false })
    expect(await resolve({ INALIA_TELEMETRY: '1' })).toEqual({ enabled: false })
  })
  it('fails closed on unreadable configuration', async () => {
    await mkdir(path)
    expect(await resolve({ INALIA_TELEMETRY: '1' })).toEqual({ enabled: false })
  })
})
