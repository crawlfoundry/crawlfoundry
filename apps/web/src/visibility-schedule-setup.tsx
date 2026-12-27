import { useState } from 'react'
import { WeekdayNumber, type AutomationSchedule } from '@crawlfoundry/contracts/automation'
import {
  isAppProvider,
  visibilityRunCents,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { Check, Field, Segments, Select, StepDialog } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { directPayer } from './visibility-payer.ts'
import { nameOf } from './visibility-run-lines.tsx'
import {
  amountText,
  missingProviders,
  price,
  priceChanged,
  startDraft,
  type Draft,
} from './visibility-schedule-plan.ts'

type Form = {
  page: VisibilitySchedulePage
  draft: Draft
  change: (part: Partial<Draft>) => void
}

const toggled = <T,>(list: readonly T[], item: T) =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item]

// Saves the schedule. The server checks the prices again and stores what was agreed.
export function useSaveSchedule(page: VisibilitySchedulePage, done: () => void) {
  const { data, site, t } = usePage()
  const command = useCommand('visibility-plan')
  function save(input: Parameters<typeof automationApi.update>[4]) {
    const { session } = data.identity
    const access = siteAccess(data.sites, site.workspaceId)
    const { schedule } = page
    command.run<AutomationSchedule>(
      () =>
        schedule
          ? automationApi.update(session, access, site.workspaceId, schedule.id, {
              ...input,
              version: schedule.version,
            })
          : automationApi.create(session, access, site.workspaceId, {
              ...input,
              toolKind: 'visibility',
              name: `${t('autoToolVisibility')} · ${site.domain}`,
              scope: input.scope!,
              rhythm: input.rhythm!,
              state: 'active',
            }),
      done,
    )
  }
  return { ...command, save }
}

