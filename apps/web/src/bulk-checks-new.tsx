import { useMemo, useState } from 'react'
import { Button, Check, Field, Loading, Select, SiteMark, TextArea } from '@crawlfoundry/ui'
import {
  bulkKinds,
  bulkLimit,
  BulkPreview,
  checkSources,
  readBulkTarget,
  usualBulkKinds,
  type BulkKind,
  type CandidateRow,
  type CheckSource,
} from '@crawlfoundry/contracts/agent/bulk-checks'
import { Market } from '@crawlfoundry/contracts/keywords'
import { dayOf } from './bulk-checks-data.ts'
import { usePage } from './context.ts'
import { EvaluationDialog } from './evaluation-purchase.tsx'
import { useEvaluations } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import type { Label } from './messages.ts'
import { Paged } from './paged.tsx'
import { useSiteOptions } from './site-options.ts'

// What a check starts with. Empty: a new one.
export type Wanted = {
  targets: string[]
  figures?: BulkKind[]
  market?: string
  language?: string
  name?: string
}
const names = {
  competitors: 'dcFromCompetitors',
  partners: 'dcFromPartners',
  backlinks: 'dcFromBacklinks',
  gaps: 'dcFromGaps',
  checks: 'dcFromChecks',
  serps: 'dcFromSerps',
} as const satisfies Record<CheckSource, Label>
const counts = {
  competitors: 'dcCountCompetitors',
  partners: 'dcCountPartners',
  backlinks: 'dcCountBacklinks',
  gaps: 'dcCountGaps',
  checks: 'dcCountChecks',
  serps: 'dcCountSerps',
} as const satisfies Record<CheckSource, Label>
const nothing = {
  competitors: 'dcNoneCompetitors',
  partners: 'dcNonePartners',
  backlinks: 'dcNoneBacklinks',
  gaps: 'dcNoneGaps',
  checks: 'dcNoneChecks',
  serps: 'dcNoneSerps',
} as const satisfies Record<CheckSource, Label>
const figureNames = {
  search: 'dcFigureSearch',
  authority: 'dcAuthority',
  domains: 'dcDomains',
  links: 'dcBacklinks',
  spam: 'dcSpam',
} as const satisfies Record<BulkKind, Label>
type Place = CheckSource | 'chosen' | 'paste'
// Rows of a source at once. The chosen ones have no search above and hold one more. On a phone
// a row of a source has two lines.
const listed = 6
const most = () => (matchMedia('(max-width: 760px)').matches ? listed - 1 : listed)

// Pasted entries: one per line, or separated by commas, semicolons or spaces.
function readPasted(text: string) {
  const entries = text.split(/[\s,;]+/).filter(Boolean)
  const read = entries.map((entry) => [entry, readBulkTarget(entry)] as const)
  return {
    targets: [...new Set(read.flatMap(([, target]) => target ?? []))],
    unread: read.flatMap(([entry, target]) => (target ? [] : [entry])),
  }
}

