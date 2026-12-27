import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, FileReady, Restored } from '@crawlfoundry/contracts/agent/items'
import { sample as places } from '@crawlfoundry/contracts/agent/local'
import {
  ProfileInput,
  ProfileRows,
  ProfilesExport,
  ProfilesInput,
  ProfilesPreview,
  profileSample as sample,
  ProfileView,
  ReadingOnly,
  ReviewExport,
  ReviewRows,
  ReviewsInput,
  ReviewsPreview,
  StepRows,
  StepsInput,
} from '@crawlfoundry/contracts/agent/local-profiles'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import {
  addresses,
  businessBoard,
  businessProfile,
  businessProfiles,
  businessReviews,
  evaluationOrders,
  Fault,
  openDays,
} from '../index.ts'
import { comparedAttributes, profileDetails } from '../listing-steps.ts'
import { asFile, fromTrash, toTrash } from './items.ts'
import { span } from './keyword-insights.ts'
import { noBusiness } from './local-query.ts'
import { nextPage, ordered, slice } from './paging.ts'
import { previewed } from './purchases.ts'
import { capability } from './registry.ts'

// What Google Maps says about saved businesses, and their reviews. Reading is free, only the
// previews lead to a purchase. Nobody's name is stored with a review.
const link = addresses.sitePaths.localProfiles
const moment = (at: number | null | undefined) => (at == null ? null : instant(at))

