import { startTransition, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  ChipInput,
  Dialog,
  Icon,
  Loading,
  Notice,
  PeriodPicker,
  ReadonlyField,
  Segments,
  StepDialog,
  TextArea,
  ToolButton,
} from '@crawlfoundry/ui'
import {
  DocumentId,
  DocumentTitle,
  type ReportChapter,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import {
  chapterLabels,
  chapterSource,
  composeReport,
  defaultReportSettings,
  effectiveBrand,
  recipientLimit,
  reportSources,
  reportText,
  sourceChapters,
  sourceLabels,
  type ReportSettings,
  type DeliverReport,
  type ReportSource as SourceKey,
  type ReportTemplate,
  type TemplateContent,
} from '@crawlfoundry/contracts/shared-reports'
import { RequestError } from './api.ts'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { useSiteOptions } from './site-options.ts'
import { ResultPanel, useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { mailLabels } from './reports-library-messages.ts'
import {
  ConnectRecipients,
  MailMissing,
  MailPeople,
  mailOf,
  reaches,
  reportUrl,
  useMailWay,
  useRecipientEntry,
  type Mail,
  type MailWay,
} from './reports-mail.tsx'
import { periodSteps, defaultStep } from './period.ts'
import { CopyButton } from './program-copy.tsx'
import { rangeOptions } from './period-range.ts'
import { ReportPage } from './shared-reports-document.tsx'
import { publicLinkApi } from './shared-reports-api.ts'
import { deliveryApi, reportApi } from './reports-api.ts'
import { AutomationModal } from './automation-modal.tsx'
import { useWorkspaceSchedules } from './automation-api.ts'
import {
  sourceIcons,
  sourceStatus,
  sourceTargets,
  useSourcePrices,
  useSourceStates,
} from './reports-board.tsx'
import { useReportPeriod, useReportSnapshot } from './reports-readings.tsx'
import { PreviewPages } from './reports-preview.tsx'
import { TemplateChoice, useTemplates } from './reports-templates.tsx'

type Layout = ReportSettings['layout']
export function useBrand() {
  const { site, data } = usePage()
  const api = deliveryApi(data.identity.session, site)
  return useSiteQuery(
    ['report-brand'],
    (signal) => api.brand(signal),
    site.modules?.includes('reports') ?? false,
  )
}

// Everything a report needs, built from stored data only. Also feeds the empty state.
export function useReportDraft(settings: ReportSettings, template?: TemplateContent) {
  const { snapshot, loading, problems } = useReportSnapshot()
  const brand = useBrand()
  const report = snapshot
    ? composeReport(
        snapshot.site,
        snapshot.readings,
        {
          settings,
          ...(template?.intro !== undefined && { intro: template.intro }),
          ...(template?.texts && { texts: template.texts }),
        },
        effectiveBrand(brand.data)?.brand,
      )
    : { title: '', body: null, chapters: [], missing: [] }
  return {
    ...report,
    problems,
    loading: loading || brand.isLoading,
    linksHeld: snapshot?.withheld?.links === 'not_shared',
  }
}

// The data status of the board: stored dates and the chapters of a full report.
export function useSourceStatus() {
  const states = useSourceStates()
  const { locale } = usePage()
  const draft = useReportDraft(defaultReportSettings(locale))
  return sourceStatus(states.states, draft.chapters)
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rs-row">
      <span className="rs-row-label">{label}</span>
      <div className="rs-row-control">{children}</div>
    </div>
  )
}

export function Recipients({
  list,
  change,
  suggestions,
}: {
  list: string[]
  change: (list: string[]) => void
  suggestions: string[]
}) {
  const { t } = usePage()
  const { text, setText, add } = useRecipientEntry(list, change)
  return (
    <ChipInput
      items={list}
      removeLabel={(address) => t('rsRemoveRecipient', { address })}
      remove={(address) => change(list.filter((a) => a !== address))}
      label={t('rsRecipient')}
      value={text}
      change={setText}
      commit={add}
      open={list.length < recipientLimit}
      listId="rs-recipient-suggestions"
    >
      <datalist id="rs-recipient-suggestions">
        {suggestions
          .filter((s) => !list.includes(s))
          .map((s) => (
            <option key={s} value={s} />
          ))}
      </datalist>
      <span className="rs-count">
        {t('rsRecipientCount', { count: list.length, limit: recipientLimit })}
      </span>
    </ChipInput>
  )
}

export function mailState(mail: Mail) {
  if (mail.state !== 'sent') return mail.state
  if (mail.recipients.some((r) => r.state === 'failed')) return 'failed'
  return mail.recipients.some((r) => r.state === 'pending') ? 'pending' : 'sent'
}

// A lost response keeps the original confirmation. Its secret cannot be read back.
export function useReportMail() {
  const { data, site } = usePage()
  const api = reportApi(data.identity.session, site)
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined)
  return async function submit<T>(
    report: Stored['id'],
    input: DeliverReport,
    send: (request: DeliverReport) => Promise<T>,
  ) {
    const key = JSON.stringify([report, input])
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
    const delivery = attempt.current.id
    try {
      const answer = await send({ ...input, delivery })
      attempt.current = undefined
      return { answer } as const
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== 'conflict') throw error
      const { items } = await api.deliveries(report, new AbortController().signal)
      const existing = items.find((m) => m.id === delivery)
      if (!existing) throw error
      attempt.current = undefined
      return {
        previous:
          existing.state === 'planned'
            ? 'rlPlanned'
            : mailLabels[existing.failure ?? mailState(existing)],
      } as const
    }
  }
}

