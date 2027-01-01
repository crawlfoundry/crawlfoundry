import './chat-page.css'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChatId } from '@crawlfoundry/contracts/chat'
import {
  Button,
  Loading,
  Notice,
  PageHeader,
  GhostList,
  pageScroller,
  Panel,
  ToolButton,
} from '@crawlfoundry/ui'
import { PastChats } from './chat-past.tsx'
import { useAi } from './ai-display.ts'
import { AiOff } from './ai-off.tsx'
import { refused } from './api-response.ts'
import { chatTierQuery } from './chat-state.ts'
import { useKeptChat, useTalk } from './chat-talk.ts'
import { ChatView } from './chat-view.tsx'
import { pageTitles, usePage, type Shell } from './context.ts'
import { useOpenDock } from './side-dock.tsx'

// Longer conversations on a page of their own: the list on the left, the open one beside it.
// The bar shows the same conversation as soon as the page is left.
export function ChatPage({ t }: { t: Shell['t'] }) {
  const { data, site } = usePage()
  const ai = useAi()
  const tiers = useQuery({ ...chatTierQuery(data.identity.session, site), enabled: ai })
  return (
    <>
      <PageHeader title={t(pageTitles['/chat'])} />
      {!ai ? (
        <AiOff backdrop={<GhostList label={t('chatTitle')} rows={6} />} />
      ) : tiers.isPending ? (
        <Loading label={t('loading')} />
      ) : !refused(tiers.error) && tiers.data?.length ? (
        <Conversations key={site.workspaceId + site.accessRevision} tiers={tiers.data} />
      ) : (
        // Without the chat this address leads nowhere, like every unknown one.
        <Notice title={t('notAvailable')} />
      )}
    </>
  )
}

function Conversations({ tiers }: { tiers: Parameters<typeof ChatView>[0]['tiers'] }) {
  const { t, site, search, go } = usePage()
  const dock = useOpenDock()
  const bar = useKeptChat()
  const id = ChatId.safeParse(search.chat).data
  const talk = useTalk({
    id,
    keep: (chat) => {
      bar.keep(chat)
      go('/chat', { site: site.workspaceId, chat }, true)
    },
  })
  useEffect(() => {
    if (id && id !== bar.id) bar.keep(id)
  })
  const back = () => {
    const previous = dock?.beforePage
    dock?.open({ kind: 'chat' })
    if (previous?.site === site.workspaceId)
      go(previous.path, { ...previous.search, site: site.workspaceId })
    else go('/uebersicht', { site: site.workspaceId })
  }
  return (
    <div className="chat-page">
      <Panel
        className="chat-list"
        title={t('chatPast')}
        tools={
          <ToolButton
            icon="plus"
            label={t('chatNew')}
            disabled={talk.busy}
            onClick={() => talk.open(undefined)}
          />
        }
      >
        <PastChats current={id} remove={talk.remove} open={talk.open} />
        <p className="chat-own sub">{t('chatOwn')}</p>
      </Panel>
      <Panel
        className="chat-talk"
        title={<span className="truncate">{talk.history?.chat.title ?? t('chatNew')}</span>}
        tools={
          <Button icon="dock" onClick={back}>
            {t('chatToDock')}
          </Button>
        }
      >
        <ChatView
          talk={talk}
          tiers={tiers}
          question={dock?.question}
          taken={dock?.asked}
          scroller={pageScroller}
        />
      </Panel>
    </div>
  )
}
