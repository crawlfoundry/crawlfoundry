import type { ReactNode } from 'react'
import { Button, Icon, type SymbolName } from '@crawlfoundry/ui'
import { usePage } from './context.ts'

// One line at the lower edge that says what just happened.
export function Toast({
  icon,
  close,
  children,
}: {
  icon: SymbolName
  close: () => void
  children: ReactNode
}) {
  const { t } = usePage()
  return (
    <div className="kd-toasts" role="status">
      <div className="kd-toast">
        <Icon name={icon} />
        <span>{children}</span>
        <Button
          variant="ghost"
          icon="close"
          className="icon-only"
          aria-label={t('close')}
          onClick={close}
        />
      </div>
    </div>
  )
}
