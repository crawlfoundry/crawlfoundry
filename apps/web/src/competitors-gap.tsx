import { useState, type ReactNode } from 'react'
import {
  Button,
  CardEmpty,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Loading,
  Notice,
  Table,
} from '@crawlfoundry/ui'
import { platformHosts, poolHost, poolLimit } from '@crawlfoundry/contracts/competitors'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { errorLabel } from './api.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { useHiddenHosts, usePoolMembers } from './competitor-pool.tsx'
import { CompetitorPool } from './competitor-pool.tsx'
import { rivalRows, type KeywordGap, type Line, type Side } from './competitors-data.ts'
import { Meter } from './competitors-chart.tsx'
import { useGapSummary, Card, DomainName, FetchButton, type Shared } from './competitors-parts.tsx'
import { boughtOn } from './supplier-reading.ts'
import { OriginFigure } from './supplier-value.tsx'

// Market views of the analysis: keyword gaps, organic competitors as pool
// suggestions and the compact hint where only the own measurement could answer.

export function gapLines(shared: Shared, domain: string | undefined, rivals: Side[]): Line[] {
  return domain
    ? rivals
        .filter((s) => shared.due({ domain, module: 'gap', rival: s.host }))
        .map((s) => ({ domain, module: 'gap', rival: s.host }))
    : []
}
export function newestGap(gaps: Map<string, { date: string; report: KeywordGap }>) {
  return [...gaps.values()]
    .map((g) => g.date)
    .sort()
    .at(-1)
}

