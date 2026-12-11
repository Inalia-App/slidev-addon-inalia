import type { Plugin } from 'vite'
import { resolve } from 'node:path'
import process from 'node:process'
import { loadEnv } from 'vite'
import { publicBuildDefines } from '../utils/public-build'

export function inaliaEnvPlugin(): Plugin {
  return {
    name: 'inalia:env',
    config: (config, { command, mode }) => {
      const env = loadEnv(mode, resolve(config.root || process.cwd(), config.envDir || '.'))
      const allowPublicToken = process.env.VITE_INALIA_ALLOW_PUBLIC_TOKEN ?? env.VITE_INALIA_ALLOW_PUBLIC_TOKEN
      if (command === 'build' && allowPublicToken === 'true')
        console.warn('[slidev-addon-inalia] Live public build enabled: the API token will be visible to all visitors.')
      return { define: publicBuildDefines(command, allowPublicToken) }
    },
  }
}
