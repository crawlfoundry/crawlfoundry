import './repository.css'
import type { ReactNode } from 'react'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type {
  PublicationReason,
  PublicationStage,
  RepositoryResult,
} from '@crawlfoundry/contracts/repository'
import { Button, Dialog, Icon, Notice, type SymbolName } from '@crawlfoundry/ui'
import { useTaskDetail } from './action-api.ts'
import { displayName } from './agents-dialogs.tsx'
import { euro, when } from './agents-labels.ts'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useCommand, useExpired } from './evidence.tsx'
import { pagePath } from './export-values.ts'
import type { Label } from './messages.ts'
import { useChange, usePublications, useRepository, type Publication } from './repository-api.ts'
import { useOutage } from './repository-dialogs.tsx'

const stages = {
  ready: ['ghReady', 'warn'],
  in_progress: ['ghInProgress', 'info'],
  on_github: ['ghOnGithub', 'warn'],
  merged: ['ghMerged', 'info'],
  not_live: ['ghNotLive', 'warn'],
  live: ['ghLive', 'good'],
  stopped: ['ghStopped', 'warn'],
} as const satisfies Record<PublicationStage, [Label, 'good' | 'warn' | 'info']>

// The one line about a change on its card in the plan.
export function publicationLabel({ stage, canApprove }: Pick<Publication, 'stage' | 'canApprove'>) {
  const [label, tone] = stages[stage]
  return { label: stage === 'ready' && !canApprove ? ('ghReadyOther' as const) : label, tone }
}

type Said = { icon: SymbolName; tone: 'amber' | 'teal' | 'blue'; title: Label; text: ReactNode }

const stops: Partial<Record<PublicationReason, [Label, Label]>> = {
  checks: ['ghStoppedChecks', 'ghStoppedChecksHint'],
  preview: ['ghStoppedPreview', 'ghStoppedPreviewHint'],
  revision: ['ghStoppedRevision', 'ghStoppedRevisionHint'],
  expired: ['ghStoppedExpired', 'ghStoppedExpiredHint'],
  closed: ['ghStoppedClosed', 'ghStoppedClosedHint'],
}
// These need new work. A repeated approval would end the same way.
const over = (reason?: PublicationReason) => reason === 'revision' || reason === 'closed'
const why: Partial<Record<PublicationReason, Label>> = {
  deployment: 'ghNoRelease',
  cache: 'ghCached',
  recheck: 'ghPublishedOld',
}

function useSaid({ stage, reason, checkedAt }: RepositoryResult): Said | undefined {
  const { t, locale, site } = usePage()
  const { domain } = site
  switch (stage) {
    case 'ready':
      return undefined
    case 'in_progress':
      if (reason === 'preview')
        return { icon: 'warning', tone: 'amber', title: 'ghUnread', text: t('ghUnreadHint') }
      if (reason === 'unknown')
        return { icon: 'offline', tone: 'amber', title: 'ghUnsure', text: t('ghUnsureHint') }
      return { icon: 'clock', tone: 'blue', title: 'ghWaiting', text: t('ghWaitingHint') }
    case 'on_github':
      return { icon: 'clock', tone: 'blue', title: 'ghPullOpen', text: t('ghPullOpenHint') }
    case 'merged':
      return {
        icon: 'clock',
        tone: 'blue',
        title: 'ghSearching',
        text: t('ghSearchingHint', { domain }),
      }
    case 'not_live': {
      const cause = reason && why[reason]
      return {
        icon: 'warning',
        tone: 'amber',
        title: 'ghNotLive',
        text: (
          <>
            {t('ghNotLiveHint', { domain })}
            {cause && <> {t(cause)}</>}
          </>
        ),
      }
    }
    case 'live':
      return {
        icon: 'done',
        tone: 'teal',
        title: 'ghLive',
        text: checkedAt ? t('ghLiveHint', { domain, time: when(t, locale, checkedAt) }) : undefined,
      }
    case 'stopped': {
      const [title, text] = (reason && stops[reason]) ?? ['ghStoppedOther', 'ghStoppedOtherHint']
      return { icon: 'warning', tone: 'amber', title, text: t(text) }
    }
  }
}

