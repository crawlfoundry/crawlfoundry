import type { ReactNode } from 'react'
import {
  Button,
  CardEmpty,
  Icon,
  Loading,
  Panel,
  Select,
  SourcedValue,
  type ValueTip,
} from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { MeasuredCell } from '@crawlfoundry/contracts/visibility-measured'
import type { Measurements } from '@crawlfoundry/contracts/visibility-summary'
import { useRivalStep } from './citations-parts.tsx'
import { displayDate, usePage } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { LoadProblem } from './evidence.tsx'
import { Delta } from './overview-ai-parts.tsx'
import type { Asked } from './visibility-new.tsx'
import { useRetry } from './visibility-buy.tsx'
import { BrandCourse } from './visibility-course.tsx'
import { brandOf, byShare, nowOf, rivalState, type Point } from './visibility-figures.ts'
import { useQuestionIdeas } from './visibility-ideas.ts'
import { useAnswer, useQuestions, useSources, useTopics, type Area } from './visibility-measured.ts'
import {
  CellValue,
  gaps,
  linkTone,
  Meters,
  nameOf,
  Rated,
  relatedQuestions,
  share,
  speakerKey,
  speakerName,
  toneOf,
  toneWord,
  type MeterRow,
} from './visibility-parts.tsx'
import { AnswerLink } from './provider-link.tsx'

export type Opening = 'schedule' | 'runs' | 'spell'
type Props = {
  area: Area
  open: (window: Opening) => void
  ask: (asked: Asked) => void
}

// Everything about the newest measurement on one page: the share over all assistants, and any one of
// them alone with one click.
export function Overview({ area, open, ask }: Props) {
  const { measured } = area
  const { search } = usePage()
  const now = nowOf(measured)
  if (!now) return null
  const chosen = now.assistants.find((row) => speakerKey(row) === search.ztSource)
  const several = measured.points.length > 1 && !measured.provisional
  const single = now.questions === 1
  return (
    <div className="kv-overview">
      <div className="kv-row lead">
        <Named area={area} now={now} chosen={chosen} open={open} />
        {several ? (
          <Course measured={measured} now={now} chosen={chosen} />
        ) : (
          <FirstAnswers area={area} single={single} open={open} />
        )}
      </div>
      {several ? (
        <>
          <div className="kv-row">
            <Brands measured={measured} now={now} chosen={chosen} open={open} />
            <Assistants area={area} now={now} chosen={chosen} />
            <Topics assistant={chosen && speakerKey(chosen)} />
          </div>
          <div className="kv-row">
            <Moves measured={measured} way="won" chosen={chosen} />
            <Moves measured={measured} way="lost" chosen={chosen} />
            <Sources assistant={chosen && speakerKey(chosen)} />
          </div>
        </>
      ) : (
        <>
          <div className="kv-row">
            <Brands measured={measured} now={now} chosen={chosen} open={open} />
            {!single && <Assistants area={area} now={now} chosen={chosen} first />}
            <Sources assistant={chosen && speakerKey(chosen)} />
            {single && <Searched />}
          </div>
          <Ideas ask={ask} />
        </>
      )}
    </div>
  )
}

type Spoken = Point['assistants'][number]
type View = { measured: Measurements; now: Point; chosen: Spoken | undefined }

const partOf = (part: number, whole: number, t: ReturnType<typeof usePage>['t']) =>
  t('kvOf', { part, whole })

// What a change compares with, or why there is none.
function useSince(measured: Measurements) {
  const { t, locale } = usePage()
  const { comparison } = measured
  return comparison.state === 'ready'
    ? t('kvSince', { date: displayDate(comparison.at, locale), pairs: comparison.pairs })
    : comparison.state === 'partial'
      ? t('kvNoCompare', { coverage: comparison.coverage })
      : undefined
}

const moveOf = (measured: Measurements, chosen: Spoken | undefined, domain?: string) => {
  const { change } = measured
  if (chosen)
    return domain ? undefined : change?.assistants.find((row) => speakerKey(row) === speakerKey(chosen))
  return change?.brands.find((row) => (domain ? !row.own && row.domain === domain : row.own))
}

