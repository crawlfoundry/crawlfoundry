import { useEffect, useRef, useState } from 'react'
import {
  comparisonLimits,
  type Assistant,
  type ComparisonPreview,
  type ComparisonRow,
} from '@crawlfoundry/contracts/content-comparison'
import {
  Button,
  DataTable,
  EmptyState,
  GhostLine,
  Icon,
  Loading,
  Pager,
  Panel,
  TextArea,
  urlPath,
} from '@crawlfoundry/ui'
import { managesSite } from './automation-api.ts'
import { useComparisonList, useComparisonRoute } from './content-comparison-api.ts'
import {
  ComparisonBuy,
  nameOf,
  openSlot,
  PriceTable,
  severalPayers,
  useComparisonOrder,
} from './content-comparison-buy.tsx'
import {
  comparisonWish,
  google,
  offeredAssistants,
  searchText,
  suggested,
  type Wish,
} from './content-comparison-data.ts'
import { displayDate, usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { useDraftKey } from './knowledge-source.ts'
import { pagerText } from './overview-pager.ts'
import { areaOpen } from './site-areas.ts'
import { useSiteOptions } from './site-options.ts'
import { Said } from './source-parts.tsx'
import { useBinned } from './trash-api.ts'
import { useSchedulePage } from './visibility-measured.ts'

// One field, the price with every item below it, and what was compared before.
export function ComparisonHome() {
  const { t, site, path, search, locale, go } = usePage()
  const at = search.page ?? 1
  const list = useComparisonList(at)
  const key = useDraftKey()
  const [wish] = useState(() => comparisonWish.take(key))
  const lock = useLocked(!site.canStart)
  const supplied = site.modules?.includes('keywords') === true
  const total = list.data?.total ?? 0
  if (list.data && !total && !(site.canStart && supplied))
    return (
      <EmptyState
        state={site.canStart ? 'start' : 'locked'}
        backdrop={<GhostBook />}
        title={t(site.canStart ? 'cvClosed' : 'cvReadOnly')}
        note={t(site.canStart ? 'cvClosedText' : 'cvReadOnlyText')}
        ask={lock.ask}
      />
    )
  return (
    <>
      {site.canStart && supplied && <Ask wish={wish} />}
      {list.isError ? (
        <LoadProblem query={list} />
      ) : !list.data ? (
        <Loading label={t('loading')} />
      ) : (
        total > 0 && <Rows rows={list.data.rows} total={total} />
      )}
      {total > 25 && (
        <Pager
          page={at}
          pageSize={25}
          total={total}
          sizes={[25]}
          change={(next) => go(path, { ...search, page: next.page })}
          text={pagerText(t, locale)}
        />
      )}
    </>
  )
}

const pause = 700
function Ask({ wish }: { wish: Wish | undefined }) {
  const { t, site, openSite } = usePage()
  const route = useComparisonRoute()
  const options = useSiteOptions()
  const visible = areaOpen(site, '/ki/tracking')
  const schedule = useSchedulePage(visible)
  const offered = visible ? offeredAssistants(schedule.data?.offers) : []
  const [chosen, choose] = useState(wish?.assistants)
  const [alone, ask] = useState(false)
  const [own, name] = useState(wish?.own)
  const [text, write] = useState(wish?.phrase ?? '')
  const [asked, settle] = useState(() => searchText(text))
  const form = useRef<HTMLFormElement>(null)
  const phrase = searchText(text)
  const field = () => form.current?.querySelector('textarea')
  useEffect(() => {
    if (wish) field()?.focus({ preventScroll: true })
  }, [])
  // The price follows the last letter, not every one.
  useEffect(() => {
    const timer = setTimeout(() => settle(phrase), pause)
    return () => clearTimeout(timer)
  }, [phrase])
  const assistants = (alone ? offered.filter((id) => id === google) : (chosen ?? suggested(offered)))
    .filter((id) => offered.includes(id))
    .slice(0, comparisonLimits.webAssistants)
  const known = (options.data || options.isError) && (!visible || schedule.data || schedule.isError)
  const input: ComparisonPreview | undefined =
    known && asked.length >= 3
      ? {
          ...{ action: 'start', phrase: asked, device: 'desktop', location: null },
          market: options.data?.market ?? 'DE',
          language: options.data?.language ?? 'de',
          ...{ assistants, ownChoice: own ?? null },
        }
      : undefined
  const order = useComparisonOrder({
    input,
    place: (consent) => route.start(consent),
    done: (view) => {
      route.refresh().catch(() => undefined)
      openSite(site, '/content', { coView: 'comparisons', comparison: view.number })
    },
  })
  // Two accounts cannot pay for one comparison. Google alone always works.
  const several = severalPayers(order.error)
  useEffect(() => {
    if (several) ask(true)
  }, [several])
  const same = phrase === asked
  const shown = { ...order, ready: order.ready && same }
  const toggle = (id: Assistant) =>
    choose(assistants.includes(id) ? assistants.filter((one) => one !== id) : [...assistants, id])
  const bought = assistants.filter((id) => id !== google)
  // The same lines as the price that follows, so nothing moves when it arrives.
  const expected = [
    'result_page',
    // Two assistants and their reserve are chosen in advance as soon as the offers are here.
    ...(visible && !schedule.data && !schedule.isError
      ? [openSlot, openSlot, openSlot]
      : [...bought.map((id) => 'answers_' + id), ...(bought.length ? ['longer_answers'] : [])]),
    'comparison_text',
    'read_pages',
  ]
  return (
    <Panel className="cv-start">
      <div>
        <h2>{t('cvAsk')}</h2>
        <ol>
          <li>{t(visible ? 'cvWay1' : 'cvWay1Google')}</li>
          <li>{t('cvWay2')}</li>
          <li>{t('cvWay3')}</li>
        </ol>
      </div>
      <form
        ref={form}
        className="kv-composer cv-composer"
        onSubmit={(event) => {
          event.preventDefault()
          if (same) shown.buy()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.target instanceof HTMLTextAreaElement)) return
          // Return asks for the price. Only the button buys.
          event.preventDefault()
          settle(phrase)
        }}
      >
        <TextArea
          hiddenLabel
          label={t('cvPhrase')}
          placeholder={t('cvPhraseHint')}
          rows={2}
          maxLength={comparisonLimits.phrase}
          disabled={order.pending}
          value={text}
          change={write}
        />
        <div className="cv-who" role="group" aria-label={t('cvAssistants')}>
          <span>
            <Icon name="check" />
            Google
          </span>
          {offered.slice(0, 6).map((id) => {
            const on = assistants.includes(id)
            const full = !on && assistants.length >= comparisonLimits.webAssistants
            return (
              <Button
                key={id}
                variant="ghost"
                aria-pressed={on}
                disabled={order.pending || full || (alone && id !== google)}
                title={full ? t('cvAskMost') : undefined}
                icon={on ? 'check' : 'plus'}
                onClick={() => toggle(id)}
              >
                {nameOf(t, id)}
              </Button>
            )
          })}
        </div>
        {own && (
          <div className="cv-with">
            <span>
              {t('cvOwnPage')} <bdi>{urlPath(own)}</bdi>
            </span>
            <Button
              variant="ghost"
              icon="close"
              className="icon-only"
              aria-label={t('cvWithAny')}
              title={t('cvWithAny')}
              disabled={order.pending}
              onClick={() => name(undefined)}
            />
          </div>
        )}
        {alone && <Said>{t('cvSeveral')}</Said>}
        <PriceTable order={shown} slots={expected} empty={t(same ? 'cvPriceEmpty' : 'cvPriceLoad')} />
        <footer>
          <ComparisonBuy order={shown} label={t('cvStart')} primary submit />
        </footer>
      </form>
    </Panel>
  )
}