export function useReportPdf(initial = false) {
  const { t, data, site } = usePage()
  const api = reportApi(data.identity.session, site)
  const files = useSiteQuery(['report-files'], (signal) => api.formats(signal))
  const [selected, select] = useState<boolean>()
  const enabled = files.data?.formats.includes('pdf')
  const checked = selected ?? initial
  return {
    field: enabled && (
      <div>
        <Check label={t('rsAttachPdf')} checked={checked} change={select} />
        <p>{t('rsPdfHint')}</p>
      </div>
    ),
    input: enabled && selected !== undefined ? { pdf: selected } : {},
  }
}

// Recipients of the scheduled editions. Each edition goes out with its own link.
function PlanRecipients({
  report,
  initial,
  suggestions,
  close,
  next,
  skip = 'rsLater',
}: {
  report: Stored['id']
  initial: string[]
  suggestions: string[]
  close: () => void
  next: () => void
  skip?: Label
}) {
  const { t, site, data } = usePage()
  const api = deliveryApi(data.identity.session, site)
  const plan = useSiteQuery(['report-plan', report], (signal) => api.plan(report, signal))
  const pdf = useReportPdf(plan.data?.pdf)
  const [list, setList] = useState<string[]>()
  const [note, setNote] = useState<string>()
  const { run, pending, problem, error } = useCommand('report-plan')
  const mail = useMailWay()
  const { learn, way } = mail
  useEffect(() => learn(error), [learn, error])
  const current = list ?? (plan.data?.recipients.length ? plan.data.recipients : initial)
  const text = note ?? plan.data?.note ?? ''
  const connect = way === 'connect'
  const recipients = connect ? (
    <ConnectRecipients list={current} change={setList} mail={mail} gets="rxGetsEach" />
  ) : (
    <Recipients list={current} change={setList} suggestions={suggestions} />
  )
  return (
    <Dialog title={t('rsPlanTitle')} closeLabel={t('close')} close={close}>
      <ResultPanel query={plan.data && way === undefined ? mail.query : plan}>
        {({ canManage, version }) => (
          <div className={connect ? 'stack compact' : 'stack'}>
            <p>{t(canManage ? 'rsPlanText' : 'rsPlanReader')}</p>
            {canManage && (
              <>
                {way === null && <MailMissing mail={mail} waits />}
                {recipients}
                {way === 'smtp' && (
                  <>
                    <TextArea
                      label={t('rsNote')}
                      rows={2}
                      maxLength={2000}
                      value={text}
                      change={setNote}
                    />
                    {pdf.field}
                  </>
                )}
              </>
            )}
            {problem}
            <div className="actions">
              <Button disabled={pending} onClick={next}>
                {t(skip)}
              </Button>
              <Button
                variant="primary"
                icon="clock"
                disabled={!canManage || pending}
                onClick={() =>
                  run(
                    () =>
                      api.savePlan(report, {
                        version,
                        recipients: current,
                        // Connect sends neither, also not what an own mail server took along.
                        ...(connect ? { pdf: false } : pdf.input),
                        note: connect ? null : text.trim() || null,
                      }),
                    next,
                  )
                }
              >
                {t('rsPlanSave')}
              </Button>
            </div>
          </div>
        )}
      </ResultPanel>
    </Dialog>
  )
}

