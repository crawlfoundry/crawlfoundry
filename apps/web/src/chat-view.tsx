import './chat-dock.css'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ChatTier } from '@crawlfoundry/contracts/chat'
import { Button, Check, Loading, Segments, TextArea } from '@crawlfoundry/ui'
import { AiCard, AiHead, AiWindow } from './ai-connect.tsx'
import { useAiControl, type AiControl } from './ai-connect-control.ts'
import { connectedAny, payerOf } from './ai-connect-state.ts'
import { Two } from './ai-sign.tsx'
import { GoogleCard, NoRoom, PriceCard, PriceDecision } from './chat-price.tsx'
import { answering, chatAreas } from './chat-state.ts'
import type { Talk, View } from './chat-talk.ts'
import { Question, Trouble, Turn } from './chat-turn.tsx'
import { pageTitles, usePage, type Route } from './context.ts'
import { LoadProblem } from './evidence.tsx'

// The conversation and its field, the same in the bar and on its page.

// The question without an answer: on its way, with its price, or with what stands in its way.
function Waiting({ talk, again }: { talk: Talk; again: (anew?: boolean) => void }) {
  const { t } = usePage()
  const { pending, busy, history } = talk
  if (!pending) return null
  const { question, chat, terms, refused, error } = pending
  const first = !history?.turns.length
  return (
    <article className="chat-turn">
      <Question>{question}</Question>
      {terms?.payer === null ? (
        terms.google && <GoogleCard google={terms.google} />
      ) : terms && chat ? (
        <PriceCard key={terms.priceReceipt} {...{ terms, chat }} />
      ) : busy ? (
        <Loading label={t('chatSending')} />
      ) : refused === 'limit_reached' && first ? (
        <NoRoom again={() => again()} />
      ) : refused ? (
        <Trouble reason={refused} again={() => again()} anew={first ? undefined : () => again(true)} />
      ) : (
        error !== undefined && <LoadProblem error={error} retry={() => again()} />
      )}
    </article>
  )
}

// What the next question does: ask, get the own AI going again, or ask once from the balance.
function Send({
  ai,
  busy,
  stuck,
  off,
  agreed,
  wallet,
}: {
  ai: AiControl
  busy: boolean
  stuck: boolean
  off: boolean
  // The conversation already has a price the person agreed to.
  agreed: boolean
  wallet: () => void
}) {
  const { t } = usePage()
  const { view } = ai
  const other = stuck && view?.wallet
  const balance = !busy && (other || (view?.chat.way === 'wallet' && view.chat.ready))
  const waits = stuck && !other
  // The open card already leads on.
  if (waits && !ai.open)
    return (
      <Button className="ai-tall" variant="primary" type="submit" icon="plug">
        {t(view && connectedAny(view) ? 'myFix' : 'myConnect')}
      </Button>
    )
  return (
    <Button
      className="ai-tall"
      variant={balance || ai.open ? 'plain' : 'primary'}
      type={other ? 'button' : 'submit'}
      icon={busy ? 'loading' : balance ? undefined : 'up'}
      disabled={off || waits}
      aria-busy={busy}
      title={other ? t('myBalanceTip') : undefined}
      onClick={other ? wallet : undefined}
    >
      {balance ? (
        <Two
          who={t('myBalanceAsk')}
          state={t(agreed && !other ? 'myBalanceAgreed' : 'myBalanceFirst')}
        />
      ) : (
        t('chatSend')
      )}
    </Button>
  )
}

