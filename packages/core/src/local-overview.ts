import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  gridPointCount,
  LocalOverview,
  localOverviewPlaces,
  LocalOverviewQuery,
  localOverviewRows,
  type AreaSchedule,
  type LocalOverviewPlace,
  type LocalOverviewRow,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { normalize, type Market } from '@crawlfoundry/contracts/keywords'
import {
  areaSchedules,
  localOverview,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest } from './access.ts'
import { moduleQuery } from './modules.ts'

type Spot = { market: string; location: string; business: string | null }
const spotKey = ({ market, location, business }: Spot) => JSON.stringify([market, location, business])
const spotOf = ({ config }: AreaSchedule): Spot => ({
  market: config.market,
  location: config.location,
  business: config.business?.id ?? null,
})
const live = ({ state }: AreaSchedule) => state !== 'complete' && state !== 'ended'

// Every stored grid of the website. Someone who does not manage it gets none.
async function grids(tx: Tx, s: Scope, surface: LocalSurface) {
  if (!(await areaSchedules.manages(tx, s))) return []
  const found: AreaSchedule[] = []
  for (let page = 1; page < 100; page++) {
    const { items, total } = await areaSchedules.list(tx, s, page)
    found.push(...items)
    if (!items.length || page * 30 >= total) break
  }
  return found.filter(({ config }) => (config.surface ?? 'organic') === surface)
}

type Place = {
  key: string
  spot: Spot
  schedule: AreaSchedule | null
  // Null: whatever was measured there.
  keywords: string[] | null
  // The normalized ones of finished grids at the same place.
  former: string[]
  grids: Grid[]
  excluded: string[]
}
type Grid = Awaited<ReturnType<typeof localOverview.fingerprints>>[number]
// Active grids stand alone. Finished grids without an active plan keep their joint card.
function placesOf(schedules: readonly AreaSchedule[], spots: readonly Spot[], active: Grid[]) {
  const groups = Map.groupBy(schedules, (item) => spotKey(spotOf(item)))
  const places: Place[] = []
  const bySchedule = Map.groupBy(active, (grid) => grid.id)
  const oldest = [...groups.values()].sort(
    (a, b) => Math.min(...a.map((x) => x.createdAt)) - Math.min(...b.map((x) => x.createdAt)),
  )
  for (const group of oldest) {
    const running = group.filter(live).sort((a, b) => a.createdAt - b.createdAt)
    const finished = group.filter((item) => !live(item)).sort((a, b) => b.createdAt - a.createdAt)
    const shown = running.length ? running : finished.slice(0, 1)
    shown.forEach((schedule) =>
      places.push({
        key: schedule.id,
        spot: spotOf(schedule),
        schedule,
        keywords: schedule.config.keywords,
        former: finished.flatMap(({ config }) => config.keywords.map(normalize)),
        grids: bySchedule.get(schedule.id) ?? [],
        excluded: [],
      }),
    )
  }
  for (const spot of spots) {
    const group = groups.get(spotKey(spot))
    if (!group || group.some(live))
      places.push({
        key: digest(spotKey(spot)).slice(0, 32),
        spot,
        schedule: null,
        keywords: null,
        former: [],
        grids: [],
        excluded: (group ?? []).flatMap(({ id }) =>
          (bySchedule.get(id) ?? []).map((grid) => grid.fingerprint),
        ),
      })
  }
  return places
}
const one = (devices: readonly Market['device'][], wanted: Market['device'] | undefined) =>
  devices.find((device) => device === wanted) ?? devices.find((d) => d === 'mobile') ?? devices[0]

