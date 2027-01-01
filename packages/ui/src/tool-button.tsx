import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { Button, type SymbolName } from './primitives.tsx'
import { Tip } from './supplier-tooltip.tsx'

// What a click led to. Every click brings a new one, so the same words show again.
export type ToolAnswer = { good: boolean; text: string }
const answerTime = 2600

// Words of a button with the room of their longest version, so a price that arrives, a run that
// counts up or its end moves nothing beside the button. Without words yet a quiet bar stands there.
export function HeldText({ room, children }: { room: readonly string[]; children?: ReactNode }) {
  return (
    <span className="held-text">
      {room.map((text) => (
        <i key={text} data-room={text} aria-hidden="true" />
      ))}
      <span>{children}</span>
    </span>
  )
}

// The icon button of a page head. What a click led to stands in the button itself: for a
// moment the icon is a check or a cross, the tip and the announcement say what came of it.
// The size stays, so nothing beside it moves. Only a price or a count may stand beside the icon.
export function ToolButton({
  icon,
  label,
  hint = label,
  note,
  room,
  busy = false,
  disabled = false,
  answer,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof Button>, 'icon' | 'variant' | 'title' | 'aria-label'> & {
  icon: SymbolName
  // Its name, and its tip unless the hint says more.
  label: string
  hint?: string
  // What it costs or how far it is. It belongs to the name.
  note?: ReactNode
  // The longest note it will ever show. The button keeps that width from its first moment on.
  room?: string
  busy?: boolean
  // Null until the first click of a button that answers.
  answer?: ToolAnswer | null
}) {
  const [over, end] = useState<ToolAnswer>()
  const told = answer && answer !== over ? answer : undefined
  useEffect(() => {
    if (!answer) return
    const timer = setTimeout(() => end(answer), answerTime)
    return () => clearTimeout(timer)
  }, [answer])
  const said = typeof note === 'string' && !label.includes(note) ? label + ' ' + note : label
  // A note with parts of its own is read from the button itself.
  const name = note === undefined || typeof note === 'string' ? said : undefined
  return (
    <>
      <Button
        {...rest}
        icon={busy ? 'loading' : told ? (told.good ? 'check' : 'close') : icon}
        className={[note === undefined && !room ? 'icon-only' : 'noted', className]
          .filter(Boolean)
          .join(' ')}
        data-answers={answer === undefined ? undefined : ''}
        data-answer={told && (told.good ? 'good' : 'none')}
        disabled={busy || disabled}
        aria-label={name}
        data-label={label}
        // The answer has a tip of its own, also without a pointer.
        title={told ? undefined : hint}
      >
        {name === undefined && <span className="sr">{label}</span>}
        {room ? (
          <span className="tool-note">
            <HeldText room={[room]}>{note}</HeldText>
          </span>
        ) : (
          note !== undefined && <span className="tool-note">{note}</span>
        )}
        {children}
        {told && <Tip>{told.text}</Tip>}
      </Button>
      {answer !== undefined && (
        <span className="sr" role="status">
          {told?.text}
        </span>
      )}
    </>
  )
}
