import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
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
      {(leave, id, back) => (
        <>
          <div className="dialog-heading">
            {back}
            <h2 id={id} tabIndex={-1}>
              {title}
            </h2>
            {actions}
            <Button variant="ghost" icon="close" aria-label={closing.closeLabel} onClick={leave} />
          </div>
          <div className="dialog-content">{children}</div>
        </>
      )}
    </DialogFrame>
  )
}

type FrameProps = Closing & {
  entered?: boolean
  className?: string
  children: (leave: () => void, id: string, back: ReactNode) => ReactNode
}

// Undefined outside a window, null until the frame is mounted.
const Frame = createContext<HTMLDialogElement | null | undefined>(undefined)

export function DialogFrame(props: FrameProps) {
  const parent = useContext(Frame)
  if (parent === null) return null
  // A page is a sibling of the original form, even when its button is deep inside it.
  return parent ? createPortal(<Surface {...props} parent={parent} />, parent) : <Surface {...props} />
}

function suspendOthers(active: HTMLElement) {
  const before = document.activeElement
  const owner = active.parentElement!
  const rest = [...owner.children].filter(
    (part): part is HTMLElement => part instanceof HTMLElement && part !== active && !part.inert,
  )
  for (const part of rest) part.inert = true
  return () => {
    for (const part of rest) part.inert = false
    // Wait until the old page is gone. A successful request can replace its button.
    queueMicrotask(() => {
      if (!owner.isConnected || owner.inert) return
      if (before instanceof HTMLElement && owner.contains(before))
        return before.focus({ preventScroll: true })
      const title = owner.closest('dialog')?.getAttribute('aria-labelledby')
      if (title) document.getElementById(title)?.focus({ preventScroll: true })
    })
  }
}

function Surface({
  parent,
  dismissible = false,
  settled = false,
  entered,
  close,
  closeLabel,
  className,
  children,
}: FrameProps & { parent?: HTMLDialogElement }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const [host, mount] = useState<HTMLDialogElement | null>(null)
  const id = useId()
  const words = useSharedWords()
  const [asking, ask] = useState(false)
  const search = useRef(dismissible)
  useLayoutEffect(() => {
    if (parent && page.current) {
      const restore = suspendOthers(page.current)
      const title = parent.getAttribute('aria-labelledby')
      parent.setAttribute('aria-labelledby', id)
      document.getElementById(id)?.focus({ preventScroll: true })
      return () => {
        if (title) parent.setAttribute('aria-labelledby', title)
        restore()
      }
    }
    const box = dialog.current!
    const before = document.activeElement
    box.showModal()
    mount(box)
    if (search.current)
      box.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true })
    return () => {
      box.close()
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [parent, id])
  const entries = useEntries(parent ? page : dialog, settled)
  const any = () => entered ?? (!settled && entries.any())
  const touched = () => entered ?? (!settled && entries.touched())
  const leave = () => {
    if (asking) ask(false)
    else if (words && any()) ask(true)
    else close()
  }
  // Only the visible page handles a native cancel, never a cancelled file picker.
  useLayoutEffect(() => {
    const box = parent ?? dialog.current!
    const cancel = (event: Event) => {
      if (event.target !== box || box.getAttribute('aria-labelledby') !== id) return
      event.preventDefault()
      // The page below becomes the visible one while this event is still on its way.
      event.stopImmediatePropagation()
      leave()
    }
    box.addEventListener('cancel', cancel)
    return () => box.removeEventListener('cancel', cancel)
  })
  const beside = (e: MouseEvent<HTMLDialogElement>) => {
    if (!dismissible || asking || e.target !== e.currentTarget || touched()) return
    if (e.currentTarget.getAttribute('aria-labelledby') !== id) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      close()
  }
  const back = parent && (
    <Button variant="ghost" icon="left" aria-label={words?.steps?.back ?? closeLabel} onClick={leave} />
  )
  const content = (
    <Frame.Provider value={parent ?? host}>
      {children(leave, id, back)}
      {asking && words && (
        <Discard
          words={words.discard}
          stay={() => ask(false)}
          leave={() => {
            ask(false)
            close()
          }}
        />
      )}
    </Frame.Provider>
  )
  if (parent)
    return (
      <div
        ref={page}
        className={'dialog-page' + (className ? ' ' + className : '')}
        onSubmit={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        {content}
      </div>
    )
  return (
    <dialog
      aria-labelledby={id}
      className={className}
      ref={dialog}
      onClick={beside}
      onKeyDown={(e) => {
        // Keep repeated Escape from forcing a native close. Searches and popovers go first.
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return
        if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
        if (e.currentTarget.querySelector(':popover-open')) return
        e.stopPropagation()
        e.preventDefault()
        e.currentTarget.dispatchEvent(new Event('cancel', { cancelable: true }))
      }}
    >
      {content}
    </dialog>
  )
}

function Discard({
  words,
  stay,
  leave,
}: {
  words: SharedWords['discard']
  stay: () => void
  leave: () => void
}) {
  const id = useId()
  const footer = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const bar = footer.current!
    const restore = suspendOthers(bar)
    bar.querySelector('button')?.focus({ preventScroll: true })
    return restore
  }, [])
  return (
    <footer ref={footer} className="dialog-discard" role="group" aria-labelledby={id}>
      <strong id={id} role="alert">
        {words.title}
      </strong>
      <div className="actions">
        <Button variant="primary" onClick={stay}>
          {words.stay}
        </Button>
        <Button className="danger" onClick={leave}>
          {words.leave}
        </Button>
      </div>
    </footer>
  )
}
