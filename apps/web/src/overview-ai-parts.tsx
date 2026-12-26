import './overview-ai.css'
import { useState, type ReactNode } from 'react'
import { Button, Dialog } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

export function Delta({
  value,
  unit = '',
  title,
  flat = false,
}: {
  value: number | null
  unit?: string
  title?: string | undefined
  // More is neither better nor worse, such as links to other websites.
  flat?: boolean
}) {
  const { locale } = usePage()
  if (value === null) return null
  return (
    <span
      className={'monitor-delta ' + (flat || !value ? 'flat' : value > 0 ? 'up' : 'down')}
      title={title}
    >
      {value ? value.toLocaleString(locale, { signDisplay: 'exceptZero' }) : '±0'}
      {unit}
    </span>
  )
}

// One answer in large type: the number, what it counts and its change.
export function Figure({
  value,
  label,
  lead,
  children,
}: {
  value: string
  label: string
  lead?: string
  children?: ReactNode
}) {
  return (
    <div className="oa-figure">
      {lead && <span className="sub">{lead}</span>}
      <strong className="figure">{value}</strong>
      <span className="sub">{label}</span>
      {children}
    </div>
  )
}

export function Explain({ title, children }: { title: Label; children: ReactNode }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        icon="help"
        className="icon-only"
        aria-haspopup="dialog"
        aria-label={t(title)}
        title={t(title)}
        onClick={() => setOpen(true)}
      />
      {open && (
        <Dialog title={t(title)} closeLabel={t('close')} close={() => setOpen(false)}>
          <div className="stack compact">{children}</div>
        </Dialog>
      )}
    </>
  )
}
