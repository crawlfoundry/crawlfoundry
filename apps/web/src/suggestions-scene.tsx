import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ReviewReason, type ReviewCard, type ReviewEntry } from '@crawlfoundry/contracts/task-work'
import { Button, Icon } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ProblemReference } from './evidence.tsx'
import { pictureOf } from './suggestions-picture.tsx'
import {
  day,
  factText,
  reasonName,
  reasonText,
  statementText,
  stepText,
  subjectText,
  titleText,
} from './suggestions-words.ts'

// What became of a suggestion while the review is open. `entry` is missing when it is only known
// that somebody else or newer data settled it.
export type Verdict = { entry?: ReviewEntry; mine: boolean; worked?: boolean }

export function verdictWords(
  t: ReturnType<typeof usePage>['t'],
  locale: ReturnType<typeof usePage>['locale'],
  { entry, mine, worked }: Verdict,
) {
  if (!entry) return { title: t('sgOutdated'), text: t('sgOutdatedHint') }
  const planned = entry.reason === 'planned'
  if (worked) return { title: t('sgPlanned'), text: t('sgWorked') }
  if (!mine)
    return {
      title: t('sgFaster'),
      text: planned ? t('sgFasterPlanned') : t('sgFasterRejected', { reason: reasonName(t, entry) }),
    }
  return {
    title: planned ? t('sgPlanned') : t('sgRejectedFor', { reason: reasonName(t, entry) }),
    text: reasonText(t, locale, entry),
  }
}

// One pane beside the list. All of them lie in one cell, so the height and with it the buttons
// stay where they are. Only one is seen and reached.
export function Pane({
  id,
  on,
  over,
  title,
  className = '',
  children,
}: {
  id: string
  on: boolean
  over?: ReactNode
  title: string
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={'sg-pane ' + className}
      role="tabpanel"
      id={'sg-pane-' + id}
      aria-labelledby={'sg-head-' + id}
      inert={!on}
    >
      {over && <small>{over}</small>}
      <h2 id={'sg-head-' + id} tabIndex={-1}>
        {title}
      </h2>
      {children}
    </div>
  )
}

export function Scene({
  card,
  on,
  verdict,
  busy,
  error,
  take,
  reject,
  undo,
  next,
  openPlan,
}: {
  card: ReviewCard
  on: boolean
  verdict: Verdict | undefined
  busy: boolean
  // Of the last decision about this suggestion.
  error: unknown
  take: () => void
  reject: (reason: ReviewReason) => void
  undo: (() => void) | undefined
  // After a decision of somebody else.
  next: (() => void) | undefined
  openPlan: () => void
}) {
  const { t, locale, site } = usePage()
  const subject = subjectText(t, site.domain, card)
  const title = titleText(t, card)
  const picture = pictureOf(card)
  const affected = card.statement.code === 'reviewIssue' ? card.statement.pages : 0
  const proofs = card.evidence.map(({ source, checkedAt, fact }) => (
    <li key={source + JSON.stringify(fact)}>
      <strong>{factText(t, locale, fact)}</strong>
      {fact.code === 'reviewIssue' && affected > 1 && (
        <>
          {card.pages.map((path) => (
            <bdi key={path}>{path}</bdi>
          ))}
          {affected > card.pages.length && (
            <span>{t('sgMoreAffected', { count: affected - card.pages.length })}</span>
          )}
        </>
      )}
      <span>{t('sgFrom', { source: t(`sgSource_${source}`), date: day(locale, checkedAt) })}</span>
    </li>
  ))
  return (
    <Pane
      id={card.ref}
      on={on}
      className="sg-scene"
      over={
        <>
          {card.statement.code === 'reviewIssue' ? t('sgTitle_fix') : title}
          {subject && (
            <>
              {' · '}
              <bdi>{subject}</bdi>
            </>
          )}
        </>
      }
      title={statementText(t, locale, card.statement)}
    >
      <div className="sg-body">
        <section>
          <h3>{t('sgMeasured')}</h3>
          {picture ?? <ul className="sg-proofs">{proofs}</ul>}
        </section>
        <section>
          <h3>{t('sgDo')}</h3>
          <ol className="sg-steps" data-one={card.steps.length === 1 || undefined}>
            {card.steps.map((step) => (
              <li key={JSON.stringify(step)}>
                <span>{stepText(t, step)}</span>
              </li>
            ))}
          </ol>
          {affected > 1 && <p>{t('sgGroupPlan')}</p>}
          <div className="sg-benefit">
            <Benefit level={card.benefit} />
            <p>{t(card.reason.code)}</p>
          </div>
        </section>
        {picture && <ul className="sg-proofs">{proofs}</ul>}
      </div>
      <Foot {...{ verdict, busy, error, take, reject, undo, next, openPlan }} />
    </Pane>
  )
}

