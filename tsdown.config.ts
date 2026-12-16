import process from 'node:process'
import { defineConfig } from 'tsdown'
import vue from 'unplugin-vue/rolldown'
import packageJSON from './package.json' with { type: 'json' }

export default defineConfig([
  {
    entry: ['./index.ts'],
    outDir: './dist/browser',
    platform: 'browser',
    plugins: [vue({ isProduction: true })],
    dts: { tsc: { vue: true } },
  },
  {
    entry: { vite: './plugins/index.ts' },
    outDir: './dist/node',
    platform: 'node',
    deps: { neverBundle: ['vite'] },
    format: 'esm',
    dts: true,
    sourcemap: 'hidden',
    outputOptions: { sourcemapExcludeSources: true },
    define: {
      __INALIA_ADDON_VERSION__: JSON.stringify(packageJSON.version),
      __INALIA_TELEMETRY_DESTINATIONS__: JSON.stringify({
        posthogApiKey: process.env.INALIA_POSTHOG_API_KEY || '',
        posthogHost: process.env.INALIA_POSTHOG_HOST || 'https://eu.i.posthog.com',
        sentryDsn: process.env.INALIA_SENTRY_DSN || '',
      }),
    },
  },
])
