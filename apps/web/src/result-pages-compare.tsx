import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  GhostTable,
  Icon,
  Loading,
  Notice,
  Segments,
  SiteMark,
} from '@crawlfoundry/ui'
import type { BenchmarkBasis, PageKind } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import type { ResultComparison } from '@crawlfoundry/contracts/result-pages'
import { displayDate, usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { readTargetPage } from './keyword-target-page.ts'
import { Paged } from './paged.tsx'
import { PhraseHead } from './result-pages-course.tsx'
import {
  placeText,
  stored,
  subjectKey,
  useResultPages,
  useStoredChanged,
  type Subject,
} from './result-pages-data.ts'
import { ComparedTable, Outlines, Scales, Topics } from './result-pages-figures.tsx'
import { unreadLabel } from './unread-label.ts'
import { Refused } from './result-pages-parts.tsx'

type Comparison = NonNullable<ResultComparison['comparison']>
const only = {
  offer: 'srpOnlyOffer',
  guide: 'srpOnlyGuide',
  home: 'srpOnlyHome',
} as const satisfies Record<Exclude<PageKind, 'other'>, string>

// The own page beside the first ten results: a scale for each figure, the words and headings it
// lacks, and below every page with its own values.
export function ResultComparePage({
  subject,
  lookUp,
  tell,
}: {
  subject: Subject
  lookUp: () => void
  tell: (text: string) => void
}) {
  const { t, site, locale, openSite } = usePage()
  const api = useResultPages()
  const changed = useStoredChanged()
  const command = useCommand('result-comparison')
  const [choosing, setChoosing] = useState(false)
  const [wanted, setWanted] = useState<BenchmarkBasis>('same_kind')
  const query = useSiteQuery(
    [stored, { part: 'compare ' + subjectKey(subject) }],
    (signal) => api.comparison(subject, signal),
    true,
    (value) => value.comparison?.state === 'running',
  )
  const found = query.data
  const comparison = found?.comparison ?? undefined
  const done = comparison && comparison.state !== 'running' ? comparison : undefined
  const basis = done?.same ? wanted : 'all'
  const start = (url: string | undefined, fresh: boolean) =>
    command.run(
      () => api.compare(subject, url, fresh),
      () => {
        setChoosing(false)
        changed().catch(() => undefined)
      },
    )
  const task = () =>
    command.run(
      () => api.comparisonTask(subject, { basis, locale }),
      ({ status, packageId }) => {
        if (status === 'dismissed') tell(t('srpTaskDismissed'))
        else openSite(site, '/action', { task: packageId })
      },
    )
  function content() {
    if (query.isError) return <Refused query={query} />
    if (!found) return <Loading label={t('loading')} />
    if (comparison?.state === 'running') return <Reading comparison={comparison} />
    if (done)
      return (
        <Compared
          {...{ subject, found, basis }}
          comparison={done}
          setBasis={setWanted}
          choose={site.canStart ? () => setChoosing(true) : undefined}
        />
      )
    return <Nothing {...{ found, lookUp, start }} choose={() => setChoosing(true)} />
  }
  return (
    <>
      <PhraseHead
        subject={subject}
        view="compare"
        actions={
          done &&
          site.canStart && (
            <>
              <Button
                icon="refresh"
                disabled={command.pending || !found?.source || found.source.empty}
                onClick={() => start(done.url, true)}
              >
                {t('srpCompareAgain')}
              </Button>
              {site.modules?.includes('agents') && (
                <Button
                  variant="primary"
                  icon="list"
                  disabled={command.pending || done.own.state !== 'read'}
                  onClick={task}
                >
                  {t('srpAsTask')}
                </Button>
              )}
            </>
          )
        }
      />
      {!choosing && command.problem}
      {content()}
      {choosing && (
        <OwnPageDialog
          current={comparison?.url}
          pending={command.pending}
          problem={command.problem}
          close={() => setChoosing(false)}
          choose={(url) => start(url, true)}
        />
      )}
    </>
  )
}

const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, '') || '/'