// All places of one surface with the newest figures, and the keywords of the chosen one.
export function readLocalOverview(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  raw: LocalOverviewQuery,
) {
  const query = LocalOverviewQuery.parse(raw)
  const { surface, place: code } = query
  return moduleQuery('keywords', db, actor, site, LocalOverview, async (tx, s) => {
    const schedules = await grids(tx, s, surface)
    const active = await localOverview.fingerprints(tx, schedules.filter(live))
    const spots = await localOverview.spots(
      tx,
      s,
      surface,
      active.map((g) => g.fingerprint),
    )
    const asked = query.document && (await localOverview.spotOf(tx, s, surface, query.document))
    const all = placesOf(schedules, spots, active)
    const matching =
      asked &&
      all.filter(({ spot, grids, excluded }) =>
        grids.length
          ? grids.some((grid) => grid.fingerprint === asked.fingerprint)
          : spotKey(spot) === spotKey(asked) && !excluded.includes(asked.fingerprint),
      )
    const wanted =
      all.find(({ key }) => code !== undefined && key.startsWith(code)) ??
      (asked && matching?.find(({ keywords }) => keywords?.map(normalize).includes(asked.term))) ??
      matching?.[0] ??
      all[0]
    const at = wanted ? all.indexOf(wanted) : 0
    const from = Math.max(0, Math.min(at, all.length - localOverviewPlaces))
    const places = all.slice(from, from + localOverviewPlaces)
    const measured = new Map(spots.map((spot) => [spotKey(spot), spot]))
    const bare = places.flatMap(({ schedule, spot }) =>
      schedule ? [] : (measured.get(spotKey(spot))?.document ?? []),
    )
    const heads = new Map((await localOverview.heads(tx, s, bare)).map((head) => [head.id, head]))
    const known = places.flatMap((place) => {
      const { schedule, spot } = place
      const stored = measured.get(spotKey(spot))
      const devices =
        schedule && live(schedule)
          ? schedule.config.devices
          : (stored?.devices ?? schedule?.config.devices ?? [])
      const device = one(devices, query.device ?? asked?.device)
      if (!device) return []
      const grid = place.grids.find((g) => g.device === device)
      const first =
        !grid || all.find((p) => p.grids.some((g) => g.fingerprint === grid.fingerprint)) === place
      const former = first ? place.former : []
      const terms = place.keywords && [...new Set([...place.keywords.map(normalize), ...former])]
      return [
        {
          ...place,
          devices: [...devices],
          device,
          stored,
          card: {
            ...{ key: place.key, ...spot, device, terms, imports: first },
            fingerprint: grid?.fingerprint ?? null,
            excluded: place.excluded,
            depth: schedule?.config.depth ?? (stored && heads.get(stored.document)?.depth) ?? 100,
          },
        },
      ]
    })
    const figures = new Map(
      (
        await localOverview.cards(
          tx,
          s,
          surface,
          known.map(({ card }) => card),
        )
      ).map((row) => [row.key, row]),
    )
    const items = known.flatMap(({ key, schedule, keywords, devices, device, stored, card }) => {
      const found = figures.get(key)
      const head = stored && heads.get(stored.document)
      const place = schedule
        ? {
            language: schedule.config.language,
            center: schedule.config.center,
            radiusM: schedule.config.radiusM,
            depth: schedule.config.depth,
            points: gridPointCount(schedule.config.grid),
            business: schedule.config.business ?? null,
          }
        : head && {
            language: head.language,
            center: head.center,
            radiusM: head.radiusM,
            depth: head.depth,
            points: head.points,
            business: head.business,
          }
      if (!place) return []
      const item: LocalOverviewPlace = {
        ...{ key, ...place, market: card.market as Market['market'], location: card.location },
        ...{ devices, device, schedule },
        keywords: new Set([...(keywords ?? []).map(normalize), ...(found?.terms ?? [])]).size,
        measured: found?.measured ?? 0,
        observedAt: found?.observedAt ?? null,
        figures: found?.figures ?? null,
        change: found?.change ?? null,
        course: found?.course ?? [],
      }
      return [item]
    })
    const chosen = known.find(({ key }) => key === wanted?.key)
    const answer = { workspaceId: s.site, surface, total: all.length, places: items }
    if (!chosen || !items.some(({ key }) => key === chosen.key))
      return { ...answer, chosen: null, rows: { total: 0, items: [] } }
    const planned = chosen.keywords ?? []
    const own = new Set(planned.map(normalize))
    const stored = await localOverview.rows(tx, s, surface, chosen.card, {
      limit: localOverviewRows,
      offset: (query.page - 1) * localOverviewRows,
    })
    const rows = new Map(
      stored.map(({ term, ...row }): [string, LocalOverviewRow] => [
        term,
        { ...row, planned: own.has(term) },
      ]),
    )
    const none = { id: null, observedAt: null, figures: null, change: null, leader: null }
    const terms = new Set(figures.get(chosen.key)?.terms)
    const waiting = planned.filter((phrase) => !terms.has(normalize(phrase)))
    return {
      ...answer,
      chosen: chosen.key,
      rows: {
        total: terms.size + waiting.length,
        items: [
          ...(query.page > 1
            ? []
            : planned.map((phrase): LocalOverviewRow => ({
                ...(rows.get(normalize(phrase)) ?? { ...none, planned: true, points: [], course: [] }),
                phrase,
              }))),
          ...[...rows].flatMap(([term, row]) => (own.has(term) ? [] : [row])),
        ],
      },
    }
  })
}