const looks = {
  queued: 'sub',
  asking: 'sub',
  reading: 'sub',
  matching: 'sub',
  ready: 'cv-good',
  partial: 'cv-warn',
  stopped: 'cv-warn',
  failed: 'cv-bad',
} as const satisfies Record<ComparisonRow['state'], string>

function Rows({ rows, total }: { rows: ComparisonRow[]; total: number }) {
  const { t, locale, site, data, href, openSite } = usePage()
  const route = useComparisonRoute()
  const command = useCommand('content-comparison')
  const binned = useBinned()
  const manages = managesSite(data, site)
  const remove = ({ id, phrase }: ComparisonRow) =>
    command.run(
      () => route.remove(id),
      () => {
        route.refresh().catch(() => undefined)
        binned({ kind: 'content.comparison', items: [id], name: phrase })
      },
    )
  // One page of many cannot be put in order by itself.
  const all = total <= rows.length
  const place = (row: ComparisonRow) => ({ coView: 'comparisons' as const, comparison: row.number })
  const asked = (row: ComparisonRow) =>
    ['Google', ...row.assistants.map((id) => nameOf(t, id))].join(', ')
  return (
    <Panel className="cv-rows" title={t('cvRows')}>
      {command.problem}
      <DataTable<ComparisonRow>
        caption={t('cvRows')}
        rows={rows}
        identify={(row) => row.id}
        empty={null}
        pick={(row) => openSite(site, '/content', place(row))}
        columns={[
          {
            id: 'phrase',
            title: t('cvPhrase'),
            mobile: true,
            ...(all && { sort: (row) => row.phrase }),
            display: (row) => (
              <Button
                variant="link"
                className="kv-item"
                href={href('/content', { ...place(row), site: site.workspaceId })}
                onClick={() => openSite(site, '/content', place(row))}
              >
                <bdi>{row.phrase}</bdi>
              </Button>
            ),
          },
          { id: 'asked', title: t('cvAsked'), display: asked },
          {
            id: 'state',
            title: t('cvState'),
            mobile: true,
            ...(all && { sort: (row) => t(`cvState_${row.state}`) }),
            display: (row) => <span className={looks[row.state]}>{t(`cvState_${row.state}`)}</span>,
          },
          {
            id: 'date',
            title: t('cvDate'),
            ...(all && { sort: (row) => row.createdAt }),
            display: (row) => displayDate(row.createdAt, locale),
          },
          ...(manages
            ? [
                {
                  ...{ id: 'remove', title: t('cvRemove'), mobile: true },
                  header: <span className="sr">{t('cvRemove')}</span>,
                  display: (row: ComparisonRow) => (
                    <Button
                      variant="ghost"
                      icon="trash"
                      className="icon-only"
                      aria-label={t('cvRemoveOne', { phrase: row.phrase })}
                      title={t('cvRemove')}
                      disabled={command.pending}
                      onClick={() => remove(row)}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    </Panel>
  )
}

// The finished book behind whatever is still missing, without a word or figure of its own.
export function GhostBook() {
  const { t } = usePage()
  return (
    <section className="panel cv-book">
      <div className="cv-steps">
        {[t('cvStep1'), t('cvStep2'), t('cvStep3'), t('cvStep4')].map((name, i) => (
          <span className="btn ghost" key={name}>
            <i>{i + 1}</i>
            <span>
              <strong>{name}</strong>
            </span>
          </span>
        ))}
      </div>
      <div className="cv-scenes">
        <div className="cv-scene">
          <h2>{t('cvAsk')}</h2>
          <ol className="cv-bars">
            {[92, 74, 58, 46, 30].map((width) => (
              <li key={width}>
                <GhostLine width={width} />
                <span className="cv-track" />
                <b>–</b>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
