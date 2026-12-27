import {
  areaCsvFileName,
  areaCsvRows,
  areaInfo,
  areaStats,
  mapsCsvFileName,
  mapsCsvRows,
  mapsInfo,
  mapsStats,
  type DocumentId,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { RequestError, type workspaceApi } from './api.ts'
import { exportRows } from './delimited.ts'
import type { ExportPlan } from './market-export-data.ts'
import type { Translate } from './messages.ts'

type Client = ReturnType<typeof workspaceApi>
type Rows = ReturnType<typeof areaCsvRows>
const atOnce = 5

// Every point of the measurements on screen in one table.
export async function exportPlan(
  client: Pick<Client, 'document'>,
  surface: LocalSurface,
  ids: readonly string[],
  t: Translate,
  signal: AbortSignal,
): Promise<ExportPlan> {
  const kind = surface === 'maps' ? 'mapsMeasurement' : 'areaMeasurement'
  const checks: MarketExport[] = []
  const rows: Rows = []
  let name = ''
  for (let at = 0; at < ids.length; at += atOnce) {
    const docs = await Promise.all(
      ids.slice(at, at + atOnce).map((id) => client.document(kind, id as DocumentId, signal)),
    )
    for (const { id, version, body } of docs) {
      checks.push({ kind: 'area', id, revision: version })
      const part = partOf(body, t)
      if (!part) throw new RequestError('proxy')
      name ||= part.name(ids.length > 1)
      rows.push(...(rows.length ? part.rows.slice(1) : part.rows))
    }
  }
  return { checks, write: () => exportRows(name, rows) }
}

type Body = Awaited<ReturnType<Client['document']>>['body']
function partOf(body: Body, t: Translate) {
  if (body.kind === 'areaMeasurement') {
    const stats = areaStats(areaInfo(body), body.domain, 'all', body)
    return (
      stats && {
        rows: areaCsvRows(body, stats, body.domain, (depth) => t('arNotFoundDepth', { n: depth })),
        // Several keywords share the name of their place.
        name: (all: boolean) =>
          areaCsvFileName(all ? { ...body, phrase: t('lrKeywords') } : body, body.domain),
      }
    )
  }
  if (body.kind !== 'mapsMeasurement') return undefined
  const { name } = body.business
  const stats = mapsStats(mapsInfo(body), 'all')
  return (
    stats && {
      rows: mapsCsvRows(body, stats, name),
      name: (all: boolean) => mapsCsvFileName(all ? { ...body, phrase: t('lrKeywords') } : body, name),
    }
  )
}
