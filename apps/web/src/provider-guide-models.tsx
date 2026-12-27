import { useState, useSyncExternalStore } from 'react'
import { ExchangeRate, type ProviderModel } from '@crawlfoundry/contracts/provider-settings'
import {
  Button,
  Check,
  DataTable,
  Field,
  GuideAmount,
  GuideLine,
  GuideList,
  GuideNote,
  GuidePick,
  GuideResult,
  GuideTools,
  Loading,
  Pager,
  Radio,
  Select,
  State,
  type Column,
} from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import type { GuideAnswer } from './guide-fields.tsx'
import type { GuidePage } from './guide-flow.tsx'
import type { Locale, Translate } from './messages.ts'
import { pagerText } from './overview-pager.ts'
import { MakerMark } from './program-marks.tsx'
import { useModelList, type ProviderAccess } from './provider-setup.tsx'
import { cents, isDefaultModel, limitOf, storedDraft, wholeEuro } from './provider-store.ts'

const most = 8
const recent = 21 * 24 * 60 * 60 * 1000
type Sort = { column: 'name' | 'price'; descending: boolean }
type Edit = { models?: readonly string[]; month?: string; rate?: string }

// How many rows fit into the window of a guided setup, whose size is fixed (guide-dialog.css).
const row = 46
const headAndPages = 81
function subscribe(changed: () => void) {
  addEventListener('resize', changed)
  return () => removeEventListener('resize', changed)
}
const heightNow = () =>
  innerWidth <= 690 ? -Math.min(760, innerHeight - 20) : Math.min(560, innerHeight - 28)
function useRows(extra: number) {
  const height = useSyncExternalStore(subscribe, heightNow)
  // On a phone the list shares the window with everything else. Each extra line costs it a row.
  const room = height < 0 ? -height - 414 - extra * 50 : height - 52
  return Math.min(7, Math.max(2, Math.floor((room - headAndPages) / row)))
}

export function priceText(t: Translate, locale: Locale, eur: string) {
  const value = Number(eur) * 100
  const digits = value >= 9.95 ? 0 : 1
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return t('gvCents', { amount: value < 0.05 ? '< ' + number.format(0.1) : number.format(value) })
}

