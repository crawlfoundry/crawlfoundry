import { useEffect, useState } from 'react'
import type { ChatTier } from '@crawlfoundry/contracts/chat'
import { Button } from '@crawlfoundry/ui'
import { RequestError } from './api.ts'
import { PastChats } from './chat-past.tsx'
import { useKeptChat, useTalk } from './chat-talk.ts'
import { ChatView } from './chat-view.tsx'
import { usePage } from './context.ts'
import { SideDock, type Dock } from './side-dock.tsx'

// Questions about the open website in the bar beside the page.
export function ChatDock({
  dock,
  question,
  tiers,
}: {
  dock: Dock
  // What the search field was asked, once.
  question: string | undefined
  tiers: ChatTier[]
}) {
  const { t, site, path, search, go } = usePage()
  const talk = useTalk(useKeptChat(!!question))
  const [past, list] = useState(false)
  const { history, busy, lost } = talk
  // The conversation this tab had open was deleted or has expired.
  const gone = lost instanceof RequestError && lost.code === 'not_found'
  useEffect(() => {
    if (gone) talk.open(undefined)
  }, [gone])
  // Opened without a question the next key belongs to the field.
  const { opened, write } = dock
  useEffect(() => {
    if (write) document.querySelector<HTMLElement>('.dock .chat-ask textarea')?.focus()
  }, [opened, write])
  const enlarge = () => {
    dock.remember({ site: site.workspaceId, path, search })
    go('/chat', { site: site.workspaceId, chat: history?.chat.id })
  }
  const tool = (icon: 'history' | 'plus' | 'enlarge', name: string, run: () => void, on = false) => (
    <Button
      variant="ghost"
      className="icon-only"
      icon={icon}
      aria-label={name}
      aria-pressed={icon === 'history' ? on : undefined}
      active={on}
      title={name}
      disabled={busy}
      onClick={run}
    />
  )
  return (
    <SideDock
      dock={dock}
      title={t(past && !question ? 'chatPast' : 'chatTitle')}
      note={site.domain}
      tools={
        <>
          {tool('history', t('chatPast'), () => list(!past), past)}
          {tool('plus', t('chatNew'), () => {
            list(false)
            talk.open(undefined)
          })}
          {tool('enlarge', t('chatPage'), enlarge)}
        </>
      }
    >
      {past && !question ? (
        <div className="dock-body chat">
          <PastChats
            current={history?.chat.id}
            remove={talk.remove}
            open={(chat) => {
              talk.open(chat)
              if (chat) list(false)
            }}
          />
          <p className="chat-own sub">{t('chatOwn')}</p>
        </div>
      ) : (
        <ChatView
          talk={talk}
          tiers={tiers}
          question={question}
          taken={() => {
            list(false)
            dock.asked()
          }}
          from={path}
        />
      )}
    </SideDock>
  )
}
