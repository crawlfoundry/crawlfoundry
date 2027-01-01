import { useState } from 'react'
import { Badge, Button, DataTable, Dialog, Panel, Select, ToolButton } from '@crawlfoundry/ui'
import type { DocumentInfo } from '@crawlfoundry/contracts/documents'
import type {
  ReportSchedule,
  ScheduleCadence,
  ScheduleCommand,
} from '@crawlfoundry/contracts/shared-reports'
import { displayDate, usePage } from './context.ts'
import { useReportAnswers } from './report-answers.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { periodLabel } from '@crawlfoundry/contracts/shared-reports'
import { mailLabels } from './reports-library-messages.ts'
import { scheduleApi } from './shared-reports-api.ts'

type Plan = NonNullable<ReportSchedule['schedule']>
const weekday = (day: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day))

function useSchedule(record: DocumentInfo) {
  const { site, data } = usePage()
  const client = scheduleApi(data.identity.session, site)
  const query = useSiteQuery(['report-schedule', record.id], (signal) => client.view(record.id, signal))
  const value = query.isError || query.data?.id !== record.id ? undefined : query.data
  return { client, value, refetch: query.refetch }
}

function stateLabel(plan: Plan) {
  return plan.state === 'active'
    ? 'rpScheduleActive'
    : plan.state === 'paused'
      ? 'rpSchedulePaused'
      : 'rpScheduleEnded'
}

export function ScheduleButton({ record }: { record: DocumentInfo }) {
  const { t, locale } = usePage()
  const { client, value, refetch } = useSchedule(record)
  const plan = value?.schedule ?? undefined
  const [open, setOpen] = useState(false)
  const [cadence, setCadence] = useState<ScheduleCadence>(plan?.cadence ?? 'monthly')
  const [day, setDay] = useState(plan?.day ?? 1)
  const { run, pending, problem, clear } = useCommand()
  if (!value || (!value.canChange && !plan)) return null
  const close = () => {
    if (pending) return
    setOpen(false)
    clear()
  }
  const send = (command: ScheduleCommand) =>
    run(
      () => client.change(command),
      () => {
        setOpen(false)
        refetch().catch(() => undefined)
      },
    )
  const days =
    cadence === 'weekly'
      ? [1, 2, 3, 4, 5, 6, 7].map((d) => ({ value: String(d), label: weekday(d, locale) }))
      : Array.from({ length: 28 }, (_, i) => ({
          value: String(i + 1),
          label: t('rpDayOfMonth', { day: i + 1 }),
        }))
  return (
    <>
      <ToolButton
        icon="clock"
        className="auto-ctl"
        label={t('rpSchedule')}
        hint={t('rpSchedule') + (plan ? ' · ' + t(stateLabel(plan)) : '')}
        onClick={() => {
          setCadence(plan?.cadence ?? 'monthly')
          setDay(plan?.day ?? 1)
          setOpen(true)
        }}
      >
        {plan && plan.state !== 'ended' && (
          <span className={'auto-ctl-dot' + (plan.state === 'active' ? '' : ' is-paused')} />
        )}
      </ToolButton>
      {open && (
        <Dialog close={close} closeLabel={t('close')} title={t('rpSchedule')}>
          <div className="stack rp-release">
            {plan && (
              <p className="sub">
                {plan.state === 'active' && plan.nextAt
                  ? t('rpScheduleNext', { date: displayDate(plan.nextAt, locale) })
                  : t(stateLabel(plan))}
              </p>
            )}
            {value.canChange && (
              <div className="feature-row">
                <div className="rp-option">
                  {t('rpScheduleCadence')}
                  <Select<ScheduleCadence>
                    label={t('rpScheduleCadence')}
                    value={cadence}
                    disabled={pending}
                    options={[
                      { value: 'weekly', label: t('rpWeekly') },
                      { value: 'monthly', label: t('rpMonthly') },
                    ]}
                    change={(next) => {
                      setCadence(next)
                      if (next === 'weekly' && day > 7) setDay(1)
                    }}
                  />
                </div>
                <div className="rp-option">
                  {t('rpScheduleDay')}
                  <Select
                    label={t('rpScheduleDay')}
                    value={String(day)}
                    disabled={pending}
                    options={days}
                    change={(next) => setDay(Number(next))}
                  />
                </div>
              </div>
            )}
            {problem}
            {value.canChange && (
              <div className="actions">
                {plan?.state === 'active' && (
                  <Button
                    disabled={pending}
                    onClick={() => send({ id: record.id, version: plan.version, action: 'pause' })}
                  >
                    {t('rpSchedulePause')}
                  </Button>
                )}
                {plan?.state === 'paused' && (
                  <Button
                    disabled={pending}
                    onClick={() => send({ id: record.id, version: plan.version, action: 'resume' })}
                  >
                    {t('rpScheduleResume')}
                  </Button>
                )}
                {plan && plan.state !== 'ended' && (
                  <Button
                    className="danger"
                    disabled={pending}
                    onClick={() => send({ id: record.id, version: plan.version, action: 'end' })}
                  >
                    {t('rpScheduleEnd')}
                  </Button>
                )}
                <Button
                  variant="primary"
                  icon="check"
                  disabled={pending}
                  onClick={() =>
                    send({ id: record.id, version: plan?.version ?? null, action: 'save', cadence, day })
                  }
                >
                  {t('rpScheduleSave')}
                </Button>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

const editionStates = {
  pending: 'rpEditionPending',
  empty: 'rpEditionEmpty',
  skipped: 'rpEditionSkipped',
} as const

export function ReportEditions({ record }: { record: DocumentInfo }) {
  const { t, locale, site, openSite, search } = usePage()
  const { value } = useSchedule(record)
  const rows = value?.editions ?? []
  const answers = useReportAnswers(rows.flatMap((row) => (row.documentId ? [row.documentId] : [])))
  if (!rows.length) return null
  return (
    <Panel className="table-panel rp-list">
      <DataTable
        caption={t('rpEditions')}
        rows={rows}
        identify={(row) => String(row.dueAt)}
        empty={null}
        columns={[
          {
            id: 'period',
            title: t('rpPeriod'),
            mobile: true,
            display: (row) =>
              row.documentId ? (
                <Button
                  variant="link"
                  onClick={() =>
                    openSite(site, '/berichte', {
                      entry: row.documentId ?? undefined,
                      page: search.page,
                      filter: search.filter,
                    })
                  }
                >
                  {periodLabel(row.period, locale)}
                </Button>
              ) : (
                periodLabel(row.period, locale)
              ),
          },
          { id: 'created', title: t('rpCreatedAt'), display: (row) => displayDate(row.dueAt, locale) },
          {
            id: 'state',
            title: t('rpStatus'),
            numeric: true,
            mobile: true,
            display: (row) =>
              row.state === 'ready' ? (
                <>
                  <Badge tone="teal">{t('rpReady')}</Badge>
                  {row.documentId && answers(row.documentId)}
                  {row.mail && <span className="sub"> · {t(mailLabels[row.mail.state])}</span>}
                </>
              ) : (
                <span className="sub">{t(editionStates[row.state])}</span>
              ),
          },
        ]}
      />
    </Panel>
  )
}
