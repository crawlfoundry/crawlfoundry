import { useEffect, useState } from 'react'
import type { Chat, ChatId } from '@crawlfoundry/contracts/chat'
import { Button, Loading, ToolButton, type ToolAnswer } from '@crawlfoundry/ui'
import { chatAreas, pastGroups } from './chat-state.ts'
import { usePastChats, type Talk } from './chat-talk.ts'
import { pageTitles, usePage, type Route } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import type { Label } from './messages.ts'

// The own conversations about this website. Nobody else sees them, no colleague and no operator.

const groupNames = { today: 'chatToday', week: 'chatWeek', older: 'chatOlder' } as const
const areaNames = new Map<string, Label>(
  Object.entries(chatAreas).map(([route, area]) => [area, pageTitles[route as Route]]),
)

// The first click asks in the button itself, the second one deletes. Left alone it calms down.
const patience = 4000
function Remove({ chat, remove }: { chat: Chat; remove: Talk['remove'] }) {
  const { t } = usePage()
  const [armed, arm] = useState(false)
  const [busy, work] = useState(false)
  const [answer, tell] = useState<ToolAnswer | null>(null)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => arm(false), patience)
    return () => clearTimeout(timer)
  }, [armed])
  return (
    <ToolButton
      icon={armed ? 'warning' : 'trash'}
      label={t(armed ? 'chatRemoveSure' : 'chatRemove', { title: chat.title })}
      hint={t(armed ? 'chatRemoveAgain' : 'chatRemoveShort')}
      className={armed ? 'armed' : ''}
      busy={busy}
      answer={answer}
      onBlur={() => arm(false)}
      onClick={() => {
        if (!armed) return arm(true)
        arm(false)
        work(true)
        const told = (good: boolean) => {
          work(false)
          if (!good) tell({ good, text: t('chatRemoveFailed') })
        }
        remove(chat.id).then(told, () => told(false))
      }}
    />
  )
}

export function PastChats({
  current,
  open,
  remove,
}: {
  current: ChatId | undefined
  open: (chat: ChatId | undefined) => void
  remove: Talk['remove']
}) {
  const { t, locale } = usePage()
  const past = usePastChats()
  if (past.isError) return <LoadProblem query={past} />
  if (!past.data) return <Loading label={t('loading')} />
  const now = Date.now()
  const when = ({ lastAt }: Chat) =>
    new Intl.DateTimeFormat(
      locale,
      new Date(lastAt).toDateString() === new Date(now).toDateString()
        ? { timeStyle: 'short' }
        : { day: 'numeric', month: 'short' },
    ).format(lastAt)
  if (!past.data.chats.length) return <p className="chat-none sub">{t('chatNone')}</p>
  return (
    <div className="chat-past">
      {pastGroups(past.data.chats, now).map(([name, chats]) => (
        <section key={name} aria-label={t(groupNames[name])}>
          <h3 className="sub">{t(groupNames[name])}</h3>
          <ul>
            {chats.map((chat) => (
              <li key={chat.id} data-current={chat.id === current || undefined}>
                <Button
                  variant="row"
                  aria-current={chat.id === current ? 'true' : undefined}
                  title={chat.title}
                  onClick={() => open(chat.id)}
                >
                  <span className="truncate">{chat.title}</span>
                  <span className="truncate sub">
                    {[t(areaNames.get(chat.area) ?? 'chatTitle'), when(chat)].join(', ')}
                  </span>
                </Button>
                <Remove chat={chat} remove={remove} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
