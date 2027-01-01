import './admin-board.css'
import { useState, type ReactNode } from 'react'
import type { OperatorBoard } from '@crawlfoundry/contracts/operator-board'
import { Button, Icon, Loading, Pager, pageScroller, type SymbolName } from '@crawlfoundry/ui'
import { Broken, Calm, sells } from './admin-board-parts.tsx'
import { linkedSource, type AdminSection, type Check } from './admin-checks.ts'
import { notices, queues, signals, type Queue, type Signal } from './admin-desk-data.ts'
import {
  CausePaneOf,
  GiftPane,
  NoticePane,
  noticeText,
  ProblemPane,
  problemText,
  QueuePane,
  SignupPane,
  UpdatePane,
} from './admin-desk-panes.tsx'
import { Refresh, StateText } from './admin-parts.tsx'
import { advice, ageText, causeId, causeTone } from './admin-runs-data.ts'
import type { Admin } from './admin-state.ts'
import { lastBackup } from './backup-state.ts'
import { Duo, useOpened } from './backlinks-duo.tsx'
import { displayDate, useSessionPage } from './context.ts'
import { useDeadlines } from './evidence.tsx'
import { useBoard, useBoardActions, useCauses } from './operator-board-api.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { usePaymentBoard } from './payment-board.ts'
import { RefundPane, ReviewPane } from './payment-decisions.tsx'
import { useSignups, useWelcome } from './registration-store.ts'
import { SetupTiles } from './setup-tiles.tsx'
import { SettingsSection } from './site-settings-form.tsx'

type Tone = 'red' | 'amber' | 'neutral'
type Line = {
  id: string
  icon: SymbolName
  tone: Tone
  title: string
  text: string
  at?: number | undefined
  pane: (close: () => void) => ReactNode
}
const pageSize = 10

// Everything the operator has to look at, from one list. The rows beside it settle one after
// the other, the next one opens on its own.
export function AdminDesk({ admin }: { admin: Admin }) {
  const { t, locale } = useSessionPage()
  const board = useBoard()
  const causes = useCauses()
  const actions = useBoardActions()
  const found = signals({
    problems: admin.checks.problems,
    board: board.data,
    causes: causes.data,
    update: admin.status?.update,
  })
  // Not chosen yet: the first entry stands open where both fit side by side.
  const [chosen, choose] = useState<string | null>()
  const [page, setPage] = useState(1)
  const settled = (id: string) => {
    const at = lines.findIndex((line) => line.id === id)
    const next = (lines[at + 1] ?? lines[at - 1])?.id ?? null
    choose((current) => (current === id ? next : current))
    actions.refresh().catch(() => undefined)
  }
  const lines = useLines({ found, board: board.data, admin, since: causes.data?.since, settled })
  const last = Math.max(1, Math.ceil(lines.length / pageSize))
  const shown = lines.slice((Math.min(page, last) - 1) * pageSize, Math.min(page, last) * pageSize)
  const auto = chosen === undefined
  const line = auto ? shown[0] : lines.find((item) => item.id === chosen)
  const { pick, close, box } = useOpened(line?.id, (next) => choose(next ?? null))
  const open = (id: string) => {
    // A phone shows the list first, so the first entry is not open there yet.
    const beside = box.current?.querySelector<HTMLElement>('.ln-side')
    if (!auto || beside?.offsetParent) return pick(id)
    choose(id)
    pageScroller().scrollTo(0, 0)
  }
  const partly = !admin.checks.complete || board.isError || causes.isError
  const tools = <Refresh admin={admin} also={actions.refresh} />
  const waits = <Partly admin={admin} missed={board.isError || causes.isError} />
  if (board.isPending || causes.isPending) return <Loading label={t('loading')} />
  return (
    <>
      {!line && !lines.length ? (
        <SettingsSection title={t('adTodo')} tools={tools}>
          {!board.data ? (
            <Broken title="obDeskFailed" text="obDeskFailedText" query={board} />
          ) : partly ? (
            waits
          ) : (
            <Calm top={t('adCalm')} sub={t('adCalmText')} />
          )}
        </SettingsSection>
      ) : (
        <section
          className="panel site-setting ob-duo ob-desk"
          aria-label={t('adTodo')}
          data-auto={auto || undefined}
        >
          <Duo
            open={line?.id}
            box={box}
            close={close}
            list={
              <>
                <header className="site-setting-head">
                  <h2>{t('adTodo')}</h2>
                  {tools}
                </header>
                {partly && waits}
                <div className="ob-list">
                  {shown.map((item) => (
                    <Button
                      key={item.id}
                      variant="row"
                      className="ob-row"
                      data-row={item.id}
                      aria-expanded={item === line}
                      onClick={() => open(item.id)}
                    >
                      <span className="ob-mark" data-tone={item.tone}>
                        <Icon name={item.icon} />
                      </span>
                      <span className="ob-row-text">
                        <strong>{item.title}</strong>
                        <span className="sub">{item.text}</span>
                      </span>
                      {item.at !== undefined && (
                        <span className="sub ob-when">
                          {t('obSince', { age: ageText(Date.now() - item.at, locale) })}
                        </span>
                      )}
                      <Icon name="next" />
                    </Button>
                  ))}
                </div>
                {last > 1 && (
                  <Pager
                    compact
                    page={Math.min(page, last)}
                    pageSize={pageSize}
                    sizes={[pageSize]}
                    total={lines.length}
                    change={(next) => {
                      setPage(next.page)
                      choose(undefined)
                    }}
                    text={pagerText(t, locale)}
                  />
                )}
              </>
            }
            side={line?.pane(close)}
          />
          <span className="sr" role="status">
            {t('adOpenProblems', { count: lines.length })}
          </span>
        </section>
      )}
      <Running admin={admin} />
      <SetupTiles />
    </>
  )
}