function Named({
  area: { measured },
  now,
  chosen,
  open,
}: Pick<Props, 'area' | 'open'> & Omit<View, 'measured'>) {
  const { t, locale, site, path, search, go, openSite, href } = usePage()
  const since = useSince(measured)
  const whole = chosen?.answers ?? now.answers
  const own = (chosen?.brands ?? now.brands).find((row) => row.own)
  const change = moveOf(measured, chosen)
  const several = measured.points.length > 1 && !measured.provisional
  const percent = own?.mentionedPercent ?? null
  const tone = toneOf(percent)
  const linked = own?.citedPercent ?? null
  const word = measured.names.find((row) => row.own)
  const missing = { kfShow: 'missing' as const }
  const figure = (value: number, part: number | null): string =>
    several ? share(part, locale) : partOf(value, whole, t)
  return (
    <Panel
      className="kv-card kv-named"
      title={t('kvNamed')}
      tools={
        <>
          <Button
            variant="ghost"
            icon="tag"
            className="icon-only"
            aria-label={t('ktBrand')}
            title={t('ktBrand')}
            onClick={() => open('spell')}
          />
          {now.assistants.length > 1 && (
            <Select
              label={t('kvAssistant')}
              value={chosen ? speakerKey(chosen) : ''}
              options={[
                { value: '', label: t('kvAllAssistants') },
                ...now.assistants.map((row) => ({
                  value: speakerKey(row),
                  label: speakerName(row),
                })),
              ]}
              change={(key) => go(path, { ...search, ztSource: key || undefined }, true)}
            />
          )}
        </>
      }
    >
      <div className="kv-figure">
        <p className="kv-big">
          <SourcedValue
            tip={{
              title: t('kvNamedTip', { name: word?.name ?? site.domain }),
              rows: [{ name: t('kvAnswers'), value: partOf(own?.mentioned ?? 0, whole, t) }],
              note: [t('kvNamedNote'), several && since].filter(Boolean).join(' '),
            }}
          >
            <strong>
              <Rated tone={tone}>
                {several ? share(percent, locale) : (own?.mentioned ?? 0).toLocaleString(locale)}
              </Rated>
            </strong>
          </SourcedValue>
          {several ? (
            <Delta value={change?.mentioned ?? null} title={t('kvPoints')} />
          ) : (
            <span className="sub">{t('kvOfAnswers', { count: whole })}</span>
          )}
        </p>
        <p className="kv-verdict">
          {tone && (
            <strong>
              <Rated tone={tone}>{t(toneWord(tone))}.</Rated>
            </strong>
          )}{' '}
          <Verdict measured={measured} now={now} chosen={chosen} />
        </p>
        <dl className="kv-pair">
          <div>
            <dt>{t('kvCited')}</dt>
            <dd>
              <SourcedValue
                tip={{
                  title: t('kvCitedTip', { domain: site.domain }),
                  rows: [{ name: t('kvAnswers'), value: partOf(own?.cited ?? 0, whole, t) }],
                  note: t('kvCitedNote'),
                }}
              >
                <Rated tone={linkTone(linked)}>{figure(own?.cited ?? 0, linked)}</Rated>
              </SourcedValue>
              {several && <Delta value={change?.cited ?? null} title={t('kvPoints')} />}
            </dd>
          </div>
          <div>
            <dt>{t('kvBest')}</dt>
            <dd>
              <SourcedValue tip={{ title: t('kvBest'), rows: [], note: t('kvBestTip') }}>
                {own?.bestRank ? t('kvRank', { rank: own.bestRank }) : '–'}
              </SourcedValue>
            </dd>
          </div>
        </dl>
      </div>
      <footer className="kv-foot">
        <span className="sub">
          {measured.counting ? t('kvCounting') : several && !change ? (since ?? '') : ''}
        </span>
        <Button
          variant="link"
          href={href('/ki/prompts', { site: site.workspaceId, ...missing })}
          onClick={() => openSite(site, '/ki/prompts', missing)}
        >
          {t('kvWithout')}
        </Button>
      </footer>
    </Panel>
  )
}

