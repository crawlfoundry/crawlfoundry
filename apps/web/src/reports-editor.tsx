import { useRef, useState, type ReactNode } from 'react'
import { useBlocker } from '@tanstack/react-router'
import {
  Button,
  Check,
  Dialog,
  Field,
  PageHeader,
  Loading,
  Notice,
  Panel,
  Select,
  TextArea,
} from '@crawlfoundry/ui'
import { Window } from '@crawlfoundry/contracts/analytics'
import { deadline } from '@crawlfoundry/contracts/task-work'
import {
  DocumentTitle,
  Report,
  documentPage,
  type DocumentInfo,
} from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { periodSteps } from './period.ts'
import { Pages, useSave } from './documents.tsx'
import { translator, type Label, type Locale } from './messages.ts'
import { ReportPage } from './shared-reports-document.tsx'
import {
  completedWork,
  measurementSource,
  periodLabel,
  reportParts,
  reportPeriod,
  reportSections,
  type ReportPart,
  type ReportReadings,
} from '@crawlfoundry/contracts/shared-reports'
import { calendarDay } from '@crawlfoundry/contracts/monitoring'
import { useReportReadings } from './reports-readings.tsx'
import { useWorkPackage } from './agent-plans-package.ts'
import { useExpired } from './evidence.tsx'
import { ResultPanel } from './feature-state.tsx'

type Layout = NonNullable<Report['layout']>
type Sources = ReturnType<typeof useReportReadings>

export function ReportsBack({ disabled = false }: { disabled?: boolean }) {
  const { t, site, openSite, search } = usePage()
  const fromTask = search.entry === 'new' && search.task !== undefined
  return (
    <Button
      icon="left"
      variant="ghost"
      disabled={disabled}
      onClick={() =>
        fromTask
          ? openSite(site, '/action', { ...search, entry: undefined })
          : openSite(site, '/berichte', { page: search.page, filter: search.filter })
      }
    >
      {t(fromTask ? 'acOpenPackage' : 'rpBack')}
    </Button>
  )
}

function NoReadings() {
  const { site, t, openSite } = usePage()
  return (
    <Panel>
      <Notice
        title={t('rpNoMeasurements')}
        description={t('rpStart')}
        icon="chart"
        action={
          <div className="actions">
            <Button icon="checked" onClick={() => openSite(site, '/audit')}>
              {t('goAudit')}
            </Button>
            {site.modules?.includes('monitoring') && (
              <Button icon="activity" onClick={() => openSite(site, '/uebersicht', { tab: 'besucher' })}>
                {t('monitoring')}
              </Button>
            )}
            {site.modules?.includes('googleSearch') && (
              <Button icon="search" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
                {t('googleSearch')}
              </Button>
            )}
          </div>
        }
      />
    </Panel>
  )
}

function Rival({ sources, disabled }: { sources: Sources; disabled: boolean }) {
  const { t } = usePage()
  if (!sources.rival && !sources.rivalPage) return null
  return (
    <div className="rp-option">
      {t('rpRival')}
      {sources.rival && (
        <Select
          label={t('rpRival')}
          value={sources.rival.value}
          options={sources.options}
          disabled={disabled}
          change={sources.choose}
        />
      )}
      {sources.missingRivalResults && <span className="sub">{t('rpRivalEmpty')}</span>}
      {!disabled && !sources.loading && (
        <Pages
          page={sources.rivalPage ?? 1}
          limit={documentPage}
          total={sources.rivalCount}
          change={sources.turnPage}
        />
      )}
    </div>
  )
}

const partLabels = {
  audit: 'audit',
  work: 'rpWork',
  monitoring: 'monitoring',
  googleSearch: 'googleSearch',
  keywords: 'rankings',
  visibility: 'visibility',
  backlinks: 'blTitle',
  competition: 'competition',
  vitals: 'rpVitals',
} as const satisfies Record<ReportPart['key'], Label>

export function CreateReport() {
  const { search } = usePage()
  return search.task === undefined ? <WebsiteReport /> : <TaskReport key={search.task} />
}