// Overview card without the own measurement: how many keywords each rival has that you lack.
export function KeywordGapCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const summary = useGapSummary(shared)
  const rivals = shared.sides.slice(1)
  const lines = gapLines(shared, shared.gapDomain, rivals)
  const counts = rivals.map((side) => {
    const gap = shared.keywordGaps.get(side.host)
    return {
      side,
      gap,
      count: gap?.total ?? gap?.report.rows.length,
    }
  })
  const max = Math.max(1, ...counts.flatMap((c) => c.count ?? []))
  const date = newestGap(shared.keywordGaps)
  return (
    <Card
      title={t('caKeywordGap')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : t('caKeywordGapIntro')}
      foot={
        <span className="ca-legend">
          <span>{t('caKeywordGapFoot')}</span>
          <span className="ca-grow" />
          {lines.length > 0 && <FetchButton shared={shared} lines={lines} domain={t('caKeywordGap')} />}
        </span>
      }
    >
      <div className="ca-mini">
        <Table caption={t('caKeywordGap')}>
          <thead>
            <tr>
              <th scope="col">
                <span className="ca-hidden">{t('caDomain')}</span>
              </th>
              <th scope="col">{t('caKeywordGapShare')}</th>
              <th scope="col" className="number">
                {t('caKeywordsCol')}
              </th>
            </tr>
          </thead>
          <tbody>
            {counts.map(({ side, gap, count }) => (
              <tr key={side.host}>
                <th scope="row">
                  <DomainName side={side} short />
                </th>
                {gap ? (
                  <>
                    <td className="ca-bar-cell">
                      <Meter
                        parts={[{ share: (count ?? gap.report.rows.length) / max, color: side.color }]}
                      />
                    </td>
                    <td className="number">
                      <b className="ca-num">{summary(gap)}</b>
                    </td>
                  </>
                ) : (
                  <td colSpan={2} className="ca-row-fetch">
                    <FetchButton
                      shared={shared}
                      lines={[{ domain: shared.gapDomain ?? '', module: 'gap', rival: side.host }]}
                      domain={side.host}
                      small
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

// Duel without own measurement: keywords of B the left side lacks.
export function DuelKeywordGap({
  shared,
  A,
  B,
  nameA,
  nameB,
}: {
  shared: Shared
  A: Side
  B: Side
  nameA: string
  nameB: string
}) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const summary = useGapSummary(shared)
  if (shared.gapProblem) return <Card title={t('caKeywordGap')}>{shared.gapProblem}</Card>
  const gap = shared.keywordGaps.get(B.host)
  const rows = (gap?.report.rows ?? [])
    .toSorted((x, y) => (y.stats?.volume ?? 0) - (x.stats?.volume ?? 0) || x.position - y.position)
    .slice(0, 8)
  const lines: Line[] = [{ domain: A.host, module: 'gap', rival: B.host }]
  return (
    <Card
      title={t('caKeywordGap')}
      note={
        gap
          ? t('caAsOf', { date: formatDay(gap.date, locale, false) })
          : t('caKeywordGapDuel', { a: nameA, b: nameB })
      }
      foot={
        <span className="ca-legend">
          {gap && (
            <span>
              {gap.partial
                ? summary(gap)
                : t('caKeywordGapDuelFoot', { count: summary(gap), name: nameA })}
            </span>
          )}
          <span className="ca-grow" />
          <FetchButton
            shared={shared}
            lines={lines}
            domain={B.host}
            label={gap ? t('caRefresh') : t('caFetch')}
          />
        </span>
      }
    >
      {rows.length ? (
        <div className="ca-mini ca-list-table">
          <Table caption={t('caKeywordGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caKeyword')}</th>
                <th scope="col" className="number">
                  {t('caVolume')}
                </th>
                <th scope="col" className="number">
                  {t('caPositionShort', { name: nameB })}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.phrase}>
                  <th scope="row">
                    <bdi className="ca-truncate">{row.phrase}</bdi>
                  </th>
                  <td className="number">
                    <OriginFigure
                      field="volume"
                      source={row.stats?.volume == null ? undefined : boughtOn(gap?.date)}
                    >
                      {fmt.int(row.stats?.volume)}
                    </OriginFigure>
                  </td>
                  <td className="number">{row.position}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice
          icon="search"
          title={t(gap ? 'caKeywordGapEmpty' : 'caKeywordGapNone')}
          description={t('caKeywordGapDuel', { a: nameA, b: nameB })}
        />
      )}
    </Card>
  )
}

// Where only the own measurement can answer: one compact line with the way to rankings.
export function RankingsHint({ compact = false }: { compact?: boolean }) {
  const { t, site, openSite } = usePage()
  const open = (
    <Button variant={compact ? 'link' : 'plain'} onClick={() => openSite(site, '/rankings')}>
      {t('caOpenRankings')}
    </Button>
  )
  if (compact)
    return (
      <span className="ca-own-none">
        <span>{t('caOwnNone')}</span>
        {open}
      </span>
    )
  return (
    <section className="panel ca-hint">
      <Notice icon="chart" title={t('caOwnNoneTitle')} description={t('caOwnNoneText')} action={open} />
    </section>
  )
}

// The pool is empty and nothing is suggested yet: the same start as on every other page.
function FirstRival({ add, suggest }: { add: (() => void) | undefined; suggest: ReactNode }) {
  const { t } = usePage()
  const lock = useLocked(!add)
  const domains = [t('caDomain'), t('caCommon'), t('caKeywordsCol')]
  return (
    <EmptyState
      state={add ? 'start' : 'locked'}
      backdrop={
        <>
          <GhostKpis labels={domains} />
          <GhostGrid columns="1fr 1fr">
            <GhostChart label={t('caKeywordsCol')} />
            <GhostTable label={t('caSuggestTitle')} columns={domains} rows={4} />
          </GhostGrid>
        </>
      }
      title={t('caStartTitle')}
      note={add && t('caStartText')}
      action={
        add && (
          <>
            <Button variant="primary" icon="plus" onClick={add}>
              {t('caStartAdd')}
            </Button>
            {suggest}
          </>
        )
      }
      ask={lock.ask}
    />
  )
}

// The pool is empty: organic competitors from the market data of the own
// website as suggestions, beside the pool itself. Nothing needs rankings.
export function EmptyPool({
  shared,
  changed,
  open,
}: {
  shared: Shared
  changed: () => void
  open: () => void
}) {
  const { t } = usePage()
  const own = shared.sides[0]!
  const members = usePoolMembers()
  const hidden = useHiddenHosts()
  const [problem, setProblem] = useState<{ domain: string; error: unknown }>()
  const [busy, setBusy] = useState<string>()
  const rivals = rivalRows(shared.figures.get(own.host))
    .filter((row) => {
      const host = poolHost(row.domain)
      return (
        host !== own.host &&
        !host.endsWith('.' + own.host) &&
        !members.hosts.has(host) &&
        !hidden.data?.has(host) &&
        !platformHosts.some((p) => host === p || host.endsWith('.' + p))
      )
    })
    .slice(0, 8)
  const rivalsDoc = shared.figures.get(own.host)?.rivals
  const lines: Line[] = rivalsDoc ? [] : [{ domain: own.host, module: 'rivals' }]
  const max = Math.max(1, ...rivals.map((r) => r.intersections ?? 0))
  if (members.pending) return <Loading label={t('loading')} />
  // A failed read keeps the cards below, which say so and offer another try.
  if (hidden.data && !members.failed && members.suggested === 0 && !rivals.length)
    return (
      <FirstRival
        add={members.canManage ? open : undefined}
        suggest={
          lines.length > 0 && (
            <FetchButton shared={shared} lines={lines} domain={own.host} label={t('caSuggestFetch')} />
          )
        }
      />
    )
  return (
    <div className="stack ca-empty">
      <div className="ca-empty-grid">
        <Card
          title={t('caSuggestTitle')}
          note={t('caSuggestNote')}
          className="ca-suggest"
          foot={
            <span className="ca-legend">
              <span>{t('caSuggestFoot', { limit: poolLimit })}</span>
              <span className="ca-grow" />
              {lines.length > 0 && (
                <FetchButton
                  shared={shared}
                  lines={lines}
                  domain={own.host}
                  label={t('caSuggestFetch')}
                />
              )}
            </span>
          }
        >
          {hidden.isError ? (
            <LoadProblem query={hidden} />
          ) : !hidden.data ? (
            <Loading label={t('loading')} />
          ) : rivals.length ? (
            <div className="ca-mini">
              <Table caption={t('caSuggestTitle')}>
                <thead>
                  <tr>
                    <th scope="col">{t('caDomain')}</th>
                    <th scope="col">{t('caCommon')}</th>
                    <th scope="col" className="number">
                      {t('caKeywordsCol')}
                    </th>
                    <th scope="col">
                      <span className="ca-hidden">{t('caAdd')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rivals.map((row) => (
                    <tr key={row.domain}>
                      <th scope="row">
                        <bdi className="ca-truncate">{row.domain}</bdi>
                      </th>
                      <td className="ca-bar-cell">
                        <Meter
                          parts={[
                            { share: (row.intersections ?? 0) / max, color: 'var(--viz-domain-1)' },
                          ]}
                        />
                      </td>
                      <td className="number">
                        <b className="ca-num">{shared.fmt.int(row.intersections)}</b>
                      </td>
                      <td className="number">
                        {members.canManage && (
                          <Button
                            variant="ghost"
                            icon={busy === row.domain ? 'loading' : 'plus'}
                            disabled={!!busy || members.full}
                            aria-label={t('caAddDomain', { domain: row.domain })}
                            onClick={() => {
                              setProblem(undefined)
                              setBusy(row.domain)
                              members
                                .confirm(row.domain, 'analysis')
                                .then(changed)
                                .catch((error: unknown) => setProblem({ domain: row.domain, error }))
                                .finally(() => setBusy(undefined))
                            }}
                          >
                            {t('caAdd')}
                          </Button>
                        )}
                        {problem?.domain === row.domain && (
                          <Notice
                            alert
                            tone="red"
                            title={t(errorLabel(problem.error))}
                            action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          ) : (
            // The pool beside it adds a competitor by hand, so nothing leads elsewhere.
            <CardEmpty
              text={rivalsDoc ? t('caSuggestNone') : t('caEmptyTitle')}
              note={t('caSuggestText')}
            />
          )}
        </Card>
        <CompetitorPool source="analysis" changed={changed} className="ca-empty-pool" />
      </div>
    </div>
  )
}
