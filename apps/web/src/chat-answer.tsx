import { useQuery } from '@tanstack/react-query'
import type { ChatId, ChatPart, ChatTurn } from '@crawlfoundry/contracts/chat'
import { Button } from '@crawlfoundry/ui'
import { addressBook, addressStore } from './address-book.ts'
import { RequestError } from './api.ts'
import { chatApi } from './chat-api.ts'
import { ChatDisplay } from './chat-display.tsx'
import { offeredView, pageOf } from './chat-state.ts'
import { pageTitles, usePage, type Route, type Search } from './context.ts'
import { areaOpen } from './site-areas.ts'

type Shown = Extract<ChatPart['payload'], { kind: 'display' }>
type Place = { chat: ChatId; turn: ChatTurn; number: number }

function OpenPage({ route, search = {} }: { route: Route | undefined; search?: Search }) {
  const { t, site, go, href } = usePage()
  if (!route || !areaOpen(site, route)) return null
  const target = { ...search, site: site.workspaceId }
  return (
    <Button
      variant="link"
      icon="right"
      href={href(route, target)}
      onClick={() => {
        go(route, target)
      }}
    >
      {t('chatOpen', { name: t(pageTitles[route]) })}
    </Button>
  )
}

// A view the answer points at. Only a page of this website that the address table knows opens.
export function OfferedView({ shown }: { shown: Shown }) {
  const { data, site } = usePage()
  const { address } = shown.input
  const book = addressBook(data, addressStore.version())
  const view = typeof address === 'string' ? offeredView(address, site.workspaceId, book) : undefined
  return view ? <OpenPage {...view} /> : null
}

// The figures of an answer, read again with the rights of the person who looks.
export function Figures({ shown, chat, turn, number }: Place & { shown: Shown }) {
  const { t, data, site, generation } = usePage()
  const { session } = data.identity
  const { workspaceId, accessRevision } = site
  const query = useQuery({
    queryKey: ['chat-figures', generation, session, workspaceId, accessRevision, chat, turn.id, number],
    queryFn: ({ signal }) => chatApi(session, site).figures(chat, turn.id, number, signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const open = <OpenPage route={pageOf(shown)} />
  const { error } = query
  // An older answer may name a query that no display draws. Its page still opens.
  if (error instanceof RequestError && error.code === 'not_found') return open
  const failure = error instanceof RequestError ? error : undefined
  return (
    <figure className="chat-figures">
      {query.data && !error && query.fetchStatus === 'idle' ? (
        <ChatDisplay
          state="ready"
          workspaceId={workspaceId}
          name={shown.display as 'audit'}
          answer={query.data}
        />
      ) : error ? (
        <ChatDisplay
          state="error"
          code={(failure?.code ?? 'unavailable') as 'unavailable'}
          {...(failure?.id && { requestId: failure.id })}
        />
      ) : (
        <ChatDisplay state="loading" />
      )}
      <figcaption>
        {error && (
          <Button
            variant="link"
            icon="refresh"
            onClick={() => {
              query.refetch().catch(() => undefined)
            }}
          >
            {t('retry')}
          </Button>
        )}
        {open}
      </figcaption>
    </figure>
  )
}