// Known domains are ticked instead of typed. Pasting stays possible.
export function CheckWindow({
  wanted,
  hasChecks,
  close,
  bought,
  saved,
}: {
  wanted: Wanted
  // Whether earlier checks can be chosen from.
  hasChecks: boolean
  close: () => void
  bought: (orderId: string) => void
  // Nothing had to be bought.
  saved: () => void
}) {
  const { t, locale, site } = usePage()
  const api = useEvaluations()
  const options = useSiteOptions().data
  const links = site.modules?.includes('backlinks') === true
  const sources = checkSources.filter(
    (source) =>
      (links || (source !== 'partners' && source !== 'backlinks')) && (hasChecks || source !== 'checks'),
  )
  const [place, setPlace] = useState<Place>(wanted.targets.length ? 'chosen' : 'competitors')
  // Known ones with the source they came from. It names the list.
  const [ticked, setTicked] = useState(
    () => new Map<string, CheckSource | null>(wanted.targets.map((target) => [target, null])),
  )
  const [pasted, setPasted] = useState('')
  const [figures, setFigures] = useState<BulkKind[]>(() =>
    (wanted.figures ?? usualBulkKinds).filter((kind) => links || kind === 'search'),
  )
  const [market, setMarket] = useState(wanted.market)
  const [language, setLanguage] = useState(wanted.language)
  const [name, setName] = useState(wanted.name)
  const languages = new Intl.DisplayNames(locale, { type: 'language' })
  const n = (value: number) => value.toLocaleString(locale)

  const typed = useMemo(() => readPasted(pasted), [pasted])
  const all = [...new Set([...ticked.keys(), ...typed.targets])]
  const targets = all.slice(0, bulkLimit)
  // Most of them came from there.
  const origin = sources
    .map((source) => ({ source, size: [...ticked.values()].filter((s) => s === source).length }))
    .filter(({ size, source }) => size > 0 && source !== 'checks')
    .sort((a, b) => b.size - a.size)[0]?.source
  const saveAs = (name ?? (origin ? t(names[origin]) : '')).trim()
  const where = { market: market ?? options?.market, language: language ?? options?.language }
  const known = Market.pick({ market: true, language: true }).safeParse(where).data
  const wish = BulkPreview.safeParse({ targets, figures, ...where, ...(saveAs && { name: saveAs }) })
  const save = (tick: readonly string[], source: CheckSource | null, on: boolean) => {
    const next = new Map(ticked)
    for (const target of tick)
      if (on) next.set(target, next.get(target) ?? source)
      else next.delete(target)
    setTicked(next)
  }
  const chip = (id: Place, label: string, count?: number) => (
    <Button
      key={id}
      variant="ghost"
      className="table-chip"
      aria-pressed={place === id}
      onClick={() => setPlace(id)}
    >
      {label}
      {count !== undefined && <b>{n(count)}</b>}
    </Button>
  )
  return (
    <EvaluationDialog
      title={t(wanted.targets.length ? 'dcAgainShort' : 'dcNew')}
      icon="globe"
      ask={wish.success ? { kind: 'domains.check', ...wish.data } : null}
      missing={!targets.length ? t('dcFirst') : !figures.length ? t('dcNoFigures') : undefined}
      subject={t('dcSubject', { count: targets.length })}
      detail={t('dcDetail')}
      free={
        wish.success
          ? {
              label: t('dcFreeSave'),
              hint: t('dcFreeHint'),
              run: () => {
                const { fresh, ...order } = wish.data
                void fresh
                return api.saveCheck(order)
              },
              done: saved,
            }
          : undefined
      }
      close={close}
      bought={bought}
      aside={
        <>
          <div className="dc-group" role="group" aria-label={t('dcFigures')}>
            <span className="dc-label">{t('dcFigures')}</span>
            <span className="table-quick">
              {bulkKinds
                .filter((kind) => links || kind === 'search')
                .map((kind) => {
                  const on = figures.includes(kind)
                  return (
                    <Button
                      key={kind}
                      variant="ghost"
                      className="table-chip"
                      aria-pressed={on}
                      onClick={() =>
                        setFigures(
                          bulkKinds.filter((other) => (other === kind ? !on : figures.includes(other))),
                        )
                      }
                    >
                      {t(figureNames[kind])}
                    </Button>
                  )
                })}
            </span>
          </div>
          <Field
            type="text"
            optional
            label={t('dcName')}
            placeholder={t('dcNameExample')}
            maxLength={64}
            value={name ?? saveAs}
            change={setName}
          />
          {known ? (
            <div className="ev-fields">
              <Select
                label={t('trCountry')}
                value={known.market}
                options={marketNames(locale)}
                change={setMarket}
              />
              <Select
                label={t('trLanguage')}
                value={known.language}
                options={Market.shape.language.options.map((value) => ({
                  value,
                  label: languages.of(value) ?? value,
                }))}
                change={setLanguage}
              />
            </div>
          ) : (
            <Loading label={t('loading')} />
          )}
        </>
      }
    >
      <span className="table-quick dc-sources" role="group" aria-label={t('dcSource')}>
        {chip('chosen', t('dcChosen'), targets.length)}
        {sources.map((source) => chip(source, t(names[source])))}
        {chip('paste', t('dcFromPaste'))}
      </span>
      <div className="dc-picker">
        {place === 'paste' ? (
          <Paste text={pasted} change={setPasted} read={typed} />
        ) : place === 'chosen' ? (
          <Chosen
            targets={targets}
            remove={(target) => {
              if (ticked.has(target)) save([target], null, false)
              if (typed.targets.includes(target))
                setPasted(typed.targets.filter((other) => other !== target).join('\n'))
            }}
          />
        ) : (
          <Known
            key={place}
            source={place}
            ticked={new Set(all)}
            tick={(some, on) => {
              save(some, place, on)
              // Unticked here means unticked, also if it was pasted.
              if (!on && some.some((target) => typed.targets.includes(target)))
                setPasted(typed.targets.filter((other) => !some.includes(other)).join('\n'))
            }}
          />
        )}
      </div>
      <div className="dc-taken" aria-live="polite">
        <span className="sub">
          {all.length > bulkLimit
            ? t('dcTooMany', { most: n(bulkLimit) })
            : targets.length
              ? t('dcTaken', { count: targets.length })
              : t('dcNothingChosen')}
        </span>
        <Button
          variant="link"
          disabled={!all.length}
          onClick={() => {
            setTicked(new Map())
            setPasted('')
          }}
        >
          {t('dcClear')}
        </Button>
      </div>
    </EvaluationDialog>
  )
}

