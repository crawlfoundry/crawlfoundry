import { z } from 'zod'
import {
  bestHit,
  comparableHit,
  DomainKeyword,
  type DocumentId,
} from '@crawlfoundry/contracts/documents'
import {
  MarketCatalogue,
  MarketEvidence,
  MarketListInput,
  MarketReadInput,
  ReadLink,
} from '@crawlfoundry/contracts/reader'
import { marketReader, type Database, type Principal, type Scope } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { readerQuery } from './reader-query.ts'

function windowFor(s: Scope, input: MarketListInput, id?: DocumentId) {
  const { kind, limit = 10, cursor } = input
  // Catalogue order may change. Individual market documents are immutable.
  const token = (at: number) => at + '.' + digest(JSON.stringify([s.site, kind, id ?? s.revision, at]))
  const offset = cursor ? Number.parseInt(cursor, 10) : 0
  if (cursor && cursor !== token(offset)) throw new Fault('invalid_request')
  const context = {
    workspaceId: s.site,
    domain: s.domain,
    source: 'import' as const,
    maximumCents: 0 as const,
  }
  return { context, offset, limit, next: token(offset + limit) }
}

export function marketCatalogue(db: Database, actor: Principal, raw: MarketListInput) {
  const input = MarketListInput.parse(raw)
  const { kind } = input
  return readerQuery(
    db,
    actor,
    { ...input, ids: (value) => value.items.map((row) => row.id) },
    MarketCatalogue,
    async (tx, s) => {
      const { context, offset, limit, next } = windowFor(s, input)
      const rows = await marketReader.read(tx, s, kind, null, offset, limit)
      if (offset && !rows.length) throw new Fault('invalid_request')
      return {
        ...context,
        kind,
        items: rows
          .slice(0, limit)
          .map(({ id, version, snapshot, observed }) => ({ id, version, snapshot, observed })),
        nextCursor: rows.length > limit ? next : null,
        nextAction: rows.length ? ('read_snapshot' as const) : ('import_snapshot' as const),
      }
    },
  )
}

function ranking(row: DomainKeyword, domain: string, depth: number, channel: 'organic' | 'paid') {
  const hit = bestHit(row, domain, channel)
  if (!hit)
    return comparableHit(hit, row[channel], depth)
      ? { state: 'not_found' as const }
      : { state: 'unknown' as const }
  const { position, absolute, url, cut } = hit
  return {
    state: 'found' as const,
    position,
    ...(absolute !== undefined && { absolute }),
    url,
    ...(cut && { cut }),
  }
}

export function marketEvidence(db: Database, actor: Principal, raw: MarketReadInput) {
  const input = MarketReadInput.parse(raw)
  const { kind, id } = input
  return readerQuery(db, actor, { ...input, ids: () => [id] }, MarketEvidence, async (tx, s) => {
    const { context, offset, limit, next } = windowFor(s, input, id)
    const [row] = await marketReader.read(tx, s, kind, id, offset, limit)
    if (!row) return undefined
    const { items, ...entry } = row
    if (offset && !items.length) throw new Fault('invalid_request')
    const { domain, depth, partial } = entry.snapshot
    const nextCursor = offset + items.length < entry.observed ? next : null
    const nextAction: z.infer<typeof MarketEvidence>['nextAction'] = partial
      ? 'review_coverage'
      : !entry.observed
        ? 'empty_snapshot'
        : kind === 'domainSnapshot'
          ? 'review_rankings'
          : 'review_links'
    const result = { ...context, entry, nextCursor, nextAction }
    if (kind === 'marketLinks')
      return { ...result, evidence: { kind, links: z.array(ReadLink).parse(items) } }
    if (!depth) throw new Fault('internal_error')
    const rows = z
      .array(DomainKeyword)
      .parse(items)
      .map((item) => ({
        phrase: item.phrase,
        organic: ranking(item, domain, depth, 'organic'),
        paid: ranking(item, domain, depth, 'paid'),
      }))
    return { ...result, evidence: { kind, rows } }
  })
}
