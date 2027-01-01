import { z } from 'zod'
import { isQuestion } from '@crawlfoundry/contracts/question-text'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { SaveCandidates, SavedCandidates } from '@crawlfoundry/contracts/keyword-discovery'
import { trackingDevices, TrackingDefaults } from '@crawlfoundry/contracts/settings'
import { ImportKeywords, importLimit, type ImportResult } from '@crawlfoundry/contracts/keywords'
import {
  keywordDiscovery as store,
  settings,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { candidateFilter, purchasedReading } from './keyword-discovery-enrich.ts'
import { currentRun } from './keyword-discovery-runs.ts'
import { importKeywords } from './keywords.ts'
import { moduleCommand } from './modules.ts'

type Row = store.CandidateRow
const Selected = z.object({
  defaults: TrackingDefaults,
  run: z.custom<store.RunRow>(),
  rows: z.array(z.custom<Row>()),
})

function originOf(sources: string[]) {
  if (sources.includes('ai_answers')) return 'ai_answers'
  if (sources.includes('search_console')) return 'search_console'
  if (sources.includes('audit')) return 'audit'
  if (sources.includes('competitor')) return 'domains'
  return sources.includes('autocomplete') || sources.includes('questions') ? 'autocomplete' : 'manual'
}
// Batches of one origin each, no larger than one import.
function batches(rows: Row[]) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const origin = originOf(row.sources)
    groups.set(origin, [...(groups.get(origin) ?? []), row])
  }
  return [...groups].flatMap(([origin, members]) =>
    Array.from({ length: Math.ceil(members.length / importLimit) }, (_, i) => ({
      origin,
      members: members.slice(i * importLimit, (i + 1) * importLimit),
    })),
  )
}

// Saves candidates through the ordinary keyword import. It only adds the list, the
// tracking and missing readings to a keyword that is already saved.
export async function saveCandidates(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  number: number,
  raw: unknown,
) {
  const { keys, filter, list, tracked } = SaveCandidates.parse(raw)
  const wanted = keys && [...new Set(keys)]
  const { run, rows, defaults } = await currentRun(
    db,
    actor,
    site,
    number,
    Selected,
    async (tx, s, run) => ({
      run,
      defaults: await settings.trackingDefaults(tx, s.site),
      rows: wanted
        ? await store.candidatesByKey(tx, s.site, run, wanted)
        : await store.candidateList(tx, s.site, run, candidateFilter(filter)),
    }),
  )
  if (wanted && rows.length !== wanted.length) throw new Fault('not_found')
  const result: SavedCandidates = { added: 0, existing: 0, skipped: 0, reason: null, measured: 0 }
  if (run.language !== 'de' && run.language !== 'en')
    return SavedCandidates.parse({
      ...result,
      skipped: rows.length,
      reason: rows.length ? 'language_unsupported' : null,
    })
  const targets = trackingDevices(defaults.device)
  const send = (
    device: ImportKeywords['device'],
    origin: string,
    members: Row[],
    withMetrics: boolean,
  ): Promise<ImportResult> =>
    importKeywords(
      db,
      actor,
      site,
      ImportKeywords.parse({
        market: run.market,
        language: run.language,
        device,
        location: defaults.place,
        engine: 'google',
        source: origin,
        list,
        tracked,
        maximumCents: 0,
        skipRefused: true,
        entries: members.map((row) => {
          const metrics = withMetrics ? purchasedReading(row) : null
          const short = row.phrase.replace(/[?\u00bf\uff1f ]+$/gu, '')
          const phrase = origin === 'ai_answers' && isQuestion(short, run.language) ? short : row.phrase
          return { phrase, topic: null, ...(metrics && { metrics }) }
        }),
      }),
    )
  for (const device of targets)
    for (const { origin, members } of batches(rows)) {
      const first = await send(device, origin, members, true).catch((error: unknown) => {
        // What earlier batches saved stays saved, so the rest is counted instead of refused.
        const partial = result.added + result.existing > 0
        if (partial && error instanceof Fault && error.code === 'limit_reached') return undefined
        throw error
      })
      if (!first) {
        result.skipped += members.length
        result.reason = 'limit_reached'
        continue
      }
      const refused = first.refused ?? []
      // A keyword with a newer or conflicting reading keeps its own and is saved without this one.
      const again = refused.flatMap((entry) =>
        entry.reason === 'conflict' ? (members[entry.index] ?? []) : [],
      )
      const second = again.length ? await send(device, origin, again, false) : undefined
      const saved = first.ids.length + (second?.ids.length ?? 0)
      const changed = first.changed + (second?.changed ?? 0)
      const skipped = members.length - saved
      result.added += changed
      result.existing += saved - changed
      result.skipped += skipped
      if (skipped) result.reason = 'limit_reached'
      const left = new Set(refused.map((entry) => entry.index))
      result.measured += members.filter((row, i) => !left.has(i) && purchasedReading(row)).length
    }
  // The saved state of the run changed. Its enrichment refreshes on the next read.
  if (result.added)
    await moduleCommand('keywords', db, actor, site, (tx, s) =>
      store.updateRun(tx, s.site, run.id, { resultsChanged: true }, Date.now()),
    )
  return SavedCandidates.parse(result)
}