// Which models may answer and which one does so by itself. The recommended one is chosen from the
// start, everything else is one click away.
export function useModelPage(access: ProviderAccess) {
  const { t, locale, item, kind, on, stepOf, save } = access
  const { list, update, router } = useModelList(access)
  const [edit, setEdit] = useState<Edit>({})
  const [query, setQuery] = useState('')
  const [maker, setMaker] = useState('')
  const [mine, setMine] = useState(false)
  const [at, setAt] = useState(1)
  const [sort, setSort] = useState<Sort>()
  const [details, setDetails] = useState(false)
  const [answer, setAnswer] = useState<GuideAnswer>()
  const [wrong, setWrong] = useState<'month' | 'rate'>()

  const every = list.data?.models ?? []
  const known = (model: string) => every.find((entry) => entry.model === model)
  const nameOf = (model: string) => known(model)?.name ?? model
  const stored = storedDraft(kind, item)
  const best = every.find((entry) => entry.recommended)
  // Until somebody has chosen, the recommendation of the current list counts.
  const start = !on && best && isDefaultModel(kind, stored.models) ? [best.model] : stored.models
  const chosen = edit.models ?? start
  const [standard = ''] = chosen
  const month = edit.month ?? (limitOf(item, 'monthly') ? stored.month : '20')
  const rate = edit.rate ?? stored.rate
  const full = chosen.length >= most
  function change(next: Edit) {
    setEdit({ ...edit, ...next })
    setAnswer(undefined)
    setWrong(undefined)
  }
  const toggle = (model: string) => {
    if (!chosen.includes(model)) return full ? undefined : change({ models: [...chosen, model] })
    if (chosen.length > 1) change({ models: chosen.filter((other) => other !== model) })
  }
  const lead = (model: string) => {
    if (chosen.includes(model) || !full)
      change({ models: [model, ...chosen.filter((other) => other !== model)] })
  }

  const old = chosen.map(known).find((entry) => entry && entry.state !== 'offered' && entry.successor)
  const next = old?.successor ? known(old.successor) : undefined
  const main = known(standard)
  const limit =
    list.data?.via === 'openrouter' && router ? (limitOf(router, 'monthly') ?? 0) : cents(month)
  const high = limit > 0 && !!main?.maximumEur && Math.round(Number(main.maximumEur) * 100) > limit
  const note = answer || (old && next) || high || (main && !main.maximumEur)
  const size = useRows((note ? 1 : 0) + (details ? 1 : 0))

  async function apply() {
    const bad = cents(month) <= 0 ? 'month' : !validRate(rate) ? 'rate' : undefined
    setWrong(bad)
    if (bad === 'rate') setDetails(true)
    if (bad) {
      const label = bad === 'month' ? 'gvAmountWrong' : 'gvRateWrong'
      setAnswer({ state: 'bad', say: <strong>{t(label)}</strong> })
      return false
    }
    const result = await save({ models: [...chosen], month, rate })
    // Stored is stored, also while the account itself still lacks something.
    if (result.state === 'bad' && !result.reason) {
      setAnswer(result)
      return false
    }
    setEdit({})
    setAnswer(undefined)
    return true
  }

  const words = query.toLowerCase().split(/\s+/)
  const shown = ordered(
    every.filter(
      (entry) =>
        (entry.state === 'offered' || start.includes(entry.model) || chosen.includes(entry.model)) &&
        words.every((word) =>
          `${entry.name} ${entry.maker} ${entry.model}`.toLowerCase().includes(word),
        ) &&
        (!maker || entry.maker === maker) &&
        (!mine || chosen.includes(entry.model)),
    ),
    start,
    sort,
    locale,
  )
  const pages = Math.max(1, Math.ceil(shown.length / size))
  const page = Math.min(at, pages)
  const rows = shown.slice((page - 1) * size, page * size)
  const makers = [...new Set(every.map((entry) => entry.maker))].toSorted((a, b) => a.localeCompare(b))
  const clear = () => {
    setQuery('')
    setMaker('')
    setMine(false)
  }

  const columns: Column<ProviderModel>[] = [
    {
      id: 'use',
      title: '',
      header: <span className="sr">{t('gvUseHead')}</span>,
      mobile: true,
      display: ({ model, name }) => {
        const used = chosen.includes(model)
        return (
          <Check
            label={t('gvUse', { name })}
            hiddenLabel
            checked={used}
            disabled={used ? chosen.length === 1 : full}
            change={() => toggle(model)}
          />
        )
      },
    },
    {
      id: 'name',
      title: t('gvModel'),
      mobile: true,
      sort: ({ name }) => name,
      display: (entry) => (
        <GuidePick
          mark={<MakerMark maker={entry.maker} />}
          name={entry.name}
          note={<Note entry={entry} t={t} locale={locale} nameOf={nameOf} />}
        />
      ),
    },
    {
      id: 'price',
      title: t('gvPerAnswer'),
      sortLabel: t('gvPerAnswerHint'),
      mobile: true,
      numeric: true,
      sort: ({ typicalEur }) => Number(typicalEur),
      display: ({ typicalEur, maximumEur }) =>
        typicalEur ? (
          <span
            title={maximumEur ? t('gvAtMost', { amount: priceText(t, locale, maximumEur) }) : undefined}
          >
            {priceText(t, locale, typicalEur)}
          </span>
        ) : (
          t('gvNoPrice')
        ),
    },
    {
      id: 'default',
      title: t('gvStandard'),
      mobile: true,
      display: ({ model, name }) => (
        <Radio
          label={t('gvStandardOf', { name })}
          hiddenLabel
          name="guide-standard"
          checked={model === standard}
          change={() => lead(model)}
        />
      ),
    },
  ]

  const table = list.data ? (
    <GuideList
      pager={
        shown.length > size && (
          <Pager
            compact
            page={page}
            pageSize={size}
            total={shown.length}
            change={({ page: to }) => setAt(to)}
            text={{
              ...pagerText(t, locale),
              range: (from, to, total) => t('gvRange', { from, to, total }),
            }}
          />
        )
      }
    >
      <DataTable<ProviderModel>
        caption={t('gvModels')}
        rows={rows}
        columns={columns}
        identify={({ model }) => model}
        pick={({ model }) => toggle(model)}
        serverSort={{
          column: sort?.column ?? '',
          descending: sort?.descending ?? false,
          change: (column, descending) => {
            if (column === 'name' || column === 'price') setSort({ column, descending })
            setAt(1)
          },
        }}
        empty={
          <p>
            {t('gvNoModel')}{' '}
            <Button variant="link" onClick={clear}>
              {t('gvClear')}
            </Button>
          </p>
        }
      />
    </GuideList>
  ) : (
    <GuideList>
      {list.isError ? (
        <State
          kind="error"
          title={t(errorLabel(list.error))}
          action={
            <Button
              icon="refresh"
              onClick={() => {
                list.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      ) : (
        <Loading label={t('loading')} />
      )}
    </GuideList>
  )
  const { fetchedAt, problem } = list.data ?? {}
  const refreshed = () => {
    const { error } = update
    if (error instanceof RequestError && error.code === 'rate_limited') return t('prvModelsWait')
    if (error) return t(errorLabel(error))
    if (problem) return t('prvModelsFailed', { reason: t(`prvOutcome_${problem}`) })
    return fetchedAt ? t('gvListFrom', { date: dayText(fetchedAt, locale) }) : t('prvModelsBuiltIn')
  }
  const priced = (entry: ProviderModel) => entry.typicalEur && priceText(t, locale, entry.typicalEur)

  return {
    done: on && stepOf('models')?.state === 'done',
    fact: on
      ? t('gvModelsFact', {
          name: nameOf(stored.models[0] ?? ''),
          limit: wholeEuro(stored.month, locale),
        })
      : t('gvNotOn'),
    page: (changing: boolean): GuidePage => ({
      title: t('gvModelsTitle'),
      why: t('gvModelsWhy'),
      changed: t('gvModelsLater'),
      list: true,
      entered: Object.keys(edit).length > 0,
      before: { label: t(changing ? 'gvApply' : 'gdSwitchOn'), run: apply },
      picture: () => table,
      // A handful of models needs no search.
      body: () =>
        every.length > 7 ? (
          <GuideTools>
            <Field
              label={t('gvModelSearch')}
              value={query}
              change={(value) => {
                setQuery(value)
                setAt(1)
              }}
            />
            <Select
              label={t('gvMaker')}
              value={maker}
              options={[
                { value: '', label: t('gvAllMakers') },
                ...makers.map((value) => ({ value, label: value })),
              ]}
              change={(value) => {
                setMaker(value)
                setAt(1)
              }}
            />
            <Button
              aria-pressed={mine}
              onClick={() => {
                setMine(!mine)
                setAt(1)
              }}
            >
              {t('gvChosen', { count: chosen.length })}
            </Button>
          </GuideTools>
        ) : null,
      below: (
        <>
          {answer ? (
            <GuideResult state={answer.state}>{answer.say}</GuideResult>
          ) : old && next ? (
            <GuideNote
              action={
                <Button
                  onClick={() =>
                    change({
                      models: [
                        ...new Set(chosen.map((model) => (model === old.model ? next.model : model))),
                      ],
                    })
                  }
                >
                  {t('gvSwapDo')}
                </Button>
              }
            >
              {priced(old) && priced(next)
                ? t('gvSwapPrice', {
                    old: old.name,
                    name: next.name,
                    now: priced(next) || '',
                    before: priced(old) || '',
                  })
                : t('gvSwap', { old: old.name, name: next.name })}
            </GuideNote>
          ) : (
            (high || (main && !main.maximumEur)) && (
              <GuideNote>{t(high ? 'prvOverMonth' : 'prvAwaitPrice')}</GuideNote>
            )
          )}
          <GuideLine>
            <GuideAmount
              label={t('gvMonthField')}
              before={t('gvAtMostMonth')}
              unit="€"
              after={t('gvPerMonth')}
              name="guide-month"
              value={month}
              invalid={wrong === 'month'}
              onChange={(event) => change({ month: event.target.value })}
            />
            {!details && (
              <Button variant="ghost" aria-expanded={false} onClick={() => setDetails(true)}>
                {t('gvDetails')}
              </Button>
            )}
          </GuideLine>
          {details && (
            <GuideLine>
              <GuideAmount
                label={t('prvRate')}
                before={t('gvDollar')}
                unit="€"
                name="guide-rate"
                value={locale === 'de' ? rate.replace('.', ',') : rate}
                invalid={wrong === 'rate'}
                onChange={(event) => change({ rate: event.target.value })}
              />
              <Button
                variant="ghost"
                icon={update.isPending ? 'loading' : 'refresh'}
                title={t('prvModelsUpdate')}
                disabled={update.isPending}
                onClick={() => update.mutate()}
              >
                {refreshed()}
              </Button>
            </GuideLine>
          )}
        </>
      ),
    }),
  }
}

export const validRate = (value: string) =>
  ExchangeRate.safeParse(value.trim().replace(',', '.')).success
const dayText = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(at)

// The second line of a model: what speaks for or against it, else who makes it.
function Note({
  entry: { recommended, state, successor, maker, createdAt },
  t,
  locale,
  nameOf,
}: {
  entry: ProviderModel
  t: Translate
  locale: Locale
  nameOf: (model: string) => string
}) {
  if (state !== 'offered')
    return (
      <span className="late">
        {successor ? t('gvReplacedBy', { name: nameOf(successor) }) : t('prvNotOffered')}
      </span>
    )
  if (recommended) return t('scRecommended')
  return (
    <>
      {maker}
      {createdAt !== null && Date.now() - createdAt < recent && (
        <em>, {t('gvNewSince', { date: dayText(createdAt, locale) })}</em>
      )}
    </>
  )
}

// What is in use stays on top, then the recommendation, then the newest.
function ordered(
  rows: ProviderModel[],
  start: readonly string[],
  sort: Sort | undefined,
  locale: Locale,
) {
  const rank = ({ model, recommended }: ProviderModel) => {
    const index = start.indexOf(model)
    return index >= 0 ? index : recommended ? most : most + 1
  }
  const byUse = (a: ProviderModel, b: ProviderModel) =>
    rank(a) - rank(b) || (b.createdAt ?? 0) - (a.createdAt ?? 0)
  if (!sort) return rows.toSorted(byUse)
  const way = sort.descending ? -1 : 1
  return rows.toSorted((a, b) =>
    sort.column === 'name'
      ? way * a.name.localeCompare(b.name, locale)
      : // Without a price it stays at the end in both directions.
        Number(!a.typicalEur) - Number(!b.typicalEur) ||
        way * (Number(a.typicalEur) - Number(b.typicalEur)) ||
        byUse(a, b),
  )
}
