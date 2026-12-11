import type { ViteDevServer } from 'vite'
import type { Providers } from './providers'

export const serverTelemetry = new WeakMap<ViteDevServer, Providers>()
