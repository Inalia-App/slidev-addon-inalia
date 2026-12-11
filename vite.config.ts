import { defineConfig } from 'vite'
// The shipped Vite entry contains build-time public telemetry destinations.
// eslint-disable-next-line antfu/no-import-dist
import { inaliaEnvPlugin, inaliaOAuthPlugin, inaliaTelemetryPlugin } from './dist/node/vite.mjs'

export default defineConfig({
  plugins: [
    inaliaEnvPlugin(),
    inaliaTelemetryPlugin(),
    inaliaOAuthPlugin(),
  ],

  optimizeDeps: {
    include: [
      'slidev-addon-inalia > pusher-js',
    ],
  },
})
