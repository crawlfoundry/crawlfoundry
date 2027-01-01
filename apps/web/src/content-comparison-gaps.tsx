import { useState, type ReactNode } from 'react'
import type { ComparisonView, Result, Topic } from '@crawlfoundry/contracts/content-comparison'
import { Button, Dialog, Field, Icon, Select, Tap, urlPath } from '@crawlfoundry/ui'
import { useComparisonRoute } from './content-comparison-api.ts'
import { ComparisonBuy, nameOf, PriceTable, useComparisonOrder } from './content-comparison-buy.tsx'
import {
  count,
  answerSources,
  citedPages,
  isPage,
  levelOf,
  ownAddress,
  ownSource,
  placed,
  quoteOf,
  rivals,
  type Level,
  type PageSource,
} from './content-comparison-data.ts'
import { useFigures } from './content-parts.tsx'
import { usePage } from './context.ts'
import { useOwnPages } from './source-parts.tsx'

const levels = ['answered', 'mentioned', 'absent', 'unread'] as const satisfies readonly Level[]
export const levelLook = {
  answered: 'cv-good',
  mentioned: 'cv-warn',
  absent: 'cv-bad',
  unread: 'sub',
} as const satisfies Record<Level, string>

// Every question with the passage on the own page and the one on another page. "Not found" is only
// said where the whole page was read.
export function Gaps({ view, result }: { view: ComparisonView; result: Result }) {
  const { t, site } = usePage()
  const { day } = useFigures()
  const own = ownSource(result)
  const others = rivals(result, site.domain)
  const [chosen, choose] = useState<string>()
  const rival = others.find(({ id }) => id === chosen) ?? others[0]
  if (!own) return <Missing view={view} result={result} />
  const marks = [...placed(result), ...citedPages(result, site.domain), ...answerSources(result)]
  const used = levels.filter((level) =>
    result.topics.some((topic) => marks.some(({ id }) => levelOf(topic, id) === level)),
  )
  return (
    <div className="cv-gaps">
      <header>
        <ul className="cv-key">
          {used.map((level) => (
            <li key={level} title={t(`cvLevelTip_${level}`)}>
              <i data-level={level} />
              {t(`cvLevel_${level}`)}
            </li>
          ))}
        </ul>
        <div>
          <strong>{t('cvOwnPage')}</strong>
          <a
            href={own.url}
            target="_blank"
            rel="noreferrer"
            title={t('cvReadAt', { date: day(result.asOf) })}
          >
            <bdi>{urlPath(own.url)}</bdi>
            <Icon name="external" />
          </a>
          <OtherPage view={view} result={result} />
        </div>
        {rival && (
          <Select
            label={t('cvRival')}
            value={rival.id}
            change={choose}
            options={others.map(({ id, host, place }) => ({
              value: id,
              label: place ? t('cvRivalPlace', { host, place }) : host,
            }))}
          />
        )}
      </header>
      <ul>
        {result.topics.map((topic) => {
          const level = levelOf(topic, own.id)
          return (
            <li key={topic.id}>
              <div>
                <strong>{topic.question}</strong>
                <b className={levelLook[level]} title={t(`cvLevelTip_${level}`)}>
                  {t(`cvLevel_${level}`)}
                </b>
                <Marks topic={topic} result={result} />
              </div>
              <Passage topic={topic} source={own} who={t('cvOwnPage')} own />
              {rival ? (
                <Passage topic={topic} source={rival} who={rival.host} />
              ) : (
                <p className="sub">{t('cvRivalNone')}</p>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// The places of Google and the assistants in one row of small squares.
function Marks({ topic, result }: { topic: Topic; result: Result }) {
  const { t, site } = usePage()
  const places = [...placed(result), ...citedPages(result, site.domain)]
  const answers = answerSources(result)
  const { read, answered } = count(topic, [...places, ...answers])
  if (!read) return null
  return (
    <span
      className="cv-marks"
      role="img"
      aria-label={t('cvOfSources', { count: answered, total: read })}
    >
      {[...places, ...answers].map((source, i) => {
        const level = levelOf(topic, source.id)
        const name = !isPage(source)
          ? nameOf(t, source.provider)
          : source.place
            ? t('cvMarkPlace', { place: source.place, host: source.host })
            : source.host
        return (
          <i
            key={source.id}
            data-level={level}
            data-first={(i > 0 && i === places.length) || undefined}
            title={t(`cvMark_${level}`, { name })}
          />
        )
      })}
    </span>
  )
}

// Every passage leads to the page it was read on.
export function Passage({
  topic,
  source,
  who,
  own = false,
}: {
  topic: Topic
  source: PageSource
  who: string
  own?: boolean
}) {
  const { t } = usePage()
  const quote = quoteOf(topic, source.id)
  const level = levelOf(topic, source.id)
  const none = level === 'unread' ? 'Unread' : 'None'
  return (
    <p className="cv-passage" data-level={level} data-own={own || undefined}>
      <small>{who}</small>
      {quote ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          title={t('cvOpenSource', { host: source.host })}
        >
          <q lang="">{quote.text}</q>
          <Icon name="external" />
        </a>
      ) : (
        <span className="sub">{t(own ? `cvHere${none}` : `cvThere${none}`)}</span>
      )}
    </p>
  )
}

// No page of the website fits. What comes closest stands here with the reason.
function Missing({ view, result }: { view: ComparisonView; result: Result }) {
  const { t } = usePage()
  const { own } = result
  if (!('reason' in own)) return <p className="cv-say">{t('cvMissUnread')}</p>
  return (
    <div className="cv-missing">
      <p className="cv-say">{t(`cvOwnText_${own.reason}`)}</p>
      {own.nearest.length > 0 && (
        <section>
          <h3>{t('cvNearest')}</h3>
          <ul>
            {own.nearest.map(({ url, has, lacks }) => (
              <li key={url}>
                <a href={url} target="_blank" rel="noreferrer">
                  <bdi>{urlPath(url)}</bdi>
                  <Icon name="external" />
                </a>
                <span>
                  {has.length > 0 && <b className="cv-good">{t('cvHas', { words: has.join(', ') })}</b>}
                  {lacks.length > 0 && (
                    <b className="cv-bad">{t('cvLacks', { words: lacks.join(', ') })}</b>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <OtherPage view={view} result={result} wide />
    </div>
  )
}

function OtherPage({
  view,
  result,
  wide = false,
}: {
  view: ComparisonView
  result: Result
  wide?: boolean
}): ReactNode {
  const { t, site } = usePage()
  const [open, show] = useState(false)
  if (!site.canStart) return null
  return (
    <>
      <Button variant={wide ? 'plain' : 'link'} title={t('cvOtherPageHint')} onClick={() => show(true)}>
        {t(wide ? 'cvChoosePage' : 'cvOtherPage')}
      </Button>
      {open && <PickPage view={view} result={result} close={() => show(false)} />}
    </>
  )
}

const offered = 4
// One of the own pages to tap, or its address. Only the evaluation costs something again.
function PickPage({ view, result, close }: { view: ComparisonView; result: Result; close: () => void }) {
  const { t, site } = usePage()
  const route = useComparisonRoute()
  const pages = useOwnPages(offered + 1)
  const [text, write] = useState('')
  const now = 'url' in result.own ? result.own.url : undefined
  const near = 'url' in result.own ? [] : result.own.nearest.map(({ url }) => url)
  const urls = [...new Set([...near, ...pages.rows.map(({ url }) => url)])]
    .filter((url) => url !== now)
    .slice(0, offered)
  const url = ownAddress(text, site.domain)
  const order = useComparisonOrder({
    input: url ? { action: 'own', id: view.id, url } : undefined,
    place: (consent) => route.own({ ...consent, id: view.id, url: url ?? '' }),
    done: () => {
      route.refresh().catch(() => undefined)
      close()
    },
  })
  return (
    <Dialog title={t('cvPick')} closeLabel={t('close')} close={close} settled>
      <form
        className="stack cv-pick"
        onSubmit={(event) => {
          event.preventDefault()
          order.buy()
        }}
      >
        {urls.length > 0 && (
          <ul>
            {urls.map((one) => (
              <li key={one}>
                <Tap on={url === one} disabled={order.pending} onClick={() => write(one)}>
                  <Icon name={url === one ? 'check' : 'link'} />
                  <bdi>{urlPath(one)}</bdi>
                </Tap>
              </li>
            ))}
          </ul>
        )}
        <Field
          type="text"
          label={t('cvPickField')}
          placeholder={t('cvPickHint')}
          maxLength={2000}
          disabled={order.pending}
          invalid={url === null}
          value={text}
          change={write}
        />
        <div className="cv-pick-price">
          {url === null ? (
            <p role="alert">{t('cvPickForeign', { domain: site.domain })}</p>
          ) : (
            <PriceTable order={order} empty={t('cvPickFree')} />
          )}
        </div>
        <div className="actions end">
          <ComparisonBuy order={order} label={t('cvPickDo')} icon="compare" primary submit />
        </div>
      </form>
    </Dialog>
  )
}
