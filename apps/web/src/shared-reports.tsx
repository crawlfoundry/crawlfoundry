import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Button,
  DataTable,
  PageHeader,
  Loading,
  Notice,
  Panel,
  StepDialog,
  TextArea,
} from '@crawlfoundry/ui'
import { RequestError, errorLabel } from './api.ts'
import type { OrganizationPage } from './organization-context.ts'
import {
  periodLabel,
  reportEdition,
  ReportReply,
  type ReplyState,
  type SharedReport,
} from '@crawlfoundry/contracts/shared-reports'
import { ProblemReference } from './evidence.tsx'
import { customerReport, sendReply } from './shared-reports-api.ts'
import { CustomerCopy } from './shared-reports-document.tsx'

export function SharedReports(props: OrganizationPage) {
  const { organization } = props.view
  if (
    organization.role !== 'member' ||
    organization.level !== 'customer' ||
    organization.billing ||
    organization.scope === 'none'
  )
    return <Notice title={props.t('notAvailable')} />
  return (
    <Reading
      key={[props.generation, organization.organizationId, organization.accessRevision].join(':')}
      {...props}
    />
  )
}

function Reading({ data, t, locale, generation, view }: OrganizationPage) {
  const { organization } = view
  const [page, go] = useState(1)
  const [key, open] = useState<string>()
  const [text, change] = useState('')
  const result = useQuery({
    queryKey: [
      'shared-reports',
      generation,
      organization.organizationId,
      organization.accessRevision,
      organization.revision,
      page,
      key,
    ],
    queryFn: ({ signal }) => customerReport(data.identity.session, organization, page, key, signal),
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: 'always',
    refetchInterval: 10000,
  })
  const value = result.data
  function back() {
    change('')
    open(undefined)
  }
  const trail = key ? [{ label: t('rpSharedTitle'), open: back }] : []
  const head = <PageHeader title={t(key ? 'rsReport' : 'rpSharedTitle')} trail={trail} />
  if (result.isError) {
    const removed =
      result.error instanceof RequestError &&
      ['forbidden', 'not_found', 'unauthorized'].includes(result.error.code)
    return (
      <div className="stack">
        {head}
        <Notice
          alert
          tone="amber"
          title={removed ? t('rpNoAccess') : t(errorLabel(result.error))}
          description={<ProblemReference error={result.error} />}
          action={
            <Button
              onClick={() => {
                result.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
        {text && <TextArea label={t('rpQuestion')} value={text} change={change} maxLength={1000} />}
      </div>
    )
  }
  if (!value)
    return (
      <div className="stack">
        {head}
        <Loading label={t('loading')} />
      </div>
    )
  if ('key' in value)
    return (
      <CustomerCopy
        key={value.key}
        title={value.title}
        trail={trail}
        report={reportEdition(value)}
        replies={
          <ReplyButtons
            report={value}
            text={text}
            change={change}
            t={t}
            save={(input) => sendReply(data.identity.session, organization, value.key, input)}
            refresh={() => {
              result.refetch().catch(() => undefined)
            }}
          />
        }
        locale={locale}
        reload={async () => {
          const current = await result.refetch({ throwOnError: true })
          return current.data && 'key' in current.data ? reportEdition(current.data) : undefined
        }}
      />
    )
  return (
    <div className="stack">
      {head}
      <Panel className="table-panel rp-list">
        <DataTable
          caption={t('rpSharedTitle')}
          rows={value.items}
          identify={(r) => r.key}
          columns={[
            {
              id: 'title',
              title: t('rpName'),
              mobile: true,
              display: (r) => (
                <>
                  <Button variant="link" onClick={() => open(r.key)}>
                    <bdi>{r.title}</bdi>
                  </Button>
                  <span className="rp-mobile-meta">
                    <bdi>{r.domain}</bdi>
                  </span>
                </>
              ),
            },
            {
              id: 'domain',
              title: t('docWebsite'),
              display: (r) => <bdi>{r.domain}</bdi>,
            },
            {
              id: 'period',
              title: t('rpPeriod'),
              mobile: true,
              display: (r) => periodLabel(r.period, locale),
            },
          ]}
          empty={<Notice icon="report" title={t('rpSharedEmpty')} />}
        />
        {(page > 1 || value.more) && (
          <div className="feature-footer actions">
            <Button icon="left" disabled={page === 1} onClick={() => go(page - 1)}>
              {t('kwEarlier')}
            </Button>
            <Button icon="right" disabled={!value.more} onClick={() => go(page + 1)}>
              {t('kwMore')}
            </Button>
          </div>
        )}
      </Panel>
    </div>
  )
}

function ReplyButtons({
  report,
  text,
  change,
  t,
  save,
  refresh,
}: {
  report: SharedReport
  text: string
  change: (value: string) => void
  t: OrganizationPage['t']
  save: (reply: ReportReply) => Promise<ReplyState>
  refresh: () => void
}) {
  const [asking, ask] = useState(Boolean(text))
  const [busy, setBusy] = useState(false)
  const [failure, fail] = useState<unknown>()
  const [saved, setSaved] = useState<ReplyState>()
  const approved = saved?.approved || report.answer?.approved
  const questions = Math.max(saved?.questions ?? 0, report.answer?.questions ?? 0)
  const [sent, showSent] = useState(false)
  useEffect(() => {
    if (!sent) return
    const timer = window.setTimeout(() => showSent(false), 3000)
    return () => window.clearTimeout(timer)
  }, [sent])
  const close = () => {
    ask(false)
    fail(undefined)
  }
  function submit(input: ReportReply) {
    if (busy) return
    setBusy(true)
    fail(undefined)
    save(input)
      .then((state) => {
        setSaved(state)
        if (input.kind === 'question') {
          change('')
          showSent(true)
        }
        close()
        refresh()
      })
      .catch((error: unknown) => {
        fail(error)
        if (
          error instanceof RequestError &&
          ['not_found', 'forbidden', 'limit_reached'].includes(error.code)
        )
          refresh()
      })
      .finally(() => setBusy(false))
  }
  const problem = failure ? (
    <div role="alert">
      {t(
        failure instanceof RequestError && failure.code === 'limit_reached'
          ? 'rpQuestionsFull'
          : errorLabel(failure),
      )}
      <ProblemReference error={failure} />
    </div>
  ) : null
  return (
    <>
      <span className="sr" role="status">
        {approved && t('rpApproved')} {questions > 0 && t('rpQuestionCount', { count: questions })}
      </span>
      <Button
        className="rp-reply"
        disabled={busy || approved}
        onClick={() => submit({ kind: 'approve' })}
      >
        {t(approved ? 'rpApproved' : 'rpApprove')}
      </Button>
      <Button
        className="rp-reply"
        disabled={busy || questions >= 3}
        onClick={() => {
          showSent(false)
          ask(true)
        }}
      >
        {questions >= 3 ? t('rpAskedAll') : t(sent ? 'rpQuestionSent' : 'rpAsk')}
      </Button>
      {asking && (
        <StepDialog
          firm
          title={t('rpAsk')}
          closeLabel={t('close')}
          close={close}
          busy={busy}
          steps={[
            {
              id: 'question',
              label: t('rpAsk'),
              content: (
                <>
                  <TextArea
                    label={t('rpQuestionNumber', { count: Math.min(questions + 1, 3) })}
                    value={text}
                    change={change}
                    maxLength={1000}
                    rows={5}
                    required
                  />
                  {problem}
                </>
              ),
            },
          ]}
          finish={{
            label: t('rpSendQuestion'),
            ready: questions < 3 && ReportReply.safeParse({ kind: 'question', text }).success,
            run: () => submit({ kind: 'question', text }),
          }}
        />
      )}
      {!asking && problem && (
        <StepDialog
          title={t('rpApprove')}
          closeLabel={t('close')}
          close={close}
          busy={busy}
          steps={[{ id: 'approve', label: t('rpApprove'), content: problem }]}
          finish={{ label: t('retry'), run: () => submit({ kind: 'approve' }) }}
        />
      )}
    </>
  )
}
