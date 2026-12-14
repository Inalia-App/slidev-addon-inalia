import type { ChannelAuthorizationCallback } from 'pusher-js'
import { defineAppSetup } from '@slidev/types'
import Echo from 'laravel-echo'
import Pusher from 'pusher-js'
import { fetchAccount, fetchRealtime, fetchTalk } from '../utils/api'
import { authorizeChannel } from '../utils/authorize'
import { INALIA_AUTHENTICATED, INALIA_TALK_NUMBER } from '../utils/constants'
import { runtimeInitialized } from '../utils/telemetry'

export default defineAppSetup(async ({ app }) => {
  if (!INALIA_AUTHENTICATED || !INALIA_TALK_NUMBER) {
    console.warn('Inalia running in static mode — real-time features are disabled.')

    // eslint-disable-next-line no-console
    console.info('To enable real-time functionality, add the following env vars to a .env file:')
    // eslint-disable-next-line no-console
    console.info('  VITE_INALIA_TALK_NUMBER (OAuth by default), plus VITE_INALIA_API_KEY only for API-token authentication')
    // eslint-disable-next-line no-console
    console.info('Bootstrap with: npx inalia slidev setup. OAuth requires a local Slidev dev server; exports use static data.')

    // eslint-disable-next-line no-console
    console.info('Documentation: https://docs.inalia.app/slidev-addon-inalia')

    return
  }

  const started = performance.now()
  let userId: number | undefined
  try {
    const { id, username } = await fetchAccount()
    userId = id
    app.provide('username', username)

    const [realtime, talk] = await Promise.all([fetchRealtime(), fetchTalk(username)])
    window.Pusher = Pusher
    window.Echo = new Echo({
      broadcaster: 'reverb',
      ...realtime,
      enabledTransports: ['ws', 'wss'],
      authorizer: (channel: { name: string }) => {
        return {
          authorize: (socketId: string, callback: ChannelAuthorizationCallback) => {
            void authorizeChannel(channel.name, socketId, callback)
          },
        }
      },
    })

    app.provide('talk', talk)
    runtimeInitialized(started, { demoMode: talk.demo_mode, userId: id })
  }
  catch (error) {
    runtimeInitialized(started, { error, ...(userId ? { userId } : {}) })
    throw error
  }
})
