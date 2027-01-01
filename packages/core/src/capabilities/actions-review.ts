import { z } from 'zod'
import {
  ReviewArchive,
  ReviewChoice,
  ReviewCount,
  ReviewList,
  ReviewResult,
} from '@crawlfoundry/contracts/task-work'
import { addresses } from '../index.ts'
import {
  decideSuggestion,
  reviewSuggestions,
  suggestionArchive,
  suggestionCount,
} from '../suggestion-review.ts'
import { nextPage, offset, slice } from './paging.ts'
import { capability, type Call } from './registry.ts'

const link = addresses.sitePaths.actions
const readers = ({ as }: Call) => ({
  audit: as('audit', 'read'),
  search: as('search_console', 'read'),
  rankings: as('rankings', 'read'),
})
const empty = z.strictObject({})
export const review = capability({
  id: 'actions.review',
  right: 'read',
  paged: true,
  usual: 2,
  title: { de: 'Vorschläge prüfen', en: 'Review suggestions' },
  text: {
    de: 'Zeigt den nächsten Schritt und seine Belege. Nutze ref für deine Entscheidung.',
    en: 'Shows the next step and its evidence. Use ref to decide.',
  },
  input: empty,
  output: ReviewList,
  rest: { method: 'GET', path: '/suggestions' },
  untrusted: ['items.pages', 'items.statement', 'items.steps', 'items.evidence', 'items.chart'],
  example: {},
  async run(call) {
    const { items: all, ...summary } = await reviewSuggestions(
      call.db,
      call.actor,
      call.site.id,
      readers(call),
    )
    const { items, ...page } = slice(call.page, all)
    return { ...page, data: { items, ...summary }, source: 'mixed', link }
  },
})
export const archive = capability({
  id: 'actions.archive',
  right: 'read',
  paged: true,
  title: { de: 'Ablage lesen', en: 'Read archive' },
  text: {
    de: 'Zeigt abgelehnte und entfallene Vorschläge und Aufgaben, die neuesten zuerst.',
    en: 'Lists rejected and obsolete suggestions and tasks, newest first.',
  },
  input: empty,
  output: ReviewArchive,
  untrusted: ['items.actor', 'items.subject'],
  rest: { method: 'GET', path: '/suggestions/archive' },
  example: {},
  async run({ db, actor, site, page }) {
    const data = await suggestionArchive(db, actor, site.id, offset(page), page.limit)
    return { data, total: data.total, next: nextPage(page, data.total), link }
  },
})
export const count = capability({
  id: 'actions.count',
  right: 'read',
  title: { de: 'Offene Vorschläge zählen', en: 'Count open suggestions' },
  text: {
    de: 'Zeigt die Zahl der noch offenen Vorschläge aus deiner letzten Durchsicht.',
    en: 'Shows how many suggestions remain open from your latest review.',
  },
  input: empty,
  output: ReviewCount,
  rest: { method: 'GET', path: '/suggestions/count' },
  example: {},
  async run({ db, actor, site }) {
    return { data: await suggestionCount(db, actor, site.id), link }
  },
})
export const decide = capability({
  id: 'actions.decide',
  right: 'write',
  title: { de: 'Über Vorschläge entscheiden', en: 'Decide on suggestions' },
  text: {
    de: 'Plant Vorschläge ein, lehnt einen mit Grund ab oder nimmt die Entscheidung zurück.',
    en: 'Plans suggestions, rejects one with a reason or undoes a decision.',
  },
  input: z.strictObject({ choice: ReviewChoice }),
  output: ReviewResult,
  untrusted: ['items.actor', 'items.subject'],
  rest: { method: 'POST', path: '/suggestions/decision' },
  example: { choice: { kind: 'reject', ref: 'a'.repeat(64), reason: 'later' } },
  async run(call, { choice }) {
    return {
      data: await decideSuggestion(call.db, call.actor, call.site.id, choice, readers(call)),
      link,
    }
  },
})
