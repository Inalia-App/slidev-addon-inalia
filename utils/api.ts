import type { Question } from '../types/question'
import type { Talk } from '../types/talk'
import { ofetch } from 'ofetch'
import { INALIA_API_KEY, INALIA_ENDPOINT, INALIA_OAUTH, INALIA_OAUTH_SESSION, INALIA_TALK_NUMBER } from './constants'

export const api = ofetch.create({
  baseURL: INALIA_OAUTH ? '/_inalia' : INALIA_ENDPOINT,
  headers: {
    Accept: 'application/json',
    ...(INALIA_OAUTH ? { 'X-Inalia-Session': INALIA_OAUTH_SESSION } : { Authorization: `Bearer ${INALIA_API_KEY}` }),
  },
})

export async function fetchAccount(): Promise<{ id: number, username: string }> {
  const response = await api<{ data?: { id?: number, username?: string | null } }>('/api/me')
  const username = response.data?.username
  if (typeof username !== 'string' || !username.trim())
    throw new Error('Inalia account discovery failed: username is missing.')

  const id = response.data?.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
    throw new Error('Inalia account discovery failed: account ID is missing.')

  return { id, username }
}

const appPath = /^\/app\/([\w.~-]+)$/

export async function fetchRealtime(): Promise<{
  key: string
  wsHost: string
  wsPort: number
  wssPort: number
  forceTLS: boolean
}> {
  const { data } = await api<{ data?: { protocol?: string, url?: string } }>('/api/realtime', { retry: 0 })
  if (data?.protocol !== 'pusher' || typeof data.url !== 'string' || !URL.canParse(data.url))
    throw new Error('Inalia realtime discovery failed: invalid connection details.')

  const url = new URL(data.url)
  const secure = url.protocol === 'wss:'
  const key = appPath.exec(url.pathname)?.[1]
  if (!key || !url.hostname || url.username || url.password || url.hash
    || (!secure && (url.protocol !== 'ws:' || !INALIA_ENDPOINT.startsWith('http://')))) {
    throw new Error('Inalia realtime discovery failed: invalid WebSocket URL.')
  }

  const port = Number(url.port) || (secure ? 443 : 80)
  return { key, wsHost: url.hostname, wsPort: port, wssPort: port, forceTLS: secure }
}

function talkPath(username: string): string {
  return `/api/${encodeURIComponent(username)}/talks/${INALIA_TALK_NUMBER}`
}

export async function fetchTalk(username: string): Promise<Talk> {
  return api<{ data: Talk }>(talkPath(username)).then(response => response.data)
}

export async function runTalk(username: string): Promise<void> {
  await api<void>(`${talkPath(username)}/run`, {
    method: 'POST',
  })
}

export async function startDemoMode(username: string): Promise<void> {
  await api(`${talkPath(username)}/demo-mode`, {
    method: 'POST',
  })
}

export async function stopDemoMode(username: string): Promise<void> {
  await api(`${talkPath(username)}/demo-mode`, {
    method: 'DELETE',
  })
}

export async function fetchQuestion(username: string, questionNumber: number): Promise<Question> {
  return api<{ data: Question }>(`${talkPath(username)}/questions/${questionNumber}`).then(response => response.data)
}