// Delivery of an existing report: recipients and note, then the schedule with its end
// date. Opens from the report detail at any time, not only right after creating.
export function PlanButton({
  report,
  draft = false,
  children,
}: {
  report: Stored['id']
  draft?: boolean
  children?: ReactNode
}) {
  const { t, site, data } = usePage()
  const [step, setStep] = useState<'recipients' | 'schedule'>()
  const schedules = useWorkspaceSchedules(site.workspaceId, site.canStart && step !== undefined)
  const delivery = deliveryApi(data.identity.session, site)
  const suggestions = useSiteQuery(
    ['report-recipients'],
    (signal) => delivery.recipients(signal),
    step !== undefined,
  )
  if (!site.canStart || draft) return children ?? null
  const close = () => setStep(undefined)
  // The schedule form takes its initial values on mount.
  if (step === 'schedule' && (!schedules.data || schedules.isError))
    return (
      <Dialog title={t('rpSchedule')} closeLabel={t('close')} close={close} settled>
        <ResultPanel query={schedules}>{() => null}</ResultPanel>
      </Dialog>
    )
  const existing = schedules.data?.items
    .map((item) => item.automationSchedule)
    .find(
      (item) =>
        item?.toolKind === 'reports' &&
        item.scope.kind === 'reports' &&
        'reportId' in item.scope &&
        item.scope.reportId === report,
    )
  return (
    <>
      {children ? (
        <Button variant="link" title={t('rsPlanEdit')} onClick={() => setStep('recipients')}>
          {children}
        </Button>
      ) : (
        <ToolButton icon="mail" label={t('rsPlanEdit')} onClick={() => setStep('recipients')} />
      )}
      {step === 'recipients' && (
        <PlanRecipients
          report={report}
          initial={[]}
          suggestions={suggestions.data ?? []}
          close={close}
          next={() => setStep('schedule')}
          skip="rsPlanNext"
        />
      )}
      {step === 'schedule' && (
        <AutomationModal
          workspaceId={site.workspaceId}
          domain={site.domain}
          toolKind="reports"
          reportId={report}
          existing={existing ?? null}
          close={close}
          saved={close}
        />
      )}
    </>
  )
}

// The dialog opens on the click itself. Building the draft from every stored source can
// take a moment with much data, so it renders afterwards as an interruptible transition
// and the click never waits for it.
export function CreateReportModal({ close }: { close: () => void }) {
  const { t } = usePage()
  const options = useSiteOptions()
  const [ready, setReady] = useState(false)
  useEffect(() => startTransition(() => setReady(true)), [])
  if (!ready || !options.data || options.isError)
    return (
      <Dialog title={t('rpCreate')} closeLabel={t('close')} close={close}>
        <div className="rs-opening">
          <ResultPanel query={options}>{() => <Loading label={t('loading')} />}</ResultPanel>
        </div>
      </Dialog>
    )
  return <CreateReportForm close={close} manage={options.data.canManage} />
}