const levels = ['low', 'medium', 'high'] as const
function Benefit({ level }: { level: ReviewCard['benefit'] }) {
  const { t } = usePage()
  const at = levels.indexOf(level)
  return (
    <span className="sg-level" title={t('sgBenefitHint')} tabIndex={0}>
      {levels.map((name, i) => (
        <i key={name} data-on={i <= at || undefined} aria-hidden="true" />
      ))}
      <b>{t(`sgBenefit_${level}`)}</b>
    </span>
  )
}

function Foot({
  verdict,
  busy,
  error,
  take,
  reject,
  undo,
  next,
  openPlan,
}: Pick<
  Parameters<typeof Scene>[0],
  'verdict' | 'busy' | 'error' | 'take' | 'reject' | 'undo' | 'next' | 'openPlan'
>) {
  const { t, locale, site } = usePage()
  const locked = useLocked(!site.canStart)
  const [asks, ask] = useState(false)
  const foot = useRef<HTMLElement>(null)
  const was = useRef({ asks, settled: !!verdict, busy })
  useLayoutEffect(() => {
    const before = was.current
    was.current = { asks, settled: !!verdict, busy }
    if (verdict || busy || foot.current?.closest('[inert]')) return
    // The pressed button is gone or was locked, so the focus moves to what took its place.
    if (before.asks !== asks || before.settled || before.busy)
      foot.current?.querySelector<HTMLElement>(asks ? '[data-reason]' : '[data-reject]')?.focus()
  }, [asks, verdict, busy])
  const words = verdict && verdictWords(t, locale, verdict)
  if (!site.canStart && !verdict)
    return (
      <footer className="sg-foot">
        <div className="sg-read">
          <p>{t('sgReadOnly')}</p>
          {locked.ask}
        </div>
      </footer>
    )
  return (
    <footer
      className="sg-foot"
      ref={foot}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && asks) ask(false)
      }}
    >
      <div inert={!!verdict || asks}>
        <Button data-reject disabled={busy} onClick={() => ask(true)}>
          {t('sgReject')}
        </Button>
        {error !== undefined && <Problem error={error} openPlan={openPlan} />}
        <Button variant="primary" disabled={busy} onClick={take}>
          {t('sgTake')}
        </Button>
      </div>
      <div className="sg-asks" role="group" aria-label={t('sgWhy')} inert={!!verdict || !asks}>
        {ReviewReason.options.map((reason) => (
          <Button
            key={reason}
            data-reason={reason}
            disabled={busy}
            onClick={() => {
              ask(false)
              reject(reason)
            }}
          >
            <span>
              <strong>{t(`sgWhy_${reason}`)}</strong>
              <small>{t(`sgThen_${reason}`)}</small>
            </span>
          </Button>
        ))}
        <Button disabled={busy} onClick={() => ask(false)}>
          {t('cancel')}
        </Button>
      </div>
      <div inert={!verdict}>
        {words && (
          <p>
            <strong>{words.title}</strong>
            <small>{words.text}</small>
          </p>
        )}
        {verdict && error !== undefined && <Problem error={error} openPlan={openPlan} />}
        {undo && (
          <Button icon="refresh" disabled={busy} onClick={undo}>
            {t('tbUndo')}
          </Button>
        )}
        {next && (
          <Button variant="primary" onClick={next}>
            {t('next')}
          </Button>
        )}
      </div>
    </footer>
  )
}

// The plan is full, the data just changed or the request failed. It stands where it was pressed.
export function Problem({ error, openPlan }: { error: unknown; openPlan: () => void }) {
  const { t } = usePage()
  const code = error instanceof RequestError ? error.code : undefined
  return (
    <div className="sg-problem" role="alert">
      <Icon name="warning" />
      <span>
        {t(
          code === 'limit_reached' ? 'acOpenLimit' : code === 'conflict' ? 'sgRetry' : errorLabel(error),
        )}{' '}
        {code === 'limit_reached' ? (
          <Button variant="link" onClick={openPlan}>
            {t('sgOpenPlan')}
          </Button>
        ) : (
          code !== 'conflict' && <ProblemReference error={error} />
        )}
      </span>
    </div>
  )
}