// Before the first comparison: what is still missing for it, and the button that starts it.
function Nothing({
  found: { source },
  lookUp,
  start,
  choose,
}: {
  found: ResultComparison
  lookUp: () => void
  start: (url: string | undefined, fresh: boolean) => void
  choose: () => void
}) {
  const { t, site } = usePage()
  const disabled = !site.canStart
  const backdrop = (
    <GhostTable
      label={t('srpComparison')}
      columns={[t('srpPlace'), t('srpPageColumn'), t('srpWords'), t('srpHeadings'), t('srpLinksIn')]}
    />
  )
  if (!source || source.empty)
    return (
      <EmptyState
        state="start"
        {...{ backdrop }}
        title={t(source ? 'srpCompareNoHits' : 'srpCompareFirst')}
        note={t('srpCompareNoHitsHint')}
        action={
          <Button variant="primary" icon="search" {...{ disabled }} onClick={lookUp}>
            {t('srpLookUp')}
          </Button>
        }
      />
    )
  const { url, position } = source
  if (!url)
    return (
      <EmptyState
        state="start"
        {...{ backdrop }}
        title={t('srpWhichPage')}
        note={t('srpWhichPageHint')}
        action={
          <Button variant="primary" icon="pages" {...{ disabled }} onClick={choose}>
            {t('srpChoosePage')}
          </Button>
        }
      />
    )
  return (
    <EmptyState
      state="start"
      {...{ backdrop }}
      title={t('srpCompareEmpty')}
      note={
        position === null
          ? t('srpCompareWith', { page: pathOf(url) })
          : t('srpCompareWithAt', { page: pathOf(url), position })
      }
      action={
        <Button
          variant="primary"
          icon="compare"
          {...{ disabled }}
          onClick={() => start(undefined, false)}
        >
          {t('srpCompareStart')}
        </Button>
      }
    />
  )
}

// While the pages are read each one says how far it is. Nobody has to wait here.
function Reading({ comparison: { own, pages, done, total } }: { comparison: Comparison }) {
  const { t, locale } = usePage()
  return (
    <section className="panel srp-reading" aria-label={t('srpReadingTitle')}>
      <header className="panel-title">
        <h2>{t('srpReadingTitle')}</h2>
      </header>
      <ul>
        {[own, ...pages].map((page, i) => (
          <li key={i} className={i ? undefined : 'own'}>
            <Icon
              name={page.state === 'read' ? 'done' : page.state === 'waiting' ? 'clock' : 'warning'}
            />
            <SiteMark domain={page.host} />
            <bdi>{page.host}</bdi>
            <span className="sub">
              {page.state === 'read'
                ? t('srpWordCount', { count: page.words ?? 0 })
                : page.state === 'waiting'
                  ? t('srpWaiting')
                  : t(unreadLabel(page.reason))}
            </span>
          </li>
        ))}
      </ul>
      <footer className="srp-foot">
        <span className="page-stand" role="status">
          {t('srpReadSoFar', { done: done.toLocaleString(locale), total: total.toLocaleString(locale) })}
        </span>
      </footer>
    </section>
  )
}

