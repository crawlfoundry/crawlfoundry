import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from './primitives.tsx'

export function Dialog({
  dismissible = false,
  title,
  close,
  closeLabel,
  children,
  actions,
}: {
  title: string
  close: () => void
  closeLabel: string
  dismissible?: boolean
  children: ReactNode
  // Small buttons beside the close button, such as a refresh.
  actions?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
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
  return (
    <dialog
      aria-labelledby={id}
      ref={ref}
      onClick={
        dismissible
          ? (e) => {
              if (e.target !== e.currentTarget) return
              const rect = e.currentTarget.getBoundingClientRect()
              if (
                e.clientX < rect.left ||
                e.clientX > rect.right ||
                e.clientY < rect.top ||
                e.clientY > rect.bottom
              )
                close()
            }
          : undefined
      }
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
    >
      <div className="dialog-heading">
        <h2 id={id}>{title}</h2>
        {actions}
        <Button variant="ghost" icon="close" aria-label={closeLabel} onClick={close} />
      </div>
      <div className="dialog-content">{children}</div>
    </dialog>
  )
}
