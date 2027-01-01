import './admin-board.css'
import { useEffect, useState } from 'react'
import { Button, Icon, Loading, Pager } from '@crawlfoundry/ui'
import { Broken, Calm, Pane, Section, sells, ServerLine } from './admin-board-parts.tsx'
import {
  advice,
  ageText,
  causeId,
  causeTone,
  kindName,
  lateMs,
  serviceRows,
  shortId,
  type Cause,
  type Run,
} from './admin-runs-data.ts'
import { TeamLink } from './admin-parts.tsx'
import type { Admin } from './admin-state.ts'
import { Duo, useOpened } from './backlinks-duo.tsx'
import { useSessionPage } from './context.ts'
import { useBoard, useCauseRuns, useCauses, useQueue } from './operator-board-api.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { CommandLines } from './server-command.tsx'
import { SettingsSection } from './site-settings-form.tsx'

export function AdminRuns({ admin }: { admin: Admin }) {
  return (
    <>
      <Queue />
      <Causes admin={admin} />
    </>
  )
}

function Queue() {
  const { t, locale } = useSessionPage()
  const query = useQueue()
  return (
    <SettingsSection title={t('obQueue')}>
      {query.isPending ? (
        <Loading label={t('loading')} />
      ) : !query.data ? (
        <Broken title="obQueueFailed" text="obRunsFailedText" query={query} />
      ) : (
        <ul className="ob-queue">
          {serviceRows(query.data).map(({ id, label, icon, waiting, oldestMs }) => {
            const late = waiting > 0 && oldestMs !== null && oldestMs >= lateMs
            return (
              <li key={id} data-late={late || undefined}>
                <span>
                  <Icon name={icon} />
                  {t(label)}
                </span>
                <b>{waiting.toLocaleString(locale)}</b>
                {!waiting || oldestMs === null ? (
                  <small>{t(waiting ? 'obWaitingLater' : 'obNothingWaits')}</small>
                ) : (
                  <small title={late ? t('obQueueLate') : undefined}>
                    {t('obOldest', { age: ageText(oldestMs, locale) })}
                  </small>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </SettingsSection>
  )
}

function Causes({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const query = useCauses()
  const board = useBoard()
  const [open, setOpen] = useState<string>()
  const causes = query.data?.items ?? []
  const cause = causes.find((item) => causeId(item) === open)
  const { pick, close, box } = useOpened(cause && open, setOpen)
  const selling = sells({ cloud: !!admin.providers?.cloudMarket, board: board.data })
  if (!query.data || !causes.length)
    return (
      <SettingsSection title={t('obCauses')}>
        {query.isPending ? (
          <Loading label={t('loading')} />
        ) : query.data ? (
          <Calm top={t('obRunsCalm')} sub={t('obRunsCalmText')} />
        ) : (
          <Broken title="obRunsFailed" text="obRunsFailedText" query={query} />
        )}
      </SettingsSection>
    )
  return (
    <section className="panel site-setting ob-duo ob-causes" aria-label={t('obCauses')}>
      <Duo
        open={cause && open}
        box={box}
        close={close}
        list={
          <>
            <header className="site-setting-head">
              <div>
                <h2>{t('obCauses')}</h2>
                <p>{t('obLastDay')}</p>
              </div>
            </header>
            <div className="ob-list">
              {causes.map((item) => (
                <CauseRow
                  key={causeId(item)}
                  cause={item}
                  selling={selling}
                  open={item === cause}
                  pick={() => pick(causeId(item))}
                />
              ))}
            </div>
          </>
        }
        side={
          cause && (
            <CausePane
              key={open}
              cause={cause}
              since={query.data.since}
              now={query.dataUpdatedAt}
              selling={selling}
              close={close}
            />
          )
        }
      />
      <span className="sr" role="status">
        {t('obCausesFound', { count: causes.length.toLocaleString(locale) })}
      </span>
    </section>
  )
}

function CauseRow({
  cause,
  selling,
  open,
  pick,
}: {
  cause: Cause
  selling: boolean
  open: boolean
  pick: () => void
}) {
  const { t, locale } = useSessionPage()
  return (
    <Button
      variant="row"
      className="ob-row"
      data-row={causeId(cause)}
      aria-expanded={open}
      onClick={pick}
    >
      <span className="ob-count" data-tone={causeTone(cause)}>
        {cause.runs.toLocaleString(locale)}
      </span>
      <span className="ob-row-text">
        <strong>{t(advice(cause, selling).title)}</strong>
        <span className="sub">
          {t('obCauseText', {
            count: cause.organizations,
            age: ageText(Date.now() - cause.oldestAt, locale),
          })}
        </span>
      </span>
      <span className="ob-most">
        {cause.maximumCents === null ? (
          <span title={t('obNoPrice')}>–</span>
        ) : (
          <>
            {euro(cause.maximumCents, locale)}
            <small>{t('obAtMost')}</small>
          </>
        )}
      </span>
      <Icon name="next" />
    </Button>
  )
}

function CausePane({
  cause,
  since,
  now,
  selling,
  close,
}: {
  cause: Cause
  since: number
  now: number
  selling: boolean
  close: () => void
}) {
  const { t, locale } = useSessionPage()
  return (
    <Pane
      title={t(advice(cause, selling).title)}
      sub={t('obRunsSince', {
        count: cause.runs,
        age: ageText(now - cause.oldestAt, locale),
      })}
      close={close}
    >
      <CauseBody cause={cause} since={since} selling={selling} />
    </Pane>
  )
}

// What it means, what to do and whom it concerns. The overview shows it without the steps.
export function CauseBody({
  cause,
  since,
  selling,
  brief = false,
}: {
  cause: Cause
  since: number
  selling: boolean
  brief?: boolean
}) {
  const { t, go, href } = useSessionPage()
  const { text, steps, way } = advice(cause, selling)
  return (
    <>
      <p>{t(text)}</p>
      {!(brief && way.kind !== 'none') && (
        <Section title={t(steps.length ? 'obNextSteps' : 'obNothingToDo')}>
          {steps.length > 0 && (
            <ol className="ob-steps">
              {steps.map((step) => (
                <li key={step}>{t(step)}</li>
              ))}
            </ol>
          )}
        </Section>
      )}
      {way.kind === 'server' && <CommandLines commands={way.commands} guide={way.guide} />}
      {way.kind === 'file' &&
        (brief ? (
          <Section title={t('obOnServer')}>
            <ServerLine line={way.line} guide={way.guide} />
          </Section>
        ) : (
          <ServerLine line={way.line} guide={way.guide} />
        ))}
      {way.kind === 'providers' && (
        <Button
          variant="primary"
          className="ob-wide"
          icon="plug"
          href={href('/betreiber', { s: 'providers' })}
          onClick={() => go('/betreiber', { s: 'providers' })}
        >
          {t('obToProviders')}
        </Button>
      )}
      <Section title={t('obAffected')}>
        <RunList cause={cause} since={since} total={cause.runs} />
      </Section>
    </>
  )
}

const pageSize = 5
// The runs behind a cause, a few at a time. More of them load when their page opens.
export function RunList({
  cause,
  since,
  total,
}: {
  cause: Pick<Cause, 'state' | 'reason'>
  since: number
  total: number
}) {
  const { t, locale } = useSessionPage()
  const query = useCauseRuns(cause, since)
  const [page, setPage] = useState(1)
  const loaded = query.data?.pages.flatMap((part) => part.items) ?? []
  const { hasNextPage, isFetching, isError, fetchNextPage } = query
  const missing = page * pageSize > loaded.length && hasNextPage && !isFetching && !isError
  useEffect(() => {
    if (missing) fetchNextPage().catch(() => undefined)
  }, [missing, fetchNextPage])
  const shown = loaded.slice((page - 1) * pageSize, page * pageSize)
  if (query.isPending) return <Loading label={t('loading')} />
  if (!query.data) return <Broken title="obRunsFailed" text="obRunsFailedText" query={query} />
  // Runs that settled since the causes were counted no longer have a page.
  const count = hasNextPage ? Math.max(total, loaded.length) : loaded.length
  return (
    <>
      <ul className="ob-runs">
        {shown.map((run) => (
          <RunRow key={run.kind + run.id} run={run} />
        ))}
        {!shown.length && <li className="sub">{t(isFetching ? 'loading' : 'obRunsGone')}</li>}
      </ul>
      {count > pageSize && (
        <Pager
          compact
          page={page}
          pageSize={pageSize}
          sizes={[pageSize]}
          total={count}
          change={(next) => setPage(next.page)}
          text={pagerText(t, locale)}
        />
      )}
    </>
  )
}

function RunRow({ run }: { run: Run }) {
  const { t, locale } = useSessionPage()
  return (
    <li>
      <span>
        <strong>{kindName(t, run.kind)}</strong>
        <TeamLink id={run.organizationId} name={run.organization} />
      </span>
      <span>
        {ageText(run.ageMs, locale)}
        <small title={run.id}>{shortId(run.id)}</small>
      </span>
    </li>
  )
}