// Never load other sources or include unrelated results through a package link.
function TaskReport() {
  const { site, t, locale, search } = usePage()
  const { target, query } = useWorkPackage()
  const [language, setLanguage] = useState<Locale>(locale)
  const task = query.data
  const expired = useExpired(task ? deadline(task) : Infinity)
  const work = task && !expired && !query.isError ? [task] : []
  const data = { readAt: Date.now(), span: search.zeit ?? '30', work } satisfies ReportReadings
  // A task report covers its own work, from the decision to the recheck. The
  // period of complete days belongs to source readings and would hide a recheck
  // finished today or a decision older than the chosen span.
  const period =
    task?.decidedAt != null && task.after?.state === 'retained'
      ? {
          from: calendarDay(task.decidedAt),
          to: calendarDay(Math.max(task.decidedAt, task.after.checkedAt)),
        }
      : undefined
  const part = completedWork(site, data, period)[0]?.checked
    ? reportParts({ ...site, latest: null }, data, language, '', { period }).find(
        (part) => part.key === 'work',
      )
    : undefined
  const [started, start] = useState(false)
  if (!started && part) start(true)
  if (!started && !part)
    return (
      <div className="stack">
        <div>
          <ReportsBack />
        </div>
        <PageHeader title={t('rpCreate')} />
        {target.success ? (
          <ResultPanel query={query}>{() => <Notice title={t('apReportMissing')} />}</ResultPanel>
        ) : (
          <Notice title={t('notAvailable')} />
        )}
      </div>
    )
  return (
    <Editor
      heading="rpCreate"
      language={language}
      period={part?.period}
      sections={part ? [part.section] : []}
      issue={part ? undefined : query.isLoading ? 'loading' : 'apReportMissing'}
      configure={(locked) => (
        <>
          <ReportLanguage value={language} change={setLanguage} disabled={locked} />
          <p className="sub">{t('apDraftScope')}</p>
        </>
      )}
    />
  )
}

function ReportLanguage({
  value,
  change,
  disabled,
}: {
  value: Locale
  change: (locale: Locale) => void
  disabled: boolean
}) {
  const { t } = usePage()
  return (
    <div className="rp-option">
      {t('rpLanguage')}
      <Select<Locale>
        label={t('rpLanguage')}
        value={value}
        change={change}
        disabled={disabled}
        options={[
          { value: 'de', label: t('rpGerman') },
          { value: 'en', label: t('rpEnglish') },
        ]}
      />
    </div>
  )
}

function WebsiteReport() {
  const { t, locale, search, href } = usePage()
  const sources = useReportReadings()
  const { site } = sources
  const [language, setLanguage] = useState<Locale>(locale)
  const [changes, setChanges] = useState(false)
  const [hidden, hide] = useState<ReportPart['key'][]>(['work'])
  const name = measurementSource(sources.readings.monitoring?.source?.provider, language)
  const available = reportParts(site, sources.readings, language, name)
  // Keep the editor mounted while switching to another period or refreshing
  // a source so typed text survives a temporarily empty result.
  const [started, start] = useState(false)
  const canPrepare = !!(available.length || sources.hasSnapshot || sources.rival || sources.rivalPage)
  if (!started && canPrepare) start(true)
  if (!started && !canPrepare)
    return (
      <div className="stack">
        <div>
          <ReportsBack />
        </div>
        <PageHeader title={t('rpCreate')} />
        {sources.problems}
        {sources.hints}
        {sources.loading ? <Loading label={t('loading')} /> : <NoReadings />}
      </div>
    )
  const parts = changes ? reportParts(site, sources.readings, language, name, { changes }) : available
  const selected = parts.filter((p) => !hidden.includes(p.key))
  const reportWindow = reportPeriod(selected)
  let issue: Label | undefined
  if (sources.loading) issue = 'loading'
  else if (!parts.length) issue = changes ? 'rpNoChanges' : 'rpNoPeriod'
  else if (!selected.length) issue = 'rpSelectOne'
  return (
    <Editor
      heading="rpCreate"
      language={language}
      period={reportWindow}
      rival={sources.rival?.value}
      sections={reportSections(selected, reportWindow, language)}
      issue={issue}
      problems={sources.problems}
      configure={(locked) => (
        <>
          <ReportLanguage value={language} change={setLanguage} disabled={locked} />
          <p className="sub">{t('rpChooseHint')}</p>
          {sources.hints}
          <div className="rp-option">
            {t('rpScope')}
            <Select
              label={t('rpScope')}
              value={changes ? 'changes' : 'full'}
              change={(v) => setChanges(v === 'changes')}
              disabled={locked}
              options={[
                { value: 'full', label: t('rpFull') },
                { value: 'changes', label: t('rpChanges') },
              ]}
            />
          </div>
          <fieldset className="rp-choices">
            <legend>{t('rpChoose')}</legend>
            {available.map(({ key }) => {
              const part = parts.find((p) => p.key === key)
              return (
                <div key={key}>
                  <Check
                    checked={!!part && !hidden.includes(key)}
                    label={t(partLabels[key])}
                    disabled={locked || !part}
                    change={(show) =>
                      hide((current) => (show ? current.filter((id) => id !== key) : [...current, key]))
                    }
                  />
                  <span className="sub">
                    {part
                      ? periodLabel(part.period, locale)
                      : t(changes ? 'msNoComparison' : 'rpOutside')}
                  </span>
                  {key === 'work' && part && (
                    <details>
                      <summary>{t('rpEvidence')}</summary>
                      {completedWork(site, sources.readings).map(
                        ({ task, source, applied, checked }, index) => {
                          const date = checked ?? applied
                          return (
                            <a
                              key={task.packageId}
                              href={href('/action', {
                                site: site.workspaceId,
                                task: task.packageId,
                                zeit: search.zeit ?? '30',
                              })}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {index + 1} · {t(source === 'search' ? 'googleSearch' : 'audit')} ·{' '}
                              {date && periodLabel({ from: date, to: date }, locale)}
                            </a>
                          )
                        },
                      )}
                    </details>
                  )}
                </div>
              )
            })}
          </fieldset>
          <Rival sources={sources} disabled={locked || changes} />
        </>
      )}
    />
  )
}

