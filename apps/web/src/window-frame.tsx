import './window-frame.css'
import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { Button, DialogFrame, Icon, type SymbolName } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'

// A window whose content brings its own work area and foot with fixed heights. Inside another
// one it is the second page of that window, `closeAll` then belongs to its cross.
export function WindowFrame({
  title,
  sub,
  className,
  close,
  closeAll,
  settled = false,
  entered,
  children,
}: {
  title: string
  // What it is about, such as the website.
  sub?: ReactNode
  className: string
  close: () => void
  closeAll?: () => void
  settled?: boolean
  entered?: boolean | undefined
  children: (leave: () => void) => ReactNode
}) {
  const { t } = useSessionPage()
  return (
    <DialogFrame
      className={'win ' + className}
      close={close}
      closeLabel={t('close')}
      dismissible
      settled={settled}
      {...(entered === undefined ? {} : { entered })}
    >
      {(leave, id, back) => (
        <>
          <div className="dialog-heading win-head">
            {back}
            <h2 id={id} tabIndex={-1}>
              {title}
            </h2>
            {sub && <span className="sub truncate">{sub}</span>}
            <Button variant="ghost" icon="close" aria-label={t('close')} onClick={closeAll ?? leave} />
          </div>
          {children(leave)}
        </>
      )}
    </DialogFrame>
  )
}

export function Say({
  tone,
  icon,
  children,
}: {
  tone?: 'good' | 'warn' | 'bad' | undefined
  icon?: SymbolName | undefined
  children: ReactNode
}) {
  return (
    <span className="win-say" data-tone={tone} role={tone === 'bad' ? 'alert' : 'status'}>
      {icon && <Icon name={icon} />}
      {children}
    </span>
  )
}

// Whether a box has less room than its wide picture needs, wherever it stands.
export function useNarrow(ref: RefObject<HTMLElement | null>, below: number) {
  const [narrow, set] = useState(false)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const measure = () => set(box.clientWidth < below)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [ref, below])
  return narrow
}