function Compared({
  subject,
  found,
  comparison,
  basis,
  setBasis,
  choose,
}: {
  subject: Subject
  found: ResultComparison
  comparison: Comparison
  basis: BenchmarkBasis
  setBasis: (basis: BenchmarkBasis) => void
  choose: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const { own, pages, same, all, reason, url, position } = comparison
  const reading = (basis === 'same_kind' && same) || all
  const kind = own.kind && own.kind !== 'other' ? own.kind : undefined
  const counts = (page: Comparison['own']) => basis === 'all' || page.kind === own.kind
  const place = placeText({ ...subject, town: found.town }, locale, t)
  // Links to others are no aim of their own.
  const below = reading.measures.filter(({ gap, measure }) => gap && measure !== 'externalLinks').length
  // Why all results count although the page has a kind of its own.
  const mixed = reason && t(reason === 'too_few' ? 'srpTooFew' : 'srpKindUnknown')
  return (
    <div className="srp-room srp-compared">
      <section className="panel" aria-label={t('srpAgainst')}>
        <header className="panel-title">
          <div className="srp-name">
            <h2>
              <bdi>{pathOf(url)}</bdi>
            </h2>
            <span className="sub">
              {position === null ? t('srpNoPlace') : t('srpAtPlace', { position })}
              {choose && (
                <Button variant="link" onClick={choose}>
                  {t('srpOtherPage')}
                </Button>
              )}
            </span>
          </div>
          {kind && same && (
            <Segments<BenchmarkBasis>
              label={t('srpBasis')}
              value={basis}
              options={[
                { value: 'same_kind', label: t(only[kind], { count: same.compared }) },
                { value: 'all', label: t('srpAllHits', { count: all.compared }) },
              ]}
              change={setBasis}
            />
          )}
        </header>
        {own.state === 'read' ? (
          <p className="srp-lead">
            {below ? t('srpBelow', { count: below }) : t('srpNotBelow')}{' '}
            {reading.missing[0] ? t('srpLacks', { count: reading.missing[0] }) : ''}
          </p>
        ) : (
          <Notice
            icon="warning"
            tone="amber"
            title={t('srpOwnUnread', { reason: t(unreadLabel(own.reason)) })}
          />
        )}
        <Scales {...{ own, pages, reading, counts }} />
        <Topics {...{ reading }} known={own.state === 'read'} />
        <p className="srp-legend">
          {t('srpLegend', { count: reading.compared })}{' '}
          {same ? (
            <span className={basis === 'all' ? 'srp-kept' : undefined}>{t('srpPale')}</span>
          ) : (
            mixed
          )}
        </p>
      </section>
      <Outlines {...{ own, pages }} />
      <ComparedTable
        {...{ own, pages, reading, counts }}
        basis={kind && basis === 'same_kind' ? kind : 'all'}
      />
      <p className="page-stand">
        {t('srpCompareStand', {
          date: displayDate(comparison.finishedAt ?? comparison.startedAt, locale),
          hits: displayDate(comparison.measuredAt, locale),
          place,
        })}{' '}
        {found.source && found.source.measuredAt > comparison.measuredAt ? t('srpNewerHits') : ''}
      </p>
    </div>
  )
}

// The own page, chosen where it is needed: from the audited pages or by its address.
function OwnPageDialog({
  current,
  pending,
  problem,
  close,
  choose,
}: {
  current: string | undefined
  pending: boolean
  problem: ReactNode
  close: () => void
  choose: (url: string) => void
}) {
  const { t, site } = usePage()
  const api = useResultPages()
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250)
    return () => clearTimeout(timer)
  }, [text])
  const query = useSiteQuery([stored, { part: 'own-pages', search }], (signal) =>
    api.ownPages(search, signal),
  )
  const pages = query.data?.pages ?? []
  // Only what looks like an address is one, a word is a search.
  const typed = /[/.]/.test(text) ? readTargetPage(text, site.domain) : undefined
  const free = typed && !pages.some(({ url }) => url === typed) ? typed : undefined
  const entry = (url: string, title: string | null) => (
    <li key={url}>
      <span>
        <b>{pathOf(url)}</b>
        <span className="sub">{title ?? url.replace(/^https?:\/\//, '')}</span>
      </span>
      <Button
        variant="link"
        disabled={pending}
        aria-label={t('srpCompareStart') + ' · ' + pathOf(url)}
        onClick={() => choose(url)}
      >
        {t(url === current ? 'srpCompareAgain' : 'srpCompareStart')}
      </Button>
    </li>
  )
  return (
    <Dialog title={t('srpWhichPage')} closeLabel={t('close')} close={close}>
      <div className="stack">
        <Field type="search" label={t('srpFindPage')} value={text} change={setText} maxLength={1024} />
        {problem}
        <Paged items={free ? [{ url: free, title: null }, ...pages] : pages} most={5} of={search}>
          {(shown) => (
            <ul className="srp-own-pages">
              {shown.map(({ url, title }) => entry(url, title))}
              {!shown.length && (
                <li className="srp-none">
                  {t(query.isPending ? 'loading' : search ? 'srpNoOwnPage' : 'srpNoOwnPages')}
                </li>
              )}
            </ul>
          )}
        </Paged>
      </div>
    </Dialog>
  )
}
