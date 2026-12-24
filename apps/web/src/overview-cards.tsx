import { CardEmpty } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import { usePage } from './context.ts'
import { ruleRows, useAuditStats } from './audit-statistics-data.tsx'
import { LoadProblem } from './evidence.tsx'
import { overviewTiles, reports, type Area, type OverviewData, type Tile } from './overview-data.ts'
import { AreaCard, areas, BarList, count, Delta, Rows } from './overview-parts.tsx'
import { ProfileTile, type OwnProfile } from './overview-profile.tsx'
import { OverviewSetup } from './overview-setup.tsx'
import type { useOverviewData } from './overview-sources.ts'
import { OverviewTrends } from './overview-trend.tsx'

function CommonFindings({ audit }: { audit: AuditId }) {
  const { t } = usePage()
  const { data } = useAuditStats({ part: 'run', auditId: audit })
  const stats = data?.run.stats
  const rows = stats
    ? ruleRows(stats)
        .sort((a, b) => b.count - a.count)
        .slice(0, 5)
        .map((row): [string, number] => [t(row.title), row.count])
    : []
  return rows.length ? <BarList title={t('ovRules')} rows={rows} /> : null
}

function Figure({ tile }: { tile: Tile }) {
  const { locale } = usePage()
  return (
    <div className="ov-stat">
      <strong>{count(tile.value, locale)}</strong>
      <span>{tile.unit}</span>
      <Delta value={tile.change} />
    </div>
  )
}

function AreaTile({ area, tile, wide }: { area: Area; tile: Tile; wide: boolean }) {
  const { site } = usePage()
  const audit = area === 'audit' ? site.latest?.auditId : undefined
  const list = !!tile.list?.rows.length || !!audit
  return (
    <AreaCard area={area} note={tile.note} wide={wide}>
      {!wide ? (
        <>
          <Figure tile={tile} />
          <Rows rows={tile.rows.slice(0, 3)} />
        </>
      ) : (
        <div className="ov-split">
          <div className="ov-lead">
            <Figure tile={tile} />
            <Rows rows={list ? tile.rows.slice(0, 3) : tile.rows} />
          </div>
          {audit ? (
            <CommonFindings audit={audit} />
          ) : (
            list && tile.list && <BarList title={tile.list.title} rows={tile.list.rows} />
          )}
        </div>
      )}
    </AreaCard>
  )
}

export function OverviewCards({
  data,
  profile,
}: {
  data: OverviewData & Pick<ReturnType<typeof useOverviewData>, 'problems' | 'sources'>
  profile: OwnProfile | null
}) {
  const { site, t, locale } = usePage()
  const tiles = overviewTiles(t, locale, site, data)
  const { traffic, search } = reports(data)
  const failed = (area: Area) => data.problems.get(area)
  const charts = (['monitoring', 'googleSearch'] as const).filter(
    (area) => !failed(area) && (area === 'monitoring' ? traffic : search),
  )
  const rest = (Object.keys(areas) as Area[]).filter(
    (area) => tiles[area] != null && !charts.some((chart) => chart === area),
  )
  const cards = rest.length + (profile ? 1 : 0)
  return (
    <div className="stack ov-board">
      <OverviewTrends data={data} tiles={tiles} areas={charts} />
      {cards > 0 && (
        <div className="ov-tiles" data-count={cards}>
          {rest.map((area) => {
            const tile = tiles[area]
            const problem = failed(area)
            if (problem)
              return (
                <AreaCard key={area} area={area}>
                  {problem.isFetching ? (
                    <CardEmpty text={t('loading')} />
                  ) : (
                    <div className="ov-problem">
                      <LoadProblem query={problem} />
                    </div>
                  )}
                </AreaCard>
              )
            if (tile == null) return null
            if (typeof tile === 'string')
              return (
                <AreaCard key={area} area={area}>
                  <CardEmpty text={tile} />
                </AreaCard>
              )
            return <AreaTile key={area} area={area} tile={tile} wide={cards < 3} />
          })}
          {profile && <ProfileTile profile={profile} />}
        </div>
      )}
      <OverviewSetup tiles={tiles} data={data} used={charts.length + cards} />
    </div>
  )
}