function Known({
  source,
  ticked,
  tick,
}: {
  source: CheckSource
  ticked: ReadonlySet<string>
  tick: (targets: string[], on: boolean) => void
}) {
  const { t, locale } = usePage()
  const api = useEvaluations()
  const [text, setText] = useState('')
  // All of them at once, so searching is instant and "all" means all.
  const query = useSiteQuery(['check-candidates', { source }], (signal) =>
    api.candidates({ source }, signal),
  )
  const words = text.trim().toLowerCase()
  const rows = (query.data?.rows ?? []).filter(({ target }) => target.toLowerCase().includes(words))
  const every = rows.length > 0 && rows.every(({ target }) => ticked.has(target))
  const seen = ({ at }: CandidateRow) => {
    if (at === null) return ''
    const date = dayOf(at, t, locale)
    return date === t('dcToday') ? t('dcSeenToday') : t('dcSeen', { date })
  }
  return (
    <>
      <div className="dc-picker-head">
        <Check
          label={t('dcEverySource')}
          checked={every}
          disabled={!rows.length}
          change={(on) =>
            tick(
              rows.map(({ target }) => target),
              on,
            )
          }
        />
        <Field type="search" label={t('dcFind')} maxLength={200} value={text} change={setText} />
      </div>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.isPending ? (
        <Loading label={t('loading')} />
      ) : rows.length ? (
        <Paged items={rows} most={most()} of={words}>
          {(shown) => (
            <ul className="dc-known">
              {shown.map((row) => (
                <li key={row.target}>
                  <Check
                    label={row.target}
                    checked={ticked.has(row.target)}
                    change={(on) => tick([row.target], on)}
                  />
                  <span className="sub">
                    {[row.count !== null && t(counts[source], { count: row.count }), seen(row)]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Paged>
      ) : (
        <p className="sub dc-known-none">{words ? t('dcNoneFound', { text }) : t(nothing[source])}</p>
      )}
    </>
  )
}

function Chosen({ targets, remove }: { targets: string[]; remove: (target: string) => void }) {
  const { t } = usePage()
  if (!targets.length) return <p className="sub dc-known-none">{t('dcNothingChosen')}</p>
  return (
    <Paged items={targets} most={listed + 1}>
      {(shown) => (
        <ul className="dc-known chosen">
          {shown.map((target) => (
            <li key={target}>
              <SiteMark domain={target.replace(/^https?:\/\/(www\.)?/, '')} />
              <bdi>{target}</bdi>
              <Button
                variant="ghost"
                icon="close"
                className="icon-only"
                aria-label={t('dcRemove', { target })}
                title={t('dcRemove', { target })}
                onClick={() => remove(target)}
              />
            </li>
          ))}
        </ul>
      )}
    </Paged>
  )
}

function Paste({
  text,
  change,
  read,
}: {
  text: string
  change: (text: string) => void
  read: ReturnType<typeof readPasted>
}) {
  const { t } = usePage()
  const { unread } = read
  return (
    <div className="dc-paste">
      <TextArea
        label={t('dcPasteLabel')}
        placeholder={t('dcPasteExample')}
        rows={10}
        value={text}
        change={change}
        describedBy="dc-paste-hint"
        invalid={unread.length > 0}
      />
      <p id="dc-paste-hint" className={'sub' + (unread.length ? ' bad' : '')}>
        {unread.length
          ? t('dcPasteUnread', {
              count: unread.length,
              names: unread.slice(0, 3).join(', ') + (unread.length > 3 ? ' …' : ''),
            })
          : t('dcPasteHint')}
      </p>
    </div>
  )
}
