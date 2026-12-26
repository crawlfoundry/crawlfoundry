import { directPayer } from './visibility-payer.ts'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { AutomationSchedule } from '@crawlfoundry/contracts/automation'
import { isAppProvider, visibilityRunCents } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import { Button, Check, Dialog, Field, Segments, Select } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { automationApi, siteAccess } from './automation-api.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import { providerName } from './visibility-run-lines.tsx'
import {
  amountText,
  missingProviders,
  price,
  startDraft,
  type Draft,
} from './visibility-schedule-plan.ts'
import './visibility-schedule.css'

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
  const command = useCommand()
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

function Questions({ page, draft, change }: Form) {
  const { t } = usePage()
  return (
    <section>
      <h3>{t('vsQuestions')}</h3>
      <Segments<'all' | 'chosen'>
        label={t('vsQuestions')}
        value={draft.all ? 'all' : 'chosen'}
        options={[
          { value: 'all', label: t('vsAll', { count: page.questions.length }) },
          { value: 'chosen', label: t('vsChoose') },
        ]}
        change={(value) => change({ all: value === 'all' })}
      />
      {draft.all ? (
        <div className="vs-row vs-new">
          <Check label={t('vsAddNew')} checked={draft.addNew} change={(addNew) => change({ addNew })} />
        </div>
      ) : (
        <div className="vs-list" role="group" aria-label={t('vsChooseQuestions')}>
          {page.questions.map((q) => (
            <div key={q.prompt} className="vs-row">
              <Check
                label={q.text}
                checked={draft.chosen.includes(q.prompt)}
                change={() => change({ chosen: toggled(draft.chosen, q.prompt) })}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

// Where an answer comes from decides what it is worth.
type Provider = VisibilitySchedulePage['offers'][number]['provider']
const isGoogle = (p: Provider) => p === 'google_ai_overview' || p === 'google_ai_mode'
const origins = [
  { title: 'vsApps', note: 'vsAppsNote', has: isAppProvider },
  { title: 'vsOriginGoogle', note: 'vsGoogleNote', has: isGoogle },
  {
    title: 'vsModels',
    note: 'vsModelsNote',
    has: (p: Provider) => !isAppProvider(p) && !isGoogle(p),
  },
] as const

function Providers({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const { questions } = price(draft, page)
  const { paused } = missingProviders(page)
  return (
    <section>
      <h3>{t('vsProviders')}</h3>
      {origins.map(({ title, note, has }) => {
        const offers = page.offers.filter((offer) => has(offer.provider))
        const unpriced = paused.filter(has)
        if (!offers.length && !unpriced.length) return null
        return (
          <div key={title} className="vs-origin" role="group" aria-label={t(title)}>
            <p>
              <strong>{t(title)}</strong> <span className="sub">{t(note)}</span>
            </p>
            {offers.map((offer) => {
              const app = isAppProvider(offer.provider)
              const locked = page.locked.some((p) => p === offer.provider)
              const checked = draft.providers.includes(offer.provider)
              const { estimated, whole } = visibilityRunCents([offer], questions)
              return (
                <div key={offer.provider} className="vs-row">
                  <Check
                    label={providerName(offer.provider)}
                    note={locked ? t('vsAppLocked') : app ? t('vsAppWait') : offer.model}
                    checked={checked}
                    disabled={locked}
                    change={() => change({ providers: toggled(draft.providers, offer.provider) })}
                  />
                  <span className={checked ? 'vs-number' : 'vs-number sub'}>
                    {whole ? t('vsAbout', { amount: euro(estimated, locale) }) : t('vsFree')}
                  </span>
                </div>
              )
            })}
            {unpriced.map((provider) => (
              <div key={provider} className="vs-row">
                <Check
                  label={providerName(provider)}
                  note={t('vsPriceMissing')}
                  checked={draft.providers.includes(provider)}
                  change={() => change({ providers: toggled(draft.providers, provider) })}
                />
                <span className="vs-number sub">–</span>
              </div>
            ))}
          </div>
        )
      })}
    </section>
  )
}

const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`)

function Rhythm({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const { endDate, whole } = price(draft, page)
  // 5 January 2026 was a Monday.
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  const times = hours.includes(draft.time) ? hours : [...hours, draft.time].sort()
  return (
    <section>
      <h3>{t('vsTime')}</h3>
      <div className="auto-form-row">
        <span>{t('vsRhythm')}</span>
        <Segments<Draft['frequency']>
          label={t('vsRhythm')}
          value={draft.frequency}
          options={[
            { value: 'daily', label: t('autoFreqDaily') },
            { value: 'weekly', label: t('autoFreqWeekly') },
            { value: 'monthly', label: t('autoFreqMonthly') },
          ]}
          change={(frequency) => change({ frequency })}
        />
      </div>
      <div className="auto-form-row">
        <span>{t('vsStart')}</span>
        <div className="auto-form-pair">
          {draft.frequency === 'weekly' && (
            <Select
              label={t('vsWeekday')}
              value={String(draft.weekday)}
              options={[1, 2, 3, 4, 5, 6, 7].map((day) => ({
                value: String(day),
                label: weekday.format(Date.UTC(2026, 0, 4 + day)),
              }))}
              change={(day) => change({ weekday: Number(day) })}
            />
          )}
          {draft.frequency === 'monthly' && (
            <Select
              label={t('vsMonthDay')}
              value={String(draft.monthDay)}
              options={Array.from({ length: 28 }, (_, i) => ({
                value: String(i + 1),
                label: `${i + 1}.`,
              }))}
              change={(day) => change({ monthDay: Number(day) })}
            />
          )}
          <Select
            label={t('vsStartTime')}
            value={draft.time}
            options={times.map((time) => ({ value: time, label: t('vsFrom', { time }) }))}
            change={(time) => change({ time })}
          />
        </div>
      </div>
      <div className="auto-form-row">
        <span aria-hidden="true">{t('vsEnd')}</span>
        <Field
          type="date"
          label={t('vsEnd')}
          value={endDate}
          optional={!whole}
          change={(value) => change({ endDate: value })}
        />
      </div>
    </section>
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
    <div className="vs-item">
      <span aria-hidden="true">{label}</span>
      <span className="vs-euro">
        <Field type="text" label={label} value={value} maxLength={8} change={change} />€
      </span>
    </div>
  )
}

function Receipt({ page, draft, change }: Form) {
  const { t, locale } = usePage()
  const p = price(draft, page)
  const apps = p.lines.some((line) => isAppProvider(line.provider))
  function hint() {
    if (p.problem)
      return (
        <p className="vs-bad" role="alert">
          {t(p.problem.label, { amount: euro(p.problem.cents ?? 0, locale) })}
        </p>
      )
    // The apps have their own sentence below, because they are charged without a text too.
    if (!draft.all || !draft.addNew) return apps ? null : <p className="sub">{t('vsOnlyDelivered')}</p>
    return <p className="sub">{p.room ? t('vsRoom', { count: p.room }) : t('vsNoRoom')}</p>
  }
  return (
    <div className="vs-receipt">
      <div className="vs-item">
        <span>{t('vsProduct', { questions: p.questions, providers: p.lines.length })}</span>
        <span className="vs-number">{t('vsScopeAnswers', { count: p.answers })}</span>
      </div>
      <div className="vs-item vs-large">
        <span>{t('vsExpected')}</span>
        <strong className="vs-number">{euro(p.estimated, locale)}</strong>
      </div>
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
      <div className="vs-item">
        <span>{t('vsPayer')}</span>
        <span>
          {page.payer === 'operator'
            ? t(directPayer(p.lines, 'vsOperator'))
            : page.availableCents === null
              ? t('vsWalletHidden')
              : t('vsWallet', { amount: euro(page.availableCents, locale) })}
        </span>
      </div>
      {!p.problem && p.covered < p.runs && (
        <p className="vs-warn">{t('vsMonthReach', { count: p.covered, total: p.runs })}</p>
      )}
      {hint()}
      {apps && <p className="sub">{t('vsAppsPaid')}</p>}
    </div>
  )
}

// Everything in one window: the choice on the left, the price with one approval on the right.
export function ScheduleSetup({
  page,
  prompt,
  close,
}: {
  page: VisibilitySchedulePage
  // The question the window was opened from.
  prompt?: string
  close: () => void
}) {
  const { t, locale } = usePage()
  const { schedule } = page
  const [draft, set] = useState(() => startDraft(page, prompt))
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
      ...(schedule?.state === 'ended' && { state: 'active' as const }),
    })
  }
  return createPortal(
    <Dialog
      title={t(schedule ? 'vsChange' : 'vsSetUp')}
      close={() => {
        if (!pending) close()
      }}
      closeLabel={t('close')}
      dismissible
    >
      <div className="vs-setup">
        <div className="vs-choice">
          <Questions {...form} />
          <Providers {...form} />
          <Rhythm {...form} />
        </div>
        <section className="vs-side">
          <h3>{t('vsPrice')}</h3>
          <Receipt {...form} />
          {!schedule && !!page.plans.length && <p>{t('vsPlansEnd')}</p>}
          {problem}
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'check'}
            disabled={!!p.problem || pending || retryable}
            onClick={confirm}
          >
            {p.whole
              ? t(schedule ? 'vsConfirmChange' : 'vsConfirm', { amount: euro(p.monthCents, locale) })
              : t(schedule ? 'autoSaveSchedule' : 'vsSetUp')}
          </Button>
        </section>
      </div>
    </Dialog>,
    document.body,
  )
}
