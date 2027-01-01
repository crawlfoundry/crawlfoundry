import { lazy, Suspense, useState, type ReactNode } from 'react'
import type { ChatPart } from '@crawlfoundry/contracts/chat'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { proposed } from './chat-wish.ts'
import { ChatText } from './chat-text.tsx'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { useFreeTask } from './free-task.ts'
import { areaOpen } from './site-areas.ts'

// What an answer suggests. The chat itself changes and buys nothing: a person creates the task
// with the own rights, and a purchase starts in the window every purchase starts in.

const Purchase = lazy(() => import('./chat-purchase.tsx').then((m) => ({ default: m.Purchase })))

export function Card({
  icon,
  title,
  note,
  children,
}: {
  icon: SymbolName
  title: string
  note: string
  children: ReactNode
}) {
  return (
    <section className="chat-card" aria-label={title}>
      <header>
        <span className="tile blue">
          <Icon name={icon} />
        </span>
        <div>
          <h4>{title}</h4>
          <span className="sub">{note}</span>
        </div>
      </header>
      {children}
    </section>
  )
}

type Payload<Kind> = Extract<ChatPart['payload'], { kind: Kind }>

export function TaskCard({ id, task }: { id: string; task: Payload<'task'> }) {
  const { t, site, go, href } = usePage()
  const { offered, create } = useFreeTask()
  const command = useCommand()
  // The tab remembers what it created. Asked again, the server answers with the same task.
  const key = 'cf.chat.task.' + id
  const [made, keep] = useState(() => sessionStorage.getItem(key) ?? undefined)
  const [gone, refuse] = useState(false)
  const add = () =>
    command.run(
      () => create({ goal: task.title, rationale: task.description.slice(0, 2000) }),
      ({ status, packageId }) => {
        if (status === 'dismissed') return refuse(true)
        sessionStorage.setItem(key, packageId)
        keep(packageId)
      },
    )
  const target = { site: site.workspaceId, task: made }
  return (
    <Card
      icon="checked"
      title={t('chatTask')}
      note={t(made ? 'chatTaskMade' : 'chatTaskNote', { domain: site.domain })}
    >
      <div className="chat-card-text">
        <strong>{task.title}</strong>
        <ChatText text={task.description} />
      </div>
      {offered && (
        <div className="actions">
          {made ? (
            <Button icon="check" href={href('/action', target)} onClick={() => go('/action', target)}>
              {t('chatTaskOpen')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={command.pending ? 'loading' : gone ? 'close' : 'plus'}
              disabled={command.pending || gone}
              aria-busy={command.pending}
              onClick={add}
            >
              {t(gone ? 'chatTaskGone' : 'chatTaskAdd')}
            </Button>
          )}
        </div>
      )}
      {command.error !== undefined && command.problemIn(command.clear)}
    </Card>
  )
}

export function OfferCard({ offer }: { offer: Payload<'offer'> }) {
  const { t, site } = usePage()
  const wish = proposed(offer)
  const open = !!wish && areaOpen(site, '/datenbank')
  const name = {
    ranks: 'chatBuyRanks',
    results: 'chatBuyResults',
    figures: 'chatBuyFigures',
  } as const
  return (
    <Card
      icon="wallet"
      title={t(wish ? name[wish.kind] : 'chatOffer')}
      note={wish?.count === undefined ? t('chatBuyFilter') : t('chatBuyCount', { count: wish.count })}
    >
      <p className="sub">{t(open ? 'chatBuyNote' : 'chatBuyClosed')}</p>
      {open && (
        <div className="actions">
          <Suspense
            fallback={
              <Button variant="primary" icon="loading" disabled>
                {t('chatBuyPrice')}
              </Button>
            }
          >
            <Purchase wish={wish} />
          </Suspense>
        </div>
      )}
    </Card>
  )
}
