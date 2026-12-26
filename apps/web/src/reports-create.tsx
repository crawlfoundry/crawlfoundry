import { startTransition, useEffect, useState, type ReactNode } from 'react'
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
  TextArea,
} from '@crawlfoundry/ui'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import {
  DocumentId,
  DocumentTitle,
  type ReportChapter,
  type Stored,
} from '@crawlfoundry/contracts/documents'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import {
  chapterSource,
  composeReport,
  defaultReportSettings,
  effectiveBrand,
  recipientLimit,
  reportSources,
  sourceChapters,
  sourceLabels,
  type ReportSettings,
  type ReportSource as SourceKey,
  type ReportTemplate,
  type TemplateContent,
} from '@crawlfoundry/contracts/shared-reports'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import type { Label } from './messages.ts'
import { periodSteps, defaultStep } from './period.ts'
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
import { TemplateChoice, useTemplates } from './reports-templates.tsx'

type Layout = ReportSettings['layout']
// E2 needs room for the 450 px form beside a readable page preview.
const wideQuery = '(min-width: 1280px)'
function useWide() {
  const [wide, setWide] = useState(() => matchMedia(wideQuery).matches)
  useEffect(() => {
    const media = matchMedia(wideQuery)
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return wide
}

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
  const [text, setText] = useState('')
  const add = () => {
    const address = text.trim().replace(/[,;]$/, '')
    if (!MailAddress.safeParse(address).success || list.length >= recipientLimit) return
    if (!list.some((a) => a.toLowerCase() === address.toLowerCase())) change([...list, address])
    setText('')
  }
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
  const [list, setList] = useState<string[]>()
  const [note, setNote] = useState<string>()
  const { run, pending, problem } = useCommand('report-plan')
  const current = list ?? (plan.data?.recipients.length ? plan.data.recipients : initial)
  const text = note ?? plan.data?.note ?? ''
  const manage = plan.data?.canManage ?? false
  return (
    <Dialog title={t('rsPlanTitle')} closeLabel={t('close')} close={close}>
      <div className="stack rs-done">
        <p>{t(manage || !plan.data ? 'rsPlanText' : 'rsPlanReader')}</p>
        {manage && (
          <>
            <Recipients list={current} change={setList} suggestions={suggestions} />
            <TextArea label={t('rsNote')} rows={2} maxLength={2000} value={text} change={setNote} />
          </>
        )}
        {problem}
        <div className="actions">
          <Button onClick={next}>{t(skip)}</Button>
          <Button
            variant="primary"
            icon="clock"
            disabled={!manage || pending || !plan.data}
            onClick={() =>
              plan.data &&
              run(
                () =>
                  api.savePlan(report, {
                    version: plan.data.version,
                    recipients: current,
                    note: text.trim() || null,
                  }),
                next,
              )
            }
          >
            {t('rsPlanSave')}
          </Button>
        </div>
      </div>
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
  const existing = schedules.data?.items
    .map((item) => item.automationSchedule)
    .find(
      (item) =>
        item?.toolKind === 'reports' &&
        item.scope.kind === 'reports' &&
        'reportId' in item.scope &&
        item.scope.reportId === report,
    )
  const close = () => setStep(undefined)
  return (
    <>
      {children ? (
        <Button variant="link" title={t('rsPlanEdit')} onClick={() => setStep('recipients')}>
          {children}
        </Button>
      ) : (
        <Button icon="mail" onClick={() => setStep('recipients')}>
          {t('rsPlanEdit')}
        </Button>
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
  const wide = useWide()
  const [ready, setReady] = useState(false)
  useEffect(() => startTransition(() => setReady(true)), [])
  if (!ready)
    return (
      <Dialog title={t('rpCreate')} closeLabel={t('close')} close={close}>
        <div className={'rs-create rs-opening ' + (wide ? 'rs-wide' : 'rs-compact')}>
          <Loading label={t('loading')} />
        </div>
      </Dialog>
    )
  return <CreateReportForm close={close} />
}

function CreateReportForm({ close }: { close: () => void }) {
  const { t, locale, site, data, search, go, openSite } = usePage()
  const wide = useWide()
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
  const [result, setResult] = useState<{ url?: string; sent?: number }>()
  const [planning, setPlanning] = useState<'recipients' | 'schedule'>()
  const [copied, setCopied] = useState(false)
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
  const suggestions = useSiteQuery(['report-recipients'], (signal) => delivery.recipients(signal))
  const { run, pending, problem } = useCommand('report-create')
  const { span, period } = useReportPeriod()
  const builder = reportApi(data.identity.session, site)
  const enabled = states.states.map((s) => s.key)
  const visibleOrder = order.filter((key) => enabled.includes(key))
  const name = DocumentTitle.safeParse(draft.title)
  const ready = draft.body !== null && name.success && !draft.loading
  const sending = mode === 'mail'
  const canSend = !sending || recipients.length > 0
  function move(key: SourceKey, by: number) {
    const list = visibleOrder.slice()
    const at = list.indexOf(key)
    const target = at + by
    if (at < 0 || target < 0 || target >= list.length) return
    list.splice(at, 1)
    list.splice(target, 0, key)
    const next = [...list, ...order.filter((k) => !list.includes(k))]
    setOrder(next)
    pick(next, kept)
  }
  function deliver(record: Stored) {
    if (sending)
      run(
        () =>
          delivery.send(record.id, {
            recipients,
            ...(note.trim() && { note: note.trim() }),
            expiry: '90d',
            confirmed: true,
          }),
        (sent) => {
          setResult({
            sent: sent.queued,
            url: new URL('/r/' + sent.link.id + '#' + sent.link.secret, location.origin).href,
          })
        },
      )
    else
      run(
        () => links.create(record.id, { expiry: '90d', confirmed: true }),
        (link) => setResult({ url: new URL('/r/' + link.id + '#' + link.secret, location.origin).href }),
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
        const date = state?.at ? formatDay(calendarDay(state.at), locale) : undefined
        return (
          <li key={key} className={missing ? 'rs-missing' : undefined}>
            <Check
              hiddenLabel
              label={t(sourceLabels[key])}
              checked={on}
              disabled={missing || !!saved}
              change={(show) =>
                pick(order, (k) => (k === key ? (show ? sourceChapters[k] : []) : kept(k)))
              }
            />
            <span className="rs-source-icon">
              <Icon name={sourceIcons[key]} />
            </span>
            <span className="rs-section-name">
              <strong>{t(sourceLabels[key])}</strong>
              <small>
                {!missing
                  ? t('rsChapterCount', { count: state.chapters }) +
                    (date ? ' · ' + t('rsMeasuredOn', { date }) : '')
                  : date
                    ? t('rsNoChapterInPeriod', { date })
                    : !held && t('rsMissing')}
              </small>
              {held && <small>{t('rsLinksHeld')}</small>}
            </span>
            {missing ? (
              // Another purchase would not bring them in either.
              site.canStart &&
              !held && (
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
            ) : (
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
                  disabled={index === visibleOrder.length - 1 || !!saved}
                  onClick={() => move(key, 1)}
                />
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
  const design = (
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
  )
  const preview = draft.body ? (
    <ReportPage domain={site.domain} locale={locale} title={draft.title} body={draft.body} preview />
  ) : (
    <Notice
      icon="chart"
      title={t(
        draft.loading
          ? 'loading'
          : reportSources.some((key) => !chosen(key))
            ? 'rpSelectOne'
            : 'rsNothingMeasured',
      )}
    />
  )
  const action = sending
    ? recipients.length
      ? t('rsCreateSend', { count: recipients.length })
      : t('rsCreateSendNone')
    : t('rpCreate')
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
      <Dialog title={t('rsCreated')} closeLabel={t('close')} close={close}>
        <div className="stack rs-done">
          <p>{result.sent ? t('rsSentTo', { count: result.sent }) : t('rsLinkReady')}</p>
          {result.url && (
            <div className="feature-row">
              <ReadonlyField label={t('rsLink')} value={result.url} />
              <Button
                icon="copy"
                onClick={() => {
                  navigator.clipboard
                    .writeText(result.url ?? '')
                    .then(() => setCopied(true))
                    .catch(() => undefined)
                }}
              >
                {t(copied ? 'rsCopied' : 'rsCopy')}
              </Button>
            </div>
          )}
          <div className="actions">
            {saved && (
              <Button icon="clock" onClick={() => setPlanning('recipients')}>
                {t('rsSchedule')}
              </Button>
            )}
            <Button
              variant="primary"
              onClick={() => {
                close()
                if (saved) go('/berichte', { site: site.workspaceId, entry: saved.id })
              }}
            >
              {t('rsOpenReport')}
            </Button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog title={t('rpCreate')} closeLabel={t('close')} close={close}>
      <div className={'rs-create ' + (wide ? 'rs-wide' : 'rs-compact')}>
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
          {!wide && <Row label={t('rpDesign')}>{design}</Row>}
          {sections}
          {wide && (
            <TextArea label={t('rsNote')} rows={3} maxLength={2000} value={note} change={setNote} />
          )}
        </div>
        <div className="rs-preview">
          <div className="rs-preview-bar">
            <span>{t('rpPreview')}</span>
            {wide && design}
          </div>
          <div className="rs-preview-page">{preview}</div>
        </div>
        {!wide && (
          <div className="rs-send-block">
            <TextArea label={t('rsNote')} rows={2} maxLength={2000} value={note} change={setNote} />
          </div>
        )}
        <div className="rs-send">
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
            <Recipients list={recipients} change={setRecipients} suggestions={suggestions.data ?? []} />
          ) : (
            <span className="rs-send-note">{t('rsLinkNote')}</span>
          )}
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={sending ? 'mail' : 'plus'}
            disabled={!ready || !canSend || pending}
            onClick={submit}
          >
            {action}
          </Button>
        </div>
        {problem && <div className="rs-problem">{problem}</div>}
        {draft.problems}
      </div>
    </Dialog>
  )
}
