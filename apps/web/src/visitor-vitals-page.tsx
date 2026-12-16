import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Notice, Panel, Select } from '@crawlfoundry/ui'
import type { TrafficReport } from '@crawlfoundry/contracts/monitoring'
import { type Connection, VitalPageQuery, type VitalPageResult } from '@crawlfoundry/contracts/sources'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { SourceError } from './source-info.tsx'
import { VisitorVitals } from './visitor-vitals-summary.tsx'

const allowed = VitalPageQuery.shape.page

// The request is mounted for a single page and language. Unmounting it
// invalidates that response, even if the transport ignores cancellation.
function PageRequest({
  query,
  receive,
}: {
  query: VitalPageQuery
  receive: (result?: VitalPageResult) => void
}) {
  const { client, feed, generation, t } = usePage()
  const controller = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  const [error, fail] = useState<unknown>()
  useLayoutEffect(() => () => controller.current?.abort(), [])
  function fetchPage() {
    if (controller.current || feed.getSnapshot().generation !== generation) return
    const request = new AbortController()
    controller.current = request
    const active = () => !request.signal.aborted && feed.getSnapshot().generation === generation
    setPending(true)
    fail(undefined)
    receive()
    client
      .pageVitals(query, request.signal)
      .then((result) => {
        if (active()) receive(result)
      })
      .catch((reason: unknown) => {
        if (active()) fail(reason)
      })
      .finally(() => {
        if (active()) {
          controller.current = null
          setPending(false)
        }
      })
  }
  return (
    <>
      <Button icon={pending ? 'loading' : 'chart'} disabled={pending} onClick={fetchPage}>
        {t(pending ? 'vvFetching' : 'vvFetch')}
      </Button>
      {!!error && <LoadProblem error={error} />}
    </>
  )
}

export function VisitorMeasurements({
  data,
  source,
  canRefresh,
  focus,
}: {
  data: TrafficReport
  source: Connection | undefined
  canRefresh: boolean
  focus?: string
}) {
  const { t, locale } = usePage()
  const [choice, choose] = useState('')
  const [result, receive] = useState<VitalPageResult>()
  if (!source || source.restored) return null
  const supported = source.provider === 'tracking' || source.provider === 'umami'
  const pages =
    canRefresh && supported && source.fetchedAt && data.measuredThrough && source.snapshot === data
      ? [
          ...new Set(
            (data.groups.page ?? [])
              .slice(0, 100)
              .filter((row) => row.value > 0 && allowed.safeParse(row.name).success)
              .map((row) => row.name),
          ),
        ]
      : []
  const wanted = focus ?? choice
  const page = pages.includes(wanted) ? wanted : ''
  if (focus !== undefined && !page) return null
  const caption = page.length > 48 ? page.slice(0, 20) + '…' + page.slice(-24) : page
  function select(next: string) {
    receive(undefined)
    choose(next)
  }
  const vitals = page ? (result?.ok ? result.vitals : null) : data.vitals
  return (
    <>
      {pages.length > 0 && source.fetchedAt && (
        <Panel className="feature-pad stack compact">
          <div className="feature-row">
            <strong>{t('vvScope')}</strong>
            {focus !== undefined ? (
              <bdi>{caption}</bdi>
            ) : (
              <Select
                label={t('vvChoosePage')}
                value={page}
                change={select}
                options={[
                  { value: '', label: t('vvAll') },
                  ...pages.map((value) => ({ value, label: value })),
                ]}
              />
            )}
            {page && (
              <>
                <PageRequest
                  key={locale + page}
                  query={{ id: source.id, fetchedAt: source.fetchedAt, page }}
                  receive={receive}
                />
                {focus === undefined && (
                  <Button variant="link" onClick={() => select('')}>
                    {t('vvBack')}
                  </Button>
                )}
              </>
            )}
          </div>
          {caption !== page && (
            <details className="sub" key={page}>
              <summary>{t('vvFullPath')}</summary>
              <bdi>{page}</bdi>
            </details>
          )}
          {page && result && !result.ok && result.issue === 'quota' && (
            <Notice tone="amber" icon="clock" alert title={t('vvBusy')} />
          )}
          {page && result && !result.ok && result.issue !== 'quota' && result.issue !== 'empty' && (
            <SourceError issue={result.issue} />
          )}
          {page && result && (result.ok ? !result.vitals : result.issue === 'empty') && (
            <p role="status" className="sub">
              {t('vvPageEmpty')}
            </p>
          )}
        </Panel>
      )}
      {vitals ? (
        <VisitorVitals
          key={page}
          page={caption || undefined}
          vitals={vitals}
          period={data.current.period}
        />
      ) : !page && supported ? (
        <Panel title={t('msSpeed')}>
          <p className="feature-pad sub">{t('auVitNoSamples')}</p>
        </Panel>
      ) : null}
    </>
  )
}