export function ChatView({
  talk,
  tiers,
  question,
  taken,
  from,
  scroller,
}: {
  talk: Talk
  tiers: ChatTier[]
  // What the search field was asked, once.
  question?: string | undefined
  taken?: (() => void) | undefined
  // The page of the app a question can bring along.
  from?: Route | undefined
  // What moves when the conversation grows. In the bar it is the conversation itself.
  scroller?: () => Element
}) {
  const { t, site, href } = usePage()
  const { history, pending, busy, draft, write } = talk
  const { depth, choose, along, take } = talk
  const tier = depth && tiers.includes(depth) ? depth : (tiers[0] ?? 'fast')
  const [stopping, halt] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const last = history?.turns.at(-1)
  const running = answering(last)
  const ai = useAiControl(site)
  const payer = ai.view && payerOf(ai.view, 'chat')
  // The own AI cannot answer now. The question stays in its field until the person decides.
  const stuck = !!payer?.own && !payer.ready && !running && !busy
  const connect = () => ai.show(ai.view && connectedAny(ai.view) ? 'card' : 'window')
  // While it answers the own computer is busy, and afterwards it is free again.
  const { reload } = ai
  const ran = useRef(running)
  useEffect(() => {
    if (ran.current && !running) reload().catch(() => undefined)
    ran.current = running
  }, [running])
  const blocked = running || busy || talk.waiting || !!talk.revoked || talk.lost !== undefined
  const area = from && chatAreas[from]
  const view = (): View =>
    area && from && along ? { area, address: href(from, { site: site.workspaceId }) } : null
  const reading = useFollow(body, scroller, [history, pending, talk.lost])

  const ask = (text: string, anew = false, payWith?: 'wallet') => {
    if (!text.trim() || blocked) return
    reading.current = false
    const wish = { question: text.trim(), tier, area: area ?? 'dashboard', view: view() }
    talk.ask(wish, anew, payWith)
  }
  const submit = (payWith?: 'wallet') => {
    if (stuck && !payWith) return connect()
    if (blocked || !draft.trim()) return
    ai.show(undefined)
    ask(draft, false, payWith)
  }
  const done = useRef<string>(undefined)
  useEffect(() => {
    // While the conversation loads the question waits.
    if (!question || talk.waiting || (!ai.view && !ai.error) || done.current === question) return
    done.current = question
    taken?.()
    // What already stands in the field is never replaced.
    const kept = draft.trim()
    if (blocked || pending?.terms || stuck)
      write(kept && kept !== question ? draft + '\n\n' + question : question)
    else ask(question)
    if (stuck) connect()
  })
  useEffect(() => {
    if (!question) done.current = undefined
  }, [question])
  // Back from the price the question stands in the field again, and so does the keyboard.
  const back = () => {
    write(draft || pending?.question || '')
    talk.withdraw()
    requestAnimationFrame(() => form.current?.querySelector('textarea')?.focus())
  }
  const again = (anew?: boolean) => pending && ask(pending.question, anew, pending.payWith)
  const terms = pending?.terms
  const empty = !history?.turns.length && !pending && !blocked
  return (
    <>
      <div ref={body} className="dock-body chat">
        {talk.waiting && <Loading label={t('loading')} />}
        {empty && (
          <div className="chat-start">
            <strong>{t('chatStart')}</strong>
            <p className="sub">{t('chatIntro')}</p>
          </div>
        )}
        <div role="log" aria-label={t('chatTitle')} aria-live="polite" aria-busy={busy}>
          {history?.turns.map((turn) => (
            <Turn
              key={turn.id}
              turn={turn}
              parts={history.parts.filter(({ turnId }) => turnId === turn.id)}
              vote={talk.vote}
              again={() => ask(turn.question)}
              anew={() => ask(turn.question, true)}
            />
          ))}
          <Waiting talk={talk} again={again} />
        </div>
        {talk.revoked && <Trouble reason={talk.revoked} again={talk.reload} />}
        {talk.lost !== undefined && <LoadProblem error={talk.lost} retry={talk.reload} />}
      </div>
      {ai.open === 'card' && !terms && <AiCard control={ai} done={() => ai.show(undefined)} />}
      {ai.open === 'window' && <AiWindow control={ai} close={() => ai.show(undefined)} />}
      {terms ? (
        <PriceDecision
          key={terms.priceReceipt}
          {...{ terms, busy }}
          view={!!area}
          pay={talk.pay}
          renew={() => again()}
          leave={back}
        />
      ) : (
        <form
          ref={form}
          className="chat-ask"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            if (!(event.target instanceof HTMLTextAreaElement)) return
            event.preventDefault()
            submit()
          }}
        >
          <AiHead
            control={ai}
            open={ai.open === 'card'}
            toggle={() => (ai.open ? ai.show(undefined) : connect())}
            running={running || busy}
          />
          <TextArea
            hiddenLabel
            label={t('chatField')}
            placeholder={t('chatField')}
            value={draft}
            change={write}
            rows={2}
            maxLength={16000}
          />
          <div className="chat-tools">
            {area && from && (
              <Check
                label={t('chatWith', { name: t(pageTitles[from]) })}
                checked={along}
                change={take}
              />
            )}
            {!history && tiers.length > 1 && (
              <Segments
                label={t('chatDepth')}
                value={tier}
                options={[
                  { value: 'fast', label: t('chatFast') },
                  { value: 'deep', label: t('chatDeep') },
                ]}
                change={choose}
              />
            )}
            {running && last ? (
              <Button
                icon={stopping ? 'loading' : 'pause'}
                disabled={stopping}
                onClick={() => {
                  halt(true)
                  talk
                    .stop(last)
                    .catch(() => talk.reload())
                    .finally(() => halt(false))
                }}
              >
                {t('chatStop')}
              </Button>
            ) : (
              <Send
                {...{ ai, busy, stuck }}
                off={blocked || !draft.trim()}
                agreed={last?.way === 'wallet'}
                wallet={() => submit('wallet')}
              />
            )}
          </div>
        </form>
      )}
    </>
  )
}

