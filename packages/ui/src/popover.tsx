import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Icon } from './primitives.tsx'

// Something small to choose or read, above everything else and tied to its button. It uses the
// platform popover: light dismiss, Escape and focus return. The page below never moves.
export function Popover({
  label,
  face,
  look = '',
  disabled = false,
  children,
}: {
  // Names what opens.
  label: string
  face: ReactNode
  look?: string | undefined
  disabled?: boolean | undefined
  children: ReactNode
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const node = panel.current
    const anchor = node?.previousElementSibling
    if (!open || !node || !anchor) return
    function place() {
      if (!node || !anchor) return
      const face = anchor.getBoundingClientRect()
      const [width, height] = [node.offsetWidth, node.offsetHeight]
      const below = innerHeight - face.bottom - 12
      const top = below >= height || below >= face.top ? face.bottom + 6 : face.top - height - 6
      node.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px'
      // Without the scroll bar of the page, which would cover the edge.
      const right = document.body.clientWidth - 8
      node.style.left = Math.max(8, Math.min(face.left, right - width)) + 'px'
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(node)
    addEventListener('scroll', place, { capture: true, passive: true })
    addEventListener('resize', place)
    return () => {
      watch.disconnect()
      removeEventListener('scroll', place, { capture: true })
      removeEventListener('resize', place)
    }
  }, [open])
  return (
    <>
      <Button
        variant="ghost"
        className={['pop-face', look].join(' ')}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
        disabled={disabled}
      >
        {face}
      </Button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="pop"
        onToggle={(event) => setOpen(event.currentTarget.matches(':popover-open'))}
      >
        {open && children}
      </div>
    </>
  )
}

// Several of a list behind one field. The field says how many and never grows.
export function CheckMenu<T extends string>({
  label,
  face,
  options,
  selected,
  change,
  texts,
  disabled = false,
}: {
  label: string
  // "5 of 12 keywords".
  face: string
  options: { value: T; label: string }[]
  selected: readonly T[]
  change: (values: T[]) => void
  texts: { all: string; none: string }
  disabled?: boolean | undefined
}) {
  const pick = (value: T, on: boolean) =>
    change(
      options.flatMap((o) => ((o.value === value ? on : selected.includes(o.value)) ? [o.value] : [])),
    )
  return (
    <Popover
      label={label}
      look="pop-field"
      disabled={disabled}
      face={
        <>
          <span>{face}</span>
          <Icon name="expand" />
        </>
      }
    >
      <div className="pop-list" role="group" aria-label={label} tabIndex={-1}>
        {options.map((option) => (
          <label key={option.value} className="check-control">
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={(event) => pick(option.value, event.currentTarget.checked)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      <div className="pop-foot">
        <Button variant="link" onClick={() => change(options.map((o) => o.value))}>
          {texts.all}
        </Button>
        <Button variant="link" onClick={() => change([])}>
          {texts.none}
        </Button>
      </div>
    </Popover>
  )
}
