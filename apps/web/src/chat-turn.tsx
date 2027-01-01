import { useState, type ReactNode } from 'react'
import { personal } from '@crawlfoundry/contracts/ai-payer'
import type { ChatPart, ChatReason, ChatTurn } from '@crawlfoundry/contracts/chat'
import { Button, Icon, Loading, Notice, Select, ToolButton, type ToolAnswer } from '@crawlfoundry/ui'
import { payerLabel } from './ai-connect-state.ts'
import { Figures, OfferedView } from './chat-answer.tsx'
import { OfferCard, TaskCard } from './chat-cards.tsx'
import { sourcesOf, type Sources } from './chat-sources.ts'
import { answering } from './chat-state.ts'
import type { Talk } from './chat-talk.ts'
import { ChatText } from './chat-text.tsx'
import { StudyDisplay } from './competitor-study-card.tsx'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

// Why there is no answer, or only a part of one, and what helps.
const reasons: Record<ChatReason, [title: Label, next: Label]> = {
  interrupted: ['chatInterrupted', 'chatInterruptedNext'],
  unavailable: ['chatUnavailable', 'chatUnavailableNext'],
  forbidden: ['chatForbidden', 'chatForbiddenNext'],
  limit_reached: ['chatLimit', 'chatLimitNext'],
  not_shared: ['chatNotShared', 'chatNotSharedNext'],
  model_price: ['aiModelPrice', 'aiModelPriceNext'],
  invalid_response: ['chatInvalid', 'chatInvalidNext'],
}
export function Trouble({
  reason,
  reference,
  again,
  anew,
}: {
  reason: ChatReason
  // The turn the operator finds in the log.
  reference?: string | undefined
  again: () => void
  // Asks in another conversation, where this one is full.
  anew?: (() => void) | undefined
}) {
  const { t } = usePage()
  const [title, next] = reasons[reason]
  const fresh = reason === 'limit_reached' ? anew : undefined
  return (
    <Notice
      alert
      tone="amber"
      icon="warning"
      title={t(title)}
      description={
        <>
          {t(next)}
          {reference && (
            <code className="chat-reference">
              {t('chatDisplayReference', { id: reference.slice(0, 8) })}
            </code>
          )}
        </>
      }
      action={
        reason !== 'forbidden' && (
          <Button icon={fresh ? 'plus' : 'refresh'} onClick={fresh ?? again}>
            {t(reason === 'model_price' ? 'aiPricePreview' : fresh ? 'chatAnew' : 'chatAgain')}
          </Button>
        )
      }
    />
  )
}

export function Question({ children }: { children: string }) {
  const { t } = usePage()
  return (
    <h3 className="chat-question">
      <span className="sr">{t('chatField')}: </span>
      {children}
    </h3>
  )
}

function Part({ part, turn, sources }: { part: ChatPart; turn: ChatTurn; sources: Sources }) {
  const { payload, number } = part
  if (payload.kind === 'text') return <ChatText text={payload.text} sources={sources} />
  if (payload.kind === 'task') return <TaskCard id={turn.id + '.' + number} task={payload} />
  if (payload.kind === 'offer') return <OfferCard offer={payload} />
  if (payload.kind === 'call') return null
  if (payload.display === 'open_view') return <OfferedView shown={payload} />
  if (payload.display === 'study') return <StudyDisplay shown={payload} />
  return <Figures shown={payload} chat={turn.chatId} turn={turn} number={number} />
}

function SourceList({ sources: { list } }: { sources: Sources }) {
  const { t, site, go, href } = usePage()
  if (!list.length) return null
  return (
    <nav className="chat-sources" aria-label={t('chatSources')}>
      <span className="sub">{t('chatSources')}</span>
      {list.map(({ number, name, route, search }) => {
        const target = { site: site.workspaceId, ...search }
        return (
          <Button
            key={number}
            variant="link"
            href={href(route, target)}
            onClick={() => go(route, target)}
          >
            <span className="chat-mark" aria-hidden="true">
              {number}
            </span>
            {t(name)}
          </Button>
        )
      })}
    </nav>
  )
}

