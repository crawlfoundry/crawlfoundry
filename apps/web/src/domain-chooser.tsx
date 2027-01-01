import './domain-chooser.css'
import { useRef, type KeyboardEvent } from 'react'
import { targetPathText } from '@crawlfoundry/contracts/market-target'
import {
  BareInput,
  Button,
  Icon,
  Notice,
  Segments,
  Select,
  SiteMark,
  Tap,
  type SymbolName,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { useCommand } from './feature-state.tsx'
import { longDay, scoreTone, useBacklinks } from './backlinks-state.ts'
import { usePage } from './context.ts'
import {
  useDomainChoice,
  type ChoicePart,
  type ChooserKind,
  type ChosenDomain,
  type DomainChoice,
  type Suggestion,
} from './domain-chooser-model.ts'
import { domainHelp } from './domain-input.ts'
import { BuyDialog } from './domain-view-buy.tsx'
import { ProblemReference } from './evidence.tsx'
import { marketChoices, marketKey, withMarket } from './market-choices.ts'
import { euro } from './order-money.tsx'
import { targetScopes } from './target-field.tsx'
import type { FieldScope } from './target-search.ts'
import { useBinned } from './trash-api.ts'
import { Say, useNarrow, WindowFrame } from './window-frame.tsx'

const headings = { own: 'dcOwn', rival: 'dcRivals', recent: 'dcRecent' } as const
const sources = { own: 'dcOneOwn', rival: 'dcOneRival', recent: 'dcOneRecent' } as const

// Day and month only, the year when it is another one.
function useShortDay() {
  const { locale } = usePage()
  return (day: string) =>
    new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      ...(!day.startsWith(String(new Date().getUTCFullYear())) && { year: '2-digit' }),
      timeZone: 'UTC',
    }).format(Date.parse(day))
}

// The list on the left, the chosen domain on the right and the price below. A purchase is the
// second page of this window.
export function DomainChooser({
  kind,
  current,
  close,
  open,
}: {
  kind: ChooserKind
  current: ChosenDomain
  close: () => void
  open: (chosen: ChosenDomain) => void
}) {
  const { t } = usePage()
  const frame = useRef<HTMLFormElement>(null)
  const narrow = useNarrow(frame, 660)
  const m = useDomainChoice({ kind, current, room: narrow ? 4 : 10, open })
  return (
    <WindowFrame title={t('dcWindow')} className="dw-window" close={close} settled>
      {(leave) => (
        <form
          ref={frame}
          data-narrow={narrow || undefined}
          onSubmit={(event) => {
            event.preventDefault()
            if (!m.buyScope) m.enter()
          }}
        >
          <Query m={m} leave={leave} />
          <div className="dw-stage">
            <List m={m} />
            <div className="dw-view">
              {m.read && !m.read.refused ? <Preview m={m} /> : <Hint m={m} />}
            </div>
          </div>
          <Foot m={m} close={close} />
          {m.buyScope && <BuyDialog shared={m.buyScope} page />}
        </form>
      )}
    </WindowFrame>
  )
}

