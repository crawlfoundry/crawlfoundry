import { useId } from 'react'
import { menuPopover } from './menu-popover.ts'
import { Button, type SymbolName } from './primitives.tsx'

export type MenuAction = {
  id: string
  label: string
  icon: SymbolName
  act: () => void
  danger?: boolean
}

// The row and card menu "⋯".
export function ActionMenu({
  label,
  hint,
  items,
}: {
  // Names the row, for example "Actions for Lena Roth".
  label: string
  hint?: string
  items: MenuAction[]
}) {
  const id = useId()
  if (!items.length) return null
  return (
    <>
      <Button
        variant="ghost"
        icon="more"
        className="ac-more"
        aria-label={label}
        aria-haspopup="menu"
        title={hint}
        popoverTarget={id}
      />
      <div {...menuPopover} id={id} aria-label={label} className="ac-menu">
        {items.map((item) => (
          <Button
            key={item.id}
            variant="ghost"
            icon={item.icon}
            role="menuitem"
            className={item.danger ? 'danger' : ''}
            popoverTarget={id}
            popoverTargetAction="hide"
            onClick={item.act}
          >
            {item.label}
          </Button>
        ))}
      </div>
    </>
  )
}