type Pair = { place: string; before?: string | undefined; after?: string | undefined }
function Compare({ rows, code = false }: { rows: Pair[]; code?: boolean }) {
  const { t } = usePage()
  const mono = code ? 'code' : undefined
  return (
    <ul className="gh-both">
      {rows.map(({ place, before, after }, i) => (
        <li key={i}>
          <bdi className="url-path">{place}</bdi>
          <span className="old">
            <small>{t('ghBefore')}</small>
            <span className={mono}>{before || t('ghNothingBefore')}</span>
          </span>
          <Icon name="right" />
          <span className="new">
            <small>{t('ghAfter')}</small>
            <span className={mono}>{after || t('ghRemoved')}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

// What the files change beyond the listed pages. Always complete, never folded.
function Rest({ rest }: { rest: NonNullable<RepositoryResult['review']>['rest'] }) {
  const { t } = usePage()
  if (rest === null)
    return (
      <Notice
        icon="warning"
        tone="amber"
        title={t('ghUnknownRest')}
        description={t('ghUnknownRestHint')}
      />
    )
  if (!rest.length)
    return (
      <p className="gh-only">
        <Icon name="check" />
        <span>
          <strong>{t('ghOnlyThis')}</strong> {t('ghOnlyThisHint')}
        </span>
      </p>
    )
  return (
    <section className="stack compact">
      <Notice icon="warning" tone="amber" title={t('ghMore')} description={t('ghMoreHint')} />
      <Compare code rows={rest.map(({ path, ...row }) => ({ place: path, ...row }))} />
    </section>
  )
}

type Step = { label: Label; at: 'done' | 'current' | 'open' | 'next'; note?: Label }
function steps({ stage, reason }: RepositoryResult): Step[] {
  const done = (label: Label): Step => ({ label, at: 'done' })
  const next = (label: Label): Step => ({ label, at: 'next' })
  const approved = done('ghStepApproved')
  switch (stage) {
    case 'in_progress':
      return [
        approved,
        reason === 'preview' || reason === 'unknown'
          ? { label: 'ghStepChecks', at: 'open' }
          : { label: 'ghStepChecks', at: 'current', note: 'ghFewMinutes' },
        next('ghStepMerged'),
        next('ghStepLive'),
      ]
    case 'on_github':
      return [
        approved,
        { label: 'ghStepMerged', at: 'current', note: 'ghOnGithubStep' },
        next('ghStepLive'),
      ]
    case 'merged':
      return [
        approved,
        done('ghStepMerged'),
        { label: 'ghStepLive', at: 'current', note: 'ghFewMinutes' },
      ]
    case 'not_live':
      return [approved, done('ghStepMerged'), { label: 'ghStepLive', at: 'open' }]
    case 'live':
      return [approved, done('ghStepMerged'), done('ghStepLive')]
    case 'ready':
    case 'stopped':
      return []
  }
}
function Way({ result }: { result: RepositoryResult }) {
  const { t } = usePage()
  const way = steps(result)
  if (!way.length) return null
  return (
    <ol className="gh-way">
      {way.map(({ label, at, note }, i) => (
        <li key={label} data-step={at} aria-current={at === 'current' ? 'step' : undefined}>
          <span className="ac-dot" aria-hidden="true">
            {at === 'done' ? <Icon name="check" /> : at === 'open' ? <Icon name="warning" /> : i + 1}
          </span>
          <span className="cell-label">
            <strong>{t(label)}</strong>
            {note && <span className="sub">{t(note)}</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}

// A refused or lost request. The task may have moved on since the dialog opened.
function Problem({ error }: { error: unknown }) {
  const { t } = usePage()
  if (error === undefined || error === null) return null
  const code = error instanceof RequestError ? error.code : undefined
  const [title, text]: [Label, Label?] =
    code === 'forbidden'
      ? ['ghNotYours']
      : code === 'conflict'
        ? ['ghGone', 'ghGoneHint']
        : code === 'unavailable'
          ? ['ghSilent', 'ghSilentTask']
          : [errorLabel(error)]
  return (
    <Notice
      alert
      icon={code === 'unavailable' ? 'offline' : 'warning'}
      tone="amber"
      title={t(title)}
      {...(text && { description: t(text) })}
    />
  )
}

// A refusal may come from the connection and not from the rights of this person, for
// example after a restore. Then the cause and the next step stand here instead.
function useRefusal(problem: unknown, close: () => void) {
  const { t, site, openSite } = usePage()
  const refused = problem instanceof RequestError && ['forbidden', 'unavailable'].includes(problem.code)
  const { data, isPending } = useRepository(refused)
  const outage = useOutage(refused ? data : undefined, data?.lost === true)
  const asking = refused && isPending
  const connect = () => {
    close()
    openSite(site, '/action', { action: 'agenten', github: 'choose' })
  }
  return {
    outage,
    asking,
    notice: asking ? (
      <Notice icon="loading" title={t('ghAsking')} />
    ) : outage ? (
      <Notice alert icon="warning" tone="amber" title={outage.title} description={outage.hint} />
    ) : (
      <Problem error={problem} />
    ),
    next: outage?.next ? (
      <Button variant="primary" icon="plug" onClick={connect}>
        {outage.next}
      </Button>
    ) : null,
  }
}

function Outlook({ result, agent }: { result: RepositoryResult; agent: string | undefined }) {
  const { t, locale } = usePage()
  const cents = usePublications().data?.get(result.packageId)?.spentCents ?? null
  const publishes = result.review?.publishes
  return (
    <p className="sub">
      {agent && (
        <>
          {cents === null
            ? t('ghMadeBy', { agent })
            : t('ghMadeFor', { agent, amount: euro(locale, cents) })}{' '}
        </>
      )}
      {t(publishes ? 'ghPromise' : publishes === false ? 'ghPromiseMerge' : 'ghPromisePull')}
    </p>
  )
}

const headings: Partial<Record<PublicationStage, Label>> = { live: 'ghIsLive' }

// Shows one finished change of the website, takes the only approval and follows
// it until it is found on the live website. `improve` hands the task back.
export function ChangeDialog({
  packageId,
  title,
  close,
  improve,
}: {
  packageId: PackageId
  title: string
  close: () => void
  improve?: () => void
}) {
  const { t, site } = usePage()
  const { query, approve, again } = useChange(packageId, true)
  const detail = useTaskDetail(packageId).data?.detail
  const command = useCommand('repository-change')
  const result = query.data
  const said = useSaid(result ?? ({ stage: 'ready' } as RepositoryResult))
  const review = result?.stage === 'ready' ? result.review : undefined
  const expired = useExpired(review?.expiresAt ?? 0) && !!review
  const problem = command.error ?? (query.isError ? query.error : undefined)
  const { outage, asking, notice, next } = useRefusal(problem, close)
  const proposal = detail?.proposal
  const pages =
    proposal && (!result || proposal.proposalId === result.proposalId) ? proposal.instruction.pages : []
  const rows = pages.flatMap(({ url, before, after }) =>
    before === undefined && after === undefined
      ? []
      : [{ place: pagePath(url, site.domain) ?? url, before, after }],
  )
  const heading =
    (result && headings[result.stage]) ??
    (review?.publishes ? 'ghGoesLive' : review?.publishes === false ? 'ghWillMerge' : 'ghChanges')
  const worker = detail?.worker
  const busy = command.busy || query.isFetching
  const check = (label: Label, primary = true) => (
    <Button
      variant={primary ? 'primary' : 'plain'}
      icon={busy ? 'loading' : 'refresh'}
      disabled={busy}
      onClick={() => command.run(again)}
    >
      {t(label)}
    </Button>
  )
  const forbidden = problem instanceof RequestError && problem.code === 'forbidden'
  const handBack = (label: Label, primary = false) =>
    improve && (
      <Button variant={primary ? 'primary' : 'plain'} icon="bot" disabled={busy} onClick={improve}>
        {t(label)}
      </Button>
    )

  function actions() {
    if (outage) return next
    if (forbidden || asking || (!result && !problem)) return null
    if (problem) return check('ghCheckAgain')
    switch (result!.stage) {
      case 'ready':
        if (!review || expired) return check('ghReviewAgain')
        return (
          <>
            {(review.rest === null || review.rest.length > 0) && handBack('ghImprove')}
            <Button
              variant="primary"
              icon={command.busy ? 'loading' : 'check'}
              disabled={busy}
              onClick={() => command.run(() => approve(review.token))}
            >
              {t(
                review.publishes
                  ? 'ghApproveLive'
                  : review.publishes === false
                    ? 'ghApproveMerge'
                    : 'ghApprovePull',
              )}
            </Button>
          </>
        )
      case 'in_progress':
        return result!.reason === 'preview' || result!.reason === 'unknown'
          ? check('ghCheckAgain')
          : null
      case 'on_github':
        return check('ghCheckAgain', false)
      case 'not_live':
        return check('ghCheckAgain')
      case 'stopped':
        return over(result!.reason) ? (
          handBack('ghRework', true)
        ) : (
          <>
            {handBack('ghImprove')}
            {check('ghReviewAgain')}
          </>
        )
      case 'merged':
      case 'live':
        return null
    }
  }
  const deciding = review && !problem
  return (
    <Dialog title={title} closeLabel={t('close')} close={() => !command.busy && close()}>
      <div className="stack gh gh-wide" aria-busy={busy}>
        {notice}
        {!problem && said && (
          <Notice icon={said.icon} tone={said.tone} title={t(said.title)} description={said.text} />
        )}
        {!result && !problem && <Notice icon="loading" title={t('ghAsking')} />}
        {rows.length > 0 ? (
          <section className="stack compact">
            <h3 className="as-title">{t(heading, { domain: site.domain })}</h3>
            <Compare rows={rows} />
          </section>
        ) : (
          result && <p>{result.summary}</p>
        )}
        {deciding && <Rest rest={review.rest} />}
        {deciding && review.publishes === false && (
          <Notice icon="warning" tone="amber" title={t('ghNoAuto')} description={t('ghNoAutoHint')} />
        )}
        {result && !problem && <Way result={result} />}
        {deciding && <Outlook result={result!} agent={worker ? displayName(t, worker) : undefined} />}
        <div className="gh-foot">
          {result?.pullUrl && (
            <a className="btn link" href={result.pullUrl} target="_blank" rel="noreferrer">
              <Icon name="external" />
              {t('ghOpenGithub')}
            </a>
          )}
          <div className="actions end">
            <Button disabled={command.busy} onClick={close}>
              {t(deciding ? 'ghLater' : 'close')}
            </Button>
            {actions()}
          </div>
        </div>
      </div>
    </Dialog>
  )
}