const list = capability({
  id: 'local.profiles',
  right: 'read',
  paged: true,
  title: { de: 'Unternehmensprofile', en: 'Business profiles' },
  text: {
    de: 'Alle gespeicherten Unternehmen nebeneinander: Bewertung, Zahl der Rezensionen, Kategorien, offene Tage, Fotos und was im Profil fehlt. own nennt die Unternehmen, deren Website die dieser Website ist.',
    en: 'All saved businesses side by side: rating, number of reviews, categories, open days, photos and what the profile lacks. own marks the businesses whose website is the one of this site.',
  },
  input: ProfilesInput,
  output: ProfileRows,
  brief: ['businessId', 'business', 'own', 'measuredAt', 'category', 'rating', 'votes', 'gaps'],
  rest: { method: 'GET', path: '/local/profiles' },
  untrusted: [
    'items.business',
    'items.category',
    'items.categories',
    'items.website',
    'items.attributes',
    'comparedAttributes',
  ],
  example: {},
  async run(call, { search }) {
    const words = search?.toLocaleLowerCase('de')
    const all = await businessProfiles(call.db, call.actor, call.site.id)
    if (all.length && all.every(({ withheld }) => withheld)) throw new Fault('not_shared')
    const rows = all.filter(({ business, listing }) =>
      `${business.name} ${listing?.facts?.address ?? ''}`.toLocaleLowerCase('de').includes(words ?? ''),
    )
    const { items, ...rest } = slice(call.page, rows)
    const times = rows.flatMap(({ listing }) => listing?.at ?? [])
    return {
      ...rest,
      data: {
        comparedAttributes: comparedAttributes(items.map((row) => row.listing?.facts)),
        items: items.map(({ business, own, listing }) => ({
          ...{ businessId: business.id, business: business.name, measuredAt: moment(listing?.at) },
          category: listing?.facts?.category ?? null,
          ...{ rating: listing?.rating ?? null, votes: listing?.votes ?? null },
          photos: listing?.facts?.photos ?? null,
          website: listing?.facts?.website ?? null,
          ...{ own, categories: listing?.facts?.categories ?? [] },
          ...{ openDays: openDays(listing?.facts), gaps: listing?.gaps ?? [] },
          ...profileDetails(listing?.facts),
        })),
      },
      asOf: times.length ? Math.max(...times) : null,
      source: 'purchased',
      missing: !all.length
        ? await noBusiness(call, 'items')
        : times.length
          ? []
          : [{ fields: ['items.rating'], reason: 'not_measured' }],
      link,
    }
  },
})
const one = capability({
  id: 'local.profile',
  right: 'read',
  title: { de: 'Ein Unternehmensprofil', en: 'One business profile' },
  text: {
    de: 'Das Profil eines gespeicherten Unternehmens auf Google Maps: Kategorien, Öffnungszeiten, Kontakt, Bewertung mit Sternen, Verlauf, Lücken und offene Rezensionen.',
    en: 'The Google Maps profile of a saved business: categories, opening hours, contact, rating by stars, course, gaps and unanswered reviews.',
  },
  input: ProfileInput,
  output: ProfileView,
  rest: { method: 'GET', path: '/local/businesses/{businessId}/profile' },
  untrusted: [
    ...['business.name', 'profile.title', 'profile.description', 'profile.category'],
    ...['profile.categories', 'profile.address', 'profile.phone', 'profile.website'],
    ...['profile.attributes', 'profile.topics.word'],
  ],
  example: { businessId: places.business },
  async run({ db, actor, site }, { businessId }) {
    const found = await businessProfile(db, actor, site.id, businessId)
    const { business, listing, history, reviews, withheld } = found
    if (withheld) throw new Fault('not_shared')
    return {
      data: {
        ...{ business, readingId: listing?.id ?? null, measuredAt: moment(listing?.at) },
        ...{ profile: listing?.facts ?? null, rating: listing?.rating ?? null },
        ...{ votes: listing?.votes ?? null, stars: listing?.votesByStar ?? null },
        gaps: listing?.gaps ?? [],
        history: history.map(({ id, kind, at, rating, votes }) => ({
          ...{ measuredAt: instant(at), rating, votes, readingId: id, from: kind },
        })),
        reviews:
          reviews?.newest == null
            ? null
            : {
                ...{ stored: reviews.stored, unanswered: reviews.unanswered },
                ...{ critical: reviews.critical, low: reviews.low },
                newestAt: instant(reviews.newest),
              },
      },
      asOf: listing?.at ?? null,
      source: 'purchased',
      missing: listing ? [] : [{ fields: ['profile', 'rating', 'stars'], reason: 'not_measured' }],
      link,
    }
  },
})
const steps = capability({
  id: 'local.steps',
  right: 'read',
  title: { de: 'Nächste Schritte im Profil', en: 'Next steps for a profile' },
  text: {
    de: 'Was an einem Profil auf Google Maps als Nächstes zu tun ist, das Dringendste zuerst: offene kritische Rezensionen, fehlende Angaben, Kategorien, Fotos. Der Vergleich nennt, wie viele andere Unternehmen etwas haben (having von compared), ihren Durchschnitt und Beispiele.',
    en: 'What to do next for a Google Maps profile, the most urgent first: critical reviews without an answer, missing details, categories, photos. The comparison says how many other businesses have it (having of compared), their average and examples.',
  },
  input: StepsInput,
  output: StepRows,
  rest: { method: 'GET', path: '/local/businesses/{businessId}/steps' },
  untrusted: ['business', 'against.business', 'items.examples'],
  example: { businessId: places.business },
  async run({ db, actor, site }, { businessId, against }) {
    const wanted = against && new Set<string>(against)
    const found = await businessBoard(db, actor, site.id, {
      chosen: ({ business }) => business.id === businessId,
      ...(wanted && { against: ({ business }) => wanted.has(business.id) }),
    })
    const { chosen } = found
    if (chosen?.business.id !== businessId) throw new Fault('not_found')
    if (wanted && found.against.length < wanted.size) throw new Fault('not_found')
    if (chosen.withheld) throw new Fault('not_shared')
    const measured = chosen.listing !== null
    return {
      data: {
        business: chosen.business.name,
        against: found.against.map(({ business }) => ({
          ...{ businessId: business.id, business: business.name },
        })),
        items: found.steps,
      },
      asOf: chosen.listing?.at ?? null,
      source: 'purchased',
      missing: measured ? [] : [{ fields: ['items'], reason: 'not_measured' }],
      link,
    }
  },
})
const reviews = capability({
  id: 'local.reviews',
  right: 'read',
  paged: true,
  title: { de: 'Rezensionen', en: 'Reviews' },
  text: {
    de: 'Gespeicherte Rezensionen mit der Antwort des Inhabers, neueste zuerst, nach Sternen, Zeitraum, Worten und offener Antwort gefiltert. Namen der Verfasser werden nie gespeichert.',
    en: 'Stored reviews with the answer of the owner, newest first, filtered by stars, dates, words and missing answers. The names of their authors are never stored.',
  },
  input: ReviewsInput,
  output: ReviewRows,
  brief: ['reviewId', 'business', 'writtenAt', 'rating', 'text', 'answer'],
  rest: { method: 'GET', path: '/local/reviews' },
  untrusted: ['items.business', 'items.text', 'items.answer'],
  example: { businessId: places.business, answered: false },
  async run(call, query) {
    const { db, actor, site, page } = call
    ordered(query.from, query.to)
    const { rows, total, withheld } = await businessReviews(db, actor, site.id, query, span(page))
    if (withheld) throw new Fault('not_shared')
    const missing = total ? [] : await noBusiness(call, 'items')
    // Without a filter the list is empty because nobody fetched any.
    if (!total && !missing.length && !Object.keys(query).length)
      missing.push({
        ...{ fields: ['items'], reason: 'not_measured' },
        next:
          'No reviews of the saved businesses were fetched yet.' +
          (call.as('local', 'buy') ? ' local_preview with action reviews names the price.' : ''),
      })
    return {
      data: {
        items: rows.map(({ id, business, name, at, answeredAt, ...row }) => ({
          ...{ reviewId: id, businessId: business, business: name, writtenAt: instant(at) },
          ...{ ...row, answeredAt: moment(answeredAt) },
        })),
      },
      total,
      next: nextPage(page, total),
      asOf: rows[0]?.at ?? null,
      source: 'purchased',
      missing,
      link,
    }
  },
})
const remove = capability({
  id: 'local.reading.delete',
  right: 'delete',
  title: { de: 'Profilmessung löschen', en: 'Delete a profile measurement' },
  text: {
    de: 'Legt eine Messung von Profil oder Rezensionen für 30 Tage in den Papierkorb, mit den Rezensionen, die sie zuletzt gesehen hat.',
    en: 'Moves one measurement of a profile or its reviews to the trash for 30 days, together with the reviews it saw last.',
  },
  input: ReadingOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/local/readings/{readingId}' },
  untrusted: ['label'],
  example: { readingId: sample.spare },
  run: async (call, { readingId }) => ({ data: await toTrash(call, 'local.reading', readingId), link }),
})
const restore = capability({
  id: 'local.reading.restore',
  right: 'write',
  title: { de: 'Profilmessung zurückholen', en: 'Restore a profile measurement' },
  text: {
    de: 'Holt eine Messung von Profil oder Rezensionen aus dem Papierkorb zurück.',
    en: 'Brings one measurement of a profile or its reviews back from the trash.',
  },
  input: ReadingOnly,
  output: Restored,
  rest: { method: 'POST', path: '/local/readings/{readingId}/restore' },
  untrusted: ['label'],
  example: { readingId: sample.deleted },
  run: async (call, { readingId }) => ({
    data: await fromTrash(call, 'local.reading', readingId),
    link,
  }),
})
const profilesFile = capability({
  id: 'local.profiles.export',
  right: 'read',
  title: { de: 'Unternehmensprofile als Datei', en: 'Business profiles as a file' },
  text: {
    de: 'Schreibt die Profile aller gespeicherten Unternehmen in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes the profiles of all saved businesses into a file (CSV, Excel or JSON) and names its link.',
  },
  input: ProfilesExport,
  output: FileReady,
  rest: { method: 'GET', path: '/local/profiles/export' },
  example: { format: 'csv' },
  run: async (call, { format }) => ({ data: await asFile(call, 'local.profiles', format), link }),
})
const reviewsFile = capability({
  id: 'local.reviews.export',
  right: 'read',
  title: { de: 'Rezensionen als Datei', en: 'Reviews as a file' },
  text: {
    de: 'Schreibt Rezensionen mit denselben Filtern in eine Datei (CSV, Excel oder JSON) und nennt ihren Link.',
    en: 'Writes reviews with the same filters into a file (CSV, Excel or JSON) and names its link.',
  },
  input: ReviewExport,
  output: FileReady,
  rest: { method: 'GET', path: '/local/reviews/export' },
  example: { answered: false, format: 'csv' },
  async run(call, { format, ...filter }) {
    ordered(filter.from, filter.to)
    return { data: await asFile(call, 'local.reviews', format, filter), link }
  },
})
export const profilesPreview = capability({
  id: 'local.profiles.preview',
  right: 'buy',
  title: { de: 'Preis für Unternehmensprofile', en: 'Price of business profiles' },
  text: {
    de: 'Zeigt vor dem Kauf, was die aktuellen Profile von bis zu 20 gespeicherten Unternehmen kosten. Kauft nichts.',
    en: 'Shows before buying what the current profiles of up to 20 saved businesses cost. Buys nothing.',
  },
  input: ProfilesPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/profiles/preview' },
  idempotent: true,
  additive: true,
  example: { businessIds: [places.business], market: 'DE', language: 'de' },
  run: (call, wish) => previewed(call, 'local.profiles', evaluationOrders['local.profiles'](wish)),
})
export const reviewsPreview = capability({
  id: 'local.reviews.preview',
  right: 'buy',
  title: { de: 'Preis für Rezensionen', en: 'Price of reviews' },
  text: {
    de: 'Zeigt vor dem Kauf, was die neuesten Rezensionen von bis zu 10 gespeicherten Unternehmen höchstens kosten. Berechnet wird nur, was geliefert wird. Kauft nichts.',
    en: 'Shows before buying what the newest reviews of up to 10 saved businesses cost at most. Only delivered ones are charged. Buys nothing.',
  },
  input: ReviewsPreview,
  output: PurchasePreview,
  rest: { method: 'POST', path: '/local/reviews/preview' },
  idempotent: true,
  additive: true,
  example: { businessIds: [places.business], market: 'DE', language: 'de' },
  run: (call, wish) => previewed(call, 'local.reviews', evaluationOrders['local.reviews'](wish)),
})
export const profiles = {
  views: { profiles: list, profile: one, steps, reviews },
  rest: [profilesFile, reviewsFile, remove, restore],
}
