import { useMemo } from 'react'
import { Button, SiteMark, TargetCloud } from '@crawlfoundry/ui'
import type { CheckedFilter, CheckPoints } from '@crawlfoundry/contracts/evaluations'
import { badSpam, factsOf, strong, worthIt } from './bulk-checks-data.ts'
import { usePage } from './context.ts'
import { useEvaluations } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'

type Point = CheckPoints['points'][number]
const none: Point[] = []
const suggested = 50

// The same targets as in the table between authority and visitors, for link building. Beside
// them stands what is selected, and before that what is worth a look.
export function CheckCloud({
  filter,
  total,
  chosen,
  setChosen,
  mark,
  again,
}: {
  filter: CheckedFilter
  // Targets of the filter, with and without a place in the plot.
  total: number
  chosen: string[]
  setChosen: (targets: string[]) => void
  // Undefined: this person or this plan has no marks.
  mark: { run: (targets: string[], marked: boolean) => void; pending: boolean } | undefined
  again: ((targets: string[]) => void) | undefined
}) {
  const { t, locale, site, href, openSite } = usePage()
  const api = useEvaluations()
  const query = useSiteQuery(['bulk-checks', { part: 'points', filter }], (signal) =>
    api.checkPoints(filter, signal),
  )
  const points = query.data?.points ?? none
  const known = useMemo(() => new Map(points.map((point) => [point.target, point])), [points])
  const worth = useMemo(() => points.filter(worthIt).slice(0, suggested), [points])
  const n = (value: number) => value.toLocaleString(locale)
  const cloud = useMemo(
    () =>
      points.map((point) => ({
        ...{ id: point.target, x: point.authority, y: point.traffic },
        tone:
          point.spamScore !== null && point.spamScore >= badSpam ? ('bad' as const) : ('plain' as const),
        title: factsOf(point, t, locale, point.target),
      })),
    [points, t, locale],
  )
  if (query.isError) return <LoadProblem query={query} />
  const picked = new Set(chosen)
  const toggle = (target: string) =>
    setChosen(picked.has(target) ? chosen.filter((other) => other !== target) : [...chosen, target])
  const some = chosen.length > 0
  const listed = some ? chosen : worth.map(({ target }) => target)
  const marked = some && chosen.every((target) => known.get(target)?.marked)
  const without = total - (query.data?.total ?? total)
  const notes = [
    without > 0 && t('dcCloudWithout', { count: without }),
    (query.data?.total ?? 0) > points.length && t('dcCloudMost', { count: n(points.length) }),
  ].filter(Boolean)
  return (
    <div className="dc-cloud" aria-busy={query.isPending}>
      <div className="dc-plot">
        <div className="dc-legend">
          <strong>{t('dcCloudCount', { count: query.data?.total ?? 0 })}</strong>
          <span className="zone">{t('dcZone')}</span>
          <span className="plain">{t('dcPlain')}</span>
          <span className="bad">{t('dcBad')}</span>
        </div>
        {!query.isPending && points.length === 0 ? (
          <p className="sub dc-plot-empty">{t('dcCloudEmpty')}</p>
        ) : (
          <TargetCloud
            label={t('dcCloudLabel')}
            points={cloud}
            chosen={picked}
            toggle={toggle}
            zone={{ x: strong.authority, y: strong.traffic }}
            axis={{ left: t('dcAxisVisitors'), bottom: t('dcAuthority'), format: n }}
            height={520}
          />
        )}
        <p className="sub dc-plot-note">{notes.join(' ')}</p>
      </div>
      <section className="dc-side" aria-label={t(some ? 'dcChosen' : 'dcSuggested')}>
        <div className="dc-side-head">
          <h2>{t(some ? 'dcChosen' : 'dcSuggested')}</h2>
          <span className="sub">{n(listed.length)}</span>
        </div>
        {listed.length ? (
          <ul>
            {listed.map((target) => {
              const point = known.get(target)
              const goal = { term: target }
              return (
                <li key={target}>
                  <SiteMark domain={target.replace(/^https?:\/\/(www\.)?/, '')} />
                  <div>
                    <Button
                      variant="link"
                      href={href('/domain', { site: site.workspaceId, ...goal })}
                      onClick={() => openSite(site, '/domain', goal)}
                    >
                      <bdi>{target}</bdi>
                    </Button>
                    <span className="sub">{point ? factsOf(point, t, locale) : t('dcNoValue')}</span>
                  </div>
                  {some ? (
                    <Button
                      variant="ghost"
                      icon="close"
                      className="icon-only"
                      aria-label={t('dcRemove', { target })}
                      title={t('dcRemove', { target })}
                      onClick={() => toggle(target)}
                    />
                  ) : (
                    <Button
                      variant="ghost"
                      icon="plus"
                      className="icon-only"
                      aria-label={t('dcSelect', { target })}
                      title={t('dcSelect', { target })}
                      onClick={() => toggle(target)}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="sub dc-side-empty">
            {query.isPending ? '' : t(points.length ? 'dcSuggestedNone' : 'dcCloudEmpty')}
          </p>
        )}
        <div className="dc-side-actions">
          {some ? (
            <>
              {mark && (
                <Button icon="link" disabled={mark.pending} onClick={() => mark.run(chosen, !marked)}>
                  {t(marked ? 'dcUnmark' : 'dcMark')}
                </Button>
              )}
              {again && (
                <Button
                  icon="refresh"
                  className="icon-only"
                  aria-label={t('dcAgainPicked')}
                  title={t('dcAgainPicked')}
                  onClick={() => again(chosen)}
                />
              )}
              <Button variant="link" onClick={() => setChosen([])}>
                {t('dcClear')}
              </Button>
            </>
          ) : (
            <>
              <span className="sub">{t('dcSuggestedHint')}</span>
              <Button
                variant="link"
                disabled={!worth.length}
                onClick={() => setChosen(worth.map(({ target }) => target))}
              >
                {t('dcTakeAll')}
              </Button>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
