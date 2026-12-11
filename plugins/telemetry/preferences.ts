import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

export type Preference = { enabled: false } | { enabled: true, installationId: string }
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function consent(env: NodeJS.ProcessEnv = process.env): Promise<Preference> {
  if (env.DO_NOT_TRACK === '1' || (env.INALIA_TELEMETRY !== undefined && env.INALIA_TELEMETRY !== '1'))
    return { enabled: false }
  try {
    const path = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'inalia', 'config.json')
    const content = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        return '{}'
      throw error
    })
    const config: unknown = JSON.parse(content)
    if (!config || typeof config !== 'object' || Array.isArray(config))
      return { enabled: false }
    let installationId: string | undefined
    let enabled = false
    if (Object.hasOwn(config, 'telemetry')) {
      const stored = (config as { telemetry: unknown }).telemetry
      if (!stored || typeof stored !== 'object' || Array.isArray(stored))
        return { enabled: false }
      const preference = stored as { enabled?: unknown, installationId?: unknown }
      if (preference.enabled === true && typeof preference.installationId === 'string' && uuid.test(preference.installationId)) {
        enabled = true
        installationId = preference.installationId
      }
      else if (preference.enabled !== false) {
        return { enabled: false }
      }
    }
    return env.INALIA_TELEMETRY === '1' || enabled
      ? { enabled: true, installationId: installationId || randomUUID() }
      : { enabled: false }
  }
  catch {
    return { enabled: false }
  }
}
