import { useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useEntries } from './dialog-entries.ts'
import { Button } from './primitives.tsx'
import { useSharedWords, type SharedWords } from './words.ts'

type Closing = {
  close: () => void
  closeLabel: string
  dismissible?: boolean
  // Closing loses nothing: the window only shows something or has saved every entry.
  settled?: boolean
}

// The one window of the product. As long as something is entered, a click beside it does
// nothing, Escape and the cross ask before the entries are gone. Buttons of the window
// that call `close` themselves, such as "Cancel", mean it.
export function Dialog({
  title,
  children,
  actions,
  ...closing
}: Closing & {
  title: string
  children: ReactNode
  // Small buttons beside the close button, such as a refresh.
  actions?: ReactNode
}) {
  return (
    <DialogFrame {...closing}>
      {(leave, id) => (
        <>
          <div className="dialog-heading">
            <h2 id={id}>{title}</h2>
            {actions}
            <Button variant="ghost" icon="close" aria-label={closing.closeLabel} onClick={leave} />
          </div>
          <div className="dialog-content">{children}</div>
        </>
      )}
    </DialogFrame>
  )
}

// The window itself with its ways out. What it shows names it with the given ID.
export function DialogFrame({
  dismissible = false,
  settled = false,
  entered,
  close,
  closeLabel,
  className,
  children,
}: Closing & {
  // Known by the window itself, when its fields do not tell.
  entered?: boolean
  className?: string
  children: (leave: () => void, id: string) => ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const words = useSharedWords()
  const [asking, ask] = useState(false)
  useLayoutEffect(() => {
    const dialog = ref.current
    const before = document.activeElement
    dialog?.showModal()
    if (dismissible)
      dialog?.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true })
    return () => {
      dialog?.close()
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [dismissible])
  const entries = useEntries(ref, settled)
  const any = () => entered ?? (!settled && entries.any())
  const touched = () => entered ?? (!settled && entries.touched())
  const leave = () => {
    if (words && any()) ask(true)
    else close()
  }
  const beside = (e: MouseEvent<HTMLDialogElement>) => {
    if (!dismissible || e.target !== e.currentTarget || touched()) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      close()
  }
  return (
    <dialog
      aria-labelledby={id}
      className={className}
      ref={ref}
      onClick={beside}
      onKeyDown={(e) => {
        // A browser may close a window that refuses Escape twice. Answering the key itself
        // keeps the entries. A search first empties itself, an open list closes first.
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return
        if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
        if (e.currentTarget.querySelector(':popover-open')) return
        e.stopPropagation()
        e.preventDefault()
        leave()
      }}
      onCancel={(e) => {
        e.stopPropagation()
        // A file choice that was cancelled is no wish to close the window.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        leave()
      }}
    >
      {children(leave, id)}
      {asking && words && (
        <Discard
          words={words.discard}
          closeLabel={closeLabel}
          stay={() => ask(false)}
          leave={() => {
            ask(false)
            close()
          }}
        />
      )}
    </dialog>
  )
}

function Discard({
  words,
  closeLabel,
  stay,
  leave,
}: {
  words: SharedWords['discard']
  closeLabel: string
  stay: () => void
  leave: () => void
}) {
  const id = useId()
  // Enter keeps the entries.
  useLayoutEffect(() => document.getElementById(id)?.focus(), [id])
  return (
    <Dialog title={words.title} close={stay} closeLabel={closeLabel}>
      <div className="stack">
        <p>{words.text}</p>
        <div className="actions end">
          <Button className="danger" onClick={leave}>
            {words.leave}
          </Button>
          <Button id={id} variant="primary" onClick={stay}>
            {words.stay}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
