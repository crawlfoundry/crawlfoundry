import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { MeasuredSource, type MeasuredSpan } from '@crawlfoundry/contracts/agent/measurement'
import type { GoogleProvider } from '@crawlfoundry/contracts/google'
import type { DailyState, SourceFailure, SourceFeature } from '@crawlfoundry/contracts/sources'
import { measuredReports, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { GoogleFinder } from './google-finder.ts'
import type { IndexMonitors } from './index-monitor.ts'
import { moduleQuery } from './modules.ts'
import type { WebsiteSources } from './sources.ts'

// Connecting, reading and pausing measurement sources for programs. The services of the
// app do the work. The server offers its own once per database (apps/server/src/app.ts).
export type Measurement = { finder: GoogleFinder; sources: WebsiteSources; watch: IndexMonitors }
const offered = new WeakMap<Database, Measurement>()
export function offerMeasurement(db: Database, services: Measurement) {
  offered.set(db, services)
}
export function measurementOf(db: Database) {
  const services = offered.get(db)
  if (!services) throw new Error('Measurement sources are not set up for this database')
  return services
}

const reportOf = (db: Database, actor: Principal, site: WorkspaceId, feature: SourceFeature) =>
  moduleQuery(
    feature,
    db,
    actor,
    site,
    z.strictObject({ source: MeasuredSource.nullable(), key: z.string().nullable() }),
    async (tx, s) => ({
      source: (await measuredReports.report(tx, s, feature))?.source ?? null,
      key: await measuredReports.periodKey(tx, s, feature),
    }),
  )

// null: nothing is connected. The plan of the daily read is for whoever manages the source.
export async function currentSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  feature: SourceFeature,
) {
  const { source, providers } = await measurementOf(db).sources.status(actor, site, feature)
  const found = (await reportOf(db, actor, site, feature)).source
  return { source: source && found?.id === source.id ? { ...source, found } : null, providers }
}
export async function connectedSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  feature: SourceFeature,
) {
  const { source, providers } = await currentSource(db, actor, site, feature)
  if (!source) return { source, providers }
  const { id, target, label, restored, failure, fetchedAt, found } = source
  const { sources } = measurementOf(db)
  const daily = restored ? null : await sources.schedule(actor, site, { action: 'status', feature, id })
  return {
    providers,
    source: {
      ...{ id, target, name: label, provider: found.provider, issue: failure, fetchedAt },
      state: stateOf(restored, failure, fetchedAt),
      ...{ through: found.through, spans: found.spans },
      daily: { mode: daily?.mode ?? ('off' as const), nextAt: daily?.nextAt ?? null },
    },
  }
}
type State = 'ready' | 'never_read' | 'failing' | 'reconnect'
function stateOf(restored: boolean, failure: SourceFailure | null, fetchedAt: number | null): State {
  if (restored || failure === 'access' || failure === 'mismatch') return 'reconnect'
  if (failure) return 'failing'
  return fetchedAt ? 'ready' : 'never_read'
}
async function source(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  feature: SourceFeature,
  id?: string,
) {
  const state = await measurementOf(db).sources.status(actor, site, feature)
  if (!state.source || (id && state.source.id !== id)) throw new Fault('not_found')
  return { ...state, source: state.source }
}
export type SourceChoice = { feature: SourceFeature; id?: string | undefined }

// Reads the newest days and, with a length, that period as a whole.
export async function syncSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { feature, id, span }: SourceChoice & { span?: MeasuredSpan | undefined },
) {
  const { sources } = measurementOf(db)
  const before = await source(db, actor, site, feature, id)
  const { source: known } = before
  const answer = async (issue: SourceFailure | null, read = false) => {
    const now = (await reportOf(db, actor, site, feature)).source
    const { fetchedAt = null, through = null } = now ?? {}
    return { updated: read || fetchedAt !== known.fetchedAt, issue, fetchedAt, through }
  }
  // The provider is not set up here, or its account no longer grants the property.
  if (!before.canRefresh) return answer(before.providers.includes(known.provider) ? 'access' : 'setup')
  const now = await sources.refresh(actor, site, { feature, id: known.id, automatic: false })
  if (now.source?.failure || !span) return answer(now.source?.failure ?? null)
  // Every report carries a new key.
  const { key } = await reportOf(db, actor, site, feature)
  if (!key) return answer(null)
  const started = Date.now()
  const period = await sources.period(actor, site, { feature, key, span, refresh: true })
  return answer(period.issue, (period.fetchedAt ?? 0) >= started)
}

export type SourceEdit = {
  provider: GoogleProvider
  account?: string | undefined
  target?: string | undefined
  dailyFetch?: boolean | undefined
}
// Connects a property a person already granted, or switches the daily read. An issue says
// why the provider refused the property, then nothing changed.
export async function editSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { feature, id }: SourceChoice,
  { provider, account, target, dailyFetch }: SourceEdit,
): Promise<SourceFailure | null> {
  const { sources } = measurementOf(db)
  if (account && target) {
    const current = (await sources.status(actor, site, feature)).source
    if (id && current?.id !== id) throw new Fault('not_found')
    const connected = await sources.connect(actor, site, {
      request: randomUUID(),
      input: { login: { provider, account }, target, ...(current && { replace: current.id }) },
    })
    if (!connected.ok) return connected.issue
  }
  if (dailyFetch !== undefined) {
    const { source: current } = await source(db, actor, site, feature, account ? undefined : id)
    const of = { feature, id: current.id }
    const { mode, version }: DailyState = await sources.schedule(actor, site, {
      ...of,
      action: 'status',
    })
    if (dailyFetch !== (mode === 'on'))
      await sources.schedule(actor, site, {
        ...of,
        action: dailyFetch ? 'enable' : 'pause',
        version,
      })
  }
  return null
}
// The stored reports of the source go with it.
export async function dropSource(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { feature, id }: SourceChoice,
) {
  const { source: current } = await source(db, actor, site, feature, id)
  await measurementOf(db).sources.disconnect(actor, site, { feature, id: current.id })
}
