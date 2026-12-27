import { useId, useState, type ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// Texts repeat for things such as towns. These bring an id and what tells them apart.
export type Suggestion = { id: string; label: string; detail?: string }

// A search field with a list of suggestions below it (ARIA combobox). Arrow keys
// move through the list, Enter takes the highlighted one, Escape closes it. Enter
// without a highlighted entry submits the surrounding form as usual.
export function SuggestField({
  label,
  value,
  change,
  suggestions,
  pick,
  placeholder,
  note,
  disabled = false,
  icon = 'search',
  inline = false,
}: {
  label: string
  value: string
  change: (value: string) => void
  suggestions: readonly (string | Suggestion)[]
  // Receives the text, or the id of an entry that has one.
  pick: (value: string) => void
  placeholder?: string
  // One line above the list, for example who receives the typed text.
  note?: ReactNode
  disabled?: boolean
  icon?: SymbolName
  // In a dialog the list takes its own space instead of covering what follows.
  inline?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const shown = open && (suggestions.length > 0 || note) && !disabled
  const choose = (index: number) => {
    const item = suggestions[index]
    if (item === undefined) return
    setOpen(false)
    setActive(-1)
    pick(typeof item === 'string' ? item : item.id)
  }
  return (
    <div className={'suggest-field' + (inline ? ' inline' : '')}>
      <label className="field search">
        <span className="sr">{label}</span>
        <Icon name="search" />
        <input
          type="search"
          data-entry=""
          role="combobox"
          aria-expanded={!!shown}
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={shown && active >= 0 ? id + '-' + active : undefined}
          autoComplete="off"
          maxLength={400}
          disabled={disabled}
          value={value}
          placeholder={placeholder ?? label}
          onChange={(event) => {
            change(event.currentTarget.value)
            setOpen(true)
            setActive(-1)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (!suggestions.length) return
              event.preventDefault()
              setOpen(true)
              const step = event.key === 'ArrowDown' ? 1 : -1
              // -1 is the typed text itself, between the last and the first entry.
              setActive((index) => {
                const next = index + step
                return next >= suggestions.length ? -1 : next < -1 ? suggestions.length - 1 : next
              })
            } else if (event.key === 'Enter' && shown && active >= 0) {
              event.preventDefault()
              choose(active)
            } else if (event.key === 'Escape' && shown) {
              event.preventDefault()
              event.stopPropagation()
              setOpen(false)
              setActive(-1)
            }
          }}
        />
      </label>
      {shown && (
        <div className="suggest-list">
          {note && <div className="suggest-note">{note}</div>}
          <ul id={id} role="listbox" aria-label={label}>
            {suggestions.map((item, index) => (
              <li
                key={typeof item === 'string' ? item : item.id}
                id={id + '-' + index}
                role="option"
                aria-selected={index === active}
                // Keeps the focus in the field so the click lands before the blur.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
              >
                <Icon name={icon} />
                <bdi>{typeof item === 'string' ? item : item.label}</bdi>
                {typeof item !== 'string' && item.detail && (
                  <>
                    {/* The space keeps both apart in the name a screen reader says. */}{' '}
                    <span className="sub">{item.detail}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