// The one thing to know next: which assistant names it least, or who leads.
function Verdict({ measured, now, chosen }: View) {
  const { t, locale } = usePage()
  const brands = byShare(chosen?.brands ?? now.brands)
  const [first] = brands
  const own = brands.find((row) => row.own)
  if (!chosen) {
    const shares = now.assistants.flatMap((row) => {
      const mine = row.brands?.find((brand) => brand.own)
      return row.answers && mine ? [{ name: speakerName(row), percent: mine.mentionedPercent ?? 0 }] : []
    })
    const never = shares.filter((row) => !row.percent)
    if (shares.length > 1 && never.length === shares.length) return <>{t('kvNobody')}</>
    if (shares.length > 1 && never.length)
      return (
        <>
          {t('kvNeverBy', {
            count: never.length,
            names: new Intl.ListFormat(locale).format(never.map((row) => row.name)),
          })}
        </>
      )
    const least = shares.sort((a, b) => a.percent - b.percent)[0]
    if (least && shares.length > 1 && least.percent < (own?.mentionedPercent ?? 0))
      return <>{t('kvLeastBy', { name: least.name })}</>
  }
  if (!first || !own?.mentioned) return <>{t('kvNobody')}</>
  if (first.own || first.mentionedPercent === own.mentionedPercent)
    return brands.length > 1 ? <>{t('kvYouLead')}</> : null
  return (
    <>
      {t('kvLeads', {
        name: brandOf(measured.names, first.domain, false).name,
        share: share(first.mentionedPercent, locale),
      })}
    </>
  )
}

function Course({ measured, now, chosen }: View) {
  const { t } = usePage()
  const pick = (point: Point) =>
    chosen
      ? (point.assistants.find((row) => speakerKey(row) === speakerKey(chosen))?.brands ?? [])
      : point.brands
  return (
    <Panel
      className="kv-card"
      title={t('kvCourse')}
      tools={chosen && <span className="sub">{speakerName(chosen)}</span>}
    >
      <BrandCourse
        title={t('kvCourseTitle')}
        names={measured.names}
        points={measured.points.map((point) => ({ ...point, brands: pick(point) }))}
        brands={pick(now)}
      />
    </Panel>
  )
}

// Before there is a course: what each assistant said, or how the questions went.
function FirstAnswers({
  area,
  single,
  open,
}: {
  area: Area
  single: boolean
  open: (window: Opening) => void
}) {
  const { t, site, openSite } = usePage()
  const { page, measured } = area
  const query = useQuestions({ size: 10, sort: 'share' }, 'first')
  const retry = useRetry(area)
  const rows = query.data?.rows ?? []
  const assistants = query.data?.assistants ?? []
  const [question] = rows
  return (
    <Panel
      className="kv-card kv-answers"
      title={single && question ? <bdi>{question.question}</bdi> : t('kvTabQuestions')}
    >
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !question ? (
        <Loading label={t('loading')} />
      ) : (
        <ul>
          {single
            ? assistants.map((row) => {
                const cell = question.cells.find((one) => one.assistant === row.id)
                return (
                  <li key={row.id}>
                    <strong>{speakerName(row)}</strong>
                    <Snippet cell={cell} name={speakerName(row)} />
                  </li>
                )
              })
            : rows.slice(0, 5).map((row) => (
                <li key={row.prompt}>
                  <Button
                    variant="link"
                    onClick={() => openSite(site, '/ki/prompts', { entry: row.prompt })}
                  >
                    <bdi>{row.question}</bdi>
                  </Button>
                  <Rated tone={toneOf(row.mentionedPercent)}>
                    {row.answers ? partOf(row.mentioned, row.answers, t) : '–'}
                  </Rated>
                </li>
              ))}
        </ul>
      )}
      <footer className="kv-foot">
        {measured.running ? (
          <>
            <span className="sub">{t('kvMoreComing')}</span>
            <Button variant="link" onClick={() => open('runs')}>
              {t('kvStop')}
            </Button>
          </>
        ) : retry.count ? (
          <>
            <span className="sub">{t('kvMissing', { count: retry.count })}</span>
            {retry.button}
          </>
        ) : (
          <>
            <span className="sub">{t('kvCourseLater')}</span>
            {page.canManage && !page.schedule && (
              <Button variant="link" onClick={() => open('schedule')}>
                {t('kvWeekly')}
              </Button>
            )}
          </>
        )}
      </footer>
      {retry.trouble}
    </Panel>
  )
}

function Snippet({ cell, name }: { cell: MeasuredCell | undefined; name: string }) {
  const { t } = usePage()
  const answer = useAnswer(cell?.answer?.id)
  const reason =
    cell && !cell.answer && cell.state === 'failed' ? gaps[cell.reason ?? 'unavailable'] : null
  return (
    <>
      <span className="kv-snippet">
        {answer.data ? (
          <bdi>{answer.data.record.body.response}</bdi>
        ) : reason ? (
          t(reason)
        ) : (
          <i className="kv-line" aria-hidden="true" />
        )}
      </span>
      <CellValue cell={cell} name={name} words />
    </>
  )
}

