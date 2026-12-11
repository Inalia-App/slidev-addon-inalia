import type { Talk } from '../types/talk'
import { inject } from 'vue'
import { runTalk, startDemoMode, stopDemoMode } from '../utils/api'
import { actionFinished } from '../utils/telemetry'

interface UseInaliaTalk {
  talk: Talk | null
  run: () => Promise<void>
  toggleDemoMode: () => Promise<void>
}
export function useInaliaTalk(): UseInaliaTalk {
  // If the talk is null, the addon is considered to be in static mode.
  const talk = inject<Talk | null>('talk', null)
  const username = inject<string | undefined>('username', undefined)

  async function run(): Promise<void> {
    const started = performance.now()
    try {
      if (!username)
        throw new Error('Inalia account has not been initialized.')
      await runTalk(username)
      actionFinished('run_talk', started, { outcome: 'success' })
    }
    catch (error) {
      actionFinished('run_talk', started, { outcome: 'failed', error })
      throw error
    }
    window.location.reload()
  }

  async function toggleDemoMode(): Promise<void> {
    const started = performance.now()
    const action = talk?.demo_mode ? 'stop_demo' : 'start_demo'
    try {
      if (!username || !talk)
        throw new Error('Inalia account has not been initialized.')
      if (talk.demo_mode)
        await stopDemoMode(username)
      else
        await startDemoMode(username)
      actionFinished(action, started, { outcome: 'success' })
    }
    catch (error) {
      actionFinished(action, started, { outcome: 'failed', error })
      throw error
    }
    window.location.reload()
  }

  return {
    talk,
    run,
    toggleDemoMode,
  }
}