// Keeps the newest line in sight unless somebody reads further up. The returned ref says so.
function useFollow(
  body: RefObject<HTMLDivElement | null>,
  scroller: (() => Element) | undefined,
  changes: readonly unknown[],
) {
  const reading = useRef(false)
  const moving = useRef(scroller)
  // How far the newest line is from its place. On its page more may stand below the conversation.
  const rest = (node: Element) => {
    const { current } = body
    if (!current || !moving.current) return node.scrollHeight - node.scrollTop - node.clientHeight
    const below = parseFloat(getComputedStyle(current).scrollMarginBottom)
    return current.getBoundingClientRect().bottom + below - window.innerHeight
  }
  const follow = () => {
    const node = moving.current?.() ?? body.current
    if (!node || reading.current) return
    // A price is read from its top. Its buttons stand below and stay in view.
    const price = body.current?.querySelector('.chat-price')?.closest('.chat-turn')
    if (price) price.scrollIntoView({ block: 'start' })
    else node.scrollTop += rest(node)
  }
  useLayoutEffect(follow, changes)
  useEffect(() => {
    const node = moving.current?.() ?? body.current
    if (!node || !body.current) return
    let seen = { top: node.scrollTop, height: node.clientHeight }
    const target: Element | Document = node === document.scrollingElement ? document : node
    const moved = () => {
      const { scrollTop, clientHeight } = node
      const far = rest(node)
      // Somebody moved up, or on to the list below. A window that changes its size moves the
      // lines as well.
      if (Math.abs(far) <= 40) reading.current = false
      else if ((far < 0 || scrollTop < seen.top) && clientHeight === seen.height) reading.current = true
      seen = { top: scrollTop, height: clientHeight }
    }
    target.addEventListener('scroll', moved, { passive: true })
    // The keyboard of a phone, a longer question and a display that loads take or need room.
    const watch = new ResizeObserver(follow)
    watch.observe(body.current)
    for (const child of body.current.children) watch.observe(child)
    return () => {
      target.removeEventListener('scroll', moved)
      watch.disconnect()
    }
  }, [])
  return reading
}