function Brands({ measured, now, chosen, open }: View & Pick<Props, 'open'>) {
  const { t, site } = usePage()
  const { names } = measured
  const step = useRivalStep(rivalState(measured))
  const brands = byShare(chosen?.brands ?? now.brands)
  const whole = chosen?.answers ?? now.answers
  const several = measured.points.length > 1 && !measured.provisional
  const rows = brands.map((row): MeterRow => {
    const { name, known, look } = brandOf(names, row.domain, row.own)
    const change = moveOf(measured, chosen, row.own ? undefined : row.domain)
    const tip: ValueTip = {
      title: name,
      rows: [
        { name: t('kvNamed'), value: partOf(row.mentioned, whole, t) },
        { name: t('kvCited'), value: partOf(row.cited, whole, t) },
        { name: t('kvBest'), value: row.bestRank ? t('kvRank', { rank: row.bestRank }) : '–' },
      ],
      note: known || row.own ? t('kvBrandsTip') : t('kvNoName'),
    }
    return {
      ...{ id: row.domain, name: row.own ? <strong>{name}</strong> : <bdi>{name}</bdi>, look, tip },
      ...{ own: row.own, percent: known || row.own ? row.mentionedPercent : null },
      change: several ? change?.mentioned : undefined,
      ...(!several && (known || row.own) && { shown: partOf(row.mentioned, whole, t) }),
    }
  })
  const unnamed = names.some((row) => !row.own && !row.name)
  return (
    <Panel
      className="kv-card"
      title={t('kvBrands')}
      tools={
        unnamed &&
        site.canStart && (
          <Button variant="link" onClick={() => open('spell')}>
            {t('kvAddNames')}
          </Button>
        )
      }
    >
      <Meters rows={rows.slice(0, step.kind ? 1 : 6)} label={t('kvBrands')} />
      {step.kind && (
        <div className="kv-step">
          <p className="sub">
            {step.kind === 'adopt'
              ? step.domains.join(', ')
              : t(step.kind === 'module' ? 'ztNoModuleNote' : 'ztNoRivalNote')}
          </p>
          {step.action}
          {step.problem}
        </div>
      )}
      {step.dialog}
    </Panel>
  )
}

function Assistants({
  area,
  now,
  chosen,
  first = false,
}: { area: Area; first?: boolean } & Omit<View, 'measured'>) {
  const { t, path, search, go } = usePage()
  const { measured, page } = area
  const retry = useRetry(area)
  const several = measured.points.length > 1 && !measured.provisional
  const last = page.runs.find((run) => run.status !== 'running')
  const heard = new Set(now.assistants.map((row) => row.provider))
  const reasonOf = (provider: Spoken['provider']) =>
    last?.lines.find((line) => line.provider === provider && line.missing)?.reason
  const rows = now.assistants.map((row): MeterRow => {
    const own = row.brands?.find((brand) => brand.own)
    const key = speakerKey(row)
    const change = measured.change?.assistants.find((one) => speakerKey(one) === key)
    const active = !!chosen && speakerKey(chosen) === key
    return {
      ...{ id: key, name: speakerName(row), look: 'kv-tone-0', active },
      percent: own?.mentionedPercent ?? null,
      change: several ? change?.mentioned : undefined,
      ...(!several && row.answers && { shown: partOf(own?.mentioned ?? 0, row.answers, t) }),
      tip: {
        title: speakerName(row),
        rows: [
          { name: t('kvNamed'), value: partOf(own?.mentioned ?? 0, row.answers, t) },
          { name: t('kvCited'), value: partOf(own?.cited ?? 0, row.answers, t) },
        ],
        note:
          row.asked > row.answers
            ? t('kvMissing', { count: row.asked - row.answers }) +
              '. ' +
              t(gaps[reasonOf(row.provider) ?? 'unavailable'])
            : undefined,
      },
      pick: () => go(path, { ...search, ztSource: active ? undefined : key }, true),
    }
  })
  // One that was asked and never answered stands here with its reason.
  const silent = (last?.lines ?? []).filter(
    (line) => line.provider && line.missing && !line.delivered && !heard.has(line.provider),
  )
  const mute = now.assistants.find((row) => row.asked && !row.answers)
  const why = silent[0]?.reason ?? (mute && (reasonOf(mute.provider) ?? 'unavailable'))
  return (
    <Panel className="kv-card" title={t('kvAssistants')}>
      <Meters
        rows={[
          ...rows,
          ...silent.map((line): MeterRow => ({
            ...{ id: line.provider + ' silent', percent: null },
            name: line.provider ? nameOf(line.provider) : line.model,
            tip: {
              title: line.provider ? nameOf(line.provider) : line.model,
              rows: [],
              note: t(gaps[line.reason ?? 'unavailable']),
            },
          })),
        ]}
        label={t('kvAssistants')}
      />
      {/* Next to the first answers their card already offers to ask again. */}
      {(!!why || (!first && !!retry.count)) && (
        <footer className="kv-foot">
          <span className="kv-warn">{why ? t(gaps[why]) : t('kvMissing', { count: retry.count })}</span>
          <AnswerLink providers={[(silent[0] ?? mute)?.provider ?? null]} reason={why} />
          {!first && retry.button}
        </footer>
      )}
      {!first && retry.trouble}
    </Panel>
  )
}

