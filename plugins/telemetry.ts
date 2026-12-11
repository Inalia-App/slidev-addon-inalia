import type { IncomingMessage } from 'node:http'
import type { Plugin, ResolvedConfig } from 'vite'
import type { Destinations, Providers } from './telemetry/providers'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import process from 'node:process'
import { loadEnv } from 'vite'
import { normalizeEndpoint } from './oauth/store'
import { consent } from './telemetry/preferences'
import { createProviders } from './telemetry/providers'
import { parseEvent } from './telemetry/schema'
import { serverTelemetry } from './telemetry/state'

declare const __INALIA_TELEMETRY_DESTINATIONS__: Destinations
declare const __INALIA_ADDON_VERSION__: string
const route = '/_inalia/telemetry'
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isTelemetryRequest(request: Pick<IncomingMessage, 'headers'> & { socket: { remoteAddress?: string } }, capability: string, secure: boolean): boolean {
  if (!capability || !loopback.has(request.socket.remoteAddress || '') || request.headers['x-inalia-telemetry'] !== capability)
    return false
  try {
    const host = new URL(`${secure ? 'https' : 'http'}://${request.headers.host}`)
    return ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)
      && host.host === request.headers.host && !host.username && !host.password
      && typeof request.headers.origin === 'string' && request.headers.origin === host.origin
  }
  catch { return false }
}

export function eligible(config: Pick<ResolvedConfig, 'command' | 'define'>, env: NodeJS.ProcessEnv, preview = false): boolean {
  return config.command === 'serve' && !preview
    // Slidev's own flag distinguishes dev presentations from export's Vite server.
    && (config.define?.__DEV__ === 'true' || config.define?.__DEV__ === true)
    && (config.define?.__SLIDEV_HAS_SERVER__ === 'true' || config.define?.__SLIDEV_HAS_SERVER__ === true)
    && (!(env.CI || env.VITEST || env.NODE_ENV === 'test') || env.INALIA_TELEMETRY === '1')
}

function bodyOf(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    let timer: ReturnType<typeof setTimeout>
    function finish(error?: Error): void {
      clearTimeout(timer)
      request.off('data', data)
      request.off('end', end)
      request.off('error', fail)
      request.off('aborted', aborted)
      if (error) {
        // An aborted request may emit a final error after the rejection is handled.
        request.once('error', () => {})
        request.pause()
        reject(error)
      }
    }
    function fail(error: Error): void {
      finish(error)
    }
    function aborted(): void {
      finish(new Error('Aborted'))
    }
    function data(chunk: Buffer): void {
      size += chunk.length
      if (size > 8192)
        finish(new Error('Body limit'))
      else
        chunks.push(chunk)
    }
    function end(): void {
      finish()
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      }
      catch { reject(new Error('Invalid JSON')) }
    }
    timer = setTimeout(() => finish(new Error('Body timeout')), 2000)
    timer.unref?.()
    request.on('data', data).on('end', end).on('error', fail).on('aborted', aborted)
  })
}

export function inaliaTelemetryPlugin(settings?: { destinations: Destinations, version: string }): Plugin {
  let preview = false
  let capability = ''
  let installationId = ''
  let authMode: 'oauth' | 'token' = 'oauth'
  let officialApi = false
  let secure = false
  let providers: Providers | undefined
  let destinations: Destinations
  let version: string
  return {
    name: 'inalia:telemetry',
    config(_config, env) {
      preview = !!env.isPreview
      return { define: { __INALIA_TELEMETRY_CAPABILITY__: '""' } }
    },
    async configResolved(config) {
      await providers?.close()
      providers = undefined
      capability = ''
      installationId = ''
      const defines = config.define
      if (!defines)
        return
      defines.__INALIA_TELEMETRY_CAPABILITY__ = '""'
      if (!eligible(config, process.env, preview))
        return
      destinations = settings?.destinations ?? __INALIA_TELEMETRY_DESTINATIONS__
      version = settings?.version ?? __INALIA_ADDON_VERSION__
      if (!destinations.posthogApiKey && !destinations.sentryDsn)
        return
      const preference = await consent()
      if (!preference.enabled)
        return
      const env = loadEnv(config.mode, config.envDir, '')
      if (!env.VITE_INALIA_TALK_NUMBER?.trim())
        return
      authMode = env.VITE_INALIA_API_KEY?.trim() ? 'token' : 'oauth'
      try {
        officialApi = normalizeEndpoint(env.VITE_INALIA_ENDPOINT || undefined) === 'https://api.inalia.app'
      }
      catch { return }
      secure = !!config.server.https
      installationId = preference.installationId
      capability = randomBytes(32).toString('hex')
      defines.__INALIA_TELEMETRY_CAPABILITY__ = JSON.stringify(capability)
    },
    async configureServer(server) {
      if (!capability)
        return
      const service = await createProviders({ destinations, installationId, version, authMode, officialApi }).catch(() => undefined)
      if (!service)
        return
      providers = service
      const sessionCapability = capability
      serverTelemetry.set(server, service)
      // A server restart creates a new plugin instance; its old service closes with the old server.
      server.httpServer?.once('close', () => {
        serverTelemetry.delete(server)
        void service.close()
      })
      let windowStart = Date.now()
      let count = 0
      let active = 0
      server.middlewares.use(async (request, response, next) => {
        if (request.url?.split('?')[0] !== route)
          return next()
        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('Content-Type', 'application/json')
        const finish = (status: number): void => {
          response.statusCode = status
          if (status !== 204)
            response.setHeader('Connection', 'close')
          response.end()
        }
        if (!isTelemetryRequest(request, sessionCapability, secure))
          return finish(403)
        if (request.url !== route || request.method !== 'POST' || request.headers['content-type'] !== 'application/json' || request.headers['content-encoding'])
          return finish(400)
        if (Date.now() - windowStart >= 60000) {
          windowStart = Date.now()
          count = 0
        }
        if (++count > 120 || active >= 4)
          return finish(429)
        if (Number(request.headers['content-length'] || 0) > 8192)
          return finish(413)
        active++
        try {
          const event = parseEvent(await bodyOf(request))
          if (!event)
            return finish(400)
          service.capture(event)
          finish(204)
        }
        catch { finish(400) }
        finally { active-- }
      })
      // Vite installs CORS before plugin hooks. The bridge must reject preflights itself.
      const bridge = server.middlewares.stack.pop()!
      server.middlewares.stack.unshift(bridge)
    },
    async closeBundle() {
      await providers?.close()
    },
  }
}
