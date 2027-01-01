import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog } from './dialog.tsx'
import { Button, useReviewed, type SymbolName } from './primitives.tsx'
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

type StepFormProps = {
  close: () => void
  // The button of the first step, where the steps are a page of a larger window. Else "Cancel".
  leave?: ReactNode
  steps: readonly DialogStep[]
  // The button of the last step. It names the action and its price.
  finish: {
    label: ReactNode
    // A price rendered inside a composite label.
    price?: string | number | undefined
    icon?: SymbolName
    ready?: boolean
    run: () => void
    // The main button of something that has to come first, for example topping up a balance.
    first?: ReactNode
    // It removes or refuses something.
    className?: string | undefined
    // The main button stands in the step instead, for example to raise a limit.
    quiet?: boolean
    // Nothing can be started here, for example while the same purchase runs already.
    none?: boolean
  }
  // A second way to end the window from every step, such as saving without a purchase.
  other?: { label: ReactNode; busy?: boolean; ready?: boolean; run: () => void } | undefined
  // While saving the fields are locked and the window stays.
  busy?: boolean
  wide?: boolean
  // The step the window opens with.
  start?: number
  // Tells which step comes into view.
  turned?: (step: number) => void
}
// A window whose fields do not fit at once: two to four short steps instead of scrolling.
// Every step stays in place, so entries survive going back and the window keeps the height
// of its tallest step.
export function StepDialog({
  title,
  closeLabel,
  settled = false,
  firm = false,
  ...form
}: StepFormProps & {
  title: string
  closeLabel: string
  settled?: boolean
  // A click beside the window never closes it, for example after a sign-in elsewhere.
  firm?: boolean
}) {
  const { busy, close } = form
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
      <StepForm {...form} />
    </Dialog>
  )
}

export function StepForm({
  close,
  leave,
  steps,
  finish,
  other,
  busy = false,
  wide = false,
  start = 0,
  turned,
}: StepFormProps) {
  const words = useSharedWords()?.steps
  const [turn, move] = useState(start)
  // A window may have fewer steps once it gets wider.
  const at = Math.min(turn, steps.length - 1)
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
  const ready = steps[at]?.ready !== false && (!last || (finish.ready !== false && !finish.none))
  const label = typeof finish.label === 'string' ? finish.label : ''
  const reviewed = useReviewed(
    last && ready && !busy ? JSON.stringify([steps[at]?.id, label, finish.price]) : undefined,
  )
  function backButton() {
    if (steps[at]?.closed) return null
    return (
      <Button disabled={busy} onClick={at ? () => go(at - 1) : close}>
        {at ? words?.back : (leave ?? words?.cancel)}
      </Button>
    )
  }
  return (
    <form
      className="step-form"
      data-wide={wide}
      // The browser would check hidden steps too and block without a word.
      noValidate
      // Enter in a search field looks for something, it never leads on.
      onKeyDown={(event) => {
        const field = event.target
        if (
          event.key === 'Enter' &&
          (event.repeat || (field instanceof HTMLInputElement && field.type === 'search'))
        )
          event.preventDefault()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        if (busy || !ready || (last && !reviewed)) return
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
        {backButton()}
        {other && (
          <Button
            className="step-other"
            icon={other.busy ? 'loading' : undefined}
            disabled={busy || other.ready === false}
            onClick={other.run}
          >
            {other.label}
          </Button>
        )}
        {!(last && finish.none) && (
          <Button
            type="submit"
            aria-disabled={(last && !reviewed) || undefined}
            onClick={(event) => {
              if (last && (event.detail > 1 || !reviewed)) event.preventDefault()
            }}
            variant={last && (finish.first || finish.quiet) ? 'plain' : 'primary'}
            className={last ? finish.className : undefined}
            icon={next && busy && !other?.busy ? 'loading' : next?.icon}
            disabled={busy || !ready}
          >
            {next?.label ?? words?.next}
          </Button>
        )}
        {last && finish.first}
      </div>
    </form>
  )
}
