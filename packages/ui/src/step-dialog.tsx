import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog } from './dialog.tsx'
import { Button, type SymbolName } from './primitives.tsx'
import { useSharedWords } from './words.ts'

export type DialogStep = {
  id: string
  // One or two words.
  label: string
  // A function receives the way to another step, for example from a summary.
  content: ReactNode | ((go: (step: number) => void) => ReactNode)
  // False while something in this step is missing.
  ready?: boolean
  // What happens before the next step, such as checking a sign-in. `go` opens it. A step
  // that already completes the window never calls it.
  next?: { label?: ReactNode; icon?: SymbolName; run: (go: () => void) => void }
  // What came before is done and cannot be changed here any more.
  closed?: boolean
}

// Where a window with several steps stands.
export function StepTrail({ labels, at }: { labels: readonly string[]; at: number }) {
  const words = useSharedWords()?.steps
  return (
    <ol className="source-steps" aria-label={words?.at(at + 1, labels.length)}>
      {labels.map((label, index) => (
        <li key={label} aria-current={index === at ? 'step' : undefined}>
          <span aria-hidden="true">{index + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  )
}

// A window whose fields do not fit at once: two to four short steps instead of scrolling.
// Every step stays in place, so entries survive going back and the window keeps the height
// of its tallest step.
export function StepDialog({
  title,
  close,
  closeLabel,
  steps,
  finish,
  other,
  busy = false,
  settled = false,
  firm = false,
  wide = false,
  start = 0,
  turned,
}: {
  title: string
  close: () => void
  closeLabel: string
  steps: readonly DialogStep[]
  // The button of the last step. It names the action and its price.
  finish: {
    label: ReactNode
    icon?: SymbolName
    ready?: boolean
    run: () => void
    // The main button of something that has to come first, for example topping up a balance.
    first?: ReactNode
  }
  // A second way to end the window from every step, such as saving without a purchase.
  other?: { label: ReactNode; ready?: boolean; run: () => void } | undefined
  // While saving the fields are locked and the window stays.
  busy?: boolean
  settled?: boolean
  // A click beside the window never closes it, for example after a sign-in elsewhere.
  firm?: boolean
  wide?: boolean
  // The step the window opens with.
  start?: number
  // Tells which step comes into view.
  turned?: (step: number) => void
}) {
  const words = useSharedWords()?.steps
  const [at, move] = useState(start)
  const go = (step: number) => {
    move(step)
    turned?.(step)
  }
  const shown = useRef<HTMLElement>(null)
  const before = useRef(at)
  useEffect(() => {
    if (before.current !== at) shown.current?.focus({ preventScroll: true })
    before.current = at
  }, [at])
  const last = at === steps.length - 1
  const next = last ? finish : steps[at]?.next
  const ready = steps[at]?.ready !== false && (!last || finish.ready !== false)
  const leave = () => {
    if (!busy) close()
  }
  return (
    <Dialog
      title={title}
      close={leave}
      closeLabel={closeLabel}
      settled={settled}
      dismissible={!busy && !firm}
    >
      <form
        className="step-form"
        data-wide={wide}
        // The browser would check hidden steps too and block without a word.
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (busy || !ready) return
          const wrong = shown.current?.querySelector<HTMLInputElement>(
            'input:invalid, select:invalid, textarea:invalid',
          )
          if (wrong) {
            wrong.reportValidity()
            return
          }
          const forward = () => go(at + 1)
          if (last) finish.run()
          else if (steps[at]?.next) steps[at].next.run(forward)
          else forward()
        }}
      >
        {steps.length > 1 && <StepTrail labels={steps.map((step) => step.label)} at={at} />}
        <fieldset className="step-stage" disabled={busy}>
          {steps.map((step, index) => (
            <section
              key={step.id}
              ref={index === at ? shown : undefined}
              className="stack compact"
              aria-label={step.label}
              tabIndex={-1}
              inert={index !== at}
            >
              {typeof step.content === 'function' ? step.content(go) : step.content}
            </section>
          ))}
        </fieldset>
        <div className="actions end">
          {!steps[at]?.closed && (
            <Button disabled={busy} onClick={at ? () => go(at - 1) : close}>
              {at ? words?.back : words?.cancel}
            </Button>
          )}
          {other && (
            <Button className="step-other" disabled={busy || other.ready === false} onClick={other.run}>
              {other.label}
            </Button>
          )}
          <Button
            type="submit"
            variant={last && finish.first ? 'plain' : 'primary'}
            icon={next && busy ? 'loading' : next?.icon}
            disabled={busy || !ready}
          >
            {next?.label ?? words?.next}
          </Button>
          {last && finish.first}
        </div>
      </form>
    </Dialog>
  )
}
