import {
  CareQuery,
  ContentPagesQuery,
  LinksQuery,
  OverlapsQuery,
  type ContentPage,
  type LinkSuggestion,
} from '@crawlfoundry/contracts/agent/content'
import type { Database } from '@crawlfoundry/database'
import { careList, contentOverlaps, contentPages } from './content.ts'
import { linkSuggestions } from './content-links.ts'
import {
  exportSource,
  siteOf,
  type ExportColumn,
  type ExportSource,
  type ExportTable,
} from './exports.ts'

// The content lists as files, with the filters of the lists.
const size = 5000
async function* offsetPages<R>(
  missing: ((reason: 'not_measured') => void) | undefined,
  read: (offset: number) => Promise<{ audit?: object | null; items: R[]; total: number }>,
) {
  for (let offset = 0; ; offset += size) {
    const { audit, items, total } = await read(offset)
    if (audit === null) missing?.('not_measured')
    yield items
    if (offset + size >= total) return
  }
}
const whole = { limit: true, offset: true } as const
const ratio = (value: number | null | undefined) =>
  value == null ? null : Math.round(value * 100) / 100
const pageColumns: ExportColumn<ContentPage>[] = [
  {
    ...{ key: 'url', label: { de: 'Adresse', en: 'Address' }, kind: 'text', width: 60 },
    value: (r) => r.url,
  },
  {
    ...{ key: 'title', label: { de: 'Titel', en: 'Title' }, kind: 'text', width: 40 },
    value: (r) => r.title,
  },
  { key: 'kind', label: { de: 'Art', en: 'Kind' }, kind: 'text', value: (r) => r.kind },
  { key: 'status', label: { de: 'Status', en: 'Status' }, kind: 'number', value: (r) => r.status },
  { key: 'words', label: { de: 'Wörter', en: 'Words' }, kind: 'number', value: (r) => r.words },
  {
    ...{ key: 'clicks', label: { de: 'Klicks', en: 'Clicks' }, kind: 'number' },
    value: (r) => r.search?.clicks ?? null,
  },
  {
    ...{ key: 'clicks_before', label: { de: 'Klicks davor', en: 'Clicks before' }, kind: 'number' },
    value: (r) => r.search?.previous?.clicks ?? null,
  },
  {
    ...{ key: 'impressions', label: { de: 'Impressionen', en: 'Impressions' }, kind: 'number' },
    value: (r) => r.search?.impressions ?? null,
  },
  {
    ...{ key: 'position', label: { de: 'Position', en: 'Position' }, kind: 'number' },
    value: (r) => ratio(r.search?.position),
  },
  {
    ...{ key: 'incoming', label: { de: 'Links zur Seite', en: 'Links to the page' }, kind: 'number' },
    value: (r) => r.incoming,
  },
  {
    ...{ key: 'findings', label: { de: 'Befunde', en: 'Findings' }, kind: 'text', width: 40 },
    value: (r) => r.findings.join(', '),
  },
  {
    ...{ key: 'action', label: { de: 'Empfehlung', en: 'Recommendation' }, kind: 'text' },
    value: (r) => r.care.action,
  },
  {
    ...{ key: 'reason', label: { de: 'Grund', en: 'Reason' }, kind: 'text' },
    value: (r) => r.care.reason,
  },
  {
    ...{ key: 'urgency', label: { de: 'Dringlichkeit', en: 'Urgency' }, kind: 'text' },
    value: (r) => r.care.urgency,
  },
]
type Overlap = Awaited<ReturnType<typeof contentOverlaps>>['items'][number]
type OverlapPage = Overlap & { page: Overlap['pages'][number] }

export const contentExports = (db: Database): ExportSource[] => [
  exportSource({
    kind: 'content.pages',
    filter: ContentPagesQuery.omit(whole),
    open: ({ actor, owner, filter, missing }): ExportTable<ContentPage> => ({
      columns: pageColumns,
      pages: offsetPages(missing, (offset) =>
        contentPages(db, actor, siteOf(owner), { ...filter, limit: size, offset }),
      ),
      json: (r) => r,
    }),
  }),
  exportSource({
    kind: 'content.care',
    filter: CareQuery.omit(whole),
    open: ({ actor, owner, filter, missing }): ExportTable<ContentPage> => ({
      columns: pageColumns,
      pages: offsetPages(missing, (offset) =>
        careList(db, actor, siteOf(owner), { ...filter, limit: size, offset }),
      ),
      json: (r) => r,
    }),
  }),
  exportSource({
    kind: 'content.overlaps',
    filter: OverlapsQuery.omit(whole),
    open: ({ actor, owner, filter, missing }): ExportTable<OverlapPage> => ({
      columns: [
        {
          ...{ key: 'query', label: { de: 'Suchbegriff', en: 'Search term' }, kind: 'text', width: 40 },
          value: (r) => r.query,
        },
        {
          ...{ key: 'url', label: { de: 'Adresse', en: 'Address' }, kind: 'text', width: 60 },
          value: (r) => r.page.url,
        },
        {
          ...{ key: 'clicks', label: { de: 'Klicks', en: 'Clicks' }, kind: 'number' },
          value: (r) => r.page.clicks,
        },
        {
          ...{ key: 'impressions', label: { de: 'Impressionen', en: 'Impressions' }, kind: 'number' },
          value: (r) => r.page.impressions,
        },
        {
          ...{ key: 'position', label: { de: 'Position', en: 'Position' }, kind: 'number' },
          value: (r) => ratio(r.page.position),
        },
      ],
      // One row per page of a query, so a spreadsheet can sort and group them.
      pages: offsetPages(missing, async (offset) => {
        const {
          items,
          total,
          missing: gaps,
        } = await contentOverlaps(db, actor, siteOf(owner), {
          ...filter,
          limit: size,
          offset,
        })
        const search = gaps.find(({ part }) => part === 'search')
        if (search) missing?.(search.reason)
        return { items: items.flatMap((row) => row.pages.map((page) => ({ ...row, page }))), total }
      }),
    }),
  }),
  exportSource({
    kind: 'content.links',
    filter: LinksQuery.omit(whole),
    open: ({ actor, owner, filter, missing }): ExportTable<LinkSuggestion> => ({
      columns: [
        {
          ...{ key: 'source', label: { de: 'Von', en: 'From' }, kind: 'text', width: 60 },
          value: (r) => r.source.url,
        },
        {
          ...{ key: 'target', label: { de: 'Nach', en: 'To' }, kind: 'text', width: 60 },
          value: (r) => r.target.url,
        },
        {
          ...{ key: 'anchor', label: { de: 'Linktext', en: 'Link text' }, kind: 'text', width: 40 },
          value: (r) => r.anchor,
        },
        {
          ...{ key: 'reason', label: { de: 'Grund', en: 'Reason' }, kind: 'text' },
          value: (r) => r.reason,
        },
        {
          ...{ key: 'state', label: { de: 'Stand', en: 'State' }, kind: 'text' },
          value: (r) => r.state,
        },
      ],
      pages: offsetPages(missing, (offset) =>
        linkSuggestions(db, actor, siteOf(owner), { ...filter, limit: size, offset }),
      ),
      json: (r) => r,
    }),
  }),
]