function CreateReportForm({ close, manage }: { close: () => void; manage: boolean }) {
  const { t, locale, site, data, search, go, openSite } = usePage()
  const [settings, setSettings] = useState(() => defaultReportSettings(locale))
  const { theme, depth, layout } = settings
  const choose = (patch: Partial<ReportSettings>) => setSettings((s) => ({ ...s, ...patch }))
  // The dialog arranges whole sources. A chapter follows its source.
  const [order, setOrder] = useState<SourceKey[]>(reportSources)
  const chosen = (key: SourceKey) => settings.chapters.some((c) => sourceChapters[key].includes(c))
  const pick = (list: SourceKey[], keep: (key: SourceKey) => readonly ReportChapter[]) =>
    choose({
      chapters: [...settings.chapters.filter((c) => c === 'summary'), ...list.flatMap(keep)],
    })
  const kept = (key: SourceKey) => settings.chapters.filter((c) => sourceChapters[key].includes(c))
  const [note, setNote] = useState('')
  const [mode, setMode] = useState<'mail' | 'link'>('mail')
  const [recipients, setRecipients] = useState<string[]>([])
  const [saved, setSaved] = useState<Stored>()
  const submitMail = useReportMail()
  const mail = useMailWay(manage)
  const { learn, way } = mail
  const pdf = useReportPdf()
  const [result, setResult] = useState<Result>()
  const [planning, setPlanning] = useState<'recipients' | 'schedule'>()
  const templates = useTemplates()
  const [template, setTemplate] = useState<ReportTemplate>()
  function start(from: ReportTemplate | undefined) {
    setTemplate(from)
    if (!from) return
    setSettings(from.settings)
    const sources = from.settings.chapters.flatMap((chapter) => chapterSource(chapter) ?? [])
    setOrder([...new Set([...sources, ...reportSources])])
  }
  const draft = useReportDraft(settings, template)
  const states = useSourceStates()
  const status = sourceStatus(states.states, draft.chapters)
  const price = useSourcePrices()
  const delivery = deliveryApi(data.identity.session, site)
  const links = publicLinkApi(data.identity.session, site)
  const suggestions = useSiteQuery(
    ['report-recipients'],
    (signal) => delivery.recipients(signal),
    manage,
  )
  const { run, pending, problem, error } = useCommand('report-create')
  useEffect(() => learn(error), [learn, error])
  const { span, period } = useReportPeriod()
  const builder = reportApi(data.identity.session, site)
  const enabled = states.states.map((s) => s.key)
  // What the report can show comes first, what still lacks data below it.
  const given = (key: SourceKey) => !!status.find((s) => s.key === key)?.chapters
  const present = order.filter((key) => enabled.includes(key) && given(key))
  const visibleOrder = [...present, ...order.filter((key) => enabled.includes(key) && !given(key))]
  // Chapters that stay out for lack of data, and sources this choice does not ask for.
  const absent = (key: SourceKey) => draft.missing.filter((m) => chapterSource(m.chapter) === key)
  const lacking = (key: SourceKey) =>
    absent(key)
      .filter(
        (m) =>
          !['no_right', 'left_out'].includes(m.reason) &&
          (m.reason !== 'nothing_found' || key === 'work'),
      )
      .filter((m) => m.chapter !== 'links' || !draft.linksHeld)
      .map((m) => reportText(locale)(chapterLabels[m.chapter]))
      .join(', ')
  const name = DocumentTitle.safeParse(draft.title)
  const sending = mode === 'mail'
  const ready =
    (!manage || !sending || way !== undefined) &&
    (!!saved || (draft.body !== null && name.success && !draft.loading))
  const mailing = sending && reaches(recipients, mail)
  function move(key: SourceKey, by: number) {
    const list = present.slice()
    const at = list.indexOf(key)
    const target = at + by
    if (at < 0 || target < 0 || target >= list.length) return
    list.splice(at, 1)
    list.splice(target, 0, key)
    const next = [...list, ...order.filter((k) => !list.includes(k))]
    setOrder(next)
    pick(next, kept)
  }
  // Without recipients the report is only created. It opens and can go out from there.
  function deliver(record: Stored) {
    if (!manage || (sending && !mailing)) {
      close()
      go('/berichte', { site: site.workspaceId, entry: record.id })
    } else if (sending)
      run(
        () =>
          submitMail(
            record.id,
            {
              recipients,
              ...(way === 'smtp' && pdf.input),
              ...(way === 'smtp' && note.trim() && { note: note.trim() }),
              expiry: '90d',
              confirmed: true,
            },
            (input) => delivery.send(record.id, input),
          ),
        ({ answer: sent, previous }) => {
          if (previous) {
            setResult({ previous })
            return
          }
          setResult({ sent: sent.connect ? mailOf(sent) : sent.queued, url: reportUrl(sent.link) })
        },
      )
    else
      run(
        () => links.create(record.id, { expiry: '90d', confirmed: true }),
        (link) => setResult({ url: reportUrl(link) }),
      )
  }
  function submit() {
    if (saved) return deliver(saved)
    if (!ready) return
    const id = DocumentId.parse(crypto.randomUUID())
    run(
      () =>
        builder.create({
          id,
          draft: false,
          period,
          settings,
          ...(template && { template: template.id }),
        }),
      (record) => {
        setSaved(record)
        deliver(record)
      },
    )
  }
  const sections = (
    <ol className="rs-sections" aria-label={t('rsSections')}>
      {visibleOrder.map((key, index) => {
        const state = status.find((s) => s.key === key)
        const missing = !state?.chapters
        const on = !missing && chosen(key)
        const held = key === 'domains' && draft.linksHeld
        const day = state?.at ? calendarDay(state.at) : undefined
        const date = day && formatDay(day, locale)
        const soon = !!day && day > period.to
        const out = absent(key)
        const unasked = missing && !!out.length && out.every((m) => m.reason === 'left_out')
        const names = !unasked && !(missing && date) ? lacking(key) : ''
        return (
          <li key={key} className={missing ? 'rs-missing' : undefined}>
            {!missing && (
              <Check
                hiddenLabel
                label={t(sourceLabels[key])}
                checked={on}
                disabled={!!saved}
                change={(show) =>
                  pick(order, (k) => (k === key ? (show ? sourceChapters[k] : []) : kept(k)))
                }
              />
            )}
            <span className="rs-source-icon">
              <Icon name={sourceIcons[key]} />
            </span>
            <span className="rs-section-name">
              <strong>{t(sourceLabels[key])}</strong>
              {!(missing && (names || held)) && (
                <small>
                  {!missing
                    ? t('rsChapterCount', { count: state.chapters }) +
                      (date ? ' · ' + t('rsMeasuredOn', { date }) : '')
                    : unasked
                      ? t('rsLeftOut')
                      : date
                        ? t(soon ? 'rsFromTomorrow' : 'rsNoChapterInPeriod', { date })
                        : t('rsMissing')}
                </small>
              )}
              {names && <small>{t('rsMissingChapters', { names })}</small>}
              {held && <small>{t('rsLinksHeld')}</small>}
            </span>
            {missing ? (
              // Another purchase would not bring them in either.
              site.canStart &&
              !held &&
              !unasked &&
              !soon && (
                <span className="rs-section-measure">
                  <small>{price(key)}</small>
                  <Button
                    variant="link"
                    onClick={() => {
                      close()
                      openSite(site, ...sourceTargets[key])
                    }}
                  >
                    {t('rsMeasure')}
                  </Button>
                </span>
              )
            ) : present.length > 1 ? (
              <span className="rs-section-move">
                <Button
                  variant="ghost"
                  icon="up"
                  aria-label={t('rpEarlier')}
                  disabled={index === 0 || !!saved}
                  onClick={() => move(key, -1)}
                />
                <Button
                  variant="ghost"
                  icon="down"
                  aria-label={t('rpLater')}
                  disabled={index === present.length - 1 || !!saved}
                  onClick={() => move(key, 1)}
                />
              </span>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
  const deselected = reportSources.some((key) => !chosen(key))
  // Why there is no report yet.
  const empty = !draft.body && (
    <Notice
      icon="chart"
      title={t(
        draft.loading
          ? 'loading'
          : deselected
            ? 'rpSelectOne'
            : depth === 'changes'
              ? 'rsNoChanges'
              : status.some((s) => s.at)
                ? 'rsNothingInPeriod'
                : 'rsNothingMeasured',
      )}
      description={!draft.loading && !deselected && depth === 'full' && t('rsAuditIsEnough')}
    />
  )
  const action = !mailing
    ? t('rpCreate')
    : way === 'connect'
      ? t('rxCreateSend')
      : t('rsCreateSend', { count: recipients.length })
  if (result && planning === 'recipients' && saved)
    return (
      <PlanRecipients
        report={saved.id}
        initial={recipients}
        suggestions={suggestions.data ?? []}
        close={close}
        next={() => setPlanning('schedule')}
      />
    )
  if (result && planning === 'schedule' && saved)
    return (
      <AutomationModal
        workspaceId={site.workspaceId}
        domain={site.domain}
        toolKind="reports"
        reportId={saved.id}
        close={close}
        saved={close}
      />
    )
  if (result)
    return (
      <Created
        result={result}
        known={mail.consent}
        close={close}
        plan={() => setPlanning('recipients')}
        open={() => {
          close()
          if (saved) go('/berichte', { site: site.workspaceId, entry: saved.id })
        }}
      />
    )
  const content = (
    <div className="rs-create">
      <div className="rs-form">
        {(templates.data?.canChange || !!templates.data?.items.length) && (
          <Row label={t('rtTemplate')}>
            <TemplateChoice
              templates={templates}
              settings={settings}
              chosen={template}
              choose={start}
              disabled={!!saved}
            />
          </Row>
        )}
        <Row label={t('rpPeriod')}>
          <PeriodPicker<string>
            label={t('rpPeriod')}
            value={span}
            options={rangeOptions(t).map((option, i) => ({
              ...option,
              value: periodSteps[i] ?? defaultStep,
            }))}
            change={(value) => {
              const step = periodSteps.find((p) => p === value)
              if (step) go('/berichte', { ...search, zeit: step })
            }}
          />
        </Row>
        <Row label={t('rsTheme')}>
          <Segments<ReportSettings['theme']>
            label={t('rsTheme')}
            value={theme}
            change={(theme) => choose({ theme })}
            options={[
              { value: 'seo', label: t('rsThemeSeo') },
              { value: 'work', label: t('rsThemeWork') },
            ]}
          />
        </Row>
        <Row label={t('rsDepth')}>
          <Segments<ReportSettings['depth']>
            label={t('rsDepth')}
            value={depth}
            change={(depth) => choose({ depth })}
            options={[
              { value: 'changes', label: t('rsDepthChanges') },
              { value: 'full', label: t('rsDepthFull') },
            ]}
          />
        </Row>
        <Row label={t('rpDesign')}>
          <Segments<Layout>
            label={t('rpDesign')}
            value={layout}
            change={(layout) => choose({ layout })}
            options={[
              { value: 'letter', label: t('rpLetter') },
              { value: 'ledger', label: t('rpLedger') },
              { value: 'cards', label: t('rpCards') },
            ]}
          />
        </Row>
        {draft.problems}
      </div>
      <PreviewPages>
        {draft.body ? (
          <ReportPage
            domain={site.domain}
            locale={locale}
            title={draft.title}
            body={draft.body}
            preview
          />
        ) : (
          empty
        )}
      </PreviewPages>
    </div>
  )
  const dispatch = (
    <>
      <Segments<'mail' | 'link'>
        label={t('rsDelivery')}
        value={mode}
        change={setMode}
        options={[
          { value: 'mail', label: t('rsByMail'), icon: 'mail' },
          { value: 'link', label: t('rsLinkOnly'), icon: 'link' },
        ]}
      />
      {sending ? (
        <>
          <Dispatch
            mail={mail}
            list={recipients}
            change={setRecipients}
            suggestions={suggestions.data ?? []}
            note={note}
            setNote={setNote}
          />
          {way === 'smtp' && pdf.field}
        </>
      ) : (
        <p>{t('rsLinkNote')}</p>
      )}
    </>
  )
  return (
    <StepDialog
      wide
      title={t('rpCreate')}
      closeLabel={t('close')}
      close={close}
      busy={pending}
      steps={[
        { id: 'content', label: t('rsStepContent'), content },
        {
          id: 'sections',
          label: t('rsSections'),
          content: (
            <>
              {sections}
              {!manage && problem}
            </>
          ),
        },
        ...(manage
          ? [
              {
                closed: !!saved,
                id: 'delivery',
                label: t('rsDelivery'),
                content: (
                  <>
                    {(!saved && empty) || dispatch}
                    {problem}
                  </>
                ),
              },
            ]
          : []),
      ]}
      finish={{ label: action, icon: mailing ? 'mail' : 'plus', ready, run: submit }}
    />
  )
}

function Dispatch({
  mail,
  note,
  setNote,
  ...people
}: {
  mail: MailWay
  list: string[]
  change: (list: string[]) => void
  suggestions: string[]
  note: string
  setNote: (note: string) => void
}) {
  const { t } = usePage()
  if (mail.way === undefined) return <ResultPanel query={mail.query}>{() => null}</ResultPanel>
  if (mail.way === null) return <MailMissing mail={mail} />
  if (mail.way === 'connect') return <ConnectRecipients {...people} mail={mail} />
  return (
    <>
      <Recipients {...people} />
      <div className="rs-note">
        <TextArea label={t('rsNote')} rows={3} maxLength={2000} value={note} change={setNote} />
      </div>
    </>
  )
}

type Result = { url?: string; sent?: number | Mail; previous?: Label }
function Created({
  result: { url, sent, previous },
  known,
  close,
  plan,
  open,
}: {
  result: Result
  known: MailWay['consent']
  close: () => void
  plan: () => void
  open: () => void
}) {
  const { t } = usePage()
  return (
    <Dialog title={t('rsCreated')} closeLabel={t('close')} close={close} settled>
      <div className="stack rs-done">
        {typeof sent === 'object' ? (
          <MailPeople mail={sent} known={known} />
        ) : (
          <p>{previous ? t(previous) : sent ? t('rsSentTo', { count: sent }) : t('rsLinkReady')}</p>
        )}
        {url && (
          <div className="feature-row">
            <ReadonlyField label={t('rsLink')} value={url} />
            <CopyButton text={url} label="rsCopy" t={t} />
          </div>
        )}
        <div className="actions">
          <Button icon="clock" onClick={plan}>
            {t('rsSchedule')}
          </Button>
          <Button variant="primary" onClick={open}>
            {t('rsOpenReport')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