function Partly({ admin, missed }: { admin: Admin; missed: boolean }) {
  const { t } = useSessionPage()
  const { checks } = admin
  const names = [
    ['adServices', checks.services],
    ['opBackup', checks.backup],
    ['adProviders', checks.providers],
    ['obMail', checks.mail],
  ] as const
  const unread = names.flatMap(([name, check]) => (check.state === 'adUnread' ? [t(name)] : []))
  if (missed) unread.push(t('obRuns'))
  return (
    <div className="ob-partly" role="status">
      <Icon name="warning" />
      <span>
        <strong>{t('adPartly')}</strong>
        <span className="sub">{t('obPartlyText', { names: unread.join(', ') })}</span>
      </span>
    </div>
  )
}

// The signals with the words and the pane of each. Decisions come from the page that owns them.
function useLines({
  found,
  board,
  admin,
  since,
  settled,
}: {
  found: Signal[]
  board: OperatorBoard | undefined
  admin: Admin
  since: number | undefined
  settled: (id: string) => void
}): Line[] {
  const { t, locale } = useSessionPage()
  const waits = (queue: Queue) => found.some((item) => item.kind === 'decisions' && item.queue === queue)
  const payments = usePaymentBoard(waits('refunds') || waits('paymentReviews'))
  const signups = useSignups(waits('signups'))
  const expired = useDeadlines(signups.query.data?.requests.map((r) => r.expiresAt) ?? [])
  const welcome = useWelcome(waits('giftReviews'))
  const selling = sells({ cloud: !!admin.providers?.cloudMarket, board })
  const money = (cents: number) => euro(cents, locale)
  const wait = (queue: Queue, count: number): Line[] => {
    const query = {
      refunds: payments.query,
      paymentReviews: payments.query,
      signups: signups.query,
      giftReviews: welcome.query,
    }[queue]
    const title = t(queues[queue].title, { count })
    return [
      {
        id: queue,
        icon: queues[queue].icon,
        tone: 'neutral',
        title,
        text: t(query.isError ? 'adUnread' : 'loading'),
        pane: (close) => <QueuePane title={title} query={query} close={close} />,
      },
    ]
  }
  const decisions = (queue: Queue, count: number): Line[] => {
    const { icon } = queues[queue]
    const base = { icon, tone: 'neutral' as const }
    if (queue === 'refunds')
      return (
        payments.query.data?.board.refunds.map((refund) => ({
          ...base,
          id: refund.id,
          title: t('obRefundFor', { name: refund.organization }),
          text: t('obWithTax', { amount: money(refund.grossCents) }),
          at: refund.requestedAt,
          pane: (close) => (
            <RefundPane
              key={refund.id + ':' + refund.version}
              refund={refund}
              board={payments}
              close={close}
              done={() => settled(refund.id)}
            />
          ),
        })) ?? wait(queue, count)
      )
    if (queue === 'paymentReviews')
      return (
        payments.query.data?.board.reviews.map((review) => ({
          ...base,
          id: review.id,
          title: t('payMismatch', {
            amount: review.grossCents === null ? '–' : money(review.grossCents),
          }),
          text: review.organization ?? t(review.credited ? 'payCredited' : 'payNotCredited'),
          at: review.at,
          pane: (close) => <ReviewPane review={review} close={close} />,
        })) ?? wait(queue, count)
      )
    if (queue === 'signups')
      return (
        signups.query.data?.requests.map((request) => ({
          ...base,
          id: request.id,
          title: t(request.expiresAt <= expired ? 'obSignupExpired' : 'obSignupUnverified'),
          text: request.email,
          at: request.createdAt,
          pane: (close) => (
            <SignupPane
              key={request.id}
              request={request}
              expired={request.expiresAt <= expired}
              signups={signups}
              close={close}
              done={() => settled(request.id)}
            />
          ),
        })) ?? wait(queue, count)
      )
    return (
      welcome.query.data?.reviews.map((review) => ({
        ...base,
        id: review.userId,
        title: t('wgReviews'),
        text: review.email,
        at: review.at,
        pane: (close) => (
          <GiftPane
            key={review.userId}
            review={review}
            welcome={welcome}
            close={close}
            done={() => settled(review.userId)}
          />
        ),
      })) ?? wait(queue, count)
    )
  }
  return found.flatMap((signal): Line[] => {
    switch (signal.kind) {
      case 'decisions':
        return decisions(signal.queue, signal.count)
      case 'problem': {
        const { problem, id } = signal
        const { title, text } = problemText(t, locale, problem, admin)
        const icon = problem.section === 'system' ? 'monitor' : id === 'mail' ? 'mail' : 'plug'
        return [
          {
            id,
            icon,
            tone: problem.tone,
            title,
            text,
            pane: (close) => <ProblemPane problem={problem} admin={admin} close={close} />,
          },
        ]
      }
      case 'cause': {
        const { cause } = signal
        const lost = cause.state === 'unresolved'
        return [
          {
            id: causeId(cause),
            icon: lost ? 'warning' : cause.state === 'stalled' ? 'clock' : 'plug',
            tone: causeTone(cause),
            title: lost ? t('obLostReceipts', { count: cause.runs }) : t(advice(cause, selling).title),
            text:
              lost && cause.maximumCents !== null
                ? t('obHeldBack', { amount: money(cause.maximumCents) })
                : t(cause.state === 'stalled' ? 'obRunsQuiet' : 'obRunsFailedCount', {
                    count: cause.runs,
                  }),
            at: cause.oldestAt,
            pane: (close) => (
              <CausePaneOf cause={cause} since={since ?? 0} selling={selling} close={close} />
            ),
          },
        ]
      }
      case 'notice': {
        const { notice, red } = signal
        const text = noticeText(t, locale, notice, board)
        return [
          {
            id: signal.id,
            icon: notices[notice].icon,
            tone: red ? 'red' : 'amber',
            ...text,
            pane: (close) => <NoticePane notice={notice} board={board} close={close} />,
          },
        ]
      }
      case 'update':
        return [
          {
            id: signal.id,
            icon: 'download',
            tone: 'neutral',
            title: t('obUpdate', { version: signal.offer.target }),
            text: t('obUpdateFrom', { version: signal.offer.current }),
            pane: (close) => <UpdatePane offer={signal.offer} admin={admin} close={close} />,
          },
        ]
    }
  })
}