type Alone = { assistant: string | undefined }
function Topics({ assistant }: Alone) {
  const { t, site, openSite, href } = usePage()
  const query = useTopics(assistant ? { assistant: assistant } : {})
  const all = {
    href: href('/ki/tracking', { site: site.workspaceId, kiView: 'topics' }),
    onClick: () => openSite(site, '/ki/tracking', { kiView: 'topics' }),
  }
  const named = query.data?.topics.filter((row) => row.topic !== null) ?? []
  return (
    <Panel
      className="kv-card"
      title={t('kvTabTopics')}
      tools={
        <Button variant="link" {...all}>
          {t('kvAll')}
        </Button>
      }
    >
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !query.data ? (
        <Loading label={t('loading')} />
      ) : !named.length ? (
        <CardEmpty
          text={t('kvNoTopics')}
          note={t('kvNoTopicsNote')}
          action={site.canStart && <Button {...all}>{t('ktAssign')}</Button>}
        />
      ) : (
        <Meters
          label={t('kvTabTopics')}
          rows={named.slice(0, 5).map((row) => ({
            ...{ id: row.topic ?? '', name: <bdi>{row.topic}</bdi>, change: row.change },
            ...{ percent: row.mentionedPercent, tone: toneOf(row.mentionedPercent) },
            tip: {
              title: row.topic ?? '',
              rows: [
                { name: t('kvNamed'), value: partOf(row.mentioned, row.answers, t) },
                { name: t('kvTabQuestions'), value: String(row.questions) },
              ],
            },
            pick: () =>
              openSite(site, '/ki/tracking', { kiView: 'topics', kiTopic: row.topic ?? undefined }),
          }))}
        />
      )}
    </Panel>
  )
}

function Sources({ assistant }: Alone) {
  const { t, site, openSite, href } = usePage()
  const query = useSources(
    { view: 'domains', size: 10, ...(assistant && { assistant: assistant }) },
    'overview',
  )
  const scope = { ztView: 'domains' as const, ztSource: assistant }
  const looks = { own: 'kv-tone-0', rival: 'kv-rival', other: '' }
  return (
    <Panel
      className="kv-card"
      title={t('kvTabSources')}
      tools={
        <Button
          variant="link"
          href={href('/ki/zitate', { site: site.workspaceId, ...scope })}
          onClick={() => openSite(site, '/ki/zitate', scope)}
        >
          {t('kvAll')}
        </Button>
      }
    >
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !query.data ? (
        <Loading label={t('loading')} />
      ) : !query.data.rows.length ? (
        <CardEmpty text={t('kvNoSources')} />
      ) : (
        <Meters
          label={t('kvTabSources')}
          rows={query.data.rows.slice(0, 5).map((row) => ({
            ...{ id: row.item, percent: row.percent, change: row.change, own: row.owner === 'own' },
            name: row.owner === 'own' ? <strong>{row.domain}</strong> : <bdi>{row.domain}</bdi>,
            look: looks[row.owner],
            tip: {
              title: row.domain,
              rows: [
                { name: t('kvAnswers'), value: partOf(row.answers, query.data.answers, t) },
                { name: t('kvTabQuestions'), value: String(row.questions) },
              ],
            },
            pick: () => openSite(site, '/ki/zitate', { ...scope, ztItem: row.item }),
          }))}
        />
      )}
    </Panel>
  )
}

