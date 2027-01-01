import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  ChatAvailability,
  type Chat,
  type ChatHistory,
  type ChatPayload,
  type ChatTurn,
} from '@crawlfoundry/contracts/chat'
import type { SettingsApi } from '@crawlfoundry/server/settings'
import { read } from './api-response.ts'
import type { Route } from './context.ts'
import { fromPath, type AddressBook, type Decoded } from './paths.ts'

// Whether this person can ask about this website. Off, no page says a word about it.
async function chatTiers(session: string, { workspaceId, accessRevision }: Site, signal: AbortSignal) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const { settings } = hc<SettingsApi>('/', { headers }).api.v1.workspaces[':workspaceId']
  const found = await read(
    settings.chat.$get({ param: { workspaceId } }, { init: { signal } }),
    ChatAvailability,
  )
  return (['fast', 'deep'] as const).filter((tier) => found[tier] !== null)
}

export const chatTierQuery = (session: string, site: Site) => ({
  queryKey: ['chat-tiers', session, site.workspaceId, site.accessRevision] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => chatTiers(session, site, signal),
  staleTime: 0,
  retry: false,
  // Another tab can sign out or lose the access while this one is hidden.
  refetchOnWindowFocus: true,
})

// The list by the day of the last question.
export function pastGroups(chats: Chat[], now: number) {
  const today = new Date(now).setHours(0, 0, 0, 0)
  const week = new Date(today).setDate(new Date(today).getDate() - 6)
  const groups = { today: [], week: [], older: [] } as Record<'today' | 'week' | 'older', Chat[]>
  for (const chat of [...chats].sort((a, b) => b.lastAt - a.lastAt))
    groups[chat.lastAt >= today ? 'today' : chat.lastAt >= week ? 'week' : 'older'].push(chat)
  return (['today', 'week', 'older'] as const).flatMap((name) =>
    groups[name].length ? [[name, groups[name]] as const] : [],
  )
}

export const answering = (turn: ChatTurn | undefined) =>
  turn?.state === 'queued' || turn?.state === 'running'

// Without a question for half an hour the server closes a paid conversation (billing.chat_idle).
const rest = 30 * 60_000
export function resting({ chat, turns }: ChatHistory, now = Date.now()) {
  return turns.length > 0 && now - Math.max(chat.lastAt, turns.at(-1)?.finishedAt ?? 0) >= rest
}

// An update carries the turns from the last known one on, new parts and the rest of a text.
export function merged(last: ChatHistory, next: ChatHistory): ChatHistory {
  const first = next.turns[0]?.number ?? Infinity
  const parts = [...last.parts]
  for (const part of next.parts) {
    const at = parts.findIndex(({ turnId, number }) => turnId === part.turnId && number === part.number)
    const known = parts[at]?.payload
    if (!known) parts.push(part)
    else if (known.kind === 'text' && part.payload.kind === 'text')
      parts[at] = { ...part, payload: { kind: 'text', text: known.text + part.payload.text } }
  }
  const turns = [...last.turns.filter(({ number }) => number < first), ...next.turns]
  return { chat: next.chat, turns, parts }
}

// The page that shows what an answer names.
const shows: Record<string, Route> = {
  ...{ ai: '/ki/tracking', audit: '/audit', domain: '/domain', keywords: '/datenbank' },
  ...{ local: '/gebiet', page: '/content', project: '/uebersicht', rankings: '/rankings' },
  ...{ report: '/berichte', serp: '/keywords', task: '/action' },
}
const sells: Record<string, Route> = {
  ...{ measure: '/rankings', keywords: '/datenbank', data: '/datenbank' },
}
export function pageOf(payload: ChatPayload): Route | undefined {
  if (payload.kind === 'display') return shows[payload.display]
  if (payload.kind === 'offer') return sells[payload.product]
  return payload.kind === 'task' ? '/action' : undefined
}

// Where an offered view leads: a page of this website, read by the address table. An address of
// another website, of the operator or of anybody else is none.
export function offeredView(address: string, site: string, book: AddressBook): Decoded | undefined {
  const { state } = fromPath(address, new URLSearchParams(), book)
  return state?.search.site === site ? state : undefined
}

// The areas a question can be about, by their names on the server.
export const chatAreas: Partial<Record<Route, string>> = {
  ...{ '/uebersicht': 'dashboard', '/action': 'actions', '/audit': 'audit', '/content': 'content' },
  ...{ '/keywords': 'research', '/datenbank': 'keywords', '/rankings': 'rankings' },
  ...{ '/domain': 'domain', '/domains': 'competitors', '/backlinks': 'backlinks' },
  ...{ '/gebiet': 'local', '/ki/tracking': 'aiTracking', '/ki/prompts': 'aiPrompts' },
  ...{ '/berichte': 'reports', '/wissen': 'knowledge' },
}
