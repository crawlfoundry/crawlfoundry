import type { ReactNode } from 'react'
import { type Opportunity } from '@crawlfoundry/contracts/agent/content'
import { Button, ScorePrint, SourcedValue, urlPath } from '@crawlfoundry/ui'
import { plannable, useContentRights, type ContentActions } from './content-actions.ts'
import {
  BackToList,
  ClicksDelta,
  Facts,
  Missing,
  missingText,
  nextText,
  PositionDelta,
  Ring,
  rowName,
  unscoredText,
  useFigures,
  usePartShares,
  usePartsTip,
  useReveal,
} from './content-parts.tsx'
import { useSearchData } from './content-source.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { CreateSearchWork } from './search-work.tsx'

// The strongest searches of a page only Google knows, and a task from its figures.
function GoogleQueries({ path }: { path: string }) {
  const { t, site } = usePage()
  const { number } = useFigures()
  const data = useSearchData(site.latest?.source === 'sample' ? null : (site.latest ?? null))
  const { row, matches } = data.values(path)
  if (data.query.isError) return <LoadProblem query={data.query} />
  if (!data.report) return null
  return (
    <>
      <Facts
        items={matches.slice(0, 4).map(({ query }) => ({
          ...{ id: query.name, icon: 'search', tone: 'none' },
          title: t('coQuoted', { phrase: query.name }),
          note: query.position !== null && t('coAtPosition', { position: number(query.position, 1) }),
          value: t('coImpressionsCount', { count: number(query.impressions) }),
        }))}
      />
      {data.compare && row && (
        <CreateSearchWork report={data.report} row={row} group="page" saved={data.saved} />
      )}
    </>
  )
}

// Everything about one row beside the list or the map, in the same frame.
export function RowDetail({
  row,
  open,
  actions,
  close,
}: {
  row: Opportunity
  open: () => void
  actions: ContentActions
  // Left out where one row is always chosen.
  close?: () => void
}) {
  const { t, site } = usePage()
  const { number, signed } = useFigures()
  const { writes, tasks } = useContentRights()
  const tip = usePartsTip()
  const shares = usePartShares()
  const { pageId, primary } = row
  const frame = useReveal(close && rowName(t, row))
  const { command } = actions
  const entry = (label: string, value: ReactNode) => (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
  const figures = row.url ? (
    <>
      {entry(
        t('coClicks'),
        row.clicks === null ? (
          <Missing why={missingText(t, row.searchReason)} />
        ) : (
          <>
            <ClicksDelta now={row.clicks} before={row.clickHistory?.[0]?.clicks} />
            {number(row.clicks)}
          </>
        ),
      )}
      {entry(
        t('coPosition'),
        row.position === null ? (
          <Missing why={missingText(t, row.positionReason)} />
        ) : (
          <>
            <PositionDelta now={row.position} before={row.previousPosition} />
            {number(row.position, 1)}
          </>
        ),
      )}
      {entry(
        t('coImpressions'),
        row.impressions === null ? (
          <Missing why={missingText(t, row.searchReason)} />
        ) : (
          number(row.impressions)
        ),
      )}
      {entry(
        t('coPossible'),
        row.potential === null ? (
          <Missing why={missingText(t, row.potentialReason)} />
        ) : (
          <span className={row.potential ? 'c-good' : 'c-none'}>{signed(row.potential)}</span>
        ),
      )}
    </>
  ) : (
    <>
      {entry(
        t('coVolume'),
        row.volume === null ? <Missing why={missingText(t, row.potentialReason)} /> : number(row.volume),
      )}
      {entry(
        t('coDifficulty'),
        row.difficulty === null ? (
          <Missing why={missingText(t, 'not_measured')} />
        ) : (
          number(row.difficulty)
        ),
      )}
      {entry(
        t('coIntent'),
        row.intent ? t(`coIntent_${row.intent}`) : <Missing why={missingText(t, 'not_measured')} />,
      )}
    </>
  )
  return (
    <section ref={frame} className="cx-card" aria-label={t('coChosen')}>
      <div className="cx-top">
        {close && <BackToList back={close} />}
        {row.url && <Ring value={row.score} size={78} width={7} />}
        <div>
          <b>{rowName(t, row)}</b>
          <small>{row.url ? <bdi>{urlPath(row.url)}</bdi> : t('coNoPageYet')}</small>
        </div>
        {close && (
          <Button
            variant="ghost"
            className="icon-only cx-wide"
            icon="close"
            title={t('coCloseDetail')}
            aria-label={t('coCloseDetail')}
            onClick={close}
          />
        )}
      </div>
      {row.url &&
        (row.score === null ? (
          <p className="cx-say">{unscoredText(t, row)}</p>
        ) : (
          <SourcedValue tip={tip(row)} className="fp">
            <ScorePrint parts={shares(row.values)} big />
          </SourcedValue>
        ))}
      <dl>{figures}</dl>
      {row.url && !pageId && <GoogleQueries path={urlPath(row.url)} />}
      <div className={'do cx-tone-' + (primary ?? 'none')}>
        <b>{nextText(t, row)}</b>
        <small>
          {row.left
            ? t('coLeftText')
            : primary
              ? t(`coReasonText_${primary}`)
              : row.score === null
                ? t(row.unscored ? 'coNothingUnscored' : pageId ? 'coUnreadText' : 'coCheckText')
                : row.next
                  ? t('coSmallStep')
                  : t('coNothingToDo')}
        </small>
      </div>
      {command.problem}
      <div className="cx-foot">
        <Button variant={site.latest ? 'primary' : 'plain'} onClick={open}>
          {t(pageId ? 'coOpenPage' : row.url ? 'coOpenGoogle' : 'coOpenBrief')}
        </Button>
        {pageId && tasks && !row.left && (
          <Button
            disabled={!plannable(row) || command.pending}
            onClick={() => actions.plan(pageId, row.careAction)}
          >
            {t('coPlan')}
          </Button>
        )}
        {pageId && writes && (row.primary ?? row.left) && (
          <Button
            variant="ghost"
            disabled={command.pending}
            onClick={() => actions.decide([pageId], row.left ? 'open' : 'leave', close)}
          >
            {t(row.left ? 'coTakeUp' : 'coLeave')}
          </Button>
        )}
      </div>
    </section>
  )
}