// The arrow keys lead from the field into the list and through it.
function step(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const form = event.currentTarget.closest('form')
  const stops = [...(form?.querySelectorAll<HTMLElement>('.win-query input, .dw-pick') ?? [])]
  const next = stops[stops.indexOf(event.target as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  event.preventDefault()
  next.focus()
}

function Query({ m, leave }: { m: DomainChoice; leave: () => void }) {
  const { t } = usePage()
  return (
    <label className="win-query">
      <span className="sr">{t('tgField')}</span>
      {m.read ? <SiteMark domain={m.read.domain} /> : <Icon name="globe" />}
      <BareInput
        type="search"
        value={m.entry.text}
        placeholder={t('tgField')}
        maxLength={2048}
        spellCheck={false}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => m.type(event.currentTarget.value)}
        onKeyDown={(event) => {
          step(event)
          // Escape empties a search first. Without one it closes the window.
          if (event.key !== 'Escape' || m.typed) return
          event.preventDefault()
          leave()
        }}
      />
    </label>
  )
}

function List({ m }: { m: DomainChoice }) {
  const { t, locale } = usePage()
  const { list } = m
  const n = (value: number) => value.toLocaleString(locale)
  const row = (item: Suggestion) => <Row key={item.domain} item={item} m={m} />
  const alone = list.all.length < 2 && !list.loading && !list.failed
  if (list.loading)
    return (
      <div className="dw-list" aria-busy="true" aria-label={t('loading')}>
        {Array.from({ length: 5 }, (_, i) => (
          <i key={i} className="win-bone" />
        ))}
      </div>
    )
  return (
    <div className="dw-list" onKeyDown={step} data-kind={m.kind}>
      {list.flat ? (
        <section>
          <h3>{t('dcMatches', { count: n(list.hits.length), total: n(list.all.length) })}</h3>
          <ul>{list.shown.map(row)}</ul>
        </section>
      ) : (
        (['own', 'rival', 'recent'] as const).map((from) => {
          const items = list.shown.filter((item) => item.from === from)
          const all = list.all.filter((item) => item.from === from).length
          return (
            items.length > 0 && (
              <section key={from}>
                <h3>
                  {t(headings[from])}{' '}
                  {all > items.length && (
                    <small>{t('dcMatches', { count: n(items.length), total: n(all) })}</small>
                  )}
                </h3>
                <ul>{items.map(row)}</ul>
              </section>
            )
          )
        })
      )}
      {(alone || list.failed) && (
        <p className="sub">{t(list.failed ? 'dcListFailed' : 'dcListEmpty')}</p>
      )}
    </div>
  )
}

function Row({ item, m }: { item: Suggestion; m: DomainChoice }) {
  const { t, locale } = usePage()
  const day = useShortDay()
  const api = useBacklinks()
  const binned = useBinned()
  const { run, pending, error } = useCommand('backlinks-remove')
  const { domain, check, score } = item
  const on = domain === m.read?.domain
  const { checks } = m.list
  const removable = check && checks.data?.canManage
  return (
    <li data-on={on || undefined}>
      <Tap className="dw-pick" aria-pressed={on} onClick={() => m.pick(domain)}>
        <SiteMark domain={domain} />
        <bdi className="truncate">{domain}</bdi>
        {score != null ? (
          <b className={scoreTone(score)} title={t('b2Strength')}>
            {score}
          </b>
        ) : (
          <small
            className="sub"
            title={item.day ? t('dcSavedOn', { date: longDay(item.day, locale) }) : t('dcNothingSaved')}
          >
            {item.day ? day(item.day) : '–'}
          </small>
        )}
      </Tap>
      {removable && (
        <Button
          variant="ghost"
          icon={pending ? 'loading' : error ? 'error' : 'trash'}
          className="icon-only"
          disabled={pending}
          title={error ? t(errorLabel(error)) : t('dcDropSaved', { date: longDay(check.date, locale) })}
          aria-label={t('b3RemoveCheck', { domain, date: longDay(check.date, locale) })}
          onClick={() =>
            run(
              () => api.removeCheck({ domain, date: check.date }),
              ({ trash }) => {
                binned({
                  kind: 'backlinks.snapshot',
                  entries: trash,
                  name: domain + ', ' + longDay(check.date, locale),
                  count: 1,
                })
                checks.refetch().catch(() => undefined)
              },
            )
          }
        />
      )}
    </li>
  )
}

function Spark({ values }: { values: number[] }) {
  const top = Math.max(...values)
  const low = Math.min(...values)
  const at = (value: number, i: number) =>
    `${(i / (values.length - 1)) * 100} ${26 - ((value - low) / (top - low || 1)) * 22}`
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={'M' + values.map(at).join('L')} />
    </svg>
  )
}