export function EditReport({
  record,
  body,
  copy,
}: {
  record: DocumentInfo
  body: Report
  copy: boolean
}) {
  const { locale, t } = usePage()
  // Keep the original revision for optimistic concurrency. Editing never reloads source data.
  const [original] = useState(record)
  const [sections, setSections] = useState(body.sections)
  const [selected, select] = useState(0)
  const section = sections[selected]
  const update = (patch: { heading?: string; text?: string }) =>
    setSections((current) => current.map((r, i) => (i === selected ? { ...r, ...patch } : r)))
  function move(direction: number) {
    const target = selected + direction
    if (!section || !sections[target]) return
    const next = sections.slice()
    next.splice(selected, 1)
    next.splice(target, 0, section)
    select(target)
    setSections(next)
  }
  return (
    <Editor
      heading={copy ? 'rpCopy' : 'rpEdit'}
      language={body.language ?? locale}
      previous={copy ? undefined : original}
      initial={{ title: original.title, body }}
      sections={sections}
      period={body.period}
      reordered={sections !== body.sections}
      issue={!copy && original.version !== record.version ? 'conflict' : undefined}
      configure={(locked) =>
        section && (
          <>
            <p className="sub">{t('rpFrozen')}</p>
            <div className="rp-option">
              {t('rpChapter')}
              <div className="feature-row">
                <Select
                  label={t('rpChapter')}
                  value={String(selected)}
                  change={(v) => select(Number(v))}
                  options={sections.map((s, i) => ({
                    value: String(i),
                    label: i + 1 + ' · ' + s.heading,
                  }))}
                />
                <Button
                  icon="up"
                  aria-label={t('rpEarlier')}
                  disabled={locked || selected === 0}
                  onClick={() => move(-1)}
                />
                <Button
                  icon="down"
                  aria-label={t('rpLater')}
                  disabled={locked || selected === sections.length - 1}
                  onClick={() => move(1)}
                />
              </div>
            </div>
            <Field
              type="text"
              label={t('rpChapterTitle')}
              value={section.heading}
              maxLength={200}
              disabled={locked}
              change={(heading) => update({ heading })}
            />
            <TextArea
              rows={6}
              required
              label={t('rpText')}
              value={section.text}
              maxLength={10000}
              disabled={locked}
              change={(text) => update({ text })}
            />
          </>
        )
      }
    />
  )
}

