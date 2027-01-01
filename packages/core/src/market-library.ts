import { purchasing } from './market-orders.ts'
import type { SupplierSource } from './providers/market-supplier.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { SaveDocument, ownerOf, sameMarket, documentPage } from '@crawlfoundry/contracts/documents'
import { z } from 'zod'
import { marketEntry, type Entry, type MarketLibrary } from './market-publications.ts'
import {
  RequestedSelection,
  type MarketSelection,
  MarketOffers,
  MarketReceipt,
  TakeMarket,
} from '@crawlfoundry/contracts/market-library'
import { documents, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

const libraries = new WeakMap<Database, MarketLibrary>()
export function offerLibrary(db: Database, library: MarketLibrary | undefined) {
  if (library) libraries.set(db, library)
}
export const libraryOf = (db: Database) => libraries.get(db)

function matches(item: Entry, query: MarketSelection) {
  const { info, body } = item
  return (
    body.kind === query.kind &&
    info.domain === query.domain &&
    sameMarket(info.market, query.market) &&
    info.date >= query.from &&
    info.date <= query.to
  )
}

async function options(
  tx: Tx,
  s: Scope,
  query: MarketSelection,
  library?: MarketLibrary,
  supplier?: SupplierSource,
) {
  if (!s.writable) throw new Fault('forbidden')
  const { items, total, enabled } = await entriesFor(tx, s, query, library)
  const shop = await purchasing(tx, s, query, supplier)
  const gateway = library?.gateway(s, query)?.offer
  return {
    workspaceId: s.site,
    enabled: enabled || !!gateway || !!shop.purchase || !!shop.order,
    ...shop,
    ...(gateway && { gateway }),
    items,
    total,
  }
}
export function availableEntries(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  query: MarketSelection,
) {
  return moduleQuery(
    ownerOf[query.kind],
    db,
    actor,
    workspace,
    z.strictObject({ ...MarketOffers.shape }).pick({ items: true, total: true, enabled: true }),
    (tx, s) => entriesFor(tx, s, query, libraryOf(db)),
  )
}

async function entriesFor(tx: Tx, s: Scope, query: MarketSelection, library?: MarketLibrary) {
  const allowed = library?.(s, query.kind) ?? []
  const entries = allowed.filter((item) => matches(item, query))
  const status = await documents.libraryState(tx, s, query.kind, entries)
  const available = entries.filter((item) => status.get(item.id) !== 'removed')
  const start = (query.page - 1) * documentPage
  const items = available.slice(start, start + documentPage).map(({ id, token, info, count }) => ({
    token,
    info,
    count,
    maximumCents: 0 as const,
    documentId: status.get(id) === 'saved' ? id : null,
  }))
  return { enabled: allowed.length > 0, items, total: available.length }
}

export function marketOffers(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  raw: MarketSelection,
  library?: MarketLibrary,
  supplier?: SupplierSource,
) {
  const input = RequestedSelection.parse(raw)
  return moduleQuery(ownerOf[input.kind], db, actor, workspace, MarketOffers, (tx, s) =>
    options(tx, s, input, library, supplier),
  )
}

export function takeMarket(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  raw: TakeMarket,
  library?: MarketLibrary,
) {
  const { selection, token } = TakeMarket.parse(raw)
  const { kind } = selection
  return moduleCommand(ownerOf[kind], db, actor, workspace, async (tx, s) => {
    const item = library?.(s, kind).find((row) => row.token === token && matches(row, selection))
    if (!item) throw new Fault('conflict')
    return persist(tx, s, item)
  })
}

async function persist(tx: Tx, s: Scope, { id, body, token }: Entry) {
  const kind = body.kind
  const draft = SaveDocument.parse({
    id,
    body,
    version: null,
    maximumCents: 0,
    title: [body.source, body.date].join(' · '),
  })
  const result = await documents.save(tx, s, draft, token)
  if (result !== 'saved' && result !== 'same') throw new Fault('conflict')
  return MarketReceipt.parse({ workspaceId: s.site, kind, documentId: id, reused: result === 'same' })
}

export async function fetchMarket(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  raw: TakeMarket,
  library?: MarketLibrary,
) {
  const { selection, token } = TakeMarket.parse(raw)
  const { kind } = selection
  function source(s: Scope) {
    if (!s.writable) throw new Fault('forbidden')
    const selected = library?.gateway(s, selection)
    if (!selected || selected.offer.token !== token) throw new Fault('conflict')
    return selected
  }
  // No transaction spans DNS, TLS or the external read. Check the same grant
  // again at dispatch and under the module lock before persisting a result.
  let selected: ReturnType<typeof source> | undefined
  const authorize = () =>
    moduleQuery(ownerOf[kind], db, actor, workspace, z.literal(true), (_tx, s) => {
      selected = source(s)
      return Promise.resolve(true as const)
    })
  await authorize()
  if (!selected) throw new Fault('conflict')
  const { body } = await selected.read(authorize)
  if (body === null) throw new Fault('not_found')
  let item: Entry
  try {
    item = marketEntry(selected.grant, body).item
  } catch {
    throw new Fault('unavailable')
  }
  return moduleCommand(ownerOf[kind], db, actor, workspace, async (tx, s) => {
    source(s)
    const status = await documents.libraryState(tx, s, kind, [item])
    if (status.get(item.id) === 'removed') throw new Fault('conflict')
    return persist(tx, s, item)
  })
}
