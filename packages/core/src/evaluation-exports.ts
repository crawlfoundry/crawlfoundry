import { z } from 'zod'
import { BulkFilter } from '@crawlfoundry/contracts/agent/bulk-checks'
import { ReviewFilter } from '@crawlfoundry/contracts/agent/local-profiles'
import { TrendFilter } from '@crawlfoundry/contracts/agent/search-trends'
import type { Database, targetChecks as checks } from '@crawlfoundry/database'
import {
  businessProfiles,
  businessReviews,
  type BusinessListing,
  type BusinessReview,
} from './business-details.ts'
import {
  exportSource,
  siteOf,
  type ExportColumn,
  type ExportSource,
  type ExportTable,
} from './exports.ts'
import { release } from './purchase-release.ts'
import { searchTrends, type SearchTrend } from './search-trends.ts'
import { targetCheck } from './target-checks.ts'

// Checks of many domains, trends, listings and reviews as files.
const size = 200
const column = <R>(
  key: string,
  [de, en]: [string, string],
  kind: ExportColumn<R>['kind'],
  value: ExportColumn<R>['value'],
): ExportColumn<R> => ({ key, label: { de, en }, kind, value })
async function* paged<R>(read: (offset: number) => Promise<{ rows: R[]; total: number }>) {
  for (let offset = 0; ; offset += size) {
    const { rows, total } = await read(offset)
    yield rows
    if (offset + size >= total) return
  }
}

type Target = checks.TargetRow
const targets: ExportColumn<Target>[] = [
  column('target', ['Domain oder Seite', 'Domain or page'], 'text', (r) => r.target),
  column('kind', ['Art', 'Kind'], 'text', (r) => r.kind),
  column('traffic', ['Besucher im Monat', 'Visitors a month'], 'number', (r) => r.traffic),
  column('keywords', ['Keywords', 'Keywords'], 'number', (r) => r.keywords),
  column('authority', ['Autorität', 'Authority'], 'number', (r) => r.authority),
  column(
    'referring_domains',
    ['Verweisende Domains', 'Referring domains'],
    'number',
    (r) => r.referringDomains,
  ),
  column('backlinks', ['Backlinks', 'Backlinks'], 'number', (r) => r.backlinks),
  column('spam_score', ['Spam-Wert', 'Spam score'], 'number', (r) => r.spamScore),
  column('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => r.at),
]
const months = (list: number[]) => list.join(', ')
const trends: ExportColumn<SearchTrend>[] = [
  column('keyword', ['Keyword', 'Keyword'], 'text', (r) => r.phrase),
  column('market', ['Land', 'Country'], 'text', (r) => r.market),
  column('language', ['Sprache', 'Language'], 'text', (r) => r.language),
  column('average', ['Suchen im Monat', 'Searches a month'], 'number', (r) => r.average),
  column(
    'year_change',
    ['Änderung zum Vorjahr in Prozent', 'Change on the year in percent'],
    'number',
    (r) => r.yearChange,
  ),
  column('season', ['Saison', 'Season'], 'text', (r) => r.season),
  column('strong_months', ['Starke Monate', 'Strong months'], 'text', (r) => months(r.strong)),
  column('advice', ['Was jetzt', 'What now'], 'text', (r) => r.advice),
  column('prepare_from', ['Vorbereiten ab', 'Prepare from'], 'text', (r) => r.prepareFrom),
  column('online_by', ['Online bis', 'Online by'], 'text', (r) => r.onlineBy),
  column('starts_in', ['Beginnt im', 'Starts in'], 'text', (r) => r.startsIn),
  column('peaks_in', ['Höhepunkt im', 'Peaks in'], 'text', (r) => r.peaksIn),
  column('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => r.at),
]
const listings: ExportColumn<BusinessListing>[] = [
  column('business', ['Unternehmen', 'Business'], 'text', (r) => r.business.name),
  column('category', ['Kategorie', 'Category'], 'text', (r) => r.listing?.facts?.category ?? null),
  column('rating', ['Bewertung', 'Rating'], 'number', (r) => r.listing?.rating ?? null),
  column('votes', ['Rezensionen', 'Reviews'], 'number', (r) => r.listing?.votes ?? null),
  column('photos', ['Fotos', 'Photos'], 'number', (r) => r.listing?.facts?.photos ?? null),
  column('phone', ['Telefon', 'Phone'], 'text', (r) => r.listing?.facts?.phone ?? null),
  column('website', ['Website', 'Website'], 'text', (r) => r.listing?.facts?.website ?? null),
  column('address', ['Anschrift', 'Address'], 'text', (r) => r.listing?.facts?.address ?? null),
  column('gaps', ['Fehlt', 'Missing'], 'text', (r) => r.listing?.gaps.join(', ') ?? null),
  column('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => r.listing?.at ?? null),
]
const reviews: ExportColumn<BusinessReview>[] = [
  column('business', ['Unternehmen', 'Business'], 'text', (r) => r.name),
  column('written_at', ['Geschrieben am', 'Written on'], 'date', (r) => r.at),
  column('rating', ['Bewertung', 'Rating'], 'number', (r) => r.rating),
  column('text', ['Rezension', 'Review'], 'text', (r) => r.text),
  column('language', ['Sprache', 'Language'], 'text', (r) => r.language),
  column('photos', ['Fotos', 'Photos'], 'number', (r) => r.photos),
  column('answer', ['Antwort', 'Answer'], 'text', (r) => r.answer),
  column('answered_at', ['Beantwortet am', 'Answered on'], 'date', (r) => r.answeredAt),
]

export const evaluationExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'domains.check',
    filter: BulkFilter,
    async open({ actor, owner, filter }): Promise<ExportTable<Target>> {
      await release(db, { actor, owner }, 'target_check')
      return {
        file: String(filter.number),
        columns: targets,
        pages: paged((offset) => targetCheck(db, actor, siteOf(owner), filter, { limit: size, offset })),
      }
    },
  }),
  exportSource({
    kind: 'research.trends',
    filter: TrendFilter,
    async open({ actor, owner, filter }): Promise<ExportTable<SearchTrend>> {
      await release(db, { actor, owner }, 'search_trends')
      return {
        columns: trends,
        pages: paged((offset) =>
          searchTrends(db, actor, siteOf(owner), filter, { limit: size, offset }),
        ),
      }
    },
  }),
  exportSource({
    kind: 'local.profiles',
    filter: z.strictObject({}),
    async open({ actor, owner }): Promise<ExportTable<BusinessListing>> {
      await release(db, { actor, owner }, 'business_profiles')
      return {
        columns: listings,
        pages: (async function* () {
          yield await businessProfiles(db, actor, siteOf(owner))
        })(),
        json: ({ business, listing }) => ({
          business,
          ...(listing && {
            ...{ measuredAt: listing.at, rating: listing.rating, votes: listing.votes },
            ...{ stars: listing.votesByStar, gaps: listing.gaps, profile: listing.facts },
          }),
        }),
      }
    },
  }),
  exportSource({
    kind: 'local.reviews',
    filter: ReviewFilter,
    async open({ actor, owner, filter }): Promise<ExportTable<BusinessReview>> {
      await release(db, { actor, owner }, 'business_reviews')
      return {
        columns: reviews,
        pages: paged((offset) =>
          businessReviews(db, actor, siteOf(owner), filter, { limit: size, offset }),
        ),
      }
    },
  }),
]