function Preview({ m }: { m: DomainChoice }) {
  const { t, locale } = usePage()
  const { known, extra, kind } = m
  const read = m.read!
  const visits = known?.visits ?? extra?.visits
  const trend = known?.trend ?? extra?.trend ?? []
  const score = known?.score
  const path = targetPathText(read.target?.path ?? '')
  return (
    <>
      <div className="dw-who">
        <SiteMark domain={read.domain} />
        <span>
          <strong>
            <bdi>{read.domain}</bdi>
            {path !== '/' && path && <bdi className="dw-path">{path}</bdi>}
          </strong>
          <small className="sub">
            {read.dropped ? t('tgDropped') : t(known ? sources[known.from] : 'dcNever')}
          </small>
        </span>
        {kind === 'links' && score != null && (
          <span className="dw-figure" title={t('b2Strength')}>
            <b className={scoreTone(score)}>{score}</b>
          </span>
        )}
        {kind === 'domain' && visits != null && (
          <span className="dw-figure" title={t('dcVisits')}>
            <b>{Math.round(visits).toLocaleString(locale)}</b>
            {trend.length > 1 && <Spark values={trend} />}
          </span>
        )}
      </div>
      <Frame m={m} />
      {m.error ? (
        <div className="dw-broken">
          <Notice
            alert
            tone="red"
            title={t('dcNotLoaded')}
            description={
              <>
                {t(errorLabel(m.error))} <ProblemReference error={m.error} />
              </>
            }
            action={
              <Button icon="refresh" onClick={m.retry}>
                {t('retry')}
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="dw-parts" aria-busy={m.checking}>
          {m.parts.map((part) => (
            <Part key={part.key} part={part} checking={m.checking} />
          ))}
        </ul>
      )}
    </>
  )
}

function Part({ part, checking }: { part: ChoicePart; checking: boolean }) {
  const { t, locale } = usePage()
  const day = useShortDay()
  const icon = (): SymbolName => {
    if (checking) return 'more'
    if (part.running) return 'loading'
    return part.day ? 'check' : 'plus'
  }
  const value = () => {
    if (checking) return <i className="win-bone" />
    if (part.running) return <small className="sub">{t('dcOnTheWay')}</small>
    if (part.day)
      return <small title={t('dcSavedOn', { date: longDay(part.day, locale) })}>{day(part.day)}</small>
    if (part.cents === undefined)
      return (
        <small className="sub" title={t('dcNothingSaved')}>
          –
        </small>
      )
    return <small title={t('dcHighestPrice')}>{euro(part.cents, locale)}</small>
  }
  return (
    <li data-there={(!checking && !!part.day) || undefined}>
      <Icon name={icon()} />
      <span>{t(part.label)}</span>
      {value()}
    </li>
  )
}

// Scope, market and device in one row, always filled in.
function Frame({ m }: { m: DomainChoice }) {
  const { t, locale } = usePage()
  const { market } = m
  return (
    <div className="dw-frame" data-kind={m.kind}>
      <Select<FieldScope>
        label={t('tgScope')}
        value={m.read?.scope ?? 'domain'}
        options={targetScopes(m.read, t).map((option) =>
          option.value === 'domain' ? { ...option, label: t('tgWhole') } : option,
        )}
        change={m.scope}
      />
      {m.kind === 'domain' && (
        <>
          <Select
            label={t('krMarket')}
            value={marketKey(market)}
            options={marketChoices(locale)}
            change={(key) => m.setMarket(withMarket(market, key))}
          />
          <Segments
            label={t('kwDevice')}
            value={market.device}
            options={[
              { value: 'desktop', label: t('kwDesktop'), icon: 'monitor' },
              { value: 'mobile', label: t('kwMobile'), icon: 'phone' },
            ]}
            change={(device) => m.setMarket({ ...market, device })}
          />
        </>
      )}
    </div>
  )
}

// In place of the preview while the field names no website.
function Hint({ m }: { m: DomainChoice }) {
  const { t } = usePage()
  const { input, read, list } = m
  const text = m.entry.text.trim()
  const wrong = !!text && (list.none || !!read?.refused)
  const title = () => {
    if (!text) return t('dcWhich')
    return wrong ? t('dcNoWebsite') : t('dcFits', { count: list.hits.length })
  }
  const help = () => {
    if (read?.refused) return t('tgRefused', { path: targetPathText(read.path) })
    if (input.kind === 'ask') return ''
    if (wrong || !text) return input.kind === 'help' ? t(domainHelp[input.reason]) : ''
    return t('dcPickOne')
  }
  return (
    <div className="win-hint" role="status">
      <Icon name={wrong ? 'warning' : 'globe'} />
      <strong>{title()}</strong>
      <p>{help()}</p>
      {input.kind === 'ask' && (
        <Button onClick={() => m.pick(input.domain)}>{t('dcTake', { domain: input.domain })}</Button>
      )}
    </div>
  )
}

// What it costs on the left, the ways on at the right, each always at its place.
function Foot({ m, close }: { m: DomainChoice; close: () => void }) {
  const { t, locale } = usePage()
  const say = () => {
    const price = m.dueCents === undefined ? undefined : euro(m.dueCents, locale)
    if (!m.show) return <Say icon="info">{t('dcFree')}</Say>
    if (m.checking) return <Say icon="loading">{t('dcChecking')}</Say>
    if (m.error) return <Say icon="info">{t('dcAnyway')}</Say>
    if (!m.missing)
      return (
        <Say icon="done" tone="good">
          {t('dcAllThere')}
        </Say>
      )
    if (price === undefined) return <Say icon="info">{t('dcFree')}</Say>
    return (
      <Say icon="wallet">
        {m.fresh
          ? t('dcNewPrice', { price })
          : t('dcRestPrice', { count: m.missing, total: m.parts.length, price })}
      </Say>
    )
  }
  const fetch = m.checking || m.error ? undefined : m.buy
  const first = !!fetch && m.fresh
  return (
    <div className="win-foot">
      {say()}
      <Button onClick={close}>{t('cancel')}</Button>
      {fetch && !first && (
        <Button icon="download" title={t('dcPriceNext')} onClick={fetch}>
          {t('dcRest')}
        </Button>
      )}
      <Button
        type={first ? 'button' : 'submit'}
        variant={first ? 'plain' : 'primary'}
        icon={m.opening ? 'loading' : undefined}
        disabled={!m.show || m.opening}
        onClick={first ? m.show : undefined}
      >
        {t('dcShow')}
      </Button>
      {first && (
        <Button type="submit" variant="primary" icon="download" title={t('dcPriceNext')}>
          {t('dcFetch')}
        </Button>
      )}
    </div>
  )
}