// As high as the five lines of the cards beside it.
const movesShown = 3
function Moves({
  measured,
  way,
  chosen,
}: {
  measured: Measurements
  way: 'won' | 'lost'
  chosen: Spoken | undefined
}) {
  const { t, locale, site, openSite } = usePage()
  const { comparison } = measured
  const rows = measured[way].rows.filter((row) => !chosen || speakerKey(row) === speakerKey(chosen))
  const total = chosen ? rows.length : measured[way].total
  const text = (row: (typeof rows)[number]) => {
    const { mention, citation, now, before } = row
    if (mention > 0) return now ? t('kvNewAt', { rank: now }) : t('kvNewNamed')
    if (mention < 0) return before ? t('kvWasAt', { rank: before }) : t('kvGone')
    if (row.rank) return t('kvFromTo', { before: before ?? 0, now: now ?? 0 })
    return t(citation > 0 ? 'kvNewLink' : 'kvGoneLink')
  }
  return (
    <Panel
      className="kv-card kv-moves"
      title={
        <>
          {t(way === 'won' ? 'kvWon' : 'kvLost')}
          {total > 0 && comparison.state === 'ready' && (
            <span className="sub" title={t('kvAnswerCount', { count: total })}>
              {' '}
              {t('kvMoved', {
                count: total,
                date: new Date(comparison.at).toLocaleDateString(locale, {
                  day: 'numeric',
                  month: 'short',
                }),
              })}
            </span>
          )}
        </>
      }
      tools={
        total > movesShown && (
          <Button variant="link" onClick={() => openSite(site, '/ki/prompts', { kfShow: way })}>
            {t('kvAll')}
          </Button>
        )
      }
    >
      {rows.length ? (
        <ul>
          {rows.slice(0, movesShown).map((row) => (
            <li key={row.answer}>
              <Button
                variant="row"
                onClick={() => openSite(site, '/ki/prompts', { entry: row.prompt, kfShow: way })}
              >
                <i className={way === 'won' ? 'kv-up' : 'kv-down'} />
                <span>
                  <bdi>{row.question}</bdi>
                  <span className="sub">{speakerName(row)}</span>
                </span>
                <span className="sub">{text(row)}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <CardEmpty
          text={
            comparison.state === 'ready'
              ? t(way === 'won' ? 'kvNoWins' : 'kvNoLosses')
              : comparison.state === 'partial'
                ? t('kvNoCompare', { coverage: comparison.coverage })
                : t('kvCourseLater')
          }
        />
      )}
    </Panel>
  )
}

// What the assistants typed into a search engine for the only question.
export function Searched() {
  const { t } = usePage()
  const query = useQuestions({ size: 10, sort: 'share' }, 'first')
  return (
    <Panel className="kv-card" title={t('kvSearched')}>
      <ResultPanel query={query}>
        {({ rows }) => (
          <SearchList
            ids={(rows[0]?.cells.flatMap((cell) => cell.answer?.id ?? []) ?? []).slice(0, 6)}
          />
        )}
      </ResultPanel>
    </Panel>
  )
}
function SearchList({ ids }: { ids: DocumentId[] }) {
  const { t } = usePage()
  // Always the same number of hooks, whatever number of assistants answered.
  const found = [
    useAnswer(ids[0]),
    useAnswer(ids[1]),
    useAnswer(ids[2]),
    useAnswer(ids[3]),
    useAnswer(ids[4]),
    useAnswer(ids[5]),
  ]
  const requested = found.slice(0, ids.length)
  const waiting = requested.find((row) => row.isError) ?? requested.find((row) => !row.data)
  if (waiting) return <ResultPanel query={waiting}>{() => null}</ResultPanel>
  const words = [
    ...new Set(
      requested.flatMap(({ data }) =>
        data && !relatedQuestions(data.provider) ? data.record.body.followUps : [],
      ),
    ),
  ]
  if (!words.length) return <CardEmpty text={t('kvNoSearches')} />
  return (
    <ul className="kv-words">
      {words.slice(0, 5).map((word) => (
        <li key={word}>
          <Icon name="search" />
          <bdi>{word}</bdi>
        </li>
      ))}
    </ul>
  )
}

function Ideas({ ask }: Pick<Props, 'ask'>): ReactNode {
  const { t, site } = usePage()
  const ideas = useQuestionIdeas(3)
  if (!ideas.length || !site.canStart) return null
  return (
    <Panel className="kv-ideas" title={t('kvIdeas')}>
      <div>
        {ideas.map(({ id, question, market, language }) => (
          <Button
            key={id}
            variant="row"
            onClick={() => ask({ text: question, preset: { market, language } })}
          >
            <bdi>{question}</bdi>
            <Icon name="plus" />
          </Button>
        ))}
      </div>
    </Panel>
  )
}
