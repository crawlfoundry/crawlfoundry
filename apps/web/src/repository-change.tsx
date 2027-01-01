import './repository.css'
import type { ReactNode } from 'react'
import type { PackageId } from '@crawlfoundry/contracts/access'
import type { TaskDetail } from '@crawlfoundry/contracts/agents'
import type {
  PublicationReason,
  PublicationStage,
  RepositoryResult,
} from '@crawlfoundry/contracts/repository'
import { Button, Dialog, Icon, Notice, type SymbolName } from '@crawlfoundry/ui'
import { useTaskDetail } from './action-api.ts'
import { displayName } from './agents-labels.ts'
import { euro, when } from './agents-labels.ts'
import { errorLabel, RequestError } from './api.ts'
import {
  ConflictActions,
  correction,
  Entries,
  isOutdated,
  Outcome,
  Outdated,
  Reviewed,
  type Pair,
} from './content-review.tsx'
import { usePage } from './context.ts'
import { Paged } from './paged.tsx'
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
  content: ['acCheckChanged', 'acCheckAgainHint'],
  checks: ['ghStoppedChecks', 'ghStoppedChecksHint'],
  merge_unreadable: ['ghRulesUnreadable', 'ghRulesUnreadableHint'],
  merge_restricted: ['ghRulesRestricted', 'ghRulesRestrictedHint'],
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

function useSaid(
  { stage, reason, checkedAt, files }: RepositoryResult,
  maker: boolean,
): Said | undefined {
  const { t, locale, site } = usePage()
  const { domain } = site
  switch (stage) {
    case 'ready':
      return files && maker
        ? { icon: 'warning', tone: 'amber', title: 'ghUntested', text: t('ghUntestedHint') }
        : undefined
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

// What the files change beyond the listed pages. The places themselves open the list.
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
  return <Notice icon="warning" tone="amber" title={t('ghMore')} description={t('ghMoreHint')} />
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
// Only somebody who already saw the check can have it outdated.
function Problem({ error, seen }: { error: unknown; seen: boolean }) {
  const { t } = usePage()
  if (error === undefined || error === null) return null
  if (seen && isOutdated(error)) return <Outdated expired={false} />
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
function useRefusal(problem: unknown, seen: boolean, close: () => void) {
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
      <Problem error={problem} seen={seen} />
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

// What changes, and in front of an approval everything else worth knowing.
function Content({
  result,
  review,
  rows,
  heading,
  agent,
}: {
  result: RepositoryResult | undefined
  review: Review
  rows: readonly Pair[]
  heading: string
  agent: string | undefined
}) {
  const { t } = usePage()
  const code = (review?.rest ?? []).map(({ path, ...row }) => ({ place: path, ...row }))
  return (
    <>
      {review && <Rest rest={review.rest} />}
      {rows.length > 0 || code.length > 0 ? (
        <section className="stack compact">
          <h3 className="as-title">{heading}</h3>
          <Entries code={code} rows={rows} />
        </section>
      ) : (
        result && <Paged items={[result.summary]}>{([text]) => <p className="gh-text">{text}</p>}</Paged>
      )}
      {result && review && (
        <>
          <Outcome content={review.content} />
          {review.publishes === false && (
            <Notice icon="warning" tone="amber" title={t('ghNoAuto')} description={t('ghNoAutoHint')} />
          )}
          <Outlook result={result} agent={agent} />
        </>
      )}
    </>
  )
}

type Review = RepositoryResult['review']
const headings: Partial<Record<PublicationStage, Label>> = { live: 'ghIsLive' }
const headingOf = (result: RepositoryResult | undefined, review: Review): Label =>
  (result && headings[result.stage]) ??
  (review?.publishes ? 'ghGoesLive' : review?.publishes === false ? 'ghWillMerge' : 'ghChanges')
// Nobody approves past what the agent did not mention.
const unlisted = ({ rest }: NonNullable<Review>): Label | undefined =>
  rest === null ? 'ghUnknownRest' : rest.length ? 'ghMore' : undefined
// The changed places, as long as the task still holds the same proposal.
function places(
  proposal: TaskDetail['proposal'] | undefined,
  result: RepositoryResult | undefined,
  domain: string,
): Pair[] {
  if (!proposal || (result && proposal.proposalId !== result.proposalId)) return []
  return proposal.instruction.pages.flatMap(({ url, before, after }) =>
    before === undefined && after === undefined
      ? []
      : [{ place: pagePath(url, domain) ?? url, before, after }],
  )
}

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
  // Opens the instruction, with words to start from if there are any.
  improve?: (draft?: string) => void
}) {
  const { t, site } = usePage()
  const { query, approve, again } = useChange(packageId, true)
  const detail = useTaskDetail(packageId).data?.detail
  const command = useCommand('repository-change')
  const result = query.data
  const maker = detail?.results
    .find((r) => r.proposalId === result?.proposalId)
    ?.actor.startsWith('agent:')
  const said = useSaid(result ?? ({ stage: 'ready' } as RepositoryResult), !!maker)
  const review = result?.stage === 'ready' ? result.review : undefined
  const expired = useExpired(review?.expiresAt ?? 0) && !!review
  const problem = command.error ?? (query.isError ? query.error : undefined)
  const { outage, asking, notice, next } = useRefusal(problem, !!review, close)
  const rows = places(detail?.proposal, result, site.domain)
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
      <Button
        variant={primary ? 'primary' : 'plain'}
        icon="bot"
        disabled={busy}
        onClick={() => improve()}
      >
        {t(label)}
      </Button>
    )

  function actions() {
    if (outage) return next
    if (forbidden || asking || (!result && !problem)) return null
    if (problem) return check('ghCheckAgain')
    switch (result!.stage) {
      case 'ready':
        if (!review || expired) return check(expired ? 'ghCheckAgain' : 'ghReviewAgain')
        if (review.content.state === 'review')
          return (
            <ConflictActions
              busy={busy}
              label={
                review.publishes
                  ? 'ghOverrideLive'
                  : review.publishes === false
                    ? 'ghOverrideMerge'
                    : 'ghOverridePull'
              }
              approve={() => command.run(() => approve(review.token, true))}
              giveBack={improve && (() => improve(correction(t, review.content, site.domain)))}
            />
          )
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
        if (result!.reason === 'content') return check('ghCheckAgain')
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
        {deciding && expired && <Outdated expired />}
        {(rows.length > 0 || result) && (
          <Reviewed content={deciding ? review.content : undefined} warning={review && unlisted(review)}>
            <Content
              result={result}
              review={deciding ? review : undefined}
              rows={rows}
              heading={t(headingOf(result, review), { domain: site.domain })}
              agent={worker ? displayName(t, worker) : undefined}
            />
          </Reviewed>
        )}
        {result && !problem && <Way result={result} />}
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
