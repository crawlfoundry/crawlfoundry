import './provider-models.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, Popover, SuggestField, type Suggestion } from '@crawlfoundry/ui'

// A field that opens its list above the window, so the window keeps its size.
export function ModelField({
  label,
  title,
  face,
  chosen,
  disabled,
  children,
}: {
  label: string
  title?: string | undefined
  face: ReactNode
  // Marks the field where it stands beside other choices.
  chosen?: boolean
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <div className="field pm-field" title={title} data-chosen={chosen || undefined}>
      <span aria-hidden="true">{label}</span>
      <Popover
        label={label}
        look="pop-field"
        disabled={disabled}
        face={
          <>
            <span className="pm-face">
              <span className="sr">{label}: </span>
              {face}
            </span>
            <Icon name="expand" />
          </>
        }
      >
        {children}
      </Popover>
    </div>
  )
}

export type ModelEntry = Suggestion & { search: string }
// The list of such a field with its search.
export function ModelSearch({
  label,
  placeholder,
  entries,
  none,
  pick,
}: {
  label: string
  placeholder: string
  entries: readonly ModelEntry[]
  // Stands below the search while nothing fits.
  none: string
  pick: (model: string, close: () => void) => void
}) {
  const [text, search] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // On a phone the keyboard would cover the list before anybody asked for it.
    const node = matchMedia('(pointer: fine)').matches
      ? box.current?.querySelector('input')
      : box.current
    node?.focus({ preventScroll: true })
  }, [])
  const words = text.toLowerCase().split(/\s+/u).filter(Boolean)
  const found = entries.filter((entry) =>
    words.every((word) => entry.search.toLowerCase().includes(word)),
  )
  return (
    <div className="pm-panel" ref={box} tabIndex={-1}>
      <SuggestField
        always
        icon="check"
        label={label}
        placeholder={placeholder}
        value={text}
        change={search}
        suggestions={found}
        note={found.length ? undefined : none}
        pick={(model) =>
          pick(model, () => box.current?.closest<HTMLElement>('[popover]')?.hidePopover())
        }
      />
    </div>
  )
}