const perPage = 6
function Questions({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const [text, find] = useState('')
  const [at, turn] = useState(1)
  const words = text.trim().toLocaleLowerCase(locale)
  const found = page.questions.filter((q) => q.text.toLocaleLowerCase(locale).includes(words))
  const last = Math.max(1, Math.ceil(found.length / perPage))
  const shown = Math.min(at, last)
  return (
    <>
      <Segments<'all' | 'chosen'>
        label={t('vsQuestions')}
        value={draft.all ? 'all' : 'chosen'}
        options={[
          { value: 'all', label: t('kvAllQuestions', { count: page.questions.length }) },
          { value: 'chosen', label: t('vsChoose') },
        ]}
        change={(value) => change({ all: value === 'all' })}
      />
      {draft.all ? (
        <Check label={t('vsAddNew')} checked={draft.addNew} change={(addNew) => change({ addNew })} />
      ) : (
        <>
          {page.questions.length > perPage && (
            <Field
              type="search"
              label={t('kvFind')}
              placeholder={t('kvFind')}
              maxLength={200}
              value={text}
              change={(next) => {
                find(next)
                turn(1)
              }}
            />
          )}
          <ul className="kv-pick" aria-label={t('vsChooseQuestions')}>
            {found.slice((shown - 1) * perPage, shown * perPage).map((q) => (
              <li key={q.prompt}>
                <Check
                  label={q.text}
                  checked={draft.chosen.includes(q.prompt)}
                  change={() => change({ chosen: toggled(draft.chosen, q.prompt) })}
                />
              </li>
            ))}
            {!found.length && <li className="sub">{t('kvNoHits')}</li>}
          </ul>
          <Pages page={shown} total={found.length} limit={perPage} change={turn} />
        </>
      )}
    </>
  )
}

// Where an answer comes from decides what it is worth.
const originOf = (provider: VisibilityProvider) =>
  isAppProvider(provider)
    ? 'vsApps'
    : provider === 'google_ai_overview' || provider === 'google_ai_mode'
      ? 'vsOriginGoogle'
      : 'vsModels'

function Assistants({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const { questions } = price(draft, page)
  const unpriced = missingProviders(page).paused
  const apps = draft.providers.some(isAppProvider)
  return (
    <>
      <ul className="kv-pick" aria-label={t('kvAssistants')}>
        {page.offers.map((offer) => {
          const locked = page.locked.some((p) => p === offer.provider)
          const checked = draft.providers.includes(offer.provider)
          const { estimated, whole } = visibilityRunCents([offer], questions)
          return (
            <li key={offer.provider}>
              <Check
                label={nameOf(offer.provider)}
                note={t(locked ? 'vsAppLocked' : originOf(offer.provider))}
                checked={checked}
                disabled={locked}
                change={() => change({ providers: toggled(draft.providers, offer.provider) })}
              />
              <span className={checked ? undefined : 'sub'} title={offer.model}>
                {whole ? t('vsAbout', { amount: euro(estimated, locale) }) : t('vsFree')}
              </span>
            </li>
          )
        })}
        {unpriced.map((provider) => (
          <li key={provider}>
            <Check
              label={nameOf(provider)}
              note={t('vsPriceMissing')}
              checked={draft.providers.includes(provider)}
              change={() => change({ providers: toggled(draft.providers, provider) })}
            />
            <span className="sub">–</span>
          </li>
        ))}
      </ul>
      {!page.offers.length && <p className="sub">{t('vsNoOffers')}</p>}
      {apps && <p className="sub">{t('vsAppsPaid')}</p>}
    </>
  )
}

const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`)

function Rhythm({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const { endDate, whole } = price(draft, page)
  // 5 January 2026 was a Monday.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  const savedDay = page.schedule?.rhythm.monthDay
  const times = hours.includes(draft.time) ? hours : [...hours, draft.time].sort()
  return (
    <div className="kv-rhythm">
      <Select<Draft['frequency']>
        label={t('vsRhythm')}
        value={draft.frequency}
        options={[
          { value: 'daily', label: t('autoFreqDaily') },
          { value: 'weekly', label: t('autoFreqWeekly') },
          { value: 'monthly', label: t('autoFreqMonthly') },
        ]}
        change={(frequency) => change({ frequency })}
      />
      {draft.frequency === 'monthly' ? (
        <Select
          label={t('vsMonthDay')}
          value={String(draft.monthDay)}
          options={[
            ...Array.from({ length: 28 }, (_, i) => i + 1),
            ...(savedDay && savedDay > 28 ? [savedDay] : draft.monthDay > 28 ? [draft.monthDay] : []),
          ].map((day) => ({ value: String(day), label: day + '.' }))}
          change={(day) => change({ monthDay: Number(day) })}
        />
      ) : (
        <Select
          label={t('vsWeekday')}
          disabled={draft.frequency === 'daily'}
          value={draft.weekdays.join(',')}
          options={[
            ...(draft.weekdays.length > 1 ? [draft.weekdays] : []),
            ...[1, 2, 3, 4, 5, 6, 7].map((day) => [day]),
          ].map((days) => ({
            value: days.join(','),
            label: days.map((day) => weekday.format(Date.UTC(2026, 0, 4 + day))).join(', '),
          }))}
          change={(days) =>
            change({ weekdays: days.split(',').map((day) => WeekdayNumber.parse(Number(day))) })
          }
        />
      )}
      <Select
        label={t('vsStartTime')}
        value={draft.time}
        options={times.map((time) => ({ value: time, label: t('vsFrom', { time }) }))}
        change={(time) => change({ time })}
      />
      <Field
        type="date"
        label={t('vsEnd')}
        value={endDate}
        optional={!whole}
        change={(value) => change({ endDate: value })}
      />
    </div>
  )
}

function Amount({
  label,
  value,
  change,
}: {
  label: string
  value: string
  change: (v: string) => void
}) {
  return (
    <div className="kv-amount">
      <Field type="text" label={label} value={value} maxLength={8} change={change} />
      <span aria-hidden="true">€</span>
    </div>
  )
}

function Limits({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const p = price(draft, page)
  const payer =
    page.payer === 'operator'
      ? t(directPayer(p.lines, 'vsOperator'))
      : page.availableCents === null
        ? t('vsWalletHidden')
        : t('vsWallet', { amount: euro(page.availableCents, locale) })
  return (
    <>
      <p className="kv-expected">
        <span>
          {t('vsExpected')}
          <small className="sub">
            {t('vsProduct', { questions: p.questions, providers: p.lines.length })} ={' '}
            {t('vsScopeAnswers', { count: p.answers })}
          </small>
        </span>
        <strong>{euro(p.estimated, locale)}</strong>
      </p>
      <div className="kv-rhythm three">
        <Amount
          label={t('vsRunCap')}
          value={draft.runCap === '' ? amountText(p.suggested) : draft.runCap}
          change={(runCap) => change({ runCap })}
        />
        <Amount
          label={t('vsMonthCap')}
          value={draft.monthCap === '' ? amountText(p.monthCents) : draft.monthCap}
          change={(monthCap) => change({ monthCap })}
        />
        {p.totalCents !== null && (
          <Amount
            label={t('vsTotalUntil', { date: formatDay(p.endDate, locale) })}
            value={draft.totalCap === '' ? amountText(p.totalCents) : draft.totalCap}
            change={(totalCap) => change({ totalCap })}
          />
        )}
      </div>
      {p.problem ? (
        <p className="kv-bad" role="alert">
          {t(p.problem.label, { amount: euro(p.problem.cents ?? 0, locale) })}
        </p>
      ) : p.covered < p.runs ? (
        <p className="kv-warn">{t('vsMonthReach', { count: p.covered, total: p.runs })}</p>
      ) : (
        <p className="sub">
          {draft.all && draft.addNew
            ? p.room
              ? t('vsRoom', { count: p.room })
              : t('vsNoRoom')
            : t('vsOnlyDelivered')}
        </p>
      )}
      <p className="sub">
        {t('vsPayer')}: {payer}
        {!page.schedule && !!page.plans.length && ' · ' + t('vsPlansEnd')}
      </p>
    </>
  )
}

// What is measured, by whom, and when with one approval of the price.
export function ScheduleSetup({
  page,
  assistants,
  close,
}: {
  page: VisibilitySchedulePage
  // Those of the website. A new schedule starts with them.
  assistants: readonly VisibilityProvider[]
  close: () => void
}) {
  const { t, locale } = usePage()
  const { schedule } = page
  const [draft, set] = useState(() => startDraft(page, assistants))
  const { save, pending, retryable, problem } = useSaveSchedule(page, close)
  const change = (part: Partial<Draft>) => set((before) => ({ ...before, ...part }))
  const p = price(draft, page)
  const form = { page, draft, change }

  function confirm() {
    // Without later questions the schedule keeps exactly the questions of today.
    const tracked = draft.all && draft.addNew
    const ids = page.questions
      .map((q) => q.prompt)
      .filter((prompt) => draft.all || draft.chosen.includes(prompt))
    save({
      scope: {
        kind: 'visibility',
        prompts: tracked ? 'tracked' : 'selected',
        ...(!tracked && { promptIds: ids }),
        providers: draft.providers,
      },
      rhythm: p.rhythm,
      capPerRunCents: p.runCents,
      capPerMonthCents: p.monthCents,
      ...(p.totalCents !== null && { capTotalCents: p.totalCents }),
      ...((schedule?.state === 'ended' || priceChanged(page)) && { state: 'active' as const }),
    })
  }
  return (
    <StepDialog
      title={t(schedule ? 'vsChange' : 'vsSetUp')}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      wide
      steps={[
        {
          id: 'what',
          label: t('vsQuestions'),
          ready: p.questions > 0,
          content: <Questions {...form} />,
        },
        {
          id: 'who',
          label: t('kvAssistants'),
          ready: draft.providers.length > 0,
          content: <Assistants {...form} />,
        },
        {
          id: 'when',
          label: t('kvTimeAndPrice'),
          content: (
            <>
              <Rhythm {...form} />
              <Limits {...form} />
              {problem}
            </>
          ),
        },
      ]}
      finish={{
        label: p.whole
          ? t(schedule ? 'vsConfirmChange' : 'vsConfirm', { amount: euro(p.monthCents, locale) })
          : t(schedule ? 'autoSaveSchedule' : 'vsSetUp'),
        icon: 'check',
        ready: !p.problem && !retryable,
        run: confirm,
      }}
    />
  )
}