// The four parts every installation stands on, always in the same place.
function Running({ admin }: { admin: Admin }) {
  const { t, locale, go, href } = useSessionPage()
  const { checks, status, providers } = admin
  const saved = lastBackup(admin.backup, status).at
  const count = providers
    ? providers.items.length + providers.fallback.length + (linkedSource(admin.connect.view) ? 1 : 0)
    : undefined
  const parts: { icon: SymbolName; name: string; tip: string; check: Check; to: AdminSection }[] = [
    {
      icon: 'monitor',
      name: t('adServices'),
      tip: t('adServicesText'),
      check: checks.services,
      to: 'system',
    },
    {
      icon: 'shield',
      name: t('opBackup'),
      tip: saved ? t('adLastBackup', { at: displayDate(saved, locale) }) : t('noBackup'),
      check: checks.backup,
      to: 'system',
    },
    {
      icon: 'plug',
      name: t('adProviders'),
      tip: count === undefined ? t('adData') : t('adProvidersText', { count }),
      check: checks.providers,
      to: 'providers',
    },
    {
      icon: 'mail',
      name: t('obMail'),
      tip: admin.mail?.host ?? t('adMailText'),
      check: checks.mail,
      to: 'providers',
    },
  ]
  return (
    <SettingsSection title={t('adRunning')}>
      <ul className="ob-running">
        {parts.map(({ icon, name, tip, check, to }) => (
          <li key={name}>
            <Button
              variant="row"
              title={tip}
              href={href('/betreiber', { s: to })}
              onClick={() => go('/betreiber', { s: to })}
            >
              <Icon name={icon} />
              <span>
                <small>{name}</small>
                <StateText check={check} />
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </SettingsSection>
  )
}
