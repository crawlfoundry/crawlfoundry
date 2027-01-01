import { useState, type ReactNode } from 'react'
import type { BacklinkMerged, BacklinkTableName, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { Button, Icon, Loading, Segments } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { CourseCard, Mark, ScoreCard } from './backlinks-charts.tsx'
import { PackQuiet, packOf, packState, Quiet, usePackWords, type Packs } from './backlinks-parts.tsx'
import type { SecondLinks } from './backlinks-second.tsx'
import {
  authorityTone,
  backlinkSearch,
  longDay,
  number,
  shortDay,
  useBacklinks,
  type BacklinkTarget,
  type SearchPage,
} from './backlinks-state.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { CardTitle, firstDay, FromFirst } from './supplied-title.tsx'
import { useCardTitle, Whole } from './target-field.tsx'
import { targetSearch } from './target-search.ts'

// The first tab: how the links develop, how strong they are and what to do next
// (docs/backlinks.md).

// Own pages with clicks at Google that nobody links to yet.
export const unlinkedPages = (
  view: BacklinkView,
  pages: Map<string, SearchPage> | 'loading' | undefined,
) => (pages instanceof Map && view.unlinked ? view.unlinked.flatMap((key) => pages.get(key) ?? []) : [])

// With two suppliers it says that the figures of the card come from the first one only.
function SuppliedTitle({ title }: { title: string }) {
  return <CardTitle title={useCardTitle(title)} />
}
function Panel({
  title,
  tools,
  own = false,
  className = '',
  children,
}: {
  title: string
  tools?: ReactNode
  // Figures of the website itself and not of a supplier.
  own?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <section className={'panel ln-card ' + className} aria-label={title}>
      <header className="panel-title">
        <h2>{own ? title : <SuppliedTitle title={title} />}</h2>
        {tools}
      </header>
      {children}
    </section>
  )
}

type Step = {
  id: string
  mark: 'lost' | 'spam' | 'new' | 'active'
  title: string
  detail: string
  count: number
  go: () => void
}
const stepLimit = 5
function Steps({ steps }: { steps: Step[] }) {
  const { t, locale } = usePage()
  return (
    <Panel title={t('b2NextSteps')}>
      {steps.length ? (
        <ul className="ln-rows">
          {steps.slice(0, stepLimit).map((step) => (
            <li key={step.id}>
              <Button variant="ghost" onClick={step.go}>
                <span className={'bl2-step-icon ' + step.mark}>
                  <Mark kind={step.mark} />
                </span>
                <span className="ln-row-text">
                  <b>{step.title}</b>
                  <small className="sub">{step.detail}</small>
                </span>
                <b className="bl2-num">{number(step.count, locale)}</b>
                <Icon name="next" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Quiet title={t('lnNoSteps')} text={t('b2NoSteps')} />
      )}
    </Panel>
  )
}

const movedRows = 5
function Moved({
  target,
  view,
  packs,
  open,
}: {
  target: BacklinkTarget
  view: BacklinkView
  packs: Packs
  open: (table: BacklinkTableName, patch?: Partial<Search>) => void
}) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const [turn, setTurn] = useState<'new' | 'lost'>('new')
  const there = !!view.modules.referrers
  const base = {
    domain: target.domain,
    span: target.span,
    table: 'domains',
    sort: 'authority',
    size: 10,
    ...(target.at && { at: target.at }),
  } as const
  const query = useSiteQuery(
    ['backlinks-moved', base],
    async (signal) => {
      const [fresh, lost] = await Promise.all(
        (['new', 'lost'] as const).map((filter) => api.table({ ...base, filter }, signal)),
      )
      return { new: fresh, lost }
    },
    there,
  )
  const data = query.data?.[turn]
  const rows = data?.table === 'domains' ? data.rows.slice(0, movedRows) : []
  const count = (id: 'new' | 'lost') => {
    const value = query.data?.[id]?.counts[id]
    return value === undefined ? '' : number(value, locale)
  }
  const from = longDay(view.period.from, locale)
  return (
    <Panel
      title={t('lnMoved')}
      tools={
        there && (
          <Segments
            label={t('lnMoved')}
            value={turn}
            options={[
              { value: 'new', label: t('b2New'), count: count('new') },
              { value: 'lost', label: t('b2Lost'), count: count('lost') },
            ]}
            change={setTurn}
          />
        )
      }
    >
      {!there ? (
        <PackQuiet packs={packs} id="links" />
      ) : query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : !rows.length ? (
        <Quiet
          title={t(turn === 'new' ? 'lnNoneNew' : 'lnNoneLost')}
          text={t(turn === 'new' ? 'lnNoneNewText' : 'lnNoneLostText', { date: from })}
        />
      ) : (
        <ul className="ln-rows">
          {rows.map((row) => (
            <li key={row.domain}>
              <Button
                variant="ghost"
                onClick={() => open('domains', { filter: turn, blOpen: row.domain })}
              >
                <b
                  className={
                    'bl2-num ln-row-lead' +
                    (row.authority === null ? '' : ' ' + authorityTone(row.authority))
                  }
                  title={t('b2Authority')}
                >
                  {row.authority ?? '–'}
                </b>
                <span className="ln-row-text">
                  <b>
                    <bdi>{row.domain}</bdi>
                  </b>
                  {row.links !== null && (
                    <small className="sub">{t('lnLinkCount', { count: row.links })}</small>
                  )}
                </span>
                {row.first && turn === 'new' && (
                  <span className="sub ln-row-day">{shortDay(row.first, locale)}</span>
                )}
                <Icon name="next" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function OwnSources({
  merged,
  importing,
  open,
}: {
  merged: BacklinkMerged | undefined
  importing: (() => void) | undefined
  open: (table: BacklinkTableName, patch?: Partial<Search>) => void
}) {
  const { t, locale, go } = usePage()
  if (!merged)
    return (
      <Panel own title={t('b3OwnSources')} className="ln-own">
        <Loading label={t('loading')} />
      </Panel>
    )
  const { overlap, sources } = merged
  const { search, visits } = sources
  const extra = overlap.search + overlap.visits
  const known = !!search.date || visits.connected
  const row = (
    kind: 'search' | 'visits',
    stand: string,
    value: number | null,
    only: number,
    action: ReactNode,
  ) => (
    <li className="ln-own-row">
      <span className={'bl3-origin big on ' + kind} aria-hidden="true">
        {kind === 'search' ? 'S' : 'B'}
      </span>
      <span className="ln-row-text">
        <b>{t(kind === 'search' ? 'b3SrcSearch' : 'b3SrcVisits')}</b>
        <small className="sub">{stand}</small>
      </span>
      {value !== null && (
        <span className="ln-own-count">
          <b className="bl2-num">{number(value, locale)}</b>
          <small className="sub">{t('lnOnlyHere', { count: only })}</small>
        </span>
      )}
      {action}
    </li>
  )
  const icon = (name: 'document' | 'next' | 'plug', label: string, run: () => void) => (
    <Button
      variant="ghost"
      icon={name}
      className="icon-only"
      title={label}
      aria-label={label}
      onClick={run}
    />
  )
  return (
    <Panel own title={t('b3OwnSources')} className="ln-own">
      <div className="ln-own-sum">
        <strong>{known ? '+' + number(extra, locale) : '–'}</strong>
        <span className="ln-row-text">
          <b>{t(!known ? 'lnOwnNone' : extra ? 'lnOwnExtra' : 'lnOwnNothing')}</b>
          <small className="sub">
            {t(!known ? 'lnOwnNoneText' : extra ? 'lnOwnExtraText' : 'lnOwnNothingText')}
          </small>
        </span>
      </div>
      <ul className="ln-rows">
        {row(
          'search',
          search.date
            ? t('lnFileFrom', { date: longDay(search.date, locale) })
            : t(search.connected ? 'lnFileMissing' : 'lnFileNone'),
          search.date ? search.domains : null,
          overlap.search,
          importing && icon('document', t('lnImport'), importing),
        )}
        {!visits.denied &&
          row(
            'visits',
            visits.connected ? t('lnLastDays') : t('lnVisitsNone'),
            visits.connected ? visits.domains : null,
            overlap.visits,
            visits.connected
              ? icon('next', t('lnShowInList'), () => open('domains', { blOrigin: 'visits' }))
              : icon('plug', t('lnConnectVisits'), () => go('/uebersicht', { tab: 'besucher' })),
          )}
      </ul>
    </Panel>
  )
}

export function SummaryTab({
  target,
  view,
  second,
  packs,
  merged,
  pages,
  importing,
}: {
  target: BacklinkTarget
  view: BacklinkView
  second: SecondLinks | undefined
  packs: Packs
  // Undefined while it loads. Only the own website has sources of its own.
  merged: BacklinkMerged | undefined
  pages: Map<string, SearchPage> | 'loading' | undefined
  importing: (() => void) | undefined
}) {
  const { t, search: chosen, go } = usePage()
  // The cards count the whole domain, so whatever they open shows the whole domain too.
  const search = { ...chosen, ...targetSearch(undefined) }
  const open = (table: BacklinkTableName, patch: Partial<Search> = {}) =>
    go('/backlinks', backlinkSearch(search, { blView: 'links', blTable: table, ...patch }))
  const chance = (blWin: Search['blWin']) =>
    go('/backlinks', backlinkSearch(search, { blView: 'chances', blWin }))
  const unlinked = unlinkedPages(view, pages)
  const api = useBacklinks()
  // Domains that link to every competitor whose links are known, and not to this website.
  const gaps = useSiteQuery(
    ['backlinks-gap-total', target.domain],
    async (signal) => {
      const { compared } = await api.gaps({ limit: 1 }, signal)
      if (!compared.length) return { total: 0, rivals: 0 }
      const { total } = await api.gaps({ limit: 1, minRivals: compared.length }, signal)
      return { total, rivals: compared.length }
    },
    target.own && !target.at && packState(packOf(packs, 'competition')) === 'there',
  )
  const act = (action: NonNullable<BacklinkView['score']>['action']) => {
    if (action === 'fixBrokenTargets')
      return target.own ? chance('pages') : open('pages', { filter: 'broken' })
    if (action === 'reviewSpam') return open('domains', { filter: 'spam' })
    if (action === 'stopLosses') return target.own ? chance('lost') : open('domains', { filter: 'lost' })
    if (action === 'diversifyAnchors') return open('anchors', { filter: 'topic' })
    if (action === 'keepMomentum') return open('domains', { filter: 'new' })
    if (action === 'buildAuthority') return open('domains', { filter: 'strong' })
    return target.own ? chance('pages') : open('domains')
  }
  const step = {
    lost: ['lost', 'lnStepLost', 'lnStepLostText', () => act('stopLosses')],
    broken: ['spam', 'lnStepBroken', 'lnStepBrokenText', () => act('fixBrokenTargets')],
    spam: ['spam', 'lnStepSpam', 'lnStepSpamText', () => act('reviewSpam')],
  } as const
  const steps: Step[] = [
    ...view.steps.flatMap(({ id, count, detail }): Step[] => {
      if (id === 'unlinked' || !count) return []
      const [mark, title, text, run] = step[id]
      return [{ id, mark, count, title: t(title), detail: t(text, { count: detail }), go: run }]
    }),
    ...(gaps.data?.total
      ? [
          {
            ...{ id: 'gaps', mark: 'new' as const, title: t('lnStepGaps') },
            ...{ detail: t('lnStepGapsText', { count: gaps.data.rivals }), count: gaps.data.total },
            go: () => chance(undefined),
          },
        ]
      : []),
    ...(target.own && unlinked.length
      ? [
          {
            ...{
              id: 'unlinked',
              mark: 'active' as const,
              title: t(view.partialTargets ? 'lnStepUnknown' : 'lnStepUnlinked'),
            },
            ...{ detail: t('lnStepUnlinkedText'), count: unlinked.length, go: () => chance('pages') },
          },
        ]
      : []),
  ]
  const course = usePackWords(packs, 'overview')
  const { fetch } = packs
  // Another area may have fetched the figures alone.
  const bare =
    !view.course?.points.length &&
    !!packOf(packs, 'overview')?.parts.some(({ state }) => state === 'never')
  // With a course on display a part that did not arrive is named once, at the button of the head.
  const drawn = course.state === 'failed' && !!view.course?.points.length
  const fill = course.state !== undefined &&
    (course.state !== 'there' || bare) &&
    !drawn &&
    !target.at && (
      <span className="ln-fill" role="status">
        <span>
          <b>{course.title}</b> <span className="sub">{course.text}</span>
        </span>
        {course.action && fetch && (
          <Button variant="link" onClick={() => fetch('overview')}>
            {t(course.state === 'failed' ? 'lnFetchAgain' : 'lnFetch')}
          </Button>
        )}
      </span>
    )
  return (
    <FromFirst value={firstDay(second)}>
      <Whole on={!!target.part}>
        <div className="ln-cols lead">
          <CourseCard view={view} fill={fill || undefined} second={second} />
          <ScoreCard score={view.score} act={act} />
        </div>
        <div className={'ln-cols ' + (target.own && !target.at ? 'three' : 'half')}>
          <Steps steps={steps} />
          <Moved target={target} view={view} packs={packs} open={open} />
          {target.own && !target.at && <OwnSources merged={merged} importing={importing} open={open} />}
        </div>
      </Whole>
    </FromFirst>
  )
}