const causes = {
  none: 'chatWhy',
  wrong_figure: 'chatWhyFigure',
  missed_question: 'chatWhyMissed',
  too_vague: 'chatWhyVague',
  hard_to_read: 'chatWhyHard',
} as const satisfies Record<string, Label>
type Cause = keyof typeof causes
const isCause = (value: string | null): value is Cause => !!value && Object.hasOwn(causes, value)

// Copy, thumbs and the reason for a thumb down. The answer to a click stands in its button.
function Verdict({ turn, text, vote }: { turn: ChatTurn; text: string; vote: Talk['vote'] }) {
  const { t } = usePage()
  const [copied, copy] = useState<ToolAnswer | null>(null)
  const [voted, tell] = useState<{ up: ToolAnswer | null; down: ToolAnswer | null }>({
    up: null,
    down: null,
  })
  const [busy, work] = useState<'up' | 'down'>()
  const rate = (feedback: ChatTurn['feedback'], cause: Cause = 'none') => {
    const button = feedback ?? turn.feedback ?? 'up'
    work(button)
    const told = (good: boolean) => {
      const answer = { good, text: t(good ? 'chatThanks' : 'chatVoteFailed') }
      work(undefined)
      tell({ up: null, down: null, [button]: feedback || !good ? answer : null })
    }
    vote(turn, { feedback, feedbackReason: cause === 'none' ? null : cause }).then(told, () =>
      told(false),
    )
  }
  const thumb = (side: 'up' | 'down') => (
    <ToolButton
      icon={side === 'up' ? 'like' : 'dislike'}
      label={t(side === 'up' ? 'chatGood' : 'chatBad')}
      aria-pressed={turn.feedback === side}
      active={turn.feedback === side}
      busy={busy === side}
      answer={voted[side]}
      onClick={() => rate(turn.feedback === side ? null : side)}
    />
  )
  return (
    <div className="chat-verdict">
      {turn.feedback === 'down' && (
        <Select
          label={t('chatWhy')}
          value={isCause(turn.feedbackReason) ? turn.feedbackReason : 'none'}
          options={(Object.keys(causes) as Cause[]).map((value) => ({
            value,
            label: t(causes[value]),
          }))}
          disabled={!!busy}
          change={(cause) => rate('down', cause)}
        />
      )}
      {text && (
        <ToolButton
          icon="copy"
          label={t('chatCopy')}
          answer={copied}
          onClick={() => {
            navigator.clipboard.writeText(text).then(
              () => copy({ good: true, text: t('chatCopied') }),
              () => copy({ good: false, text: t('chatCopyFailed') }),
            )
          }}
        />
      )}
      {thumb('up')}
      {thumb('down')}
    </div>
  )
}

export function Turn({
  turn,
  parts,
  vote,
  again,
  anew,
}: {
  turn: ChatTurn
  parts: ChatPart[]
  vote: Talk['vote']
  again: () => void
  anew: () => void
}) {
  const { t } = usePage()
  const sources = sourcesOf(parts)
  const running = answering(turn)
  const held = parts.some(({ payload: p }) => p.kind === 'call' && p.outcome === 'not_shared')
  const texts = parts.flatMap(({ payload }) => (payload.kind === 'text' ? payload.text : []))
  const writing = running && parts.at(-1)?.payload.kind === 'text'
  let note: ReactNode
  if (turn.state === 'stopped')
    note = (
      <>
        <Icon name="pause" />
        {t('chatStopped')}
      </>
    )
  else if (held) note = t('chatHeld')
  else if (turn.way && (personal(turn.way) || turn.way === 'wallet')) note = t(payerLabel(turn.way))
  return (
    <article className="chat-turn" data-state={turn.state}>
      <Question>{turn.question}</Question>
      {parts.map((part) => (
        <Part key={part.number} part={part} turn={turn} sources={sources} />
      ))}
      {running && <Loading label={t(writing ? 'chatWriting' : 'chatRunning')} />}
      {turn.reason && <Trouble reason={turn.reason} reference={turn.id} again={again} anew={anew} />}
      {!running && (
        <footer>
          <SourceList sources={sources} />
          {note && <p className="chat-note sub">{note}</p>}
          {parts.length > 0 && <Verdict turn={turn} text={texts.join('\n\n')} vote={vote} />}
        </footer>
      )}
    </article>
  )
}