function Editor({
  language,
  period,
  heading,
  sections,
  issue,
  previous,
  rival,
  initial,
  problems,
  configure,
  reordered = false,
}: {
  language: Locale
  period: Window | undefined
  heading: Label
  sections: Report['sections']
  issue: Label | undefined
  rival?: Report['rival']
  previous?: DocumentInfo | undefined
  initial?: { title: string; body: Report }
  problems?: ReactNode
  configure: (locked: boolean) => ReactNode
  reordered?: boolean
}) {
  const { t, site, locale, go, href, search, setFilterText } = usePage()
  const [layout, setLayout] = useState<Layout>(initial?.body.layout ?? 'letter')
  const [customTitle, setTitle] = useState(initial?.title)
  const [customIntro, setIntro] = useState(initial?.body.intro)
  const [dirty, setDirty] = useState(false)
  const saved = useRef(false)
  const edited = dirty || reordered
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => {
      if (!edited || saved.current) return false
      // Only another period of this draft keeps the edits. The address module names
      // those targets, so the check follows the readable addresses.
      const query = Object.entries(next.search as Record<string, unknown>)
      return ![undefined, ...periodSteps].some((zeit) => {
        if (zeit === search.zeit) return false
        const target = new URL(href('/berichte', { ...search, zeit }), location.origin)
        return (
          target.pathname === next.pathname &&
          target.searchParams.size === query.length &&
          query.every(([name, value]) => target.searchParams.get(name) === String(value))
        )
      })
    },
    enableBeforeUnload: edited,
    withResolver: true,
  })
  const { save, pending, retryable, problem } = useSave()
  const locked = pending || retryable
  const translate = translator(language)
  const title =
    customTitle ??
    translate('rpDefault') +
      (period && Window.safeParse(period).success ? ' · ' + periodLabel(period, language) : '')
  const intro = customIntro ?? translate('rpDefaultIntro', { domain: site.domain })
  const report = Report.safeParse({
    ...initial?.body,
    ...(rival && { rival }),
    kind: 'report',
    language,
    layout,
    intro,
    period,
    sections,
  })
  const name = DocumentTitle.safeParse(title)
  const ready = !issue && name.success && report.success
  function store(draft: boolean) {
    if (!ready || locked) return
    save(
      name.data,
      { ...report.data, draft },
      (record) => {
        saved.current = true
        setFilterText('')
        go('/berichte', { site: site.workspaceId, entry: record.id }, true)
      },
      previous,
    )
  }
  return (
    <div className="stack rp-reader rp-builder">
      <div>
        <ReportsBack disabled={pending} />
      </div>
      <PageHeader
        title={t(heading)}
        actions={
          <>
            {ready && (
              <Button
                className="rp-jump"
                variant="ghost"
                icon="eye"
                onClick={() => {
                  const title = document.querySelector<HTMLElement>('.rp-builder .rp-document h2')
                  title?.focus({ preventScroll: true })
                  title?.scrollIntoView({ block: 'center' })
                }}
              >
                {t('rpPreview')}
              </Button>
            )}
            <Button icon="bookmark" disabled={!ready || locked} onClick={() => store(true)}>
              {t('rpSaveDraft')}
            </Button>
            <Button
              icon="check"
              variant="primary"
              disabled={!ready || locked}
              onClick={() => store(false)}
            >
              {t(previous ? 'rpFinish' : 'rpSave')}
            </Button>
          </>
        }
      />
      {problems}
      {problem}
      <Panel className="rp-composer" title={t('rpSettings')}>
        <div className="stack" onChangeCapture={() => setDirty(true)}>
          <Field
            label={t('rpReportTitle')}
            type="text"
            maxLength={200}
            value={title}
            change={setTitle}
            disabled={locked}
          />
          <div className="rp-option">
            {t('rpDesign')}
            <Select<Layout>
              label={t('rpDesign')}
              value={layout}
              change={setLayout}
              disabled={locked}
              options={[
                { value: 'letter', label: t('rpLetter') },
                { value: 'ledger', label: t('rpLedger') },
                { value: 'cards', label: t('rpCards') },
              ]}
            />
          </div>
          {configure(locked)}
          <TextArea
            rows={4}
            label={t('rpIntro')}
            maxLength={2000}
            value={intro}
            change={setIntro}
            required
            disabled={locked}
          />
        </div>
      </Panel>
      {ready ? (
        <ReportPage domain={site.domain} locale={locale} title={name.data} body={report.data} preview />
      ) : (
        <Panel className="rp-preview-problem">
          <Notice
            title={t(
              issue ?? (period && !Window.safeParse(period).success ? 'rpTooLong' : 'rpRequired'),
            )}
            alert
            tone="amber"
          />
        </Panel>
      )}
      {blocker.status === 'blocked' && (
        <Dialog title={t('knDiscard')} closeLabel={t('close')} close={blocker.reset}>
          <div className="actions">
            <Button onClick={blocker.reset}>{t('knContinue')}</Button>
            <Button className="danger" disabled={pending} onClick={blocker.proceed}>
              {t('knLeave')}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
